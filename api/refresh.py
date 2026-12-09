"""
api/refresh.py

Bouton central « Actualiser » : lance une synchro en tâche de fond et expose son avancement.

- quick : photo du patrimoine (Zerion, Mempool, BCE), short EUR (RPC Gnosis), santé des prêts et
  cours (RPC, Binance public), cours BTC du jour. Environ 15 s.
- full  : toutes les étapes de sync.py (transactions comprises), puis la vérification du risque.
  Quelques minutes.
- auto  : full si la dernière synchro complète date de plus de FULL_EVERY, quick sinon.

Une seule synchro à la fois ; chaque passage est noté dans sync_runs (voir sync.run_steps).
"""

import json
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import sync
from ingestion.aave import eur_short
from ingestion.fx import fetch_btc_prices as btc_prices
from ingestion.portfolio import fetch_portfolio, risk

FULL_EVERY = timedelta(hours=12)

QUICK: list[sync.Step] = [
    ("portfolio", fetch_portfolio.run),
    ("eur-short", eur_short.run),
    ("risque", risk.check),
    ("btc-prix", btc_prices.run),
]
FULL: list[sync.Step] = [*sync.STEPS, ("risque", risk.check)]

_lock = threading.Lock()
_state: dict[str, Any] = {"running": False, "scope": None, "step": None, "started_at": None,
                          "total": 0, "done": [], "failed": []}


def last_runs(conn: sqlite3.Connection) -> dict[str, dict[str, Any] | None]:
    conn.execute(sync.SYNC_RUNS_DDL)
    out: dict[str, dict[str, Any] | None] = {}
    for scope in ("quick", "full"):
        row = conn.execute("SELECT finished_at, failed FROM sync_runs WHERE scope = ? ORDER BY finished_at DESC LIMIT 1",
                           (scope,)).fetchone()
        out[scope] = {"finished_at": row[0], "failed": json.loads(row[1]) if row[1] else []} if row else None
    return out


def resolve_scope(conn: sqlite3.Connection, scope: str) -> str:
    if scope != "auto":
        return scope
    full = last_runs(conn)["full"]
    if not full:
        return "full"
    age = datetime.now(timezone.utc) - datetime.fromisoformat(full["finished_at"])
    return "full" if age > FULL_EVERY else "quick"


def status(conn: sqlite3.Connection) -> dict[str, Any]:
    """Avancement de la synchro en cours, plus la fraîcheur des données pour l'en-tête."""
    snapshot_at = conn.execute("SELECT MAX(snapshot_at) FROM portfolio_positions").fetchone()[0]
    fx = conn.execute("""SELECT rate, date FROM fx_rates WHERE from_asset = 'USD' AND to_asset = 'EUR'
                         ORDER BY date DESC LIMIT 1""").fetchone()
    with _lock:
        current = {k: (list(v) if isinstance(v, list) else v) for k, v in _state.items()}
    return {
        **current,
        "last": last_runs(conn),
        "snapshot_at": snapshot_at,
        "usd_to_eur": fx[0] if fx else None,
        "fx_date": fx[1] if fx else None,
    }


def _worker(db_path: Path, scope: str) -> None:
    def on_step(name: str) -> None:
        with _lock:
            if _state["step"]:
                _state["done"].append(_state["step"])
            _state["step"] = name

    try:
        with sqlite3.connect(db_path) as conn:
            failed = sync.run_steps(conn, scope, QUICK if scope == "quick" else FULL, on_step)
    except Exception as e:  # base inaccessible, etc. : l'en-tête doit le dire
        failed = [("synchro", str(e))]
    with _lock:
        if _state["step"]:
            _state["done"].append(_state["step"])
        _state.update(running=False, step=None, failed=[list(f) for f in failed])


def start(db_path: Path, scope: str) -> dict[str, Any] | None:
    """Lance la synchro ; None si une autre tourne déjà."""
    with sqlite3.connect(db_path) as conn:
        resolved = resolve_scope(conn, scope)
    with _lock:
        if _state["running"]:
            return None
        _state.update(running=True, scope=resolved, step=None, started_at=sync.now_utc(),
                      total=len(QUICK if resolved == "quick" else FULL), done=[], failed=[])
    threading.Thread(target=_worker, args=(db_path, resolved), daemon=True).start()
    return {"scope": resolved}
