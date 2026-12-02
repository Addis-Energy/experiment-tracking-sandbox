"""Migration 42a6e403aa9f: the v_serum_run_samples reporting view.

Its place in the chain, that its view SQL is the same SQL
database/event_listeners.py recreates on API startup, and that downgrade
drops only the view.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory

REVISION = "42a6e403aa9f"
PARENT = "e4b9c2d7a6f1"
REPO_ROOT = Path(__file__).resolve().parents[2]


def _script_dir():
    return ScriptDirectory.from_config(Config(str(REPO_ROOT / "alembic.ini")))


def _mod():
    path = REPO_ROOT / "alembic" / "versions" / f"{REVISION}_add_serum_run_samples_view.py"
    spec = importlib.util.spec_from_file_location("_serum_run_samples_migration", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _norm(sql: str) -> str:
    return " ".join(sql.split())


def test_revision_parent():
    assert _script_dir().get_revision(REVISION).down_revision == PARENT


def test_single_head():
    assert len(_script_dir().get_heads()) == 1


def test_view_matches_successor_old():
    """Superseded by 969571cd8713 (v_serum_group_samples): this migration's SQL
    is now pinned to the copy its successor restores on downgrade."""
    path = REPO_ROOT / "alembic" / "versions" / "969571cd8713_serum_group_samples_view.py"
    spec = importlib.util.spec_from_file_location("_serum_group_samples_successor", path)
    successor = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(successor)
    assert _norm(_mod()._V_SERUM_RUN_SAMPLES) == _norm(successor._V_SERUM_RUN_SAMPLES_OLD)


def test_upgrade_drops_before_create_and_downgrade_drops_view_only(monkeypatch):
    mod = _mod()
    calls: list[str] = []
    monkeypatch.setattr(mod.op, "execute", lambda sql: calls.append(_norm(sql)))
    mod.upgrade()
    assert calls[0] == "DROP VIEW IF EXISTS v_serum_run_samples CASCADE"
    assert calls[1].startswith("CREATE VIEW v_serum_run_samples AS")
    calls.clear()
    mod.downgrade()
    assert calls == ["DROP VIEW IF EXISTS v_serum_run_samples CASCADE"]
