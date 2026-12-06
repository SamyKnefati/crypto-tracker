import sqlite3
from pathlib import Path

import pytest

from ingestion.bridge import match_cross_chain as bridge

SCHEMA = Path(__file__).parent.parent / "db" / "schema.sql"
ME = "0x" + "ab" * 20
GATEWAY = "0xf85fc807d05d3ab2309364226970aac57b4e1ea4"   # Symbiosis MetaRouterGateway (Gnosis)
AAVE_POOL = "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2"
T0 = 1_796_000_000


@pytest.fixture
def conn() -> sqlite3.Connection:
    c = sqlite3.connect(":memory:")
    c.executescript(SCHEMA.read_text())
    return c


def tx(c: sqlite3.Connection, h: str, source: str, ts: int, direction: str, asset: str,
       value: float, to: str) -> int:
    return c.execute(
        """INSERT INTO transactions(tx_hash, source, chain, timestamp_unix, timestamp_utc, from_address,
               to_address, wallet_address, value_decimal, asset, tx_type, direction)
           VALUES (?, ?, ?, ?, datetime(?, 'unixepoch'), ?, ?, ?, ?, ?, 'contract_interaction', ?)""",
        (h, source, source, ts, ts, ME, to, ME, value, asset, direction),
    ).lastrowid


def pairs(c: sqlite3.Connection) -> list[tuple]:
    return c.execute("SELECT tx_out_id, tx_in_id, bridge, confidence, time_delta_s FROM cross_chain_pairs").fetchall()


def test_symbiosis_purchase_lands_as_wbtc(conn: sqlite3.Connection) -> None:
    # EURe envoyés à la Gateway, WBTC reçu 75 s plus tard
    out = tx(conn, "0x01", "gnosis", T0, "out", "EURE", 1000.0, GATEWAY)
    tx(conn, "0x00", "gnosis", T0 - 60, "out", "xDAI", 0.0, GATEWAY)  # appel à 0 : ignoré
    win = tx(conn, "0x02", "ethereum", T0 + 75, "in", "WBTC", 0.025, ME)
    bridge.run(conn)
    assert pairs(conn) == [(out, win, "symbiosis", "high", 75)]
    bridge.run(conn)  # idempotent
    assert len(pairs(conn)) == 1


def test_aave_withdrawal_of_wbtc_is_not_a_purchase(conn: sqlite3.Connection) -> None:
    tx(conn, "0x01", "gnosis", T0, "out", "EURE", 50.0, "0x" + "12" * 20)  # autre contrat
    tx(conn, "0x02", "ethereum", T0 + 60, "out", "USDC", 100.0, AAVE_POOL)  # même chaîne
    tx(conn, "0x03", "ethereum", T0 + 120, "in", "WBTC", 0.01, ME)
    bridge.run(conn)
    assert pairs(conn) == []


def test_outside_window_is_not_paired(conn: sqlite3.Connection) -> None:
    tx(conn, "0x01", "gnosis", T0, "out", "EURE", 1000.0, GATEWAY)
    tx(conn, "0x02", "ethereum", T0 + bridge.BRIDGE_WINDOW_S + 1, "in", "WBTC", 0.025, ME)
    bridge.run(conn)
    assert pairs(conn) == []


def test_old_unknown_pairs_are_relabeled(conn: sqlite3.Connection) -> None:
    out = tx(conn, "0x01", "gnosis", T0, "out", "EURE", 1000.0, GATEWAY)
    btc_in = tx(conn, "0x02", "bitcoin", T0 + 400, "in", "BTC", 0.015, ME)
    conn.execute("INSERT INTO cross_chain_pairs(tx_out_id, tx_in_id, bridge, confidence, time_delta_s) "
                 "VALUES (?, ?, 'unknown', 'medium', 400)", (out, btc_in))
    assert bridge.relabel_symbiosis(conn) == 1
    assert pairs(conn)[0][2] == "symbiosis"
