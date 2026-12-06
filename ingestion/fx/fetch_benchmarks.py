"""
ingestion/fx/fetch_benchmarks.py

Cours de clôture journaliers d'un ETF S&P 500 en euros, pour comparer « mes versements »
à « les mêmes versements placés en ETF ».

ETF : iShares Core S&P 500 UCITS ETF (Acc), coté en EUR sur Xetra (SXR8.DE).
« Acc » : dividendes réinvestis, donc le cours suffit pour un rendement total.
Source : Yahoo Finance (endpoint chart public, sans clé). Non officiel : s'il casse,
l'étape échoue sans toucher au reste de la synchro.

Rangé dans fx_rates (date, 'SXR8', 'EUR', close), comme les cours sDAI : pas de table en plus.
Seuls les jours clôturés sont stockés ; une ligne ne change plus une fois écrite.
"""

import logging
import sqlite3
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

import requests
from tenacity import retry, stop_after_attempt, wait_exponential

log = logging.getLogger(__name__)

DB_PATH = Path(__file__).parent.parent.parent / "data" / "crypto.db"
YAHOO_CHART = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
SP500 = ("SXR8.DE", "SXR8")  # (symbole Yahoo, clé dans fx_rates)
START = date(2021, 1, 1)     # premier versement : janvier 2021


@dataclass
class Close:
    date: str
    close: float


@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
def fetch_raw(session: requests.Session, symbol: str, since: date) -> dict[str, Any]:
    p1 = int(datetime(since.year, since.month, since.day, tzinfo=timezone.utc).timestamp())
    r = session.get(YAHOO_CHART.format(symbol=symbol),
                    params={"period1": p1, "period2": int(datetime.now(timezone.utc).timestamp()),
                            "interval": "1d"},
                    headers={"User-Agent": "Mozilla/5.0"}, timeout=30)
    r.raise_for_status()
    return r.json()["chart"]["result"][0]


def normalize(raw: dict[str, Any], today: str) -> list[Close]:
    """Jours clôturés seulement (avant aujourd'hui), sans les trous (close null)."""
    if raw["meta"].get("currency") != "EUR":
        raise ValueError(f"devise inattendue : {raw['meta'].get('currency')}")
    closes = raw["indicators"]["quote"][0]["close"]
    out = []
    for ts, c in zip(raw.get("timestamp") or [], closes):
        day = datetime.fromtimestamp(ts, tz=timezone.utc).date().isoformat()
        if c is not None and day < today:
            out.append(Close(day, float(c)))
    return out


def insert(conn: sqlite3.Connection, key: str, closes: list[Close]) -> int:
    cur = conn.executemany(
        "INSERT OR IGNORE INTO fx_rates(date, from_asset, to_asset, rate) VALUES (?, ?, 'EUR', ?)",
        [(c.date, key, c.close) for c in closes],
    )
    return cur.rowcount


def run(conn: sqlite3.Connection) -> None:
    symbol, key = SP500
    last = conn.execute("SELECT MAX(date) FROM fx_rates WHERE from_asset = ?", (key,)).fetchone()[0]
    since = date.fromisoformat(last) if last else START
    today = datetime.now(timezone.utc).date().isoformat()
    n = insert(conn, key, normalize(fetch_raw(requests.Session(), symbol, since), today))
    conn.commit()
    log.info(f"[benchmarks] {symbol} : +{n} jours")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
    with sqlite3.connect(DB_PATH) as conn:
        run(conn)
