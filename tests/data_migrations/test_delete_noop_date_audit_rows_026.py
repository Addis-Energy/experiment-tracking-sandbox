"""delete_noop_date_audit_rows_026: remove same-day, date-only scalar_results audit rows.

Counts are taken relative to a baseline plan built before seeding, so rows
another test left in the shared test DB cannot skew them.
"""
from __future__ import annotations

import pytest
from sqlalchemy import func, select

from database.data_migrations.delete_noop_date_audit_rows_026 import (
    SOURCE_TAG,
    apply_plan,
    build_plan,
    is_noop_date_row,
    main,
)
from database.models.experiments import ModificationsLog

AWARE = "2026-10-07T00:00:00-04:00"
NAIVE = "2026-10-07T00:00:00"


@pytest.mark.parametrize("old, new, expected", [
    ({"measurement_date": AWARE}, {"measurement_date": NAIVE}, True),
    ({"measurement_date": AWARE, "gc_run_date": "2026-10-13T00:00:00-04:00"},
     {"measurement_date": NAIVE, "gc_run_date": "2026-10-13T00:00:00"}, True),
    ({"measurement_date": AWARE}, {"measurement_date": "2026-10-08T00:00:00"}, False),
    ({}, {"measurement_date": NAIVE}, False),
    ({"measurement_date": None}, {"measurement_date": NAIVE}, False),
    ({"measurement_date": AWARE, "final_ph": 6.0}, {"measurement_date": NAIVE, "final_ph": 7.0}, False),
    ({"measurement_date": AWARE}, {}, False),
    ({"measurement_date": AWARE}, None, False),
    (None, {"measurement_date": NAIVE}, False),
])
def test_is_noop_date_row(old, new, expected):
    assert is_noop_date_row(old, new) is expected


def _log(db, old, new, table="scalar_results", kind="updated") -> int:
    row = ModificationsLog(experiment_id="HPHT_AUD_001", modified_table=table,
                           modification_type=kind, old_values=old, new_values=new)
    db.add(row)
    db.flush()
    return row.id


def _junk(db, n: int) -> list[int]:
    return [_log(db, {"measurement_date": AWARE}, {"measurement_date": NAIVE}) for _ in range(n)]


def _count(db) -> int:
    return db.execute(select(func.count()).select_from(ModificationsLog)).scalar_one()


def test_dry_run_changes_nothing(migration_session, capsys):
    baseline = len(build_plan(migration_session).target_ids)
    _junk(migration_session, 3)
    _log(migration_session, {"final_ph": 6.0}, {"final_ph": 7.0})
    before = _count(migration_session)

    main(apply=False, db=migration_session)

    assert _count(migration_session) == before
    assert f"targets (deleted on --apply): {baseline + 3}" in capsys.readouterr().out


def test_build_plan_keeps_real_changes(migration_session):
    base = build_plan(migration_session)
    junk = _junk(migration_session, 2)
    other_day = _log(migration_session, {"measurement_date": AWARE},
                     {"measurement_date": "2026-10-09T00:00:00"})
    mixed = _log(migration_session, {"measurement_date": AWARE, "final_ph": 6.0},
                 {"measurement_date": NAIVE, "final_ph": 7.0})
    other_table = _log(migration_session, {"measurement_date": AWARE},
                       {"measurement_date": NAIVE}, table="experiment_notes")

    plan = build_plan(migration_session)
    new_targets = set(plan.target_ids) - set(base.target_ids)
    assert new_targets == set(junk)
    assert not {other_day, mixed, other_table} & set(plan.target_ids)
    assert plan.kept_other_day == base.kept_other_day + 1
    assert plan.kept_mixed == base.kept_mixed + 1


def test_apply_deletes_targets_and_writes_one_summary(migration_session):
    base = build_plan(migration_session)
    junk = _junk(migration_session, 3)
    real = _log(migration_session, {"final_ph": 6.0}, {"final_ph": 7.0})

    plan = build_plan(migration_session)
    deleted = apply_plan(migration_session, plan)
    migration_session.commit()

    assert deleted == len(base.target_ids) + 3
    ids = set(migration_session.execute(select(ModificationsLog.id)).scalars())
    assert not set(junk) & ids
    assert real in ids
    summaries = migration_session.execute(
        select(ModificationsLog).where(ModificationsLog.modified_by == SOURCE_TAG)
    ).scalars().all()
    assert len(summaries) == 1
    assert summaries[0].modification_type == "delete"
    assert summaries[0].modified_table == "modifications_log"
    assert summaries[0].old_values["deleted"] == deleted
    assert summaries[0].new_values is None


def test_second_run_is_a_no_op(migration_session):
    _junk(migration_session, 2)
    apply_plan(migration_session, build_plan(migration_session))
    migration_session.commit()
    before = _count(migration_session)

    plan = build_plan(migration_session)
    assert plan.target_ids == []
    assert apply_plan(migration_session, plan) == 0
    migration_session.commit()
    assert _count(migration_session) == before


def test_apply_tolerates_concurrent_audit_writes(migration_session, monkeypatch, capsys):
    """On production the app keeps writing audit rows during --apply. A row
    written by someone else must not turn a successful apply into exit 2."""
    import database.data_migrations.delete_noop_date_audit_rows_026 as m026

    _junk(migration_session, 2)
    real_apply = m026.apply_plan

    def apply_while_app_writes(db, plan):
        _log(db, {"final_ph": 6.0}, {"final_ph": 7.0})  # a concurrent researcher edit
        return real_apply(db, plan)

    monkeypatch.setattr(m026, "apply_plan", apply_while_app_writes)
    main(apply=True, db=migration_session)  # must not sys.exit

    assert "Applied." in capsys.readouterr().out
    assert build_plan(migration_session).target_ids == []
