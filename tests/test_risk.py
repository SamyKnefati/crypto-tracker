import sqlite3
from datetime import date

import pytest

from ingestion.portfolio import risk

ME = "0x" + "cd" * 20


def test_liquidation_multiplier_long_btc() -> None:
    # 10 000 $ de BTC, LT 0,8, 4 000 $ de dette stable : liquidé quand 8 000 m = 4 000
    assert risk.liquidation_multiplier(0.8, {"BTC": 10_000}, {None: 4_000}, {"BTC"}) == pytest.approx(0.5)


def test_liquidation_multiplier_short_eur_rises() -> None:
    # 5 000 $ stables, LT 0,875, 3 000 $ de dette EUR : liquidé quand 3 000 m = 4 375
    m = risk.liquidation_multiplier(0.875, {None: 5_000}, {"EUR": 3_000}, {"EUR"})
    assert m == pytest.approx(4_375 / 3_000)


def test_liquidation_multiplier_none_when_asset_alone_cannot_liquidate() -> None:
    # L'ETH à zéro laisse 8 500 × 0,85 = 7 225 $ de garantie BTC face à 5 600 $ de dette
    assert risk.liquidation_multiplier(0.85, {"BTC": 8_500, "ETH": 1_500}, {None: 5_600}, {"ETH"}) is None


def test_pt_maturity() -> None:
    assert risk.pt_maturity("PT-apxUSD-11FEB2027") == ("apxUSD", date(2027, 2, 11))
    assert risk.pt_maturity("PT-reUSDe-10DEC2026") == ("reUSDe", date(2026, 12, 10))
    assert risk.pt_maturity("WBTC") is None


@pytest.fixture
def conn(monkeypatch: pytest.MonkeyPatch) -> sqlite3.Connection:
    c = sqlite3.connect(":memory:")
    c.executescript("""
        CREATE TABLE portfolio_positions(snapshot_at TEXT, wallet_address TEXT, chain TEXT, protocol TEXT,
            position_type TEXT, asset TEXT, quantity REAL, price_usd REAL, value_usd REAL);
        CREATE TABLE lending_health(snapshot_at TEXT, wallet_address TEXT, protocol TEXT, chain TEXT,
            collateral_usd REAL, debt_usd REAL, health_factor REAL);
    """)
    snap = "2026-12-04T00:00:00+00:00"
    c.executemany("INSERT INTO portfolio_positions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [
        (snap, ME, "ethereum", "Aave V3", "deposit", "WBTC", 0.2, 50_000, 10_000),
        (snap, ME, "ethereum", "Aave V3", "loan", "USDC", 4_000, 1, 4_000),
        (snap, ME, "polygon", None, "wallet", "TAO", 300, 0.0, None),  # faux jeton au symbole du vrai
    ])
    # HF 2 avec 10 000 / 4 000 → LT 0,8
    c.execute("INSERT INTO lending_health VALUES (?, ?, 'Aave V3', 'ethereum', 10000, 4000, 2.0)", (snap, ME))
    monkeypatch.setattr(risk, "load_cache", lambda: {"fetched_at": snap, "tickers": {
        "BTCUSDT": {"open": 55_000, "last": 50_000},
        "TAOUSDT": {"open": 180, "last": 170},
    }})
    return c


def test_summarize_liquidation_and_day_change(conn: sqlite3.Connection) -> None:
    s = risk.summarize(conn)
    m = s["markets"][0]
    assert m["lt"] == pytest.approx(0.8)
    btc = next(liq for liq in m["liquidations"] if liq["driver"] == "BTC")
    assert btc["price_liq"] == pytest.approx(25_000)
    # Le faux TAO (0 $ chez Zerion) n'hérite pas du cours Binance du vrai
    assert [r["asset"] for r in s["day_change"]["rows"]] == ["WBTC"]
    assert s["day_change"]["total_usd"] == pytest.approx(0.2 * -5_000)
