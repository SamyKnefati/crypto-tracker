"""
ingestion/aave/eur_short.py

Short EUR sur Aave V3 Gnosis : garantie en sDAI (dollar qui rapporte), dette en EURe.

- decode_flows : relit dans `transactions` les appels du wallet au pool Aave Gnosis
  (supply / withdraw / borrow / repay sur sDAI et EURe) et les valorise au cours du jour.
- run : stocke les cours qui manquent dans fx_rates
    (jour, 'USD', 'EUR')  taux BCE via Frankfurter, chaque jour depuis le premier flux
    (jour, 'sDAI', 'USD') prix du sDAI lu on-chain (convertToAssets) au bloc du flux
- summarize : capital net apporté, P&L, point mort, rendement total et annualisé (XIRR).

Les repayWithATokens et les récompenses en aEURe restent dans la position : ce ne
sont pas des apports. Le prêt RealT RMM (USDC) est une autre poche, hors calcul.

Usage : .venv/bin/python -m ingestion.aave.eur_short
"""

import json
import logging
import sqlite3
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import requests
from tenacity import retry, stop_after_attempt, wait_exponential

log = logging.getLogger(__name__)

DB_PATH = Path(__file__).parent.parent.parent / "data" / "crypto.db"
FRANKFURTER_API = "https://api.frankfurter.dev/v1"
GNOSIS_RPC = "https://rpc.gnosischain.com"

AAVE_POOL = "0xb50201558b00496a145fe76f7424749556e326d8"
SDAI = "0xaf204776c7245bf4147c2612bf6e5972ee483701"
EURE_AAVE = "0xcb444e90d8198415266c6a2724b7900fb12fc56e"  # EURe v1, l'actif du marché Aave
EURE = {
    EURE_AAVE,
    "0x420ca0f9b9b604ce0fd9c18ef134c705e5fa3430",  # EURe v2
}
SELECTORS = {"617ba037": "supply", "69328dec": "withdraw", "a415bcad": "borrow", "573ade81": "repay"}
# Signe vu du capital apporté : supply/repay = argent qui entre dans la position
SIGN = {"supply": 1, "repay": 1, "withdraw": -1, "borrow": -1}
UINT_MAX_HALF = 2**255
# Indice de dette variable Aave de l'EURe (1 unité de dette « scaled » = rate EURe), rangé
# dans fx_rates comme le prix du sDAI : les deux sont des indices cumulés qui ne font que monter.
DEBT_INDEX = "EURe-debt-index"
CARRY_DAYS = 30
HISTORY_STEP_DAYS = 7


@dataclass
class Flow:
    tx_hash: str
    timestamp_unix: int
    date: str
    block: int
    kind: str      # supply | withdraw | borrow | repay
    asset: str     # sDAI | EURe
    amount: float  # en unités du token, toujours positif


def _wallets(conn: sqlite3.Connection) -> set[str]:
    return {r[0].lower() for r in conn.execute("SELECT address FROM wallets WHERE chain = 'gnosis'")}


def decode_flows(conn: sqlite3.Connection) -> list[Flow]:
    """Appels directs du wallet au pool Aave Gnosis, du plus ancien au plus récent."""
    wallets = _wallets(conn)
    rows = conn.execute(
        """SELECT tx_hash, timestamp_unix, raw_data FROM transactions
           WHERE chain = 'gnosis' AND lower(to_address) = ?
           ORDER BY timestamp_unix""",
        (AAVE_POOL,),
    ).fetchall()
    flows: list[Flow] = []
    seen: set[str] = set()
    for tx_hash, ts, raw in rows:
        if tx_hash in seen:
            continue
        try:
            r = json.loads(raw)
        except (TypeError, json.JSONDecodeError):
            continue
        inp = r.get("input") or ""
        if (r.get("from", "").lower() not in wallets or r.get("isError") != "0"
                or not inp.startswith("0x") or len(inp) < 138):
            continue
        seen.add(tx_hash)
        kind = SELECTORS.get(inp[2:10])
        token = "0x" + inp[34:74]
        if not kind or (token != SDAI and token not in EURE):
            continue
        raw_amount = int(inp[74:138], 16)
        if raw_amount >= UINT_MAX_HALF:
            # withdraw(MAX) : le montant réel est dans les transferts du même tx
            amount = conn.execute(
                """SELECT COALESCE(MAX(value_decimal), 0) FROM transactions
                   WHERE tx_hash = ? AND asset IN ('EURe', 'aGnoEURe', 'sDAI')""",
                (tx_hash,),
            ).fetchone()[0]
        else:
            amount = raw_amount / 1e18
        flows.append(Flow(
            tx_hash=tx_hash,
            timestamp_unix=ts,
            date=datetime.fromtimestamp(ts, tz=timezone.utc).date().isoformat(),
            block=int(r["blockNumber"]),
            kind=kind,
            asset="sDAI" if token == SDAI else "EURe",
            amount=float(amount),
        ))
    return flows


# ─── Cours ──────────────────────────────────────────────────────────────────

@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
def fetch_usd_eur(session: requests.Session, start: str, end: str) -> dict[str, float]:
    r = session.get(f"{FRANKFURTER_API}/{start}..{end}",
                    params={"base": "USD", "symbols": "EUR"}, timeout=30)
    r.raise_for_status()
    return {d: v["EUR"] for d, v in r.json().get("rates", {}).items() if "EUR" in v}


@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
def fetch_sdai_price(session: requests.Session, block: int | str) -> float:
    """sDAI → xDAI (≈ USD) au bloc donné (ou "latest") : convertToAssets(1e18)."""
    data = "0x07a2d13a" + f"{10**18:064x}"
    r = session.post(GNOSIS_RPC, json={
        "jsonrpc": "2.0", "id": 1, "method": "eth_call",
        "params": [{"to": SDAI, "data": data}, block if isinstance(block, str) else hex(block)],
    }, timeout=30)
    r.raise_for_status()
    return int(r.json()["result"], 16) / 1e18


@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
def fetch_eure_debt_index(session: requests.Session, block: int | str) -> float:
    """Pool.getReserveNormalizedVariableDebt(EURe) : la dette EURe est multipliée par son ratio."""
    data = "0x386497fd" + EURE_AAVE[2:].rjust(64, "0")
    r = session.post(GNOSIS_RPC, json={
        "jsonrpc": "2.0", "id": 1, "method": "eth_call",
        "params": [{"to": AAVE_POOL, "data": data}, block if isinstance(block, str) else hex(block)],
    }, timeout=30)
    r.raise_for_status()
    return int(r.json()["result"], 16) / 1e27


@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
def fetch_latest_block(session: requests.Session) -> tuple[int, int]:
    """(numéro, timestamp) du dernier bloc Gnosis."""
    r = session.post(GNOSIS_RPC, json={
        "jsonrpc": "2.0", "id": 1, "method": "eth_getBlockByNumber", "params": ["latest", False],
    }, timeout=30)
    r.raise_for_status()
    b = r.json()["result"]
    return int(b["number"], 16), int(b["timestamp"], 16)


def run(conn: sqlite3.Connection) -> None:
    flows = decode_flows(conn)
    if not flows:
        log.info("[eur-short] aucun flux Aave Gnosis")
        return
    session = requests.Session()

    have_fx = {r[0] for r in conn.execute(
        "SELECT date FROM fx_rates WHERE from_asset = 'USD' AND to_asset = 'EUR' AND date >= ?",
        (flows[0].date,))}
    rates = fetch_usd_eur(session, flows[0].date, date.today().isoformat())
    n_fx = 0
    for d, rate in rates.items():
        if d not in have_fx:
            n_fx += conn.execute(
                "INSERT OR IGNORE INTO fx_rates(date, from_asset, to_asset, rate) VALUES (?, 'USD', 'EUR', ?)",
                (d, rate)).rowcount

    have_sdai = {r[0] for r in conn.execute(
        "SELECT date FROM fx_rates WHERE from_asset = 'sDAI' AND to_asset = 'USD'")}
    n_sdai = 0
    for f in flows:
        if f.date in have_sdai:
            continue
        price = fetch_sdai_price(session, f.block)
        n_sdai += conn.execute(
            "INSERT OR IGNORE INTO fx_rates(date, from_asset, to_asset, rate) VALUES (?, 'sDAI', 'USD', ?)",
            (f.date, price)).rowcount
        have_sdai.add(f.date)
    # Indices cumulés lus on-chain : prix du sDAI et indice de dette EURe d'Aave.
    #  - aujourd'hui (réécrit à chaque passage) et il y a CARRY_DAYS jours : portage ;
    #  - chaque semaine depuis le premier flux, et au bloc de chaque flux : historique.
    # Date UTC, comme snapshot_at. Les jours déjà connus ne sont pas relus.
    today = datetime.now(timezone.utc).date()
    latest_block, latest_ts = fetch_latest_block(session)

    def block_at(day: date) -> int:
        ts = int(datetime(day.year, day.month, day.day, tzinfo=timezone.utc).timestamp())
        return latest_block - (latest_ts - ts) // 5  # Gnosis : un bloc toutes les 5 s

    wanted: dict[str, int] = {}
    d = date.fromisoformat(flows[0].date)
    while d < today:
        wanted[d.isoformat()] = block_at(d)
        d += timedelta(days=HISTORY_STEP_DAYS)
    for f in flows:
        wanted[f.date] = f.block  # au bloc du flux : la dette juste après le mouvement
    past = today - timedelta(days=CARRY_DAYS)
    wanted.setdefault(past.isoformat(), block_at(past))
    have = {(r[0], r[1]) for r in conn.execute(
        "SELECT date, from_asset FROM fx_rates WHERE from_asset IN ('sDAI', ?)", (DEBT_INDEX,))}
    n_idx = 0
    for day, block in sorted(wanted.items()):
        for asset, to_asset, fetch in (("sDAI", "USD", fetch_sdai_price), (DEBT_INDEX, "EURe", fetch_eure_debt_index)):
            if (day, asset) in have:
                continue
            n_idx += conn.execute(
                "INSERT OR IGNORE INTO fx_rates(date, from_asset, to_asset, rate) VALUES (?, ?, ?, ?)",
                (day, asset, to_asset, fetch(session, block))).rowcount
    for asset, to_asset, fetch in (("sDAI", "USD", fetch_sdai_price), (DEBT_INDEX, "EURe", fetch_eure_debt_index)):
        n_idx += conn.execute(
            """INSERT INTO fx_rates(date, from_asset, to_asset, rate) VALUES (?, ?, ?, ?)
               ON CONFLICT(date, from_asset, to_asset) DO UPDATE SET rate = excluded.rate""",
            (today.isoformat(), asset, to_asset, fetch(session, "latest"))).rowcount
    conn.commit()
    log.info(f"[eur-short] {len(flows)} flux, +{n_fx} taux USD→EUR, +{n_sdai} prix sDAI, {n_idx} indices (portage + historique)")


# ─── Calcul ─────────────────────────────────────────────────────────────────

def xirr(cashflows: list[tuple[float, float]]) -> float | None:
    """Taux annuel r tel que Σ montant / (1+r)^(jours/365.25) = 0 (bissection).
    cashflows : (jours depuis le début, montant) ; apports négatifs, valeur finale positive."""
    def npv(rate: float) -> float:
        return sum(a / (1 + rate) ** (d / 365.25) for d, a in cashflows)
    lo, hi = -0.99, 10.0
    if npv(lo) * npv(hi) > 0:
        return None
    for _ in range(200):
        mid = (lo + hi) / 2
        if npv(mid) > 0:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def _rate_on_or_before(conn: sqlite3.Connection, frm: str, to: str, day: str) -> float | None:
    row = conn.execute(
        """SELECT rate FROM fx_rates WHERE from_asset = ? AND to_asset = ? AND date <= ?
           ORDER BY date DESC LIMIT 1""", (frm, to, day)).fetchone()
    return row[0] if row else None


def _carry(conn: sqlite3.Connection, snapshot_at: str) -> dict[str, Any] | None:
    """Portage sur les CARRY_DAYS derniers jours : rendement du sDAI vs coût de l'EURe sur Aave,
    tous deux lus on-chain (indices cumulés), sans dépendre des soldes Zerion."""
    day1 = snapshot_at[:10]
    day0 = (date.fromisoformat(day1) - timedelta(days=CARRY_DAYS)).isoformat()
    idx = {(d, a): r for d, a, r in conn.execute(
        """SELECT date, from_asset, rate FROM fx_rates
           WHERE date IN (?, ?) AND from_asset IN ('sDAI', ?)""", (day0, day1, DEBT_INDEX))}
    keys = [(d, a) for d in (day0, day1) for a in ("sDAI", DEBT_INDEX)]
    if any(k not in idx for k in keys):
        return None
    # Fenêtre : minuit UTC il y a 30 jours → heure de la photo
    t0 = datetime.fromisoformat(day0).replace(tzinfo=timezone.utc)
    t1 = datetime.fromisoformat(snapshot_at)
    t1 = t1 if t1.tzinfo else t1.replace(tzinfo=timezone.utc)
    years = (t1 - t0).total_seconds() / 86400 / 365.25
    sdai_rate = (idx[(day1, "sDAI")] / idx[(day0, "sDAI")]) ** (1 / years) - 1
    eure_rate = (idx[(day1, DEBT_INDEX)] / idx[(day0, DEBT_INDEX)]) ** (1 / years) - 1
    return {"from": day0, "to": snapshot_at, "days": years * 365.25,
            "sdai_rate": sdai_rate, "eure_rate": eure_rate, "spread": sdai_rate - eure_rate}


def summarize(conn: sqlite3.Connection) -> dict[str, Any] | None:
    flows = decode_flows(conn)
    if not flows:
        return None
    snapshot_at = conn.execute("SELECT MAX(snapshot_at) FROM portfolio_positions").fetchone()[0]
    pos = conn.execute(
        """SELECT position_type, asset, SUM(quantity), MAX(price_usd) FROM portfolio_positions
           WHERE snapshot_at = ? AND chain = 'gnosis' AND protocol = 'Aave V3'
           GROUP BY position_type, asset""", (snapshot_at,)).fetchall()
    q = {(t, a): (qty or 0.0, px) for t, a, qty, px in pos}
    sdai_qty, zerion_px = q.get(("deposit", "sDAI"), (0.0, None))
    onchain = conn.execute(
        "SELECT rate FROM fx_rates WHERE from_asset = 'sDAI' AND to_asset = 'USD' AND date = ?",
        (snapshot_at[:10],)).fetchone()
    # Même source que les flux (convertToAssets) ; Zerion en secours (il décote un peu l'xDAI)
    sdai_px = onchain[0] if onchain else zerion_px
    debt_eur = q.get(("loan", "EURe"), (0.0, None))[0]
    aeure = q.get(("deposit", "EURe"), (0.0, None))[0]
    net_debt = debt_eur - aeure
    usd_to_eur_now = _rate_on_or_before(conn, "USD", "EUR", snapshot_at[:10])
    if not sdai_px or not usd_to_eur_now or net_debt <= 0:
        return None
    eur_usd_now = 1 / usd_to_eur_now

    start = date.fromisoformat(flows[0].date)
    today = date.fromisoformat(snapshot_at[:10])
    out_flows: list[dict[str, Any]] = []
    missing: set[str] = set()
    sdai_in = {"qty": 0.0, "usd": 0.0, "eur": 0.0}
    debt_in = {"borrowed_eur": 0.0, "repaid_eur": 0.0, "usd": 0.0}
    short_sdai = 0.0     # sDAI achetés avec l'EURe emprunté (au cours du jour de l'emprunt)
    principal_eur = 0.0
    borrowed_eur = 0.0
    borrowed_usd = 0.0
    for f in flows:
        u2e = _rate_on_or_before(conn, "USD", "EUR", f.date)
        sp = _rate_on_or_before(conn, "sDAI", "USD", f.date)
        if u2e is None or sp is None:
            missing.add(f.date)
            continue
        usd = f.amount * (sp if f.asset == "sDAI" else 1 / u2e)
        signed = SIGN[f.kind] * usd
        if f.asset == "EURe" and f.kind in ("borrow", "repay"):
            short_sdai += -signed / sp
            principal_eur += f.amount if f.kind == "borrow" else -f.amount
        if f.kind == "borrow":
            borrowed_eur += f.amount
            borrowed_usd += usd
        if f.asset == "sDAI" and f.kind in ("supply", "withdraw"):
            sdai_in["qty"] += SIGN[f.kind] * f.amount
            sdai_in["usd"] += signed
            sdai_in["eur"] += signed * u2e
        if f.asset == "EURe" and f.kind in ("borrow", "repay"):
            debt_in["borrowed_eur" if f.kind == "borrow" else "repaid_eur"] += f.amount
            debt_in["usd"] += -signed
        out_flows.append({**asdict(f), "usd": signed, "eur": signed * u2e,
                          "eur_usd": 1 / u2e, "sdai_usd": sp,
                          "day": (date.fromisoformat(f.date) - start).days})

    capital_usd = sum(f["usd"] for f in out_flows)
    capital_eur = sum(f["eur"] for f in out_flows)
    collateral_usd = sdai_qty * sdai_px
    equity_usd = collateral_usd - net_debt * eur_usd_now
    days = (today - start).days

    def irr(key: str, final: float) -> float | None:
        return xirr([(f["day"], -f[key]) for f in out_flows] + [(days, final)])

    carry = _carry(conn, snapshot_at)
    if carry:
        # Revenu annuel aux taux actuels, hors effet de change
        carry["position_usd_per_year"] = collateral_usd * carry["sdai_rate"] - net_debt * eur_usd_now * carry["eure_rate"]
        carry["short_usd_per_year"] = net_debt * eur_usd_now * (carry["sdai_rate"] - carry["eure_rate"])

    pnl_usd = equity_usd - capital_usd
    pnl_eur = equity_usd / eur_usd_now - capital_eur
    return {
        "snapshot_at": snapshot_at,
        "start_date": flows[0].date,
        "first_borrow_date": next((f.date for f in flows if f.kind == "borrow"), None),
        "days": days,
        "eur_usd_now": eur_usd_now,
        "sdai_qty": sdai_qty,
        "sdai_price": sdai_px,
        "collateral_usd": collateral_usd,
        "debt_eur": debt_eur,
        "aeure": aeure,
        "net_debt_eur": net_debt,
        "capital_usd": capital_usd,
        "capital_eur": capital_eur,
        "equity_usd": equity_usd,
        "pnl_usd": pnl_usd,
        "pnl_eur": pnl_eur,
        "total_pct_usd": pnl_usd / capital_usd,
        "total_pct_eur": pnl_eur / capital_eur,
        "xirr_usd": irr("usd", equity_usd),
        "xirr_eur": irr("eur", equity_usd / eur_usd_now),
        # Point mort : EUR/USD où le P&L passe à zéro
        "breakeven_usd": (collateral_usd - capital_usd) / net_debt,
        "breakeven_eur": collateral_usd / (capital_eur + net_debt),
        "short": {
            "sdai_qty": short_sdai,
            "principal_eur": principal_eur,
            "avg_entry": borrowed_usd / borrowed_eur if borrowed_eur else None,
            "breakeven": short_sdai * sdai_px / net_debt,
            "pnl_usd": short_sdai * sdai_px - net_debt * eur_usd_now,
        },
        "recap": {
            "first_date": flows[0].date,
            "last_date": flows[-1].date,
            "sdai": {"qty_in": sdai_in["qty"], "usd_in": sdai_in["usd"], "eur_in": sdai_in["eur"],
                     "qty_now": sdai_qty, "usd_now": collateral_usd, "eur_now": collateral_usd / eur_usd_now},
            "debt": {"borrowed_eur": debt_in["borrowed_eur"], "repaid_eur": debt_in["repaid_eur"],
                     "eur_in": debt_in["borrowed_eur"] - debt_in["repaid_eur"], "usd_in": debt_in["usd"],
                     "eur_now": debt_eur, "usd_now": debt_eur * eur_usd_now},
            "aeure": {"eur_now": aeure, "usd_now": aeure * eur_usd_now},
        },
        "sdai_price_source": "on-chain" if onchain else "zerion",
        "carry": carry,
        "flows": out_flows,
        "missing_prices": sorted(missing),
    }


def history(conn: sqlite3.Connection) -> dict[str, Any] | None:
    """P&L du système et du short seul, à chaque date où les deux indices on-chain sont connus.
    Dette(t) = dette « scaled » × indice(t) ; la dette scaled actuelle vient de la photo, puis
    on remonte le temps en défaisant chaque emprunt / remboursement à son propre indice."""
    flows = decode_flows(conn)
    s = summarize(conn)
    if not flows or not s:
        return None
    idx: dict[str, dict[str, float]] = {}
    for d, a, r in conn.execute(
            "SELECT date, from_asset, rate FROM fx_rates WHERE from_asset IN ('sDAI', ?) AND date >= ?",
            (DEBT_INDEX, flows[0].date)):
        idx.setdefault(d, {})[a] = r
    day_now = s["snapshot_at"][:10]
    if DEBT_INDEX not in idx.get(day_now, {}):
        return None
    scaled_now = s["debt_eur"] / idx[day_now][DEBT_INDEX]
    priced = s["flows"]  # flux valorisés (usd, eur, sdai_usd) dans le même ordre que flows
    eure_moves = [(f["date"], (1 if f["kind"] == "borrow" else -1) * f["amount"])
                  for f in priced if f["asset"] == "EURe" and f["kind"] in ("borrow", "repay")]

    points: list[dict[str, Any]] = []
    for day in sorted(d for d, v in idx.items() if "sDAI" in v and DEBT_INDEX in v and d <= day_now):
        done = [f for f in priced if f["date"] <= day]
        u2e = _rate_on_or_before(conn, "USD", "EUR", day)
        if not done or u2e is None:
            continue
        later = sum(amt / idx[d][DEBT_INDEX] for d, amt in eure_moves if d > day and DEBT_INDEX in idx.get(d, {}))
        debt = max(scaled_now - later, 0.0) * idx[day][DEBT_INDEX]
        p, r = idx[day]["sDAI"], 1 / u2e
        sdai_qty = sum((1 if f["kind"] == "supply" else -1) * f["amount"]
                       for f in done if f["asset"] == "sDAI")
        # EURe déposé (parfois avant conversion en sDAI). Les retraits de
        # récompenses font passer la somme sous zéro : plancher à 0, solde réel le dernier jour.
        aeure = s["aeure"] if day == day_now else max(sum(
            (1 if f["kind"] == "supply" else -1) * f["amount"]
            for f in done if f["asset"] == "EURe" and f["kind"] in ("supply", "withdraw")), 0.0)
        equity = sdai_qty * p + (aeure - debt) * r
        cap_usd = sum(f["usd"] for f in done)
        cap_eur = sum(f["eur"] for f in done)
        short_sdai = sum(-f["usd"] / f["sdai_usd"] for f in done
                         if f["asset"] == "EURe" and f["kind"] in ("borrow", "repay"))
        points.append({"date": day, "eur_usd": r, "debt_eur": debt, "sdai_price": p,
                       "pnl_usd": equity - cap_usd, "pnl_eur": equity / r - cap_eur,
                       "short_usd": short_sdai * p - (debt - aeure) * r})
    if not points:
        return None
    return {"points": points,
            "worst": min(points, key=lambda x: x["pnl_usd"]),
            "best": max(points, key=lambda x: x["pnl_usd"])}


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
    with sqlite3.connect(DB_PATH) as conn:
        run(conn)
