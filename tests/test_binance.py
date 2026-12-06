import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock

from ingestion.binance.fetch_trades import (
    WINDOW, insert_withdrawal, iter_windows, sync_deposits_withdrawals,
)
from ingestion.binance.import_ledger_csv import (
    insert_batch, normalize, offset_from_filename, parse_time,
)

UTC = timezone.utc


def test_windows_cover_range_without_gap_or_overlap():
    start, end = datetime(2021, 1, 1, tzinfo=UTC), datetime(2026, 10, 5, tzinfo=UTC)
    windows = list(iter_windows(start, end))

    assert windows[0][0] == int(start.timestamp() * 1000)
    assert windows[-1][1] == int(end.timestamp() * 1000)
    assert all(a[1] == b[0] for a, b in zip(windows, windows[1:]))
    assert all(e - s <= WINDOW.total_seconds() * 1000 for s, e in windows)


def test_withdrawal_apply_time_is_utc_whatever_the_local_timezone(conn, monkeypatch):
    monkeypatch.setenv("TZ", "Asia/Singapore")
    time.tzset()
    try:
        insert_withdrawal(conn, {"id": "w1", "applyTime": "2026-06-01 10:00:00", "coin": "BTC",
                                 "amount": "0.1", "status": 6, "transactionFee": "0.0001"})
    finally:
        monkeypatch.undo()
        time.tzset()

    ts, iso = conn.execute("SELECT timestamp_unix, timestamp_utc FROM transactions").fetchone()
    assert ts == int(datetime(2026, 6, 1, 10, tzinfo=UTC).timestamp())
    assert iso == "2026-06-01T10:00:00+00:00"


def test_deposit_cursor_resumes_from_last_window(conn, monkeypatch):
    monkeypatch.setattr("ingestion.binance.fetch_trades.time.sleep", lambda _: None)
    client = MagicMock()
    client.get_deposit_history.return_value = []
    client.get_withdraw_history.return_value = []

    sync_deposits_withdrawals(conn, client)
    first_run_calls = client.get_deposit_history.call_count
    client.reset_mock()
    sync_deposits_withdrawals(conn, client)

    assert first_run_calls > 20  # backfill depuis 2021
    assert client.get_deposit_history.call_count == 1  # puis seulement le delta
    start_ms = client.get_deposit_history.call_args.kwargs["startTime"]
    assert datetime.now(UTC) - datetime.fromtimestamp(start_ms / 1000, UTC) < timedelta(days=1, minutes=1)


def test_ledger_offset_read_from_filename():
    assert offset_from_filename(Path("Binance-Historique-202606072110(UTC+2).csv")) == 2
    assert offset_from_filename(Path("export(UTC-5).csv")) == -5
    assert offset_from_filename(Path("export.csv")) is None


def test_ledger_time_converted_to_true_utc():
    # Trade connu : 17:50:11 dans l'export UTC+2 = 15:50:11 UTC côté API
    assert parse_time("25-11-28 17:50:11", 2) == datetime(2025, 11, 28, 15, 50, 11, tzinfo=UTC)
    assert parse_time("2025-11-28 17:50:11", 2) == datetime(2025, 11, 28, 15, 50, 11, tzinfo=UTC)


def test_ledger_import_is_idempotent(conn):
    rows = normalize([["123", "26-06-06 10:23:29", "Spot", "Simple Earn Flexible Subscription",
                       "BNB", "-0.00000328", "Binance Earn"]], 2)

    assert insert_batch(conn, rows) == 1
    assert insert_batch(conn, rows) == 0
