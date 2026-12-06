import json
import sqlite3

import pytest

from ingestion.aave import eur_short as es

ME = "0x" + "ab" * 20
EURE_V1 = "0xcb444e90d8198415266c6a2724b7900fb12fc56e"


def _call(selector: str, token: str, amount: int) -> str:
    return "0x" + selector + token[2:].rjust(64, "0") + f"{amount:064x}" + "0" * 64


@pytest.fixture
def conn() -> sqlite3.Connection:
    c = sqlite3.connect(":memory:")
    c.executescript("""
        CREATE TABLE wallets(address TEXT, chain TEXT);
        CREATE TABLE transactions(tx_hash TEXT, timestamp_unix INTEGER, to_address TEXT, chain TEXT,
                                  raw_data TEXT, asset TEXT, value_decimal REAL);
        CREATE TABLE fx_rates(date TEXT, from_asset TEXT, to_asset TEXT, rate REAL,
                              PRIMARY KEY(date, from_asset, to_asset));
        CREATE TABLE portfolio_positions(snapshot_at TEXT, chain TEXT, protocol TEXT,
                                         position_type TEXT, asset TEXT, quantity REAL, price_usd REAL);
    """)
    c.execute("INSERT INTO wallets VALUES (?, 'gnosis')", (ME,))
    # 2025-01-01 : apport 100 sDAI, emprunt 100 EURe, re-dépôt 100 sDAI
    calls = [
        ("0x01", _call("617ba037", es.SDAI, 100 * 10**18), None),
        ("0x02", _call("a415bcad", EURE_V1, 100 * 10**18), None),
        ("0x03", _call("617ba037", es.SDAI, 100 * 10**18), None),
        ("0x04", _call("69328dec", EURE_V1, 2**256 - 1), 0.0),  # withdraw MAX d'un montant nul
        ("0x05", _call("617ba037", "0x" + "11" * 20, 5 * 10**18), None),  # autre token : ignoré
    ]
    for i, (h, inp, _) in enumerate(calls):
        raw = {"from": ME, "isError": "0", "input": inp, "blockNumber": str(100 + i)}
        c.execute("INSERT INTO transactions VALUES (?, ?, ?, 'gnosis', ?, NULL, NULL)",
                  (h, 1735732800 + i, es.AAVE_POOL, json.dumps(raw)))
    c.executemany("INSERT INTO fx_rates VALUES (?, ?, ?, ?)", [
        ("2025-01-01", "USD", "EUR", 0.8),      # 1 EUR = 1,25 $
        ("2025-01-01", "sDAI", "USD", 1.0),
        ("2026-01-01", "USD", "EUR", 1.0),      # 1 EUR = 1 $
    ])
    c.executemany("INSERT INTO portfolio_positions VALUES ('2026-01-01T00:00:00', 'gnosis', 'Aave V3', ?, ?, ?, ?)", [
        ("deposit", "sDAI", 200.0, 1.1),
        ("loan", "EURe", 105.0, 1.0),
    ])
    return c


def test_decode_flows_keeps_aave_sdai_eure_only(conn: sqlite3.Connection) -> None:
    flows = es.decode_flows(conn)
    assert [(f.kind, f.asset, f.amount) for f in flows] == [
        ("supply", "sDAI", 100.0), ("borrow", "EURe", 100.0),
        ("supply", "sDAI", 100.0), ("withdraw", "EURe", 0.0),
    ]


def test_summarize_breakeven_and_pnl(conn: sqlite3.Connection) -> None:
    s = es.summarize(conn)
    # Capital : 100 + 100 − 125 = 75 $ ; valeur : 220 − 105 × 1 = 115 $
    assert s["capital_usd"] == pytest.approx(75)
    assert s["pnl_usd"] == pytest.approx(40)
    assert s["breakeven_usd"] == pytest.approx((220 - 75) / 105)
    # Short seul : 125 sDAI achetés, valent 137,5 $ face à 105 € de dette
    assert s["short"]["breakeven"] == pytest.approx(137.5 / 105)
    assert s["short"]["avg_entry"] == pytest.approx(1.25)
    assert s["xirr_usd"] is not None and s["xirr_usd"] > 0
    # Récap : 200 sDAI déposés pour 200 $, 100 € empruntés valant 125 $ à l'emprunt
    rc = s["recap"]
    assert (rc["sdai"]["qty_in"], rc["sdai"]["usd_in"]) == pytest.approx((200, 200))
    assert (rc["debt"]["eur_in"], rc["debt"]["usd_in"], rc["debt"]["eur_now"]) == pytest.approx((100, 125, 105))
    assert s["sdai_price_source"] == "zerion"  # pas de cours on-chain ce jour-là : repli sur Zerion


def test_summarize_prefers_onchain_sdai_price(conn: sqlite3.Connection) -> None:
    conn.execute("INSERT INTO fx_rates VALUES ('2026-01-01', 'sDAI', 'USD', 1.2)")
    s = es.summarize(conn)
    assert s["sdai_price_source"] == "on-chain"
    assert s["collateral_usd"] == pytest.approx(240)


def test_xirr_one_year() -> None:
    assert es.xirr([(0, -100), (365.25, 110)]) == pytest.approx(0.10, abs=1e-6)


def test_carry_from_onchain_indices(conn: sqlite3.Connection) -> None:
    assert es.summarize(conn)["carry"] is None  # pas d'indices : pas de mesure
    # 30 jours : sDAI +0,5 %, dette EURe +0,4 %
    conn.executemany("INSERT OR REPLACE INTO fx_rates VALUES (?, ?, ?, ?)", [
        ("2025-12-02", "sDAI", "USD", 1.0), ("2026-01-01", "sDAI", "USD", 1.005),
        ("2025-12-02", es.DEBT_INDEX, "EURe", 1.0), ("2026-01-01", es.DEBT_INDEX, "EURe", 1.004),
    ])
    c = es.summarize(conn)["carry"]
    years = 30 / 365.25
    assert c["sdai_rate"] == pytest.approx(1.005 ** (1 / years) - 1)
    assert c["eure_rate"] == pytest.approx(1.004 ** (1 / years) - 1)
    assert c["spread"] > 0


def test_history_last_point_matches_summary(conn: sqlite3.Connection) -> None:
    conn.executemany("INSERT OR REPLACE INTO fx_rates VALUES (?, ?, ?, ?)", [
        ("2025-01-01", es.DEBT_INDEX, "EURe", 1.0), ("2026-01-01", es.DEBT_INDEX, "EURe", 1.05),
        ("2026-01-01", "sDAI", "USD", 1.1),  # prix on-chain du jour de la photo
    ])
    h = es.history(conn)
    s = es.summarize(conn)
    assert h["points"][-1]["pnl_usd"] == pytest.approx(s["pnl_usd"])
    assert h["points"][-1]["debt_eur"] == pytest.approx(105)
    # Au départ : 100 € empruntés à l'indice 1 → dette 100 €
    assert h["points"][0]["debt_eur"] == pytest.approx(100)
