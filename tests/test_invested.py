import json
import sqlite3
from pathlib import Path

import pytest

from ingestion.portfolio import invested

ZERO = invested.ZERO
ME = "0x" + "ef" * 20


@pytest.fixture
def conn() -> sqlite3.Connection:
    c = sqlite3.connect(":memory:")
    c.executescript("""
        CREATE TABLE transactions(source TEXT, timestamp_unix INTEGER, from_address TEXT, to_address TEXT,
                                  asset TEXT, value_decimal REAL, direction TEXT);
        CREATE TABLE binance_ledger(timestamp_utc TEXT, operation TEXT, asset TEXT, amount REAL);
        CREATE TABLE fx_rates(date TEXT, from_asset TEXT, to_asset TEXT, rate REAL);
        CREATE TABLE portfolio_positions(snapshot_at TEXT, position_type TEXT, asset TEXT,
                                         quantity REAL, value_usd REAL);
        CREATE TABLE btc_prices(date TEXT, close REAL);
    """)
    day = 1764936000  # 2025-12-05
    c.executemany("INSERT INTO transactions VALUES (?, ?, ?, ?, ?, ?, ?)", [
        ("gnosis", day, ZERO, ME, "EURe", 10.0, "in"),     # mint de test
        ("gnosis", day, ZERO, ME, "EURE", 490.0, "in"),    # puis le reste, même jour
        ("gnosis", day, ME, "0x" + "12" * 20, "EURe", 500.0, "out"),  # dépense : pas un retrait
        ("ethereum", day + 86400, ME, ZERO, "EURe", 100.0, "out"),    # burn = retour banque
    ])
    c.executemany("INSERT INTO binance_ledger VALUES (?, ?, ?, ?)", [
        ("2022-06-15T12:00:00+00:00", "Fiat Deposit", "EUR", 250.0),
        ("2022-06-15T13:00:00+00:00", "Transaction Sold", "EUR", -250.0),  # ignoré
        ("2024-04-09T00:00:00+00:00", "Distribution", "EUR", 500.0),
        ("2024-02-05T12:00:00+00:00", "Buy Crypto With Fiat", "USDT", 100.0),
    ])
    c.executemany("INSERT INTO fx_rates VALUES (?, ?, ?, ?)", [
        ("2024-02-02", "USDT", "EUR", 0.9),   # dernier taux avant le 05/02
        ("2026-01-01", "USD", "EUR", 0.8),
    ])
    snap = "2026-01-01T00:00:00+00:00"
    c.executemany("INSERT INTO portfolio_positions VALUES (?, ?, ?, ?, ?)", [
        (snap, "wallet", "BTC", 0.1, 5_000.0),
        (snap, "deposit", "WBTC", 0.1, 5_000.0),
        (snap, "deposit", "sDAI", 3_000.0, 3_000.0),
        (snap, "loan", "EURe", 1_000.0, 1_000.0),
        (snap, "wallet", "SPAM", 1.0, None),  # sans prix : ignoré
    ])
    return c


def test_deposits_sources(conn: sqlite3.Connection, tmp_path: Path) -> None:
    manual = tmp_path / "manual.json"
    manual.write_text(json.dumps([{"date": "2021-01-20", "amount_eur": 15, "label": "début"}]))
    deps = invested.deposits(conn, manual)
    got = {(d.source, d.date): round(d.amount_eur, 2) for d in deps}
    assert got == {
        ("Hors base", "2021-01-20"): 15.0,
        ("Binance", "2022-06-15"): 250.0,
        ("Binance carte", "2024-02-05"): 90.0,
        ("Binance", "2024-04-09"): 500.0,
        ("Monerium", "2025-12-05"): 500.0,
        ("Monerium", "2025-12-06"): -100.0,
    }


def test_summarize_value_and_btc_breakeven(conn: sqlite3.Connection, tmp_path: Path) -> None:
    s = invested.summarize(conn, tmp_path / "absent.json")
    total = 250 + 500 + 90 + 500 - 100
    assert s["total_eur"] == pytest.approx(total)
    # Net : 5 000 + 5 000 + 3 000 − 1 000 = 12 000 $ → 9 600 €
    assert s["value_eur"] == pytest.approx(9_600)
    btc = s["btc"]
    assert btc["quantity"] == pytest.approx(0.2)
    assert btc["other_eur"] == pytest.approx(1_600)
    assert btc["breakeven_eur"] == pytest.approx((total - 1_600) / 0.2)


def test_performance_xirr_and_average_duration() -> None:
    deps = [invested.Deposit("2024-01-01", "Monerium", 100.0, ""),
            invested.Deposit("2025-01-01", "Monerium", 100.0, "")]
    # 100 placés 2 ans et 100 placés 1 an, valeur 231 : r tel que 100(1+r)^2 + 100(1+r) = 231
    p = invested.performance(deps, 231.0, "2026-01-01")
    assert p["xirr"] == pytest.approx(0.10, abs=2e-3)  # 2024 bissextile : 731 j au lieu de 730,5
    assert p["avg_years"] == pytest.approx(1.5, abs=0.01)


def test_summarize_exposes_xirr(conn: sqlite3.Connection, tmp_path: Path) -> None:
    s = invested.summarize(conn, tmp_path / "absent.json")
    assert s["xirr"] is not None and s["avg_years"] is not None


def test_benchmark_same_deposits_bought_and_held() -> None:
    deps = [invested.Deposit("2024-01-06", "Monerium", 100.0, ""),   # samedi : cours du vendredi
            invested.Deposit("2025-01-01", "Monerium", 300.0, ""),
            invested.Deposit("2025-06-01", "Monerium", -50.0, "")]   # retour banque : revend des parts
    series = [("2024-01-05", 10.0), ("2025-01-01", 20.0), ("2025-06-01", 25.0), ("2026-01-01", 40.0)]
    b = invested.benchmark(deps, series, "2026-01-02")
    units = 100 / 10 + 300 / 20 - 50 / 25
    assert b["value_eur"] == pytest.approx(units * 40)
    assert b["pnl_eur"] == pytest.approx(units * 40 - 350)
    assert b["xirr"] > 0


def test_summarize_benchmarks_from_db(conn: sqlite3.Connection, tmp_path: Path) -> None:
    conn.row_factory = sqlite3.Row  # comme l'API
    conn.executemany("INSERT INTO btc_prices VALUES (?, ?)", [("2021-01-01", 10_000.0), ("2026-01-01", 20_000.0)])
    conn.executemany("INSERT INTO fx_rates VALUES (?, 'SXR8', 'EUR', ?)", [("2021-01-04", 300.0), ("2026-01-01", 600.0)])
    s = invested.summarize(conn, tmp_path / "absent.json")
    # Chaque versement double de valeur dans les deux séries (achat au 1er cours, revente au dernier)
    for name in ("btc", "sp500"):
        assert s["benchmarks"][name]["value_eur"] == pytest.approx(2 * s["total_eur"])


def test_history_staircase_and_benchmarks(conn: sqlite3.Connection, tmp_path: Path) -> None:
    conn.row_factory = sqlite3.Row
    conn.executemany("INSERT INTO btc_prices VALUES (?, ?)", [("2021-01-01", 10_000.0), ("2026-01-01", 20_000.0)])
    h = invested.history(conn, tmp_path / "absent.json")
    pts = {p["date"]: p for p in h["points"]}
    s = invested.summarize(conn, tmp_path / "absent.json")
    assert h["points"][0]["date"] == "2022-06-15"          # 1er versement
    assert pts["2022-06-15"]["invested"] == pytest.approx(250)
    assert h["points"][-1]["invested"] == pytest.approx(s["total_eur"])
    assert pts["2026-01-01"]["btc"] == pytest.approx(2 * s["total_eur"])  # tout acheté à 10 000, vaut 20 000
    assert "sp500" not in h["points"][-1]                     # pas de cours ETF : pas de ligne
    assert h["real"] == [{"date": "2026-01-01", "value": 9600.0}]
