"""
sync.py — synchro complète en une commande.

Ordre : EVM → Bitcoin → Binance (API) → matching cross-chain → taux FX → cours BTC en € → ETF S&P 500 (comparaison) → cours du short EUR (Aave Gnosis)
→ photo du patrimoine (Zerion, toutes chaînes EVM).
Chaque étape est idempotente ; une étape en échec n'empêche pas les suivantes.
Le journal Binance (Earn, Convert…) reste un import CSV manuel :
ingestion/binance/import_ledger_csv.py.

Usage : .venv/bin/python sync.py
"""

import logging
import os
import sqlite3
from collections.abc import Callable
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

STEPS: list[tuple[str, Callable[[sqlite3.Connection], None]]] = [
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


def counts_by_source(conn: sqlite3.Connection) -> dict[str, int]:
    return dict(conn.execute("SELECT source, COUNT(*) FROM transactions GROUP BY source"))


def main() -> int:
    failed: list[tuple[str, str]] = []
    with sqlite3.connect(DB_PATH) as conn:
        before = counts_by_source(conn)
        for name, step in STEPS:
            log.info(f"── {name}")
            try:
                step(conn)
            except Exception as e:
                log.error(f"[{name}] échec : {e}")
                failed.append((name, str(e)))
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
