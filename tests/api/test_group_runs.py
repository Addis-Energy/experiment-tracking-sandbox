"""GET /api/experiments/groups/{base_id}/runs (sequential serum runs, 2026-12-01).

Reads v_serum_run_samples: one row per primary result of each letter's run
chain, ordered by letter, cumulative day, result id.
"""
import datetime

import pytest
from sqlalchemy import text

from database.models import Experiment, ExperimentalResults, ScalarResults
from database.models.enums import ExperimentStatus
from backend.services.result_merge_utils import update_cumulative_times_for_chain

FIELDS = {
    "result_id", "experiment_id", "base_experiment_id", "replicate_label", "chain_root_id",
    "run_number", "time_post_reaction_days", "cumulative_time_post_reaction_days",
    "sample_date", "h2_concentration", "h2_micromoles", "h2_grams_per_ton_yield", "final_ph",
    "cumulative_h2_micromoles", "cumulative_h2_grams_per_ton",
}

_numbers = iter(range(962000, 963000))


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


def _result(db, exp, days, h2_gpt):
    result = ExperimentalResults(
        experiment_fk=exp.id,
        time_post_reaction_days=days,
        time_post_reaction_bucket_days=days,
        cumulative_time_post_reaction_days=days,
        is_primary_timepoint_result=True,
    )
    db.add(result)
    db.flush()
    db.add(ScalarResults(result_id=result.id))
    db.flush()
    db.execute(text("UPDATE scalar_results SET h2_grams_per_ton_yield = :g WHERE result_id = :r"),
               {"g": h2_gpt, "r": result.id})
    return result


def _chain(db, base, letter, gpts):
    ids = [f"{base}{letter}-t7", f"{base}{letter}-2-t2", f"{base}{letter}-3-t5"]
    exps = [_make(db, i) for i in ids]
    for exp, days, g in zip(exps, (7.0, 2.0, 5.0), gpts):
        _result(db, exp, days, g)
    update_cumulative_times_for_chain(db, exps[0].id)
    db.flush()
    return exps


def test_runs_shape_and_order(client, db_session, reporting_views):
    # c inserted before b: the route orders by letter, then cumulative day.
    _chain(db_session, "GRR1_004", "c", (1.0, 2.0, 3.0))
    _chain(db_session, "GRR1_004", "b", (9.93, 7.47, 1.73))

    resp = client.get("/api/experiments/groups/GRR1_004/runs")
    assert resp.status_code == 200
    body = resp.json()
    assert len(body) == 6
    assert set(body[0]) == FIELDS
    assert [r["replicate_label"] for r in body] == ["b", "b", "b", "c", "c", "c"]
    assert [r["run_number"] for r in body] == [1, 2, 3, 1, 2, 3]
    assert [r["cumulative_time_post_reaction_days"] for r in body] == [7, 9, 14, 7, 9, 14]
    assert [r["chain_root_id"] for r in body[:3]] == ["GRR1_004b-t7"] * 3
    assert [r["cumulative_h2_grams_per_ton"] for r in body[:3]] == pytest.approx([9.93, 17.40, 19.13])
    assert [r["cumulative_h2_grams_per_ton"] for r in body[3:]] == pytest.approx([1.0, 3.0, 6.0])


def test_runs_unknown_group_404(client, db_session, reporting_views):
    resp = client.get("/api/experiments/groups/GRR_NOPE_999/runs")
    assert resp.status_code == 404


def test_runs_empty_without_chains(client, db_session, reporting_views):
    for exp_id, days in (("GRR2_004a-t4", 4.0), ("GRR2_004a-t7", 7.0)):
        _result(db_session, _make(db_session, exp_id), days, 1.0)

    resp = client.get("/api/experiments/groups/GRR2_004/runs")
    assert resp.status_code == 200
    assert resp.json() == []
