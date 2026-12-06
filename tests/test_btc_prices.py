from ingestion.fx.fetch_btc_prices import DailyPrice, insert_prices, normalize_binance, normalize_mempool

DAY = 1795219200  # 2026-11-21T00:00:00Z
DAY_MS = DAY * 1000


def kline(open_ms: int, o: str, h: str, low: str, c: str) -> list:
    return [open_ms, o, h, low, c, "1.0", open_ms + 86_399_999, "0", 1, "0", "0", "0"]


def test_binance_keeps_only_closed_candles():
    raw = [kline(DAY_MS - 86_400_000, "53000", "55000", "52000", "54000"), kline(DAY_MS, "54000", "54500", "53500", "54200")]
    assert normalize_binance(raw, now_ms=DAY_MS + 3_600_000) == [
        DailyPrice("2026-11-20", 53000.0, 55000.0, 52000.0, 54000.0, "binance"),
    ]


def test_mempool_keeps_first_point_of_each_past_day():
    raw = [
        {"time": DAY + 7200, "EUR": 55000},
        {"time": DAY, "EUR": 54000},
        {"time": DAY - 3600, "EUR": 53000},  # veille, 23 h
        {"time": DAY + 86400, "EUR": 56000},  # aujourd'hui : exclu
        {"time": 1279497600, "EUR": -1},      # pas de cours en €
    ]
    got = normalize_mempool(raw, since="2022-01-01", today="2026-11-22")
    assert [(p.date, p.close, p.high) for p in got] == [("2026-11-20", 53000.0, None), ("2026-11-21", 54000.0, None)]


def test_insert_is_idempotent_and_binance_wins(conn):
    assert insert_prices(conn, [DailyPrice("2026-11-21", 1, 2, 0.5, 1.5, "binance")]) == 1
    assert insert_prices(conn, [DailyPrice("2026-11-21", 9, None, None, 9, "mempool")]) == 0
    assert conn.execute("SELECT close, source FROM btc_prices").fetchall() == [(1.5, "binance")]


def test_binance_replaces_mempool_fallback(conn):
    insert_prices(conn, [DailyPrice("2026-11-21", 9, None, None, 9, "mempool")])
    insert_prices(conn, [DailyPrice("2026-11-21", 1, 2, 0.5, 1.5, "binance")])
    assert conn.execute("SELECT close, high, source FROM btc_prices").fetchall() == [(1.5, 2.0, "binance")]
