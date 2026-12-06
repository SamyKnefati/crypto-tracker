"""
db/init_db.py
Initialise la base SQLite à partir du schéma.
Usage : python db/init_db.py
"""

import sqlite3
import logging
import os
from pathlib import Path

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
log = logging.getLogger(__name__)

DB_PATH = Path(__file__).parent.parent / "data" / "crypto.db"
SCHEMA_PATH = Path(__file__).parent / "schema.sql"


def init_db(db_path: Path = DB_PATH) -> None:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    schema = SCHEMA_PATH.read_text()

    with sqlite3.connect(db_path) as conn:
        conn.executescript(schema)
        log.info(f"DB initialisée : {db_path}")

        # Seed wallets depuis les variables d'env
        wallets = []
        evm_chains = {"eth": "ethereum", "polygon": "polygon", "gnosis": "gnosis"}

        for chain_key, chain_name in evm_chains.items():
            addr = os.getenv(f"WALLET_{chain_key.upper()}_MAIN")
            if addr:
                wallets.append((addr.lower(), chain_name, "main"))

        # Adresse secondaire EVM (même adresse sur les 3 chains)
        second = os.getenv("WALLET_ETH_SECOND")
        if second:
            for chain_name in evm_chains.values():
                wallets.append((second.lower(), chain_name, "second"))

        btc_addr = os.getenv("WALLET_BTC_MAIN")
        if btc_addr:
            wallets.append((btc_addr, "bitcoin", "main"))

        if wallets:
            conn.executemany(
                "INSERT OR IGNORE INTO wallets(address, chain, label) VALUES (?, ?, ?)",
                wallets,
            )
            log.info(f"{len(wallets)} wallet(s) enregistré(s)")


if __name__ == "__main__":
    from dotenv import load_dotenv
    load_dotenv()
    init_db()
