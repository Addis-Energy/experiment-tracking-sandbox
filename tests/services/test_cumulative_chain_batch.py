"""2026-12-07: recompute cumulative times once per lineage chain.

The Master Results upload used to run `update_cumulative_times_for_chain`
after every vial-day (4 queries each, 3,748 on the v5 tracker). It now
defers with `_defer_chain_update` and calls `update_cumulative_times_for_chains`
once after its row loop.
"""
from __future__ import annotations

from contextlib import contextmanager

from sqlalchemy import event
from sqlalchemy.engine import Engine

from backend.services.result_merge_utils import (
    update_cumulative_times_for_chain,
    update_cumulative_times_for_chains,
)
from backend.services.scalar_results_service import ScalarResultsService
from database.models.enums import ExperimentStatus
from database.models.experiments import Experiment
from database.models.results import ExperimentalResults

MAX_TIME_SQL = "max(experimental_results.time_post_reaction_days)"


@contextmanager
def count_queries():
    statements: list[str] = []

    def _record(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(Engine, "before_cursor_execute", _record)
    try:
        yield statements
    finally:
        event.remove(Engine, "before_cursor_execute", _record)


def _chain(db, base: str, start: int, depth: int) -> list[Experiment]:
    """base, base-2, base-3 ... each the child of the one before, each with
    results at days 1 and 4."""
    chain: list[Experiment] = []
    for level in range(depth):
        experiment_id = base if level == 0 else f"{base}-{level + 1}"
        exp = Experiment(experiment_id=experiment_id, experiment_number=start + level,
                         status=ExperimentStatus.ONGOING, base_experiment_id=base,
                         parent_experiment_fk=chain[-1].id if chain else None)
        db.add(exp)
        db.flush()
        for day in (1.0, 4.0):
            db.add(ExperimentalResults(experiment_fk=exp.id, time_post_reaction_days=day,
                                       time_post_reaction_bucket_days=day,
                                       is_primary_timepoint_result=True))
        chain.append(exp)
    db.flush()
    return chain


def _cumulative(db, exp: Experiment) -> list[float]:
    return sorted(
        r.cumulative_time_post_reaction_days
        for r in db.query(ExperimentalResults).filter_by(experiment_fk=exp.id)
    )


def _null_cumulative(db, exps: list[Experiment]) -> None:
    for r in db.query(ExperimentalResults).filter(
        ExperimentalResults.experiment_fk.in_([e.id for e in exps])
    ):
        r.cumulative_time_post_reaction_days = None
    db.flush()


def test_chains_helper_recomputes_each_chain_once(db_session):
    one = _chain(db_session, "HPHT_CB_001", 9302000, 3)
    two = _chain(db_session, "HPHT_CB_002", 9302100, 2)
    everything = one + two

    # Reference values from the per-experiment function.
    for chain in (one, two):
        update_cumulative_times_for_chain(db_session, chain[0].id)
    expected = {e.id: _cumulative(db_session, e) for e in everything}

    _null_cumulative(db_session, everything)
    db_session.expire_all()
    with count_queries() as statements:
        n = update_cumulative_times_for_chains(db_session, [e.id for e in everything])

    assert n == 2
    assert {e.id: _cumulative(db_session, e) for e in everything} == expected
    assert expected[one[2].id] == [9.0, 12.0]  # 4 + 4 + day
    assert len([s for s in statements if MAX_TIME_SQL in s]) == 2


def test_chains_helper_empty_input_runs_no_query(db_session):
    with count_queries() as statements:
        assert update_cumulative_times_for_chains(db_session, []) == 0
    assert statements == []


def test_defer_key_skips_chain_recompute(db_session):
    exp = Experiment(experiment_id="HPHT_CB_003", experiment_number=9302200)
    db_session.add(exp)
    db_session.flush()

    with count_queries() as statements:
        upsert = ScalarResultsService.create_scalar_result_ex(
            db_session, "HPHT_CB_003",
            {"time_post_reaction": 7.0, "final_ph": 7.0, "_defer_chain_update": True},
        )
    assert not [s for s in statements if MAX_TIME_SQL in s]
    result = upsert.experimental_result
    assert result.cumulative_time_post_reaction_days is None

    update_cumulative_times_for_chains(db_session, [exp.id])
    assert result.cumulative_time_post_reaction_days == 7.0
