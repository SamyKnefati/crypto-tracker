"""
ingestion/portfolio/risk.py

Onglet « Risque » : prix de liquidation des prêts, variation sur 24 h, échéances des PT.

- check : bouton « Vérifier », sans Zerion ni synchro programmée :
    facteurs de santé lus on-chain (getUserAccountData) → lending_health (nouveau snapshot_at)
    cours 24 h Binance (marché public, sans clé)           → data/market_cache.json
    indices du short EUR (sDAI, dette EURe)                → fx_rates (eur_short.run)
- summarize : lecture seule. Les quantités viennent de la dernière photo Zerion ; les totaux
  Aave et les prix, de la dernière vérification.

Prix de liquidation : getUserAccountData donne garantie, dette et facteur de santé, d'où le
seuil de liquidation moyen LT = HF × dette / garantie. On le suppose constant quand un seul
actif bouge : exact si les garanties ont le même seuil, approché sinon.

Usage : .venv/bin/python -m ingestion.portfolio.risk
"""

import json
import logging
import re
import sqlite3
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

import requests
from tenacity import retry, stop_after_attempt, wait_exponential

from ingestion.aave import eur_short
from ingestion.portfolio.fetch_portfolio import fetch_health, insert_health

log = logging.getLogger(__name__)

ROOT = Path(__file__).parent.parent.parent
DB_PATH = ROOT / "data" / "crypto.db"
CACHE_PATH = ROOT / "data" / "market_cache.json"
BINANCE_TICKERS = "https://api.binance.com/api/v3/ticker/24hr"

# Actif → « moteur » de prix : ce qui fait bouger sa valeur en dollars
DRIVERS = {
    "BTC": {"BTC", "WBTC", "cbBTC", "tBTC"},
    "ETH": {"ETH", "WETH", "wstETH", "weETH", "rETH", "cbETH"},
    "EUR": {"EURe", "EURC", "agEUR", "EURA"},
}
DRIVER_TICKER = {"BTC": "BTCUSDT", "ETH": "ETHUSDT", "EUR": "EURUSDT"}
# Exclus de la variation 24 h : stables et dérivés de stables (variation = bruit)
STABLES = {"USDC", "USDT", "DAI", "XDAI", "WXDAI", "GHO", "USDC.e", "sDAI", "USDS", "sUSDS",
           "FDUSD", "TUSD", "PYUSD", "RTW-USD-01"}
PT_RE = re.compile(r"^PT-(?P<underlying>.+)-(?P<day>\d{1,2})(?P<mon>[A-Z]{3})(?P<year>\d{4})$")
MONTHS = {m: i for i, m in enumerate(
    ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"], 1)}


def driver_of(asset: str) -> str | None:
    return next((d for d, assets in DRIVERS.items() if asset in assets), None)


def ticker_of(asset: str) -> str | None:
    d = driver_of(asset)
    if d:
        return DRIVER_TICKER[d]
    if asset in STABLES or asset.startswith("PT-"):
        return None
    return f"{asset.upper()}USDT"


def pt_cost_basis(conn: sqlite3.Connection) -> dict[str, tuple[float, float]]:
    """PT → (quantité, coût en $) d'après les swaps, au prix payé le jour de chaque achat.

    Ce qu'on a donné est valorisé : stable = 1 $ ; PT échu à la date du swap = 1 $ (rachat au pair) ;
    PT pas encore échu (roll anticipé) = son propre coût moyen, faute d'historique de prix.
    Une vente ou un roll sort la quantité au coût moyen.
    """
    book: dict[str, list[float]] = {}  # PT → [quantité, coût $]
    for day, given, given_qty, got, got_qty in conn.execute(
        """SELECT substr(t.timestamp_utc, 1, 10), s.token_in_symbol, s.amount_in_decimal,
                  s.token_out_symbol, s.amount_out_decimal
           FROM swaps s JOIN transactions t ON t.id = s.tx_id
           WHERE s.token_in_symbol LIKE 'PT-%' OR s.token_out_symbol LIKE 'PT-%'
           ORDER BY t.timestamp_unix, s.id"""):
        if not given_qty or not got_qty:
            continue
        value = None
        if given in STABLES:
            value = given_qty
        elif given.startswith("PT-"):
            mat = pt_maturity(given)
            qty, cost = book.get(given, [0.0, 0.0])
            if mat and day >= mat[1].isoformat():
                value = given_qty
            elif qty > 0:
                value = given_qty * cost / qty
            if qty > 0:  # sortie au coût moyen
                out = min(given_qty, qty)
                book[given] = [qty - out, cost * (qty - out) / qty]
        if got.startswith("PT-"):
            qty, cost = book.get(got, [0.0, 0.0])
            # Valeur donnée inconnue (jeton volatil) : on suppose le pair, comme avant
            book[got] = [qty + got_qty, cost + (value if value is not None else got_qty)]
    return {k: (q, c) for k, (q, c) in book.items() if q > 0}


# ─── Vérification (bouton) ──────────────────────────────────────────────────

@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
def fetch_tickers(session: requests.Session) -> dict[str, dict[str, float]]:
    """Tous les tickers 24 h Binance en une requête, paires USDT seulement."""
    r = session.get(BINANCE_TICKERS, timeout=30)
    r.raise_for_status()
    return {t["symbol"]: {"open": float(t["openPrice"]), "last": float(t["lastPrice"])}
            for t in r.json() if t["symbol"].endswith("USDT") and float(t["openPrice"]) > 0}


def check(conn: sqlite3.Connection) -> None:
    now = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    addresses = [r[0] for r in conn.execute(
        "SELECT DISTINCT address FROM wallets WHERE active = 1 AND chain != 'bitcoin'")]
    health = [h for a in addresses for h in fetch_health(a)]
    n = insert_health(conn, now, health)
    conn.commit()
    tickers = fetch_tickers(requests.Session())
    CACHE_PATH.write_text(json.dumps({"fetched_at": now, "tickers": tickers}))
    eur_short.run(conn)
    log.info(f"[risk] {n} marchés de prêt, {len(tickers)} cours Binance")


def load_cache() -> dict[str, Any] | None:
    try:
        return json.loads(CACHE_PATH.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return None


# ─── Calcul ─────────────────────────────────────────────────────────────────

def liquidation_multiplier(lt: float, coll: dict[str | None, float], debt: dict[str | None, float],
                           moving: set[str]) -> float | None:
    """Facteur m appliqué au prix des moteurs `moving` (les autres fixes) qui amène HF à 1 :
    LT × (Cx·m + Co) = Dx·m + Do. None si aucun m > 0 ne liquide."""
    cx = sum(v for d, v in coll.items() if d in moving)
    dx = sum(v for d, v in debt.items() if d in moving)
    co = sum(coll.values()) - cx
    do = sum(debt.values()) - dx
    denom = lt * cx - dx
    if abs(denom) < 1e-9:
        return None
    m = (do - lt * co) / denom
    return m if m > 0 else None


def pt_maturity(asset: str) -> tuple[str, date] | None:
    m = PT_RE.match(asset)
    if not m or m["mon"] not in MONTHS:
        return None
    return m["underlying"], date(int(m["year"]), MONTHS[m["mon"]], int(m["day"]))


def summarize(conn: sqlite3.Connection) -> dict[str, Any] | None:
    snapshot_at = conn.execute("SELECT MAX(snapshot_at) FROM portfolio_positions").fetchone()[0]
    if not snapshot_at:
        return None
    rows = conn.execute(
        """SELECT wallet_address, chain, protocol, position_type, asset, quantity, price_usd, value_usd
           FROM portfolio_positions WHERE snapshot_at = ?""", (snapshot_at,)).fetchall()
    cache = load_cache() or {}
    tickers: dict[str, dict[str, float]] = cache.get("tickers", {})

    snap_price: dict[str, float] = {}
    for _, _, _, _, asset, _, px, _ in rows:
        d = driver_of(asset)
        if d and px and d not in snap_price:
            snap_price[d] = px
    prices = {d: tickers[t]["last"] if t in tickers else snap_price.get(d)
              for d, t in DRIVER_TICKER.items()}

    def trusted_ticker(asset: str, px: float | None) -> str | None:
        """Ticker Binance seulement si son prix est du même ordre que celui de Zerion :
        un jeton de spam qui reprend un symbole (« TAO » sur Polygon, 0 $) ne doit pas
        hériter du cours du vrai."""
        t = ticker_of(asset)
        if t not in tickers or not px or px <= 0:
            return None
        return t if 0.5 <= tickers[t]["last"] / px <= 2 else None

    def live_value(asset: str, qty: float, px: float | None, value: float | None) -> float:
        t = trusted_ticker(asset, px)
        return qty * tickers[t]["last"] if t else (value or 0.0)

    # ── Marchés de prêt
    health_at = conn.execute("SELECT MAX(snapshot_at) FROM lending_health").fetchone()[0]
    markets: list[dict[str, Any]] = []
    for wallet, protocol, chain, coll_usd, debt_usd, hf in conn.execute(
            """SELECT wallet_address, protocol, chain, collateral_usd, debt_usd, health_factor
               FROM lending_health WHERE snapshot_at = ? ORDER BY collateral_usd DESC""", (health_at,)):
        legs = [r for r in rows if r[0].lower() == wallet.lower() and r[1] == chain and r[2] == protocol
                and r[3] in ("deposit", "loan")]
        coll_mix: dict[str | None, float] = {}
        debt_mix: dict[str | None, float] = {}
        for _, _, _, kind, asset, qty, px, value in legs:
            mix = coll_mix if kind == "deposit" else debt_mix
            mix[driver_of(asset)] = mix.get(driver_of(asset), 0.0) + live_value(asset, qty, px, value)
        # Répartition Zerion (revalorisée), totaux on-chain : seuls les totaux comptent pour HF
        c_tot, d_tot = sum(coll_mix.values()), sum(debt_mix.values())
        coll = {d: coll_usd * v / c_tot for d, v in coll_mix.items()} if c_tot else {}
        debt = {d: debt_usd * v / d_tot for d, v in debt_mix.items()} if d_tot else {}
        lt = hf * debt_usd / coll_usd if hf and coll_usd else None
        liquidations = []
        if lt:
            scenarios = [(d, {d}) for d in DRIVER_TICKER if coll.get(d) or debt.get(d)]
            if coll.get("BTC") and coll.get("ETH"):
                scenarios.append(("BTC+ETH", {"BTC", "ETH"}))
            for name, moving in scenarios:
                m = liquidation_multiplier(lt, coll, debt, moving)
                ref = name.split("+")[0]
                liquidations.append({
                    "driver": name, "multiplier": m,
                    "price_now": prices.get(ref),
                    "price_liq": prices[ref] * m if m and prices.get(ref) else None,
                })
        markets.append({
            "protocol": protocol, "chain": chain, "wallet": f"{wallet[:6]}…{wallet[-4:]}",
            "collateral_usd": coll_usd, "debt_usd": debt_usd, "health_factor": hf, "lt": lt,
            "collateral": {str(k): v for k, v in coll.items()}, "debt": {str(k): v for k, v in debt.items()},
            "assets": [{"kind": r[3], "asset": r[4], "quantity": r[5]} for r in legs],
            "liquidations": liquidations,
        })

    # ── Variation 24 h : positions nettes (dettes en négatif), regroupées par actif
    by_asset: dict[str, float] = {}
    for _, _, _, kind, asset, qty, px, _ in rows:
        if trusted_ticker(asset, px):
            by_asset[asset] = by_asset.get(asset, 0.0) + (-qty if kind == "loan" else qty)
    day_rows = []
    for asset, qty in by_asset.items():
        t = tickers[ticker_of(asset)]
        day_rows.append({"asset": asset, "quantity": qty, "open": t["open"], "last": t["last"],
                         "pct": t["last"] / t["open"] - 1, "change_usd": qty * (t["last"] - t["open"])})
    day_rows.sort(key=lambda x: -abs(x["change_usd"]))
    eurusd = tickers.get("EURUSDT", {}).get("last")
    total_usd = sum(r["change_usd"] for r in day_rows)

    # ── Échéances PT (Pendle)
    today = datetime.now(timezone.utc).date()
    basis = pt_cost_basis(conn)
    pts = []
    for _, chain, protocol, _, asset, qty, px, value in rows:
        mat = pt_maturity(asset)
        if not mat or not qty:
            continue
        underlying, maturity = mat
        days = (maturity - today).days
        usd_pt = "USD" in underlying.upper()
        b_qty, b_cost = basis.get(asset, (0.0, 0.0))
        cost_price = b_cost / b_qty if b_qty else None
        cost = qty * cost_price if cost_price else None
        at_maturity = qty if usd_pt else None
        pts.append({
            "asset": asset, "underlying": underlying, "chain": chain, "protocol": protocol,
            "maturity": maturity.isoformat(), "days_left": days, "quantity": qty,
            "price": px, "value_usd": value,
            # Hypothèse affichée : 1 PT = 1 $ à l'échéance (sous-jacent dollar)
            "value_at_maturity": at_maturity,
            "implied_apy": (1 / px) ** (365 / days) - 1 if px and days > 0 and usd_pt else None,
            # Gains mesurés depuis le prix payé, pas depuis le cours du jour
            "cost_price": cost_price,
            "cost_usd": cost,
            "gain_at_maturity": at_maturity - cost if at_maturity is not None and cost is not None else None,
            "gain_now": value - cost if value is not None and cost is not None else None,
        })
    pts.sort(key=lambda x: x["maturity"])

    return {
        "snapshot_at": snapshot_at,
        "health_at": health_at,
        "market_at": cache.get("fetched_at"),
        "prices": prices,
        "markets": markets,
        "day_change": {"rows": day_rows, "total_usd": total_usd,
                       "total_eur": total_usd / eurusd if eurusd else None, "eur_usd": eurusd},
        "pt": pts,
    }


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
    with sqlite3.connect(DB_PATH) as conn:
        check(conn)
