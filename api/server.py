"""
api/server.py

Backend FastAPI minimal — sert les transactions depuis SQLite au frontend React.
Lance avec : uvicorn api.server:app --reload --port 8000

Endpoints :
  GET /transactions       → liste paginée avec filtres
  GET /transactions/{id}  → détail + swap si dispo
  GET /stats              → agrégats rapides
  GET /contracts          → référentiel contracts
  GET /portfolio          → dernière photo du patrimoine (net, par chaîne, par protocole)
  GET /portfolio/history  → valeur nette par poche à chaque photo (+ taux €)
  PATCH /portfolio/hidden → masquer / réafficher une poche
  GET /stats/eur-short    → short EUR sur Aave Gnosis : point mort, P&L, rendement
  POST /stats/eur-short/refresh → nouvelle photo (Zerion, Mempool) + cours, puis recalcul
  GET /stats/eur-short/history → P&L du short EUR depuis le début (indices on-chain)
  GET /stats/risk         → prix de liquidation, variation 24 h, échéances PT
  POST /stats/risk/check  → vérification sans Zerion (on-chain + Binance), puis recalcul
"""

import os
import sqlite3
import json
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from dotenv import load_dotenv

from ingestion.aave import eur_short
from ingestion.portfolio import fetch_portfolio, invested, risk

load_dotenv()

DB_PATH = Path(os.getenv("CRYPTO_DB_PATH", "./data/crypto.db"))
# Versements hors base à côté de la base servie : data/ en vrai, demo/ pour la démo
MANUAL_DEPOSITS = DB_PATH.parent / "manual_deposits.json"

app = FastAPI(title="crypto-tracker API", version="1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Restreindre en prod
    allow_methods=["GET", "PATCH", "POST"],
    allow_headers=["*"],
)


class NotePayload(BaseModel):
    note: str


def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def row_to_dict(row: sqlite3.Row) -> dict:
    d = dict(row)
    if "raw_data" in d:
        del d["raw_data"]  # pas au frontend
    return d


# ─── ENDPOINTS ─────────────────────────────────────────────────────────────

@app.get("/transactions/unknown")
def list_unknown(
    limit: int = Query(500, le=2000),
    offset: int = 0,
    annotated: Optional[bool] = None,  # None=toutes, True=annotées seulement, False=sans note
):
    base_excl = """t.id NOT IN (SELECT tx_out_id FROM cross_chain_pairs)
                 AND t.id NOT IN (SELECT tx_in_id  FROM cross_chain_pairs)
                 AND t.id NOT IN (SELECT tx_id FROM binance_trades)"""

    # Pour "À annoter" : filtre strict sur les tx ambiguës sans note
    # Pour "Annotées" : toutes les tx qui ont une note (swaps inclus)
    # Pour "Toutes" : union des deux périmètres
    if annotated is False:
        # Tx ambiguës sans note : même périmètre qu'avant (unclear txs)
        where = f"""{base_excl}
                 AND t.note IS NULL
                 AND (
                   (t.value_decimal = 0 OR t.value_decimal IS NULL)
                   OR t.tx_type = 'contract_interaction'
                   OR (t.tx_type = 'transfer' AND s.token_in_symbol IS NOT NULL AND s.router_label IS NULL)
                 )"""
    elif annotated is True:
        # Toutes les tx annotées (swaps, transfers, tout) hors bridge/binance
        where = f"{base_excl} AND t.note IS NOT NULL"
    else:
        # Toutes : union périmètre unclear + annotées
        where = f"""{base_excl}
                 AND (
                   t.note IS NOT NULL
                   OR (t.value_decimal = 0 OR t.value_decimal IS NULL)
                   OR t.tx_type = 'contract_interaction'
                   OR (t.tx_type = 'transfer' AND s.token_in_symbol IS NOT NULL AND s.router_label IS NULL)
                 )"""

    with get_db() as conn:
        rows = conn.execute(
            f"""SELECT t.id, t.chain, t.source, t.timestamp_utc, t.tx_type,
                      t.direction, t.asset, t.value_decimal, t.from_address,
                      t.to_address, t.tx_hash, t.note,
                      s.token_in_symbol, s.token_out_symbol, s.router_label
               FROM transactions t
               LEFT JOIN swaps s ON s.tx_id = t.id
               WHERE {where}
               GROUP BY t.id
               ORDER BY t.timestamp_unix DESC
               LIMIT ? OFFSET ?""",
            (limit, offset),
        ).fetchall()
    return [row_to_dict(r) for r in rows]


def _build_tx_where(
    source: Optional[str],
    tx_type: Optional[str],
    direction: Optional[str],
    chain: Optional[str],
    wallet_address: Optional[str],
    search: Optional[str],
) -> tuple[list[str], list]:
    where = ["1=1"]
    params: list = []
    if source:
        where.append("t.source = ?"); params.append(source)
    if tx_type:
        where.append("t.tx_type = ?"); params.append(tx_type)
    if direction:
        where.append("t.direction = ?"); params.append(direction)
    if chain:
        where.append("t.chain = ?"); params.append(chain)
    if wallet_address:
        where.append("t.wallet_address = ?"); params.append(wallet_address)
    if search:
        where.append("(t.tx_hash LIKE ? OR t.asset LIKE ?)")
        params += [f"%{search}%", f"%{search}%"]
    return where, params


@app.get("/transactions/count")
def count_transactions(
    source: Optional[str] = None,
    tx_type: Optional[str] = None,
    direction: Optional[str] = None,
    chain: Optional[str] = None,
    wallet_address: Optional[str] = None,
    search: Optional[str] = None,
):
    where, params = _build_tx_where(source, tx_type, direction, chain, wallet_address, search)
    with get_db() as conn:
        total = conn.execute(
            f"SELECT COUNT(*) FROM transactions t WHERE {' AND '.join(where)}", params
        ).fetchone()[0]
    return {"total": total}


@app.get("/transactions")
def list_transactions(
    limit: int = Query(50, le=500),
    offset: int = 0,
    source: Optional[str] = None,
    tx_type: Optional[str] = None,
    direction: Optional[str] = None,
    chain: Optional[str] = None,
    wallet_address: Optional[str] = None,
    search: Optional[str] = None,
):
    where, params = _build_tx_where(source, tx_type, direction, chain, wallet_address, search)
    params += [limit, offset]

    with get_db() as conn:
        rows = conn.execute(
            f"""SELECT t.*,
                       s.token_in_symbol, s.amount_in_decimal,
                       s.token_out_symbol, s.amount_out_decimal, s.rate, s.router_label,
                       b.pair, b.side, b.qty as trade_qty, b.quote_qty, b.quote_asset,
                       b.price as trade_price,
                       CASE
                         WHEN b.quote_asset = 'EUR' THEN b.quote_qty
                         ELSE b.quote_qty * fx.rate
                       END as trade_eur,
                       CASE
                         WHEN b.quote_asset IN ('USDT','USDC','BUSD') THEN b.quote_qty
                         ELSE b.quote_qty / NULLIF(fx.rate, 0)
                       END as trade_usd
                FROM transactions t
                LEFT JOIN swaps s ON s.tx_id = t.id
                LEFT JOIN binance_trades b ON b.tx_id = t.id
                LEFT JOIN fx_rates fx ON
                  fx.date = DATE(datetime(t.timestamp_unix, 'unixepoch'))
                  AND fx.from_asset = CASE
                    WHEN b.quote_asset IN ('USDT','BUSD') THEN 'USDT'
                    WHEN b.quote_asset = 'USDC' THEN 'USDC'
                    ELSE b.quote_asset
                  END
                  AND fx.to_asset = 'EUR'
                WHERE {' AND '.join(where)}
                ORDER BY t.timestamp_unix DESC
                LIMIT ? OFFSET ?""",
            params,
        ).fetchall()

    result = []
    for row in rows:
        d = row_to_dict(row)
        if d.get("token_in_symbol"):
            d["swap"] = {
                "token_in_symbol":   d.pop("token_in_symbol"),
                "amount_in_decimal": d.pop("amount_in_decimal"),
                "token_out_symbol":  d.pop("token_out_symbol"),
                "amount_out_decimal":d.pop("amount_out_decimal"),
                "rate":              d.pop("rate"),
                "router_label":      d.pop("router_label"),
            }
        else:
            for k in ("token_in_symbol","amount_in_decimal","token_out_symbol","amount_out_decimal","rate","router_label"):
                d.pop(k, None)
        if d.get("pair"):
            d["trade"] = {
                "pair":       d.pop("pair"),
                "side":       d.pop("side"),
                "qty":        d.pop("trade_qty"),
                "quote_qty":  d.pop("quote_qty"),
                "quote_asset":d.pop("quote_asset"),
                "price":      d.pop("trade_price"),
                "eur":        d.pop("trade_eur"),
                "usd":        d.pop("trade_usd"),
            }
        else:
            for k in ("pair","side","trade_qty","quote_qty","quote_asset","trade_price","trade_eur","trade_usd"):
                d.pop(k, None)
        result.append(d)

    return result


@app.get("/transactions/{tx_id}")
def get_transaction(tx_id: int):
    with get_db() as conn:
        row = conn.execute("SELECT * FROM transactions WHERE id = ?", (tx_id,)).fetchone()
        if not row:
            return {"error": "not found"}
        d = row_to_dict(row)

        swap = conn.execute("SELECT * FROM swaps WHERE tx_id = ?", (tx_id,)).fetchone()
        if swap:
            d["swap"] = row_to_dict(swap)

        contracts = conn.execute(
            """SELECT c.address, c.label, c.contract_type, tc.role
               FROM tx_contracts tc JOIN contracts c ON c.id = tc.contract_id
               WHERE tc.tx_id = ?""",
            (tx_id,),
        ).fetchall()
        d["contracts"] = [dict(c) for c in contracts]

    return d


@app.get("/stats")
def get_stats():
    with get_db() as conn:
        total = conn.execute("SELECT COUNT(*) FROM transactions").fetchone()[0]
        by_source = dict(conn.execute(
            "SELECT source, COUNT(*) FROM transactions GROUP BY source"
        ).fetchall())
        by_type = dict(conn.execute(
            "SELECT tx_type, COUNT(*) FROM transactions GROUP BY tx_type"
        ).fetchall())
        swaps_count = conn.execute("SELECT COUNT(*) FROM swaps").fetchone()[0]
        contracts_count = conn.execute("SELECT COUNT(*) FROM contracts").fetchone()[0]

    return {
        "total_transactions": total,
        "by_source": by_source,
        "by_type": by_type,
        "swaps": swaps_count,
        "contracts": contracts_count,
    }


@app.get("/stats/btc-cost-basis")
def get_btc_cost_basis():
    with get_db() as conn:
        binance_rows = conn.execute(
            """SELECT
                 t.timestamp_utc,
                 b.pair,
                 b.qty,
                 b.price,
                 b.quote_qty,
                 b.quote_asset,
                 CASE
                   WHEN b.quote_asset = 'EUR' THEN b.quote_qty
                   ELSE b.quote_qty * fx.rate
                 END as eur_value,
                 fx.rate as fx_rate
               FROM transactions t
               JOIN binance_trades b ON b.tx_id = t.id
               LEFT JOIN fx_rates fx ON
                 fx.date = DATE(datetime(t.timestamp_unix, 'unixepoch'))
                 -- BUSD n'a pas de taux propre : stablecoin dollar, on prend USD
                 AND fx.from_asset = CASE WHEN b.quote_asset = 'BUSD' THEN 'USD' ELSE b.quote_asset END
                 AND fx.to_asset = 'EUR'
               WHERE b.pair LIKE '%BTC%' AND b.side = 'BUY'
               ORDER BY t.timestamp_unix""",
        ).fetchall()

        bridge_rows = conn.execute(
            """SELECT
                 tout.timestamp_utc,
                 p.bridge,
                 p.confidence,
                 tin.value_decimal as qty,
                 tout.value_decimal as cost_native,
                 tout.asset as cost_asset,
                 -- Blockscout renvoie parfois EURE en majuscules
                 CASE
                   WHEN UPPER(tout.asset) IN ('EURE', 'EUR', 'XDAI') THEN tout.value_decimal
                   ELSE tout.value_decimal * fx.rate
                 END as eur_value,
                 fx.rate as fx_rate
               FROM cross_chain_pairs p
               JOIN transactions tout ON tout.id = p.tx_out_id
               JOIN transactions tin  ON tin.id  = p.tx_in_id
                 -- BTC natif, ou WBTC sur Ethereum quand le bridge vers Bitcoin coûte trop cher
                 AND tin.asset IN ('BTC', 'WBTC')
               LEFT JOIN fx_rates fx ON
                 fx.date = DATE(datetime(tout.timestamp_unix, 'unixepoch'))
                 AND fx.from_asset = CASE
                   WHEN tout.asset LIKE 'USDC%' THEN 'USDC'
                   WHEN tout.asset LIKE 'USDT%' THEN 'USDT'
                   -- BNB : taux BNB→EUR saisi dans fx_rates le jour du swap (achat BSC saisi à la main)
                   WHEN tout.asset = 'BNB' THEN 'BNB'
                   ELSE 'USD'
                 END
                 AND fx.to_asset = 'EUR'
               WHERE tin.direction = 'in'
               ORDER BY tout.timestamp_unix""",
        ).fetchall()

        # Swaps on-chain où on achète du WBTC/aWBTC contre un stablecoin
        # Exclut les dépôts Aave (token_in déjà WBTC)
        onchain_rows = conn.execute(
            """SELECT
                 t.id,
                 t.timestamp_utc,
                 t.chain,
                 s.token_in_symbol as cost_asset,
                 s.amount_in_decimal as cost_native,
                 s.token_out_symbol,
                 s.amount_out_decimal as qty,
                 s.router_label,
                 t.note,
                 CASE
                   WHEN s.token_in_symbol IN ('EUR', 'EURe', 'xDAI') THEN s.amount_in_decimal
                   ELSE s.amount_in_decimal * fx.rate
                 END as eur_value,
                 CASE
                   WHEN s.token_in_symbol IN ('EUR', 'EURe', 'xDAI') THEN 1.0
                   ELSE fx.rate
                 END as fx_rate
               FROM swaps s
               JOIN transactions t ON t.id = s.tx_id
               LEFT JOIN fx_rates fx ON
                 fx.date = DATE(datetime(t.timestamp_unix, 'unixepoch'))
                 AND fx.from_asset = CASE
                   WHEN s.token_in_symbol LIKE 'USDC%' THEN 'USDC'
                   WHEN s.token_in_symbol LIKE 'USDT%' THEN 'USDT'
                   WHEN s.token_in_symbol IN ('AID', 'DAI', 'FRAX') THEN 'USD'
                   ELSE s.token_in_symbol
                 END
                 AND fx.to_asset = 'EUR'
               WHERE (s.token_out_symbol LIKE '%WBTC%' OR s.token_out_symbol LIKE '%wBTC%')
                 AND s.token_in_symbol NOT LIKE '%WBTC%'
                 AND s.token_in_symbol NOT LIKE '%wBTC%'
               ORDER BY t.timestamp_unix""",
        ).fetchall()

    binance = [dict(r) for r in binance_rows]
    bridge = [dict(r) for r in bridge_rows]
    onchain = [dict(r) for r in onchain_rows]

    total_btc = (
        sum(t["qty"] for t in binance)
        + sum(t["qty"] for t in bridge)
        + sum(t["qty"] for t in onchain)
    )
    total_eur = (
        sum(t["eur_value"] or 0 for t in binance)
        + sum(t["eur_value"] or 0 for t in bridge)
        + sum(t["eur_value"] or 0 for t in onchain)
    )

    return {
        "binance": binance,
        "bridge": bridge,
        "onchain": onchain,
        "total_btc": total_btc,
        "total_eur": total_eur,
        "avg_price_eur": total_eur / total_btc if total_btc else 0,
    }


@app.get("/stats/btc-price-history")
def get_btc_price_history():
    # Bougie journalière en € (UTC), remplie par ingestion/fx/fetch_btc_prices.py
    with get_db() as conn:
        rows = conn.execute(
            "SELECT date, open, high, low, close, source FROM btc_prices ORDER BY date"
        ).fetchall()
    return [dict(r) for r in rows]


@app.get("/cross-chain-pairs")
def list_cross_chain_pairs():
    with get_db() as conn:
        rows = conn.execute(
            """SELECT
                 p.id, p.bridge, p.confidence, p.time_delta_s,
                 tout.id as out_id, tout.source as out_source, tout.chain as out_chain,
                 tout.timestamp_utc as out_ts, tout.tx_hash as out_hash,
                 tout.value_decimal as out_value, tout.asset as out_asset,
                 tin.id as in_id, tin.source as in_source,
                 tin.timestamp_utc as in_ts, tin.tx_hash as in_hash,
                 tin.value_decimal as in_value, tin.asset as in_asset
               FROM cross_chain_pairs p
               JOIN transactions tout ON tout.id = p.tx_out_id
               JOIN transactions tin  ON tin.id  = p.tx_in_id
               ORDER BY tout.timestamp_unix DESC"""
        ).fetchall()
    return [dict(r) for r in rows]


@app.get("/transactions/{tx_id}/cross-chain")
def get_cross_chain_for_tx(tx_id: int):
    """Retourne la tx liée cross-chain si elle existe."""
    with get_db() as conn:
        row = conn.execute(
            """SELECT p.bridge, p.confidence, p.time_delta_s,
                      t.id, t.source, t.chain, t.timestamp_utc,
                      t.tx_hash, t.value_decimal, t.asset, t.direction
               FROM cross_chain_pairs p
               JOIN transactions t ON (
                   CASE WHEN p.tx_out_id = ? THEN t.id = p.tx_in_id
                        ELSE t.id = p.tx_out_id END
               )
               WHERE p.tx_out_id = ? OR p.tx_in_id = ?""",
            (tx_id, tx_id, tx_id),
        ).fetchone()
    if not row:
        return None
    return dict(row)


@app.get("/stats/btc-holdings")
def get_btc_holdings():
    with get_db() as conn:
        # aEthWBTC sur Aave :
        #   1. Swaps dont le token sorti est aEthWBTC (dépôts Aave + swaps directs)
        #      → dédupliqués par (tx_id, token_out_address, amount_out)
        awbtc_from_swaps = conn.execute(
            """SELECT COALESCE(SUM(amount_out_decimal), 0)
               FROM (SELECT MIN(id) as id, tx_id, amount_out_decimal
                     FROM swaps
                     WHERE token_out_symbol = 'aEthWBTC'
                     GROUP BY tx_id, token_out_address, amount_out)"""
        ).fetchone()[0]

        #   2. Transfers ERC-20 directs non couverts par les swaps (ex: retour prêt)
        swap_tx_ids_rows = conn.execute(
            "SELECT DISTINCT tx_id FROM swaps WHERE token_out_symbol = 'aEthWBTC'"
        ).fetchall()
        swap_tx_ids = tuple(r[0] for r in swap_tx_ids_rows) or (0,)
        awbtc_transfer_in = conn.execute(
            f"SELECT COALESCE(SUM(value_decimal),0) FROM transactions "
            f"WHERE asset='aEthWBTC' AND direction='in' AND id NOT IN ({','.join('?'*len(swap_tx_ids))})",
            swap_tx_ids,
        ).fetchone()[0]
        awbtc_transfer_out = conn.execute(
            "SELECT COALESCE(SUM(value_decimal),0) FROM transactions "
            "WHERE asset='aEthWBTC' AND direction='out'"
        ).fetchone()[0]

        # Bitcoin on-chain
        btc_in = conn.execute(
            "SELECT COALESCE(SUM(value_decimal),0) FROM transactions "
            "WHERE source='bitcoin' AND direction='in'"
        ).fetchone()[0]
        btc_out = conn.execute(
            "SELECT COALESCE(SUM(value_decimal),0) FROM transactions "
            "WHERE source='bitcoin' AND direction='out'"
        ).fetchone()[0]

        # WBTC posé dans le wallet Ethereum (pas encore sur Aave) : solde net des transferts.
        # Un dépôt Aave sort le WBTC ici et le fait entrer en aEthWBTC : pas de double compte.
        wbtc_wallet = conn.execute(
            "SELECT COALESCE(SUM(CASE direction WHEN 'in' THEN value_decimal "
            "WHEN 'out' THEN -value_decimal ELSE 0 END), 0) "
            "FROM transactions WHERE asset='WBTC' AND source='ethereum'"
        ).fetchone()[0]

    awbtc = awbtc_from_swaps + awbtc_transfer_in - awbtc_transfer_out
    btc   = btc_in - btc_out
    return {
        "awbtc_aave":  round(awbtc, 8),
        "wbtc_wallet": round(wbtc_wallet, 8),
        "btc_onchain": round(btc, 8),
        "total":       round(awbtc + wbtc_wallet + btc, 8),
        "detail": {
            "awbtc_swaps":        round(awbtc_from_swaps, 8),
            "awbtc_transfer_in":  round(awbtc_transfer_in, 8),
            "awbtc_transfer_out": round(awbtc_transfer_out, 8),
            "btc_in":  round(btc_in, 8),
            "btc_out": round(btc_out, 8),
        },
    }


@app.patch("/transactions/{tx_id}/note")
def set_note(tx_id: int, payload: NotePayload):
    with get_db() as conn:
        conn.execute(
            "UPDATE transactions SET note = ? WHERE id = ?",
            (payload.note.strip() or None, tx_id),
        )
        conn.commit()
    return {"ok": True}


@app.get("/stats/eur-short")
def get_eur_short():
    with get_db() as conn:
        return eur_short.summarize(conn)


@app.post("/stats/eur-short/refresh")
def refresh_eur_short():
    """Bouton « Rafraîchir » de la page : appelle Zerion, Mempool, Frankfurter et le RPC Gnosis."""
    with get_db() as conn:
        try:
            fetch_portfolio.run(conn)
            eur_short.run(conn)
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"rafraîchissement en échec : {e}")
        return eur_short.summarize(conn)


@app.get("/stats/eur-short/history")
def get_eur_short_history():
    with get_db() as conn:
        return eur_short.history(conn)


@app.get("/stats/invested")
def get_invested():
    """Total versé (Monerium, Binance, hors base) face à la valeur de la dernière photo."""
    with get_db() as conn:
        return invested.summarize(conn, MANUAL_DEPOSITS)


@app.get("/stats/invested/history")
def get_invested_history():
    """Versé cumulé, « tout en BTC », « tout en ETF » jour par jour, et valeur réelle par photo."""
    with get_db() as conn:
        return invested.history(conn, MANUAL_DEPOSITS)


@app.get("/stats/risk")
def get_risk():
    with get_db() as conn:
        return risk.summarize(conn)


@app.post("/stats/risk/check")
def check_risk():
    """Bouton « Vérifier » : RPC Ethereum/Gnosis, Binance (public), Frankfurter. Pas de Zerion."""
    with get_db() as conn:
        try:
            risk.check(conn)
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"vérification en échec : {e}")
        return risk.summarize(conn)


@app.get("/contracts")
def list_contracts(chain: Optional[str] = None):
    where = "1=1"
    params = []
    if chain:
        where = "chain = ?"; params.append(chain)
    with get_db() as conn:
        rows = conn.execute(
            f"SELECT id, address, chain, label, contract_type, first_seen_at FROM contracts WHERE {where} ORDER BY first_seen_at DESC",
            params,
        ).fetchall()
    return [dict(r) for r in rows]


# ─── PATRIMOINE ────────────────────────────────────────────────────────────
# Une « poche » = (protocole, chaîne) ; 'Wallet' pour les tokens hors protocole.
# Les totaux sont renvoyés pour toutes les poches : le frontend retire les
# poches masquées (liste "hidden") pour comparer les variations à périmètre égal.

class PocketPayload(BaseModel):
    protocol: str
    chain: str
    hidden: bool


def _signed(row: dict) -> float:
    # value_usd est toujours positif : une dette se soustrait
    return -row["value_usd"] if row["position_type"] == "loan" else row["value_usd"]


def _usd_to_eur(conn: sqlite3.Connection, snapshot_at: str) -> tuple[Optional[float], Optional[str]]:
    """Taux BCE du jour de la photo, ou le dernier publié avant (week-end)."""
    row = conn.execute(
        """SELECT rate, date FROM fx_rates
           WHERE from_asset = 'USD' AND to_asset = 'EUR' AND date <= ?
           ORDER BY date DESC LIMIT 1""",
        (snapshot_at[:10],),
    ).fetchone()
    return (row[0], row[1]) if row else (None, None)


def _hidden(conn: sqlite3.Connection) -> list[dict]:
    return [dict(r) for r in conn.execute(
        "SELECT protocol, chain FROM portfolio_hidden_pockets ORDER BY protocol, chain"
    )]


@app.get("/portfolio")
def get_portfolio():
    with get_db() as conn:
        snapshot_at = conn.execute("SELECT MAX(snapshot_at) FROM portfolio_positions").fetchone()[0]
        hidden = _hidden(conn)
        if not snapshot_at:
            return {"snapshot_at": None, "net": 0, "assets": 0, "debts": 0, "usd_to_eur": None,
                    "fx_date": None, "by_chain": [], "by_protocol": [], "positions": [],
                    "unpriced": 0, "hidden": hidden}
        rows = [dict(r) for r in conn.execute(
            """SELECT wallet_address, chain, protocol, pool, position_type, asset,
                      quantity, price_usd, value_usd, price_source
               FROM portfolio_positions WHERE snapshot_at = ? AND value_usd IS NOT NULL
               ORDER BY value_usd DESC""",
            (snapshot_at,),
        )]
        unpriced = conn.execute(
            "SELECT COUNT(*) FROM portfolio_positions WHERE snapshot_at = ? AND value_usd IS NULL",
            (snapshot_at,),
        ).fetchone()[0]
        health = [dict(r) for r in conn.execute(
            "SELECT protocol, chain, health_factor FROM lending_health WHERE snapshot_at = ?",
            (snapshot_at,),
        )]
        usd_to_eur, fx_date = _usd_to_eur(conn, snapshot_at)

    hidden_keys = {(h["protocol"], h["chain"]) for h in hidden}
    by_chain: dict[str, float] = {}
    by_protocol: dict[tuple[str, str], dict] = {}
    for r in rows:
        by_chain[r["chain"]] = by_chain.get(r["chain"], 0) + _signed(r)
        key = (r["protocol"] or "Wallet", r["chain"])
        p = by_protocol.setdefault(key, {"protocol": key[0], "chain": key[1], "assets": 0, "debts": 0,
                                         "hidden": key in hidden_keys})
        p["debts" if r["position_type"] == "loan" else "assets"] += r["value_usd"]
    for p in by_protocol.values():
        p["net"] = p["assets"] - p["debts"]
        # Plusieurs wallets sur un même marché : on garde le plus risqué
        hfs = [h["health_factor"] for h in health
               if h["protocol"] == p["protocol"] and h["chain"] == p["chain"] and h["health_factor"]]
        p["health_factor"] = min(hfs) if hfs else None

    assets = sum(r["value_usd"] for r in rows if r["position_type"] != "loan")
    debts = sum(r["value_usd"] for r in rows if r["position_type"] == "loan")
    return {
        "snapshot_at": snapshot_at,
        "net": assets - debts,
        "assets": assets,
        "debts": debts,
        "usd_to_eur": usd_to_eur,
        "fx_date": fx_date,
        "by_chain": sorted(({"chain": c, "net": v} for c, v in by_chain.items()), key=lambda x: -x["net"]),
        "by_protocol": sorted(by_protocol.values(), key=lambda x: -x["net"]),
        "positions": rows,
        "unpriced": unpriced,
        "hidden": hidden,
    }


@app.get("/portfolio/history")
def get_portfolio_history():
    """Valeur nette de chaque poche à chaque photo, avec le taux € du jour."""
    with get_db() as conn:
        rows = conn.execute(
            """SELECT snapshot_at, COALESCE(protocol, 'Wallet') AS protocol, chain,
                      SUM(CASE WHEN position_type = 'loan' THEN -value_usd ELSE value_usd END) AS net
               FROM portfolio_positions WHERE value_usd IS NOT NULL
               GROUP BY snapshot_at, COALESCE(protocol, 'Wallet'), chain
               ORDER BY snapshot_at"""
        ).fetchall()
        history: dict[str, dict] = {}
        for r in rows:
            snap = history.get(r["snapshot_at"])
            if snap is None:
                rate, _ = _usd_to_eur(conn, r["snapshot_at"])
                snap = history[r["snapshot_at"]] = {"snapshot_at": r["snapshot_at"], "usd_to_eur": rate, "pockets": []}
            snap["pockets"].append({"protocol": r["protocol"], "chain": r["chain"], "net": r["net"]})
    return list(history.values())


@app.patch("/portfolio/hidden")
def set_pocket_hidden(payload: PocketPayload):
    with get_db() as conn:
        if payload.hidden:
            conn.execute(
                "INSERT OR IGNORE INTO portfolio_hidden_pockets(protocol, chain) VALUES (?, ?)",
                (payload.protocol, payload.chain),
            )
        else:
            conn.execute(
                "DELETE FROM portfolio_hidden_pockets WHERE protocol = ? AND chain = ?",
                (payload.protocol, payload.chain),
            )
        conn.commit()
        return _hidden(conn)
