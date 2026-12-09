import sqlite3
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

import sync
from api import refresh

SCHEMA = Path(__file__).parent.parent / "db" / "schema.sql"


@pytest.fixture
def db(tmp_path: Path) -> Path:
    path = tmp_path / "t.db"
    with sqlite3.connect(path) as c:
        c.executescript(SCHEMA.read_text())
    return path


def _ago(hours: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(hours=hours)).isoformat(timespec="seconds")


def test_run_steps_continues_and_records_the_run(db: Path) -> None:
    done: list[str] = []

    def boom(_c: sqlite3.Connection) -> None:
        raise RuntimeError("clé refusée")

    with sqlite3.connect(db) as c:
        failed = sync.run_steps(c, "quick", [("a", boom), ("b", lambda _c: done.append("b"))])
        assert failed == [("a", "clé refusée")]
        assert done == ["b"]  # l'échec de « a » n'a pas bloqué « b »
        last = refresh.last_runs(c)
    assert last["quick"]["failed"] == [["a", "clé refusée"]]
    assert last["full"] is None


def test_auto_runs_full_when_never_done_or_stale(db: Path) -> None:
    with sqlite3.connect(db) as c:
        assert refresh.resolve_scope(c, "auto") == "full"
        c.execute("INSERT INTO sync_runs(scope, started_at, finished_at) VALUES ('full', ?, ?)", (_ago(2), _ago(2)))
        assert refresh.resolve_scope(c, "auto") == "quick"
        c.execute("DELETE FROM sync_runs")
        c.execute("INSERT INTO sync_runs(scope, started_at, finished_at) VALUES ('full', ?, ?)", (_ago(13), _ago(13)))
        assert refresh.resolve_scope(c, "auto") == "full"
        assert refresh.resolve_scope(c, "quick") == "quick"  # un choix explicite n'est pas revu


def test_one_refresh_at_a_time(db: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    gate = {"open": False}

    def slow(_c: sqlite3.Connection) -> None:
        while not gate["open"]:
            time.sleep(0.01)

    monkeypatch.setattr(refresh, "QUICK", [("lent", slow)])
    assert refresh.start(db, "quick") == {"scope": "quick"}
    assert refresh.start(db, "quick") is None  # déjà en cours
    gate["open"] = True
    for _ in range(200):
        with sqlite3.connect(db) as c:
            s = refresh.status(c)
        if not s["running"]:
            break
        time.sleep(0.01)
    assert s["running"] is False and s["done"] == ["lent"] and s["failed"] == []
    assert s["last"]["quick"] is not None
