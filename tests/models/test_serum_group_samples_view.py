"""Migration 969571cd8713: v_serum_group_samples replaces v_serum_run_samples.

Its place in the chain, that its view SQL is the same SQL
database/event_listeners.py recreates on API startup, and that downgrade
restores the old view.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory

REVISION = "969571cd8713"
PARENT = "42a6e403aa9f"
REPO_ROOT = Path(__file__).resolve().parents[2]


def _script_dir():
    return ScriptDirectory.from_config(Config(str(REPO_ROOT / "alembic.ini")))


def _mod():
    path = REPO_ROOT / "alembic" / "versions" / f"{REVISION}_serum_group_samples_view.py"
    spec = importlib.util.spec_from_file_location("_serum_group_samples_migration", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _norm(sql: str) -> str:
    return " ".join(sql.split())


def test_revision_parent():
    assert _script_dir().get_revision(REVISION).down_revision == PARENT


def test_single_head():
    assert _script_dir().get_heads() == [REVISION]


def test_view_matches_startup():
    from database.event_listeners import _VIEWS

    views = dict(_VIEWS)
    assert _norm(_mod()._V_SERUM_GROUP_SAMPLES) == _norm(views["v_serum_group_samples"])
    assert "v_serum_run_samples" not in views


def test_upgrade_and_downgrade_swap_the_views(monkeypatch):
    mod = _mod()
    calls: list[str] = []
    monkeypatch.setattr(mod.op, "execute", lambda sql: calls.append(_norm(sql)))
    mod.upgrade()
    assert calls[:2] == [
        "DROP VIEW IF EXISTS v_serum_run_samples CASCADE",
        "DROP VIEW IF EXISTS v_serum_group_samples CASCADE",
    ]
    assert calls[2].startswith("CREATE VIEW v_serum_group_samples AS")
    calls.clear()
    mod.downgrade()
    assert calls[:2] == [
        "DROP VIEW IF EXISTS v_serum_group_samples CASCADE",
        "DROP VIEW IF EXISTS v_serum_run_samples CASCADE",
    ]
    assert calls[2].startswith("CREATE VIEW v_serum_run_samples AS")
