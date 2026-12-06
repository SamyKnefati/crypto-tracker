"""
ingestion/portfolio/invested.py

Total versé (argent frais entré dans la crypto) face à la valeur réelle du patrimoine.
Lecture seule, aucun appel API.

Sources du « versé », toutes en euros :
- Monerium : EURe créés à partir de 0x0 vers un wallet suivi (= virement bancaire),
  moins les EURe brûlés vers 0x0 (= retour à la banque).
- Binance, export CSV (binance_ledger) :
    Deposit / Fiat Deposit en EUR (montant net des frais de dépôt) ;
    Distribution en EUR (virement TrueLayer arrivé en retard, crédité par Binance) ;
    Buy Crypto With Fiat (achat par carte : stablecoin reçu, converti au taux du jour).
- Hors base : data/manual_deposits.json (gitignoré), pour ce que la base ne peut pas
  classer seule (versements avant le début de l'export Binance, crypto reçue d'ailleurs).
  Format : [{"date": "2021-03-01", "amount_eur": 100, "label": "…"}]

Valeur : dernière photo du patrimoine (Zerion + BTC), au taux BCE du jour de la photo.
Prix BTC d'équilibre : cours qui ramène la valeur au total versé, le reste fixe.
XIRR : rendement annualisé pondéré par l'argent, chaque versement à sa date face à la valeur
de la photo. Comparable à un livret : « mes versements ont rapporté X % par an ».
Comparaison : les mêmes versements, aux mêmes dates, placés « tout en BTC » (btc_prices) ou
« tout en ETF S&P 500 » (SXR8, fetch_benchmarks), achetés au cours de clôture du jour et gardés.
Sans frais ni impôts : c'est l'ordre de grandeur qui compte.
"""

import json
import sqlite3
from bisect import bisect_right
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from ingestion.aave.eur_short import xirr
from ingestion.portfolio.risk import DRIVERS

ROOT = Path(__file__).parent.parent.parent
MANUAL_PATH = ROOT / "data" / "manual_deposits.json"
ZERO = "0x0000000000000000000000000000000000000000"


@dataclass
class Deposit:
    date: str
    source: str
    amount_eur: float
    detail: str


def _rate(conn: sqlite3.Connection, asset: str, day: str) -> float | None:
    """Taux asset→EUR du jour, ou le dernier publié avant (week-end)."""
    for a in (asset, "USD"):
        row = conn.execute(
            """SELECT rate FROM fx_rates WHERE from_asset = ? AND to_asset = 'EUR' AND date <= ?
               ORDER BY date DESC LIMIT 1""", (a, day)).fetchone()
        if row:
            return row[0]
    return None


def load_manual(path: Path = MANUAL_PATH) -> list[Deposit]:
    try:
        items = json.loads(path.read_text())
    except FileNotFoundError:
        return []
    return [Deposit(i["date"], "Hors base", float(i["amount_eur"]), i.get("label", "")) for i in items]


def deposits(conn: sqlite3.Connection, manual_path: Path = MANUAL_PATH) -> list[Deposit]:
    out: list[Deposit] = []
    # Monerium : un virement arrive souvent en 2 mints (1 ou 10 € de test, puis le reste)
    for day, chain, amount in conn.execute(
            """SELECT date(timestamp_unix, 'unixepoch'), source,
                      SUM(CASE WHEN from_address = ? THEN value_decimal ELSE -value_decimal END)
               FROM transactions
               WHERE UPPER(asset) LIKE 'EUR%'
                 AND ((from_address = ? AND direction = 'in') OR (to_address = ? AND direction = 'out'))
               GROUP BY 1, 2""", (ZERO, ZERO, ZERO)):
        out.append(Deposit(day, "Monerium", amount, chain))

    for day, op, amount in conn.execute(
            """SELECT substr(timestamp_utc, 1, 10), operation, amount FROM binance_ledger
               WHERE asset = 'EUR' AND operation IN ('Deposit', 'Fiat Deposit', 'Distribution')"""):
        out.append(Deposit(day, "Binance", amount, op))

    for day, asset, amount in conn.execute(
            """SELECT substr(timestamp_utc, 1, 10), asset, amount FROM binance_ledger
               WHERE operation = 'Buy Crypto With Fiat'"""):
        rate = _rate(conn, asset, day)
        out.append(Deposit(day, "Binance carte", amount * rate if rate else 0.0, f"{amount:.2f} {asset}"))

    out += load_manual(manual_path)
    return sorted(out, key=lambda d: d.date)


def performance(deps: list[Deposit], value: float, on: str) -> dict[str, float | None]:
    """XIRR des versements face à la valeur du jour `on`, et durée moyenne de placement
    (années, pondérée par les montants) pour lire le chiffre : -36 % sur 1 an ou sur 5 ans,
    ce n'est pas la même chose."""
    end = date.fromisoformat(on)
    years = [((end - date.fromisoformat(d.date)).days / 365.25, d.amount_eur) for d in deps]
    total = sum(a for _, a in years)
    start = date.fromisoformat(deps[0].date)
    flows = [((date.fromisoformat(d.date) - start).days, -d.amount_eur) for d in deps]
    flows.append(((end - start).days, value))
    return {"xirr": xirr(flows), "avg_years": sum(y * a for y, a in years) / total if total else None}


def _series(conn: sqlite3.Connection, name: str) -> list[tuple[str, float]]:
    q = ("SELECT date, close FROM btc_prices ORDER BY date" if name == "btc" else
         "SELECT date, rate FROM fx_rates WHERE from_asset = 'SXR8' AND to_asset = 'EUR' ORDER BY date")
    # Tuples, pas sqlite3.Row (row_factory de l'API) : bisect compare des tuples
    return [(d, float(v)) for d, v in conn.execute(q)]


def _price_on(series: list[tuple[str, float]], day: str) -> float | None:
    """Clôture du jour, ou la dernière avant (week-end, férié). Avant le 1er cours : le 1er."""
    i = bisect_right(series, (day, float("inf")))
    if i:
        return series[i - 1][1]
    return series[0][1] if series else None


def benchmark(deps: list[Deposit], series: list[tuple[str, float]], on: str) -> dict[str, Any] | None:
    """Mêmes versements placés dans `series` et gardés jusqu'au jour `on`.
    Un versement négatif (retour à la banque) revend des parts au cours du jour."""
    if not series or not deps:
        return None
    units = sum(d.amount_eur / _price_on(series, d.date) for d in deps)
    value = units * _price_on(series, on)
    total = sum(d.amount_eur for d in deps)
    return {"value_eur": value, "pnl_eur": value - total, "pnl_pct": (value - total) / total if total else None,
            **performance(deps, value, on), "price_date": series[-1][0] if series[-1][0] <= on else on}


def summarize(conn: sqlite3.Connection, manual_path: Path = MANUAL_PATH) -> dict[str, Any]:
    deps = deposits(conn, manual_path)
    total = sum(d.amount_eur for d in deps)
    by_source: dict[str, float] = {}
    by_year: dict[str, float] = {}
    for d in deps:
        by_source[d.source] = by_source.get(d.source, 0.0) + d.amount_eur
        by_year[d.date[:4]] = by_year.get(d.date[:4], 0.0) + d.amount_eur

    snapshot_at = conn.execute("SELECT MAX(snapshot_at) FROM portfolio_positions").fetchone()[0]
    value = btc_qty = btc_usd = rate = None
    if snapshot_at:
        net_usd = 0.0
        btc_qty = btc_usd = 0.0
        for kind, asset, qty, value_usd in conn.execute(
                """SELECT position_type, asset, quantity, value_usd FROM portfolio_positions
                   WHERE snapshot_at = ? AND value_usd IS NOT NULL""", (snapshot_at,)):
            net_usd += -value_usd if kind == "loan" else value_usd
            if asset in DRIVERS["BTC"] and kind != "loan":
                btc_qty += qty
                btc_usd += value_usd
        rate = _rate(conn, "USD", snapshot_at[:10])
        value = net_usd * rate if rate else None

    btc = None
    if value is not None and btc_qty:
        btc_eur = btc_usd * rate
        btc = {
            "quantity": btc_qty,
            "value_eur": btc_eur,
            "price_eur": btc_eur / btc_qty,
            "other_eur": value - btc_eur,
            # Cours BTC qui ramène la valeur au total versé, le reste du patrimoine fixe
            "breakeven_eur": (total - (value - btc_eur)) / btc_qty,
        }
    perf = performance(deps, value, snapshot_at[:10]) if value is not None and deps else {}
    on = snapshot_at[:10] if snapshot_at else None
    benchmarks = {name: benchmark(deps, _series(conn, name), on) for name in ("btc", "sp500")} if on else {}
    return {
        "total_eur": total,
        "xirr": perf.get("xirr"),
        "avg_years": perf.get("avg_years"),
        "by_source": by_source,
        "by_year": dict(sorted(by_year.items())),
        "deposits": [asdict(d) for d in deps],
        "snapshot_at": snapshot_at,
        "usd_to_eur": rate,
        "value_eur": value,
        "pnl_eur": value - total if value is not None else None,
        "pnl_pct": (value - total) / total if value is not None and total else None,
        "btc": btc,
        "benchmarks": benchmarks,
    }


def history(conn: sqlite3.Connection, manual_path: Path = MANUAL_PATH) -> dict[str, Any]:
    """Courbe jour par jour depuis le 1er versement : versé cumulé, « tout en BTC », « tout en
    ETF S&P 500 », et la valeur réelle aux jours où une photo du patrimoine existe
    (depuis oct. 2026 seulement : avant, la valeur réelle n'est pas connue)."""
    deps = deposits(conn, manual_path)
    if not deps:
        return {"points": [], "real": []}
    series = {name: _series(conn, name) for name in ("btc", "sp500")}
    by_day: dict[str, float] = {}
    for d in deps:
        by_day[d.date] = by_day.get(d.date, 0.0) + d.amount_eur

    day = date.fromisoformat(deps[0].date)
    end = datetime.now(timezone.utc).date()
    invested_cum = 0.0
    units = {name: 0.0 for name in series}
    points = []
    while day <= end:
        iso = day.isoformat()
        amount = by_day.get(iso, 0.0)
        invested_cum += amount
        point: dict[str, Any] = {"date": iso, "invested": round(invested_cum, 2)}
        for name, ser in series.items():
            price = _price_on(ser, iso)
            if price:
                units[name] += amount / price
                point[name] = round(units[name] * price, 2)
        points.append(point)
        day += timedelta(days=1)

    # Valeur réelle : une valeur par jour de photo (la dernière du jour), au taux BCE du jour
    real: dict[str, float] = {}
    for snap, net_usd in conn.execute(
            """SELECT snapshot_at, SUM(CASE WHEN position_type = 'loan' THEN -value_usd ELSE value_usd END)
               FROM portfolio_positions WHERE value_usd IS NOT NULL
               GROUP BY snapshot_at ORDER BY snapshot_at"""):
        rate = _rate(conn, "USD", snap[:10])
        if rate:
            real[snap[:10]] = round(net_usd * rate, 2)
    return {"points": points, "real": [{"date": d, "value": v} for d, v in real.items()]}
