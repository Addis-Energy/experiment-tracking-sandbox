"""Data migration 025: chain existing sequential serum runs."""
import datetime

from sqlalchemy import text

from database.data_migrations.relink_serum_runs_025 import relink_serum_runs
from database.models import Experiment, ExperimentalResults
from database.models.enums import ExperimentStatus


def _make(db, experiment_id, number, days):
    exp = Experiment(
        experiment_id=experiment_id, experiment_number=number,
        status=ExperimentStatus.ONGOING, date=datetime.date(2026, 11, 9),
    )
    db.add(exp)
    db.flush()
    result = ExperimentalResults(
        experiment_fk=exp.id, time_post_reaction_days=days,
        time_post_reaction_bucket_days=days, cumulative_time_post_reaction_days=days,
        is_primary_timepoint_result=True,
    )
    db.add(result)
    db.flush()
    return exp, result


def _orphan(db, exp):
    """Recreate the pre-fix state: the run has no parent (raw SQL, no listener)."""
    db.execute(text("UPDATE experiments SET parent_experiment_fk = NULL WHERE id = :id"), {"id": exp.id})
    db.expire_all()


def test_orphan_run_is_chained_and_cumulative_recomputed(migration_session):
    db = migration_session
    root, _ = _make(db, "RSR25_004b-t7", 925001, 7.0)
    run3, result3 = _make(db, "RSR25_004b-3-t5", 925002, 5.0)
    _orphan(db, run3)

    summary = relink_serum_runs(db, dry_run=False)

    assert ("RSR25_004b-3-t5", None, "RSR25_004b-t7") in summary["relinked"]
    db.expire_all()
    assert db.get(Experiment, run3.id).parent_experiment_fk == root.id
    assert db.get(ExperimentalResults, result3.id).cumulative_time_post_reaction_days == 12.0


def test_dry_run_changes_nothing(migration_session):
    db = migration_session
    _make(db, "RSR25D_004b-t7", 925011, 7.0)
    run3, result3 = _make(db, "RSR25D_004b-3-t5", 925012, 5.0)
    _orphan(db, run3)

    summary = relink_serum_runs(db, dry_run=True)

    assert any(r[0] == "RSR25D_004b-3-t5" for r in summary["relinked"])
    db.expire_all()
    assert db.get(Experiment, run3.id).parent_experiment_fk is None
    assert db.get(ExperimentalResults, result3.id).cumulative_time_post_reaction_days == 5.0
