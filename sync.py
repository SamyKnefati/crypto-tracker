"""
sync.py — synchro complète en une commande.

Ordre : EVM → Bitcoin → Binance (API) → matching cross-chain → taux FX → cours BTC en € → ETF S&P 500 (comparaison) → cours du short EUR (Aave Gnosis)
→ photo du patrimoine (Zerion, toutes chaînes EVM).
Chaque étape est idempotente ; une étape en échec n'empêche pas les suivantes.
Le journal Binance (Earn, Convert…) reste un import CSV manuel :
ingestion/binance/import_ledger_csv.py.

Usage : .venv/bin/python sync.py
"""

import json
import logging
import os
import sqlite3
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv

from ingestion.aave import eur_short
from ingestion.binance import fetch_trades as binance
from ingestion.bitcoin import fetch_transactions as bitcoin
from ingestion.bridge import match_cross_chain as bridge
from ingestion.fx import fetch_benchmarks as benchmarks
from ingestion.fx import fetch_btc_prices as btc_prices
from ingestion.fx import fetch_rates as fx
from ingestion.onchain import fetch_transactions as onchain
from ingestion.portfolio import fetch_portfolio as portfolio

load_dotenv()
log = logging.getLogger(__name__)

DB_PATH = Path(__file__).parent / "data" / "crypto.db"

Step = tuple[str, Callable[[sqlite3.Connection], None]]

STEPS: list[Step] = [
    ("evm", onchain.run_all),
    ("bitcoin", bitcoin.run_all),
    ("binance", binance.run),
    ("cross-chain", bridge.run),
    ("fx", fx.run),
    ("btc-prix", btc_prices.run),
    ("benchmarks", benchmarks.run),
    ("eur-short", eur_short.run),
    ("portfolio", portfolio.run),
]


SYNC_RUNS_DDL = """CREATE TABLE IF NOT EXISTS sync_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, started_at TEXT NOT NULL,
    finished_at TEXT NOT NULL, failed TEXT, UNIQUE(scope, started_at))"""  # copie de db/schema.sql


def now_utc() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def counts_by_source(conn: sqlite3.Connection) -> dict[str, int]:
    return dict(conn.execute("SELECT source, COUNT(*) FROM transactions GROUP BY source"))


def run_steps(conn: sqlite3.Connection, scope: str, steps: list[Step],
              on_step: Callable[[str], None] | None = None) -> list[tuple[str, str]]:
    """Lance les étapes dans l'ordre ; une étape en échec n'empêche pas les suivantes. Note le passage dans sync_runs."""
    started, failed = now_utc(), []
    for name, step in steps:
        log.info(f"── {name}")
        if on_step:
            on_step(name)
        try:
            step(conn)
        except Exception as e:
            log.error(f"[{name}] échec : {e}")
            failed.append((name, str(e)))
    conn.execute(SYNC_RUNS_DDL)  # une base créée avant la table l'obtient au premier passage
    conn.execute("INSERT OR IGNORE INTO sync_runs(scope, started_at, finished_at, failed) VALUES (?, ?, ?, ?)",
                 (scope, started, now_utc(), json.dumps(failed) if failed else None))
    conn.commit()
    return failed


def main() -> int:
    with sqlite3.connect(DB_PATH) as conn:
        before = counts_by_source(conn)
        failed = run_steps(conn, "full", STEPS)
        after = counts_by_source(conn)

    new = {s: after[s] - before.get(s, 0) for s in after if after[s] != before.get(s, 0)}
    log.info(f"Nouvelles transactions : {new or 'aucune'} | total : {sum(after.values())}")
    if failed:
        # Rappel en fin de log, là où on le lit : une clé refusée ne doit pas passer inaperçue
        log.error(f"Étapes en échec : {', '.join(n for n, _ in failed)}")
        for name, reason in failed:
            log.error(f"  {name} : {reason}")
    return 1 if failed else 0


if __name__ == "__main__":
    logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"),
                        format="%(levelname)s %(name)s %(message)s")
    raise SystemExit(main())
