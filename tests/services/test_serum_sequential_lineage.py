"""Sequential serum re-runs chain to the previous run of the same letter (2026-12-01).

A serum vial that is decrimped and recrimped with a fresh septum is a new run:
SERUM_Dissolution_004b-t7 (run 1, 7 days) -> 004b-2-t2 (run 2, 2 days) ->
004b-3-t5 (run 3, 5 days). Each run links to the previous one, like an HPHT
segment, so cumulative time follows the chain (7, 9, 14).
"""
import datetime

import pytest

from database.lineage_utils import update_experiment_lineage
from database.models import Experiment, ExperimentalResults
from database.models.enums import ExperimentStatus
from backend.services.result_merge_utils import update_cumulative_times_for_chain


@pytest.fixture
def db(db_session):
    """The shared Postgres test session (rolled back after each test)."""
    return db_session


_numbers = iter(range(950000, 960000))


def _make(db, experiment_id, date=datetime.date(2026, 11, 9), flush=True):
    exp = Experiment(
        experiment_id=experiment_id,
        experiment_number=next(_numbers),
        status=ExperimentStatus.ONGOING,
        date=date,
    )
    db.add(exp)
    if flush:
        db.flush()
    return exp


def test_run2_links_to_root_t_vial(db):
    root = _make(db, "SSR1_004b-t7")
    run2 = _make(db, "SSR1_004b-2-t2")
    assert run2.parent_experiment_fk == root.id
    assert run2.replicate_label == "b"
    assert run2.id_timepoint_days == 2.0


def test_run3_links_to_run2(db):
    _make(db, "SSR2_004b-t7")
    run2 = _make(db, "SSR2_004b-2-t2")
    run3 = _make(db, "SSR2_004b-3-t5")
    assert run3.parent_experiment_fk == run2.id


def test_run3_before_run2_relinks(db):
    root = _make(db, "SSR3_004b-t7")
    run3 = _make(db, "SSR3_004b-3-t5")
    assert run3.parent_experiment_fk == root.id
    run2 = _make(db, "SSR3_004b-2-t2")
    assert run2.parent_experiment_fk == root.id
    assert run3.parent_experiment_fk == run2.id


def test_rename_t2_to_run2_relinks_run3(db):
    root = _make(db, "SSR4_004b-t7")
    second = _make(db, "SSR4_004b-t2", date=datetime.date(2026, 11, 20))
    run3 = _make(db, "SSR4_004b-3-t5", date=datetime.date(2026, 11, 25))
    assert run3.parent_experiment_fk == root.id  # earliest root vial

    second.experiment_id = "SSR4_004b-2-t2"
    db.flush()  # the rename paths flush the new id before recomputing lineage
    update_experiment_lineage(db, second)
    db.flush()

    assert second.parent_experiment_fk == root.id
    assert run3.parent_experiment_fk == second.id


def test_bare_letter_root_preferred(db):
    bare = _make(db, "SSR5_001b")
    _make(db, "SSR5_001b-t7")
    run2 = _make(db, "SSR5_001b-2-t2")
    assert run2.parent_experiment_fk == bare.id


def test_earliest_root_vial_wins(db):
    t7 = _make(db, "SSR6_001b-t7", date=datetime.date(2026, 11, 9))
    _make(db, "SSR6_001b-t4", date=datetime.date(2026, 11, 12))
    run2 = _make(db, "SSR6_001b-2-t2")
    assert run2.parent_experiment_fk == t7.id


def test_treatment_combo_keeps_group_parent(db):
    stem = _make(db, "SSR7_001")
    _make(db, "SSR7_001b-t7")
    combo = _make(db, "SSR7_001b-2_Desorption")
    assert combo.parent_experiment_fk == stem.id


def test_letters_do_not_cross(db):
    b_root = _make(db, "SSR8_004b-t7")
    c_root = _make(db, "SSR8_004c-t7")
    _make(db, "SSR8_004b-2-t2")
    c2 = _make(db, "SSR8_004c-2-t2")
    assert c2.parent_experiment_fk == c_root.id
    assert c2.parent_experiment_fk != b_root.id


def test_same_flush_creation_chains(db):
    root = _make(db, "SSR9_004b-t7", flush=False)
    run2 = _make(db, "SSR9_004b-2-t2", flush=False)
    run3 = _make(db, "SSR9_004b-3-t5", flush=False)
    db.flush()
    assert run2.parent_experiment_fk == root.id
    assert run3.parent_experiment_fk == run2.id


def test_cumulative_days_follow_chain(db):
    runs = [
        (_make(db, "SSR10_004b-t7"), 7.0),
        (_make(db, "SSR10_004b-2-t2"), 2.0),
        (_make(db, "SSR10_004b-3-t5"), 5.0),
    ]
    results = []
    for exp, days in runs:
        result = ExperimentalResults(
            experiment_fk=exp.id,
            time_post_reaction_days=days,
            time_post_reaction_bucket_days=days,
            is_primary_timepoint_result=True,
        )
        db.add(result)
        results.append(result)
    db.flush()

    update_cumulative_times_for_chain(db, runs[0][0].id)

    assert [r.cumulative_time_post_reaction_days for r in results] == [7.0, 9.0, 14.0]
