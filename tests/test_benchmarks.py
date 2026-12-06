import pytest

from ingestion.fx import fetch_benchmarks as fb


def raw(currency: str = "EUR") -> dict:
    # 2026-12-03, 2026-12-04 (close null), 2026-12-05 (aujourd'hui : pas encore clôturé)
    return {"meta": {"currency": currency},
            "timestamp": [1796300000, 1796386400, 1796472800],
            "indicators": {"quote": [{"close": [700.0, None, 710.0]}]}}


def test_normalize_keeps_closed_days_without_gaps() -> None:
    got = fb.normalize(raw(), today="2026-12-05")
    assert [(c.date, c.close) for c in got] == [("2026-12-03", 700.0)]


def test_normalize_refuses_other_currency() -> None:
    with pytest.raises(ValueError, match="devise"):
        fb.normalize(raw("USD"), today="2026-12-05")
