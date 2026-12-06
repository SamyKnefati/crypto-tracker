"""
ingestion/binance/import_ledger_csv.py

Importe l'export CSV Binance "Historique des transactions" dans binance_ledger.
Couvre ce que l'API ne donne pas (Earn, Convert, airdrops, dust…).

L'export est horodaté dans le fuseau choisi sur Binance, indiqué dans le nom du
fichier ("…(UTC+2).csv") : on convertit en vrai UTC.
Idempotent : INSERT OR IGNORE sur UNIQUE(timestamp_unix, operation, asset, amount).

Usage :
    python ingestion/binance/import_ledger_csv.py "data/Binance-…(UTC+2).csv"
    python ingestion/binance/import_ledger_csv.py export.csv --utc-offset 8
"""

import argparse
import csv
import logging
import re
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

log = logging.getLogger(__name__)

DB_PATH = Path(__file__).parent.parent.parent / "data" / "crypto.db"

# Exports FR : "26-06-06 10:23:29" ; exports EN : "2026-06-06 10:23:29"
TIME_FORMATS = ("%Y-%m-%d %H:%M:%S", "%y-%m-%d %H:%M:%S")


@dataclass
class LedgerRow:
    timestamp_utc: str
    timestamp_unix: int
    account: str
    operation: str
    asset: str
    amount: float
    remark: str


def offset_from_filename(path: Path) -> int | None:
    """'…(UTC+2).csv' → 2, '…(UTC-5).csv' → -5, sinon None."""
    m = re.search(r"\(UTC([+-]\d{1,2})\)", path.name)
    return int(m.group(1)) if m else None


def read_rows(path: Path) -> list[list[str]]:
    # utf-8-sig : l'export commence par un BOM
    with path.open(encoding="utf-8-sig", newline="") as f:
        rows = list(csv.reader(f))
    return rows[1:]  # en-tête traduit selon la langue du compte : on lit par position


def parse_time(raw: str, utc_offset_h: int) -> datetime:
    for fmt in TIME_FORMATS:
        try:
            local = datetime.strptime(raw.strip(), fmt)
            break
        except ValueError:
            continue
    else:
        raise ValueError(f"Format de date inconnu : {raw!r}")
    return (local - timedelta(hours=utc_offset_h)).replace(tzinfo=timezone.utc)


def normalize(rows: list[list[str]], utc_offset_h: int) -> list[LedgerRow]:
    # Colonnes : user_id, date, compte, opération, jeton, montant, remarque
    out: list[LedgerRow] = []
    for _user_id, raw_time, account, operation, asset, change, remark in rows:
        ts = parse_time(raw_time, utc_offset_h)
        out.append(LedgerRow(
            timestamp_utc=ts.isoformat(),
            timestamp_unix=int(ts.timestamp()),
            account=account,
            operation=operation,
            asset=asset,
            amount=float(change),
            remark=remark,
        ))
    return out


def insert_batch(conn: sqlite3.Connection, rows: list[LedgerRow]) -> int:
    before = conn.total_changes
    conn.executemany(
        """INSERT OR IGNORE INTO binance_ledger
           (timestamp_utc, timestamp_unix, account, operation, asset, amount, remark)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        [(r.timestamp_utc, r.timestamp_unix, r.account, r.operation, r.asset, r.amount, r.remark)
         for r in rows],
    )
    conn.commit()
    return conn.total_changes - before


def run(conn: sqlite3.Connection, path: Path, utc_offset_h: int) -> int:
    rows = normalize(read_rows(path), utc_offset_h)
    inserted = insert_batch(conn, rows)
    span = f"{rows[0].timestamp_utc[:10]} → {rows[-1].timestamp_utc[:10]}" if rows else "vide"
    log.info(f"[binance:ledger] {len(rows)} lignes lues ({span}), +{inserted} insérées")
    return inserted


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
    parser = argparse.ArgumentParser()
    parser.add_argument("csv", type=Path, help="Export CSV Binance")
    parser.add_argument("--utc-offset", type=int,
                        help="Décalage horaire de l'export en heures (défaut : lu dans le nom du fichier)")
    args = parser.parse_args()

    offset = args.utc_offset if args.utc_offset is not None else offset_from_filename(args.csv)
    if offset is None:
        parser.error("Fuseau introuvable dans le nom du fichier : préciser --utc-offset")

    with sqlite3.connect(DB_PATH) as conn:
        run(conn, args.csv, offset)
