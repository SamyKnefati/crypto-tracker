"""
ingestion/fx/fetch_btc_prices.py

Cours BTC en euros, une bougie par jour UTC, dans btc_prices.

Source : bougies BTCEUR de Binance (marché public, sans clé ni compte).
Secours : Mempool.space, seulement pour les jours que Binance n'a pas rendus
(sans high/low). Mempool n'a pas été gardé en source principale : avant 2023
ses points sont hebdomadaires, avec des valeurs aberrantes (39 500 € le
24/02/2022, jour où le BTC s'échangeait vers 32 000 €).

Seules les bougies clôturées sont stockées : une ligne ne change plus une fois
écrite.
"""

import logging
import sqlite3
import time
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

import requests
from tenacity import retry, stop_after_attempt, wait_exponential

log = logging.getLogger(__name__)

DB_PATH = Path(__file__).parent.parent.parent / "data" / "crypto.db"
BINANCE_KLINES = "https://api.binance.com/api/v3/klines"
MEMPOOL_PRICES = "https://mempool.space/api/v1/historical-price"
START = date(2021, 1, 1)  # premier versement : janvier 2021 (comparaison « tout en BTC »)
DAY_MS = 86_400_000


@dataclass
class DailyPrice:
    date: str
    open: float
    high: float | None
    low: float | None
    close: float
    source: str


def _day(ts_ms: int) -> str:
    return datetime.fromtimestamp(ts_ms / 1000, tz=timezone.utc).date().isoformat()


@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
def fetch_binance_page(session: requests.Session, start_ms: int) -> list[list[Any]]:
    r = session.get(BINANCE_KLINES, params={
        "symbol": "BTCEUR", "interval": "1d", "startTime": start_ms, "limit": 1000,
    }, timeout=30)
    r.raise_for_status()
    return r.json()


def fetch_binance(session: requests.Session, start_ms: int) -> list[list[Any]]:
    out: list[list[Any]] = []
    while True:
        page = fetch_binance_page(session, start_ms)
        out += page
        if len(page) < 1000:
            return out
        start_ms = page[-1][0] + DAY_MS
        time.sleep(0.2)


def normalize_binance(raw: list[list[Any]], now_ms: int) -> list[DailyPrice]:
    # k = [openTime, open, high, low, close, volume, closeTime, ...]
    return [
        DailyPrice(_day(k[0]), float(k[1]), float(k[2]), float(k[3]), float(k[4]), "binance")
        for k in raw if k[6] < now_ms  # bougie du jour pas encore clôturée
    ]


@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
def fetch_mempool(session: requests.Session) -> list[dict[str, Any]]:
    r = session.get(MEMPOOL_PRICES, params={"currency": "EUR"}, timeout=60)
    r.raise_for_status()
    return r.json()["prices"]


def normalize_mempool(raw: list[dict[str, Any]], since: str, today: str) -> list[DailyPrice]:
    """1er point de chaque jour UTC passé (EUR=-1 quand Mempool n'a pas de cours en €)."""
    first: dict[str, tuple[int, float]] = {}
    for p in raw:
        eur = p.get("EUR")
        if not eur or eur <= 0:
            continue
        ts = int(p["time"])
        day = _day(ts * 1000)
        if since <= day < today and (day not in first or ts < first[day][0]):
            first[day] = (ts, float(eur))
    return [DailyPrice(d, v, None, None, v, "mempool") for d, (_, v) in sorted(first.items())]


def insert_prices(conn: sqlite3.Connection, prices: list[DailyPrice]) -> int:
    cur = conn.executemany(
        # Une ligne Binance ne bouge plus ; une ligne Mempool (secours) est
        # remplacée dès que Binance rend ce jour-là
        """INSERT INTO btc_prices(date, open, high, low, close, source)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(date) DO UPDATE SET
             open = excluded.open, high = excluded.high, low = excluded.low,
             close = excluded.close, source = excluded.source
           WHERE btc_prices.source = 'mempool' AND excluded.source = 'binance'""",
        [(p.date, p.open, p.high, p.low, p.close, p.source) for p in prices],
    )
    return cur.rowcount


def missing_days(conn: sqlite3.Connection, since: date, until: date) -> bool:
    have = conn.execute(
        "SELECT COUNT(*) FROM btc_prices WHERE date >= ? AND date < ?",
        (since.isoformat(), until.isoformat()),
    ).fetchone()[0]
    return have < (until - since).days


def run(conn: sqlite3.Connection) -> None:
    session = requests.Session()
    now = datetime.now(timezone.utc)
    today = now.date()
    first, last = conn.execute(
        "SELECT MIN(date), MAX(date) FROM btc_prices WHERE source = 'binance'").fetchone()
    # Repart de START si le début manque (START avancé de 2022 à 2021 le 06/12/2026)
    start = date.fromisoformat(last) if last and first <= START.isoformat() else START
    start_ms = int(datetime(start.year, start.month, start.day, tzinfo=timezone.utc).timestamp() * 1000)

    try:
        n = insert_prices(conn, normalize_binance(fetch_binance(session, start_ms), int(now.timestamp() * 1000)))
        log.info(f"[btc-prix] binance : +{n} jours")
    except Exception as e:
        log.error(f"[btc-prix] binance indisponible : {e}")

    if missing_days(conn, START, today):
        n = insert_prices(conn, normalize_mempool(fetch_mempool(session), START.isoformat(), today.isoformat()))
        log.warning(f"[btc-prix] jours manquants complétés par Mempool : +{n}")
    conn.commit()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
    with sqlite3.connect(DB_PATH) as conn:
        run(conn)
