"""
ingestion/bitcoin/fetch_transactions.py

Récupère les transactions Bitcoin d'une adresse via Mempool.space API.
Pas de clé API requise.
"""

import json
import logging
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import requests
from dotenv import load_dotenv
from tenacity import retry, stop_after_attempt, wait_exponential

load_dotenv()
log = logging.getLogger(__name__)

DB_PATH = Path(__file__).parent.parent.parent / "data" / "crypto.db"
MEMPOOL_API = "https://mempool.space/api"
SATS_PER_BTC = 100_000_000


@dataclass
class RawBtcTx:
    tx_hash: str
    timestamp_unix: int
    timestamp_utc: str
    from_address: Optional[str]
    to_address: Optional[str]
    wallet_address: str
    value: str        # satoshis en TEXT (précision entière)
    value_decimal: float  # BTC
    direction: str    # 'in' | 'out' | 'self'
    fee: float        # BTC
    status: str       # 'success' | 'pending'
    raw_data: str     # JSON brut pour audit


# ─── API ─────────────────────────────────────────────────────────────────────

class MempoolAPI:
    def __init__(self):
        self.session = requests.Session()
        self.session.headers["User-Agent"] = "crypto-tracker/1.0"

    @retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
    def get_address_txs(self, address: str, after_txid: Optional[str] = None) -> list[dict]:
        url = f"{MEMPOOL_API}/address/{address}/txs"
        params = {"after_txid": after_txid} if after_txid else {}
        r = self.session.get(url, params=params, timeout=15)
        r.raise_for_status()
        return r.json()


# ─── NORMALIZE ───────────────────────────────────────────────────────────────

def normalize(tx: dict, wallet: str) -> RawBtcTx:
    wallet_lower = wallet.lower()
    txid = tx["txid"]
    status_data = tx.get("status", {})
    confirmed = status_data.get("confirmed", False)
    ts = status_data.get("block_time") or 0

    inputs_from_wallet = [
        v for v in tx.get("vin", [])
        if (v.get("prevout") or {}).get("scriptpubkey_address", "").lower() == wallet_lower
    ]
    outputs_to_wallet = [
        v for v in tx.get("vout", [])
        if v.get("scriptpubkey_address", "").lower() == wallet_lower
    ]

    sent_sats     = sum(v["prevout"]["value"] for v in inputs_from_wallet)
    received_sats = sum(v["value"] for v in outputs_to_wallet)

    if sent_sats > 0 and received_sats > 0:
        net_sats  = sent_sats - received_sats
        direction = "self" if net_sats == 0 else "out"
        value_sats = abs(net_sats)
    elif sent_sats > 0:
        direction  = "out"
        value_sats = sent_sats
    else:
        direction  = "in"
        value_sats = received_sats

    # Adresse principale de l'input (premier vin avec prevout)
    from_addr = next(
        (v["prevout"]["scriptpubkey_address"] for v in tx.get("vin", []) if v.get("prevout")),
        None,
    )
    # Destinataire : pour in = wallet, pour out = premier vout non-wallet
    if direction == "in":
        to_addr = wallet_lower
    else:
        to_addr = next(
            (v["scriptpubkey_address"] for v in tx.get("vout", [])
             if v.get("scriptpubkey_address", "").lower() != wallet_lower),
            None,
        )

    return RawBtcTx(
        tx_hash=txid,
        timestamp_unix=ts,
        timestamp_utc=datetime.fromtimestamp(ts, tz=timezone.utc).isoformat() if ts else "",
        from_address=from_addr,
        to_address=to_addr,
        wallet_address=wallet_lower,
        value=str(value_sats),
        value_decimal=value_sats / SATS_PER_BTC,
        direction=direction,
        fee=tx.get("fee", 0) / SATS_PER_BTC,
        status="success" if confirmed else "pending",
        raw_data=json.dumps(tx),
    )


# ─── INSERT ──────────────────────────────────────────────────────────────────

def insert_batch(conn: sqlite3.Connection, txs: list[RawBtcTx]) -> int:
    inserted = 0
    for tx in txs:
        cur = conn.execute(
            """INSERT OR IGNORE INTO transactions
               (tx_hash, source, chain, timestamp_unix, timestamp_utc,
                from_address, to_address, wallet_address,
                value, value_decimal, asset,
                tx_type, direction, status,
                fee, fee_asset, raw_data)
               VALUES (?, 'bitcoin', 'bitcoin', ?, ?, ?, ?, ?,
                       ?, ?, 'BTC', 'transfer', ?, ?, ?, 'BTC', ?)""",
            (
                tx.tx_hash, tx.timestamp_unix, tx.timestamp_utc,
                tx.from_address, tx.to_address, tx.wallet_address,
                tx.value, tx.value_decimal,
                tx.direction, tx.status,
                tx.fee, tx.raw_data,
            ),
        )
        inserted += cur.rowcount
    return inserted


# ─── SYNC STATE ──────────────────────────────────────────────────────────────

def get_last_txid(conn: sqlite3.Connection, source_key: str) -> Optional[str]:
    row = conn.execute(
        "SELECT last_tx_hash FROM sync_state WHERE source = ?", (source_key,)
    ).fetchone()
    return row[0] if row and row[0] else None


def upsert_sync_state(conn: sqlite3.Connection, source_key: str, last_txid: str) -> None:
    conn.execute(
        """INSERT INTO sync_state(source, last_tx_hash, updated_at)
           VALUES (?, ?, datetime('now'))
           ON CONFLICT(source) DO UPDATE SET
               last_tx_hash = excluded.last_tx_hash,
               updated_at   = excluded.updated_at""",
        (source_key, last_txid),
    )


# ─── POINT D'ENTRÉE ──────────────────────────────────────────────────────────

def fetch_wallet(conn: sqlite3.Connection, address: str) -> None:
    api = MempoolAPI()
    source_key = f"bitcoin:{address.lower()}"
    last_txid = get_last_txid(conn, source_key)

    log.info(f"[bitcoin] {address[:10]}… dernier txid : {last_txid[:10] + '…' if last_txid else 'aucun'}")

    all_txs: list[dict] = []
    after_txid: Optional[str] = None
    first_txid: Optional[str] = None

    while True:
        page = api.get_address_txs(address, after_txid)
        if not page:
            break

        if first_txid is None:
            first_txid = page[0]["txid"]

        if last_txid:
            new_txs = []
            stop = False
            for tx in page:
                if tx["txid"] == last_txid:
                    stop = True
                    break
                new_txs.append(tx)
            all_txs.extend(new_txs)
            if stop:
                break
        else:
            all_txs.extend(page)

        if len(page) < 25:
            break  # dernière page

        after_txid = page[-1]["txid"]

    # Exclure les txs non confirmées (pas de timestamp)
    confirmed = [tx for tx in all_txs if tx.get("status", {}).get("confirmed")]
    log.info(f"  → {len(confirmed)} txs confirmées")

    if not confirmed:
        return

    normalized = [normalize(tx, address) for tx in confirmed]
    inserted = insert_batch(conn, normalized)
    conn.commit()

    if first_txid:
        upsert_sync_state(conn, source_key, first_txid)
        conn.commit()

    log.info(f"  → {inserted} insérées, sync OK ({first_txid[:10]}…)")


def run_all(conn: sqlite3.Connection) -> None:
    wallets = conn.execute(
        "SELECT address FROM wallets WHERE chain = 'bitcoin' AND active = 1"
    ).fetchall()

    if not wallets:
        log.warning("Aucun wallet bitcoin en DB. Ajoute WALLET_BTC_MAIN dans .env et relance init_db.py.")
        return

    # Comme pour l'EVM : on continue, mais l'étape échoue si un wallet a échoué
    failures: list[str] = []
    for (address,) in wallets:
        try:
            fetch_wallet(conn, address)
        except Exception as e:
            log.error(f"[bitcoin:{address[:8]}…] {e}")
            failures.append(f"bitcoin:{address[:8]}… → {e}")
    if failures:
        raise RuntimeError(" ; ".join(failures))


if __name__ == "__main__":
    import argparse
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")

    parser = argparse.ArgumentParser()
    parser.add_argument("--address", help="Adresse BTC (optionnel, sinon tous les wallets bitcoin en DB)")
    args = parser.parse_args()

    with sqlite3.connect(DB_PATH) as conn:
        if args.address:
            fetch_wallet(conn, args.address)
        else:
            run_all(conn)