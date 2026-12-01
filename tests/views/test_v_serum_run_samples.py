"""v_serum_run_samples (2026-12-01): sequential serum vial runs.

A lettered vial recrimped and re-run chains through parent_experiment_fk:
SERUM_X_004b-t7 (run 1) -> 004b-2-t2 (run 2) -> 004b-3-t5 (run 3). Each run's
H2 is incremental, so the view's running sums are the vial's H2 to date.
Destructively sampled letters (a-t4, a-t7, no -N) form no chain and have no
rows. The per-bucket rollup is unaffected.

Views are DDL created inside the test transaction (rolled back per test).
"""
import datetime

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from database import Base
from database.models import Experiment, ExperimentalResults, ScalarResults
from database.models.enums import ExperimentStatus
from backend.services.result_merge_utils import update_cumulative_times_for_chain

TEST_DB_URL = "postgresql://experiments_user:password@localhost:5432/experiments_test"


@pytest.fixture(scope="module")
def view_engine():
    engine = create_engine(TEST_DB_URL, pool_pre_ping=True)
    Base.metadata.create_all(bind=engine)
    yield engine
    Base.metadata.drop_all(bind=engine)


@pytest.fixture
def db(view_engine):
    connection = view_engine.connect()
    transaction = connection.begin()
    from database.event_listeners import _VIEWS
    for view_name, _ in _VIEWS:
        connection.execute(text(f"DROP VIEW IF EXISTS {view_name} CASCADE"))
    for _, view_sql in _VIEWS:
        connection.execute(text(view_sql))
    session = sessionmaker(bind=connection)()
    try:
        yield session
    finally:
        session.close()
        transaction.rollback()
        connection.close()


_numbers = iter(range(961000, 962000))


def _make(db, experiment_id):
    exp = Experiment(
        experiment_id=experiment_id,
        experiment_number=next(_numbers),
        status=ExperimentStatus.COMPLETED,
        date=datetime.date(2026, 11, 9),
    )
    db.add(exp)
    db.flush()
    return exp


def _result(db, exp, days, h2_gpt=None, umol=None):
    result = ExperimentalResults(
        experiment_fk=exp.id,
        time_post_reaction_days=days,
        time_post_reaction_bucket_days=days,
        cumulative_time_post_reaction_days=days,
        is_primary_timepoint_result=True,
    )
    db.add(result)
    db.flush()
    db.add(ScalarResults(result_id=result.id, measurement_date=datetime.datetime(2026, 11, 20)))
    db.flush()
    # Write the derived H2 columns directly: the calculation engine would
    # recompute them from inputs we do not seed.
    db.execute(text(
        "UPDATE scalar_results SET h2_grams_per_ton_yield = :g, h2_micromoles = :u "
        "WHERE result_id = :r"), {"g": h2_gpt, "u": umol, "r": result.id})
    return result


def _seed_chain(db, base="SRV1_004"):
    root = _make(db, f"{base}b-t7")
    run2 = _make(db, f"{base}b-2-t2")
    run3 = _make(db, f"{base}b-3-t5")
    _result(db, root, 7.0, 9.93, 10.0)
    _result(db, run2, 2.0, 7.47, 7.5)
    _result(db, run3, 5.0, 1.73, 1.7)
    update_cumulative_times_for_chain(db, root.id)
    db.flush()
    return root, run2, run3


def _rows(db, base):
    return [dict(r) for r in db.execute(text(
        "SELECT * FROM v_serum_run_samples WHERE base_experiment_id = :b "
        "ORDER BY replicate_label, cumulative_time_post_reaction_days, result_id"
    ), {"b": base}).mappings()]


def test_chain_cumulative_days_and_h2(db):
    root, run2, run3 = _seed_chain(db)
    rows = _rows(db, "SRV1_004")

    assert [r["experiment_id"] for r in rows] == [
        "SRV1_004b-t7", "SRV1_004b-2-t2", "SRV1_004b-3-t5"]
    assert [r["run_number"] for r in rows] == [1, 2, 3]
    assert {r["chain_root_id"] for r in rows} == {"SRV1_004b-t7"}
    assert {r["chain_root_fk"] for r in rows} == {root.id}
    assert {r["replicate_label"] for r in rows} == {"b"}
    assert [r["time_post_reaction_days"] for r in rows] == [7.0, 2.0, 5.0]
    assert [r["cumulative_time_post_reaction_days"] for r in rows] == [7.0, 9.0, 14.0]
    assert [r["cumulative_h2_grams_per_ton"] for r in rows] == pytest.approx([9.93, 17.40, 19.13])
    assert [r["cumulative_h2_micromoles"] for r in rows] == pytest.approx([10.0, 17.5, 19.2])
    assert rows[0]["sample_date"] is not None  # scalar measurement_date (timestamptz)


def test_column_order(db):
    _seed_chain(db)
    keys = list(db.execute(text("SELECT * FROM v_serum_run_samples LIMIT 1")).mappings().first().keys())
    assert keys == [
        "result_id", "experiment_id", "experiment_fk", "base_experiment_id", "replicate_label",
        "chain_root_fk", "chain_root_id", "run_number", "time_post_reaction_days",
        "cumulative_time_post_reaction_days", "sample_date", "h2_concentration", "h2_micromoles",
        "h2_grams_per_ton_yield", "final_ph", "cumulative_h2_micromoles",
        "cumulative_h2_grams_per_ton",
    ]


def test_null_h2_adds_zero(db):
    root = _make(db, "SRV2_004b-t7")
    run2 = _make(db, "SRV2_004b-2-t2")
    _result(db, root, 7.0, 9.93)
    _result(db, run2, 2.0, None)
    update_cumulative_times_for_chain(db, root.id)
    db.flush()
    rows = _rows(db, "SRV2_004")
    assert [r["cumulative_h2_grams_per_ton"] for r in rows] == pytest.approx([9.93, 9.93])
    assert rows[1]["h2_grams_per_ton_yield"] is None


def test_destructive_letter_has_no_rows(db):
    _seed_chain(db, base="SRV3_004")
    a4 = _make(db, "SRV3_004a-t4")
    a7 = _make(db, "SRV3_004a-t7")
    _result(db, a4, 4.0, 3.0)
    _result(db, a7, 7.0, 5.0)
    rows = _rows(db, "SRV3_004")
    assert {r["replicate_label"] for r in rows} == {"b"}
    assert len(rows) == 3


def test_destructive_only_group_has_no_rows(db):
    a4 = _make(db, "SRV4_004a-t4")
    a7 = _make(db, "SRV4_004a-t7")
    _result(db, a4, 4.0, 3.0)
    _result(db, a7, 7.0, 5.0)
    assert _rows(db, "SRV4_004") == []


def test_letters_form_separate_chains(db):
    _seed_chain(db, base="SRV5_004")
    c_root = _make(db, "SRV5_004c-t7")
    c_run2 = _make(db, "SRV5_004c-2-t2")
    _result(db, c_root, 7.0, 1.0)
    _result(db, c_run2, 2.0, 2.0)
    update_cumulative_times_for_chain(db, c_root.id)
    db.flush()
    rows = [r for r in _rows(db, "SRV5_004") if r["replicate_label"] == "c"]
    assert [r["chain_root_id"] for r in rows] == ["SRV5_004c-t7", "SRV5_004c-t7"]
    assert [r["cumulative_h2_grams_per_ton"] for r in rows] == pytest.approx([1.0, 3.0])


def test_rollup_keeps_per_bucket_rows(db):
    _seed_chain(db, base="SRV6_004")
    rollup = db.execute(text(
        "SELECT time_post_reaction_bucket_days, n_vials FROM v_results_scalar_rollup "
        "WHERE base_experiment_id = 'SRV6_004' ORDER BY time_post_reaction_bucket_days"
    )).all()
    assert [(r[0], r[1]) for r in rollup] == [(2.0, 1), (5.0, 1), (7.0, 1)]
