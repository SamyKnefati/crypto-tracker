"""
ingestion/fx/fetch_rates.py

Récupère les taux de change historiques USD→EUR via Frankfurter API.
Pas de clé requise. Résolution journalière.

USDT et USDC sont traités comme USD (1:1).
"""

import logging
import sqlite3
from datetime import date, timedelta
from pathlib import Path
from typing import Optional

import requests
from tenacity import retry, stop_after_attempt, wait_exponential

log = logging.getLogger(__name__)

DB_PATH = Path(__file__).parent.parent.parent / "data" / "crypto.db"
FRANKFURTER_API = "https://api.frankfurter.app"


class FrankfurterAPI:
    def __init__(self):
        self.session = requests.Session()

    @retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
    def get_rate(self, day: str, from_currency: str = "USD", to_currency: str = "EUR") -> Optional[float]:
        """Retourne le taux pour une date donnée (YYYY-MM-DD)."""
        r = self.session.get(
            f"{FRANKFURTER_API}/{day}",
            params={"from": from_currency, "to": to_currency},
            timeout=10,
        )
        if r.status_code == 404:
            # Week-end ou jour férié : Frankfurter retourne le dernier jour ouvré
            return None
        r.raise_for_status()
        data = r.json()
        return data["rates"].get(to_currency)

    @retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
    def get_range(self, start: str, end: str, from_currency: str = "USD", to_currency: str = "EUR") -> dict[str, float]:
        """Retourne les taux pour une plage de dates."""
        r = self.session.get(
            f"{FRANKFURTER_API}/{start}..{end}",
            params={"from": from_currency, "to": to_currency},
            timeout=10,
        )
        r.raise_for_status()
        data = r.json()
        return data.get("rates", {})  # {date: {currency: rate}}


def get_dates_needing_rates(conn: sqlite3.Connection) -> list[str]:
    """Dates des transactions Binance pas encore dans fx_rates."""
    rows = conn.execute(
        """SELECT DISTINCT DATE(datetime(t.timestamp_unix, 'unixepoch')) as d
           FROM transactions t
           WHERE t.source = 'binance'
             AND t.asset IN ('USDT', 'USDC', 'USD')
             AND DATE(datetime(t.timestamp_unix, 'unixepoch')) NOT IN (
                 SELECT date FROM fx_rates WHERE from_asset = 'USD' AND to_asset = 'EUR'
             )
           ORDER BY d"""
    ).fetchall()
    # Aussi les trades dont la quote est USD/USDT/USDC
    rows2 = conn.execute(
        """SELECT DISTINCT DATE(datetime(t.timestamp_unix, 'unixepoch')) as d
           FROM transactions t
           JOIN binance_trades b ON b.tx_id = t.id
           WHERE b.quote_asset IN ('USDT', 'USDC', 'USD')
             AND DATE(datetime(t.timestamp_unix, 'unixepoch')) NOT IN (
                 SELECT date FROM fx_rates WHERE from_asset = 'USD' AND to_asset = 'EUR'
             )
           ORDER BY d"""
    ).fetchall()
    # Aussi les dates des bridge cross-chain avec asset USD-like côté EVM
    rows3 = conn.execute(
        """SELECT DISTINCT DATE(datetime(tout.timestamp_unix, 'unixepoch')) as d
           FROM cross_chain_pairs p
           JOIN transactions tout ON tout.id = p.tx_out_id
           WHERE tout.asset LIKE 'USDC%' OR tout.asset LIKE 'USDT%'
             AND DATE(datetime(tout.timestamp_unix, 'unixepoch')) NOT IN (
                 SELECT date FROM fx_rates WHERE from_asset = 'USD' AND to_asset = 'EUR'
             )
           ORDER BY d"""
    ).fetchall()
    dates = sorted({r[0] for r in rows + rows2 + rows3 if r[0]})
    return dates


def insert_rates(conn: sqlite3.Connection, rates: dict[str, float], from_asset: str = "USD", to_asset: str = "EUR") -> int:
    inserted = 0
    for day, rate in rates.items():
        cur = conn.execute(
            "INSERT OR IGNORE INTO fx_rates(date, from_asset, to_asset, rate) VALUES (?, ?, ?, ?)",
            (day, from_asset, to_asset, rate),
        )
        # USDT et USDC = même taux que USD
        conn.execute(
            "INSERT OR IGNORE INTO fx_rates(date, from_asset, to_asset, rate) VALUES (?, 'USDT', ?, ?)",
            (day, to_asset, rate),
        )
        conn.execute(
            "INSERT OR IGNORE INTO fx_rates(date, from_asset, to_asset, rate) VALUES (?, 'USDC', ?, ?)",
            (day, to_asset, rate),
        )
        inserted += cur.rowcount
    return inserted


def run(conn: sqlite3.Connection) -> None:
    dates = get_dates_needing_rates(conn)
    if not dates:
        log.info("Tous les taux FX sont déjà à jour.")
        return

    log.info(f"{len(dates)} dates à fetcher ({dates[0]} → {dates[-1]})")
    api = FrankfurterAPI()

    # Fetch en une seule requête plage si possible
    start, end = dates[0], dates[-1]
    raw = api.get_range(start, end)

    # raw = {"2023-08-30": {"EUR": 0.9234}, ...}
    rates = {day: values["EUR"] for day, values in raw.items() if "EUR" in values}

    # Pour les dates manquantes (week-end), propager le dernier taux connu
    all_days = dates
    last_rate = None
    filled = {}
    for d in sorted(rates.keys()):
        last_rate = rates[d]
    # Remplir les dates manquantes avec le taux le plus proche
    sorted_rate_dates = sorted(rates.keys())
    for d in all_days:
        if d in rates:
            filled[d] = rates[d]
        else:
            # Chercher le taux le plus récent avant cette date
            prev = [rd for rd in sorted_rate_dates if rd <= d]
            if prev:
                filled[d] = rates[prev[-1]]
            else:
                nxt = [rd for rd in sorted_rate_dates if rd > d]
                if nxt:
                    filled[d] = rates[nxt[0]]

    inserted = insert_rates(conn, filled)
    conn.commit()
    log.info(f"{len(filled)} taux insérés (USD/USDT/USDC → EUR)")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
    with sqlite3.connect(DB_PATH) as conn:
        run(conn)
