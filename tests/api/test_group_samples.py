"""GET /api/experiments/groups/{base_id}/samples (serum group page, 2026-12-02).

Reads v_serum_group_samples with notes and ICP attached. Order: letterless /
parent series first, then letters; newest cumulative day first within a series.
"""
import datetime

from sqlalchemy import text

from database.models import Experiment, ExperimentalResults, ScalarResults
from database.models.enums import ExperimentStatus, NoteType
from database.models.experiments import ExperimentNotes
from database.models.results import ICPResults

FIELDS = {
    "result_id", "experiment_id", "group_id", "replicate_label", "series_key", "run_number",
    "is_chain", "is_variant", "is_outlier", "is_background", "in_mean",
    "time_post_reaction_days", "cumulative_day", "cumulative_day_bucket", "sample_date",
    "gc_run_date", "sample_tube_number", "h2_concentration", "h2_micromoles",
    "h2_grams_per_ton_yield", "ferrous_iron_yield_h2_pct", "final_ph",
    "final_conductivity_mS_cm", "sampling_volume_mL", "h2_to_date_grams_per_ton",
    "h2_to_date_micromoles", "fe_yield_h2_to_date_pct", "notes", "icp",
}

_numbers = iter(range(964000, 965000))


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


def _result(db, exp, days, gpt):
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
               {"g": gpt, "r": result.id})
    return result


def _seed(db, base):
    _result(db, _make(db, f"{base}a-t4"), 4.0, 9.56)
    first = None
    for exp_id, days, g in ((f"{base}b-t7", 7.0, 9.93), (f"{base}b-2-t2", 2.0, 7.47),
                            (f"{base}b-3-t5", 5.0, 1.73)):
        r = _result(db, _make(db, exp_id), days, g)
        first = first or r
    _result(db, _make(db, f"{base}-t1"), 1.0, 0.5)  # letterless vial
    db.flush()
    return first


def test_samples_shape_and_order(client, db_session, reporting_views):
    base = "GSS1_004"
    root_result = _seed(db_session, base)
    db_session.add(ExperimentNotes(
        experiment_id=f"{base}b-t7",
        experiment_fk=root_result.experiment_fk, result_id=root_result.id,
        note_type=NoteType.result_note, note_text="gas", created_by="test"))
    db_session.flush()

    resp = client.get(f"/api/experiments/groups/{base}/samples")
    assert resp.status_code == 200
    rows = resp.json()
    assert set(rows[0]) == FIELDS
    assert [r["experiment_id"] for r in rows] == [
        f"{base}-t1",
        f"{base}a-t4",
        f"{base}b-3-t5", f"{base}b-2-t2", f"{base}b-t7",
    ]
    by_id = {r["experiment_id"]: r for r in rows}
    assert round(by_id[f"{base}b-3-t5"]["h2_to_date_grams_per_ton"], 2) == 19.13
    assert by_id[f"{base}b-3-t5"]["cumulative_day"] == 14.0
    assert [n["note_text"] for n in by_id[f"{base}b-t7"]["notes"]] == ["gas"]
    assert by_id[f"{base}a-t4"]["icp"] is None


def test_samples_icp_attached(client, db_session, reporting_views):
    base = "GSS2_001"
    result = _result(db_session, _make(db_session, f"{base}a-t7"), 7.0, 1.0)
    db_session.add(ICPResults(result_id=result.id, all_elements={"fe": 11.2}))
    db_session.flush()

    rows = client.get(f"/api/experiments/groups/{base}/samples").json()
    assert rows[0]["icp"] == {"fe": 11.2}


def test_samples_404_unknown_group(client, db_session, reporting_views):
    resp = client.get("/api/experiments/groups/GSS_NOPE_999/samples")
    assert resp.status_code == 404


def test_runs_route_removed():
    from backend.api.main import app

    paths = {getattr(r, "path", "") for r in app.routes}
    assert not any(p.endswith("/groups/{base_id}/runs") for p in paths)
    assert any(p.endswith("/groups/{base_id}/samples") for p in paths)
