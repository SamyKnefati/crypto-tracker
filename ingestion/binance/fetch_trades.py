"""
ingestion/binance/fetch_trades.py

Récupère depuis Binance :
  - Trades spot (tous les pairs)
  - Dépôts (fiat + crypto)
  - Retraits (fiat + crypto)
  - Conversions (CONVERT history)
  - Dust (small assets conversions)

Stocke dans transactions + binance_trades (détail).
Idempotent : ON CONFLICT DO NOTHING.
"""

import os
import json
import logging
import sqlite3
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Iterator

from binance.client import Client
from binance.exceptions import BinanceAPIException
from dotenv import load_dotenv
from tenacity import retry, stop_after_attempt, wait_exponential, RetryError

load_dotenv()
log = logging.getLogger(__name__)

DB_PATH = Path(__file__).parent.parent.parent / "data" / "crypto.db"


# ─── CLIENT ────────────────────────────────────────────────────────────────

def get_client() -> Client:
    return Client(
        api_key=os.environ["BINANCE_API_KEY"],
        api_secret=os.environ["BINANCE_API_SECRET"],
    )


# ─── HELPERS ───────────────────────────────────────────────────────────────

def ts_to_iso(ts_ms: int) -> str:
    return datetime.fromtimestamp(ts_ms / 1000, tz=timezone.utc).isoformat()


def get_last_order_id(conn: sqlite3.Connection, source: str) -> int:
    row = conn.execute(
        "SELECT last_order_id FROM sync_state WHERE source = ?", (source,)
    ).fetchone()
    return int(row[0]) if row and row[0] else 0


def upsert_sync_state(conn: sqlite3.Connection, source: str, last_order_id: str) -> None:
    conn.execute(
        """INSERT INTO sync_state(source, last_order_id, updated_at)
           VALUES (?, ?, datetime('now'))
           ON CONFLICT(source) DO UPDATE SET
               last_order_id = excluded.last_order_id,
               updated_at = excluded.updated_at""",
        (source, last_order_id),
    )


def upsert_contract(conn: sqlite3.Connection, address: str, chain: str, label: str = None) -> int:
    conn.execute(
        """INSERT OR IGNORE INTO contracts(address, chain, label, first_seen_at)
           VALUES (?, ?, ?, datetime('now'))""",
        (address, chain, label),
    )
    return conn.execute(
        "SELECT id FROM contracts WHERE address = ? AND chain = ?", (address, chain)
    ).fetchone()[0]


# ─── TRADES SPOT ───────────────────────────────────────────────────────────

@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
def fetch_all_pairs(client: Client) -> list[str]:
    """Récupère tous les pairs de l'account (ceux avec de l'historique)."""
    info = client.get_account()
    # On récupère tous les symbols actifs sur le marché
    exchange = client.get_exchange_info()
    symbols = {s["symbol"] for s in exchange["symbols"] if s["status"] == "TRADING"}
    return sorted(symbols)


@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
def fetch_trades_for_pair(client: Client, symbol: str, from_id: int = 0) -> list[dict]:
    kwargs = {"symbol": symbol, "limit": 1000}
    if from_id:
        kwargs["fromId"] = from_id
    return client.get_my_trades(**kwargs)


def iter_trades(client: Client, symbol: str, from_id: int = 0) -> Iterator[dict]:
    """Pagination automatique sur les trades d'un pair."""
    last_id = from_id
    while True:
        trades = fetch_trades_for_pair(client, symbol, last_id)
        if not trades:
            break
        for t in trades:
            yield t
        if len(trades) < 1000:
            break
        last_id = trades[-1]["id"] + 1
        time.sleep(0.2)  # rate limit


def insert_trade(conn: sqlite3.Connection, trade: dict, symbol: str) -> None:
    base = symbol[:-4] if symbol.endswith("USDT") else symbol[:3]  # approximation
    quote = symbol[len(base):]

    ts_ms = trade["time"]
    direction = "out" if trade["isBuyer"] else "in"

    conn.execute(
        """INSERT OR IGNORE INTO transactions
           (order_id, source, timestamp_unix, timestamp_utc,
            asset, value_decimal, tx_type, direction,
            fee, fee_asset, raw_data)
           VALUES (?, 'binance', ?, ?, ?, ?, 'trade', ?, ?, ?, ?)""",
        (
            str(trade["id"]),
            ts_ms // 1000,
            ts_to_iso(ts_ms),
            base if trade["isBuyer"] else quote,
            float(trade["qty"]) if trade["isBuyer"] else float(trade["quoteQty"]),
            direction,
            float(trade["commission"]),
            trade["commissionAsset"],
            json.dumps(trade),
        ),
    )
    tx_id = conn.execute(
        "SELECT id FROM transactions WHERE order_id = ? AND source = 'binance'",
        (str(trade["id"]),),
    ).fetchone()
    if not tx_id:
        return

    conn.execute(
        """INSERT OR IGNORE INTO binance_trades
           (tx_id, pair, base_asset, quote_asset, side, price, qty, quote_qty,
            commission, commission_asset, is_maker)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            tx_id[0], symbol, base, quote,
            "BUY" if trade["isBuyer"] else "SELL",
            float(trade["price"]),
            float(trade["qty"]),
            float(trade["quoteQty"]),
            float(trade["commission"]),
            trade["commissionAsset"],
            int(trade["isMaker"]),
        ),
    )


# ─── DÉPÔTS / RETRAITS ────────────────────────────────────────────────────

# Sans startTime/endTime, Binance ne renvoie que les 90 derniers jours, et refuse
# une fenêtre de plus de 90 jours : on découpe depuis le dernier curseur.
WINDOW = timedelta(days=89)
HISTORY_START = datetime(2021, 1, 1, tzinfo=timezone.utc)  # début du compte (cf. CSV)
CURSOR_OVERLAP = timedelta(days=1)  # rattrape les opérations horodatées juste avant le curseur


def iter_windows(start: datetime, end: datetime) -> Iterator[tuple[int, int]]:
    """Fenêtres (start_ms, end_ms) consécutives de WINDOW max couvrant [start, end]."""
    while start < end:
        stop = min(start + WINDOW, end)
        yield int(start.timestamp() * 1000), int(stop.timestamp() * 1000)
        start = stop


@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
def fetch_deposits(client: Client, start_ms: int, end_ms: int) -> list[dict]:
    return client.get_deposit_history(startTime=start_ms, endTime=end_ms)


@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
def fetch_withdrawals(client: Client, start_ms: int, end_ms: int) -> list[dict]:
    return client.get_withdraw_history(startTime=start_ms, endTime=end_ms)


def insert_deposit(conn: sqlite3.Connection, dep: dict) -> None:
    conn.execute(
        """INSERT OR IGNORE INTO transactions
           (order_id, source, chain, timestamp_unix, timestamp_utc,
            to_address, asset, value_decimal, tx_hash, tx_type, direction, status, raw_data)
           VALUES (?, 'binance', ?, ?, ?, ?, ?, ?, ?, 'deposit', 'in', ?, ?)""",
        (
            dep.get("insertTime") or dep.get("id"),
            dep.get("network", "").lower() or None,
            dep["insertTime"] // 1000 if "insertTime" in dep else None,
            ts_to_iso(dep["insertTime"]) if "insertTime" in dep else None,
            dep.get("address"),
            dep["coin"],
            float(dep["amount"]),
            dep.get("txId"),
            "success" if dep.get("status") == 1 else "pending",
            json.dumps(dep),
        ),
    )


def insert_withdrawal(conn: sqlite3.Connection, wd: dict) -> None:
    # applyTime est en UTC sans fuseau ("2026-06-01 10:00:00") : sans tzinfo,
    # timestamp() l'interpréterait en heure locale de la machine
    applied = (
        datetime.fromisoformat(wd["applyTime"]).replace(tzinfo=timezone.utc)
        if "applyTime" in wd else None
    )
    conn.execute(
        """INSERT OR IGNORE INTO transactions
           (order_id, source, chain, timestamp_unix, timestamp_utc,
            to_address, asset, value_decimal, tx_hash,
            tx_type, direction, status, fee, fee_asset, raw_data)
           VALUES (?, 'binance', ?, ?, ?, ?, ?, ?, ?, 'withdrawal', 'out', ?, ?, ?, ?)""",
        (
            wd.get("id"),
            wd.get("network", "").lower() or None,
            int(applied.timestamp()) if applied else None,
            applied.isoformat() if applied else None,
            wd.get("address"),
            wd["coin"],
            float(wd["amount"]),
            wd.get("txId"),
            "success" if wd.get("status") == 6 else "pending",
            float(wd.get("transactionFee", 0)),
            wd["coin"],
            json.dumps(wd),
        ),
    )


def sync_deposits_withdrawals(conn: sqlite3.Connection, client: Client) -> tuple[int, int]:
    """Dépôts + retraits depuis le curseur (sync_state.last_timestamp, en secondes)."""
    source_key = "binance:deposits_withdrawals"
    row = conn.execute(
        "SELECT last_timestamp FROM sync_state WHERE source = ?", (source_key,)
    ).fetchone()
    start = (
        datetime.fromtimestamp(row[0], tz=timezone.utc) - CURSOR_OVERLAP
        if row and row[0] else HISTORY_START
    )
    seen_dep = seen_wd = 0
    for start_ms, end_ms in iter_windows(start, datetime.now(timezone.utc)):
        deposits = fetch_deposits(client, start_ms, end_ms)
        withdrawals = fetch_withdrawals(client, start_ms, end_ms)
        for dep in deposits:
            insert_deposit(conn, dep)
        for wd in withdrawals:
            insert_withdrawal(conn, wd)
        seen_dep += len(deposits)
        seen_wd += len(withdrawals)
        # Curseur avancé à chaque fenêtre : une coupure reprend où on en était
        conn.execute(
            """INSERT INTO sync_state(source, last_timestamp, updated_at)
               VALUES (?, ?, datetime('now'))
               ON CONFLICT(source) DO UPDATE SET
                   last_timestamp = excluded.last_timestamp,
                   updated_at = excluded.updated_at""",
            (source_key, end_ms // 1000),
        )
        conn.commit()
        time.sleep(0.5)  # rate limit
    log.info(f"Dépôts/retraits depuis {start:%Y-%m-%d} : {seen_dep} dépôts, {seen_wd} retraits vus")
    return seen_dep, seen_wd


# ─── POINT D'ENTRÉE ───────────────────────────────────────────────────────

def run(conn: sqlite3.Connection, symbols: list[str] | None = None) -> None:
    client = get_client()

    # Trades
    if symbols is None:
        # Récupère seulement les pairs connus depuis sync_state ou fallback liste manuelle
        symbols_env = os.getenv("BINANCE_PAIRS", "BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT")
        symbols = [s.strip() for s in symbols_env.split(",")]

    for symbol in symbols:
        source_key = f"binance:trades:{symbol}"
        from_id = get_last_order_id(conn, source_key)
        inserted = 0
        last_id = str(from_id)

        try:
            # fromId est inclusif : +1 pour ne pas relire le dernier trade déjà en base
            for trade in iter_trades(client, symbol, from_id + 1 if from_id else 0):
                insert_trade(conn, trade, symbol)
                last_id = str(trade["id"])
                inserted += 1
        except BinanceAPIException as e:
            if e.code == -1121:
                log.debug(f"Pair ignoré (inactif) : {symbol}")
                continue
            raise
        except RetryError as e:
            orig = e.last_attempt.exception()
            if isinstance(orig, BinanceAPIException) and orig.code == -1121:
                log.debug(f"Pair ignoré (inactif) : {symbol}")
                continue
            raise

        if inserted:
            upsert_sync_state(conn, source_key, last_id)
            log.info(f"Trades {symbol} : +{inserted}")

        conn.commit()

    sync_deposits_withdrawals(conn, client)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
    with sqlite3.connect(DB_PATH) as conn:
        run(conn)
