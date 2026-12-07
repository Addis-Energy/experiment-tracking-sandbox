"""2026-12-07: unchanged upload values must not be rewritten or audited.

A Master Results re-upload carries naive sheet dates; Postgres returns the
stored dates tz-aware. Rewriting an equal-day date made SQLAlchemy emit an
UPDATE and `create_scalar_result_ex` log a ModificationsLog row for it on
every upload (195k junk audit rows on the 2026-12-01 production copy).
"""
from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime

from sqlalchemy import event
from sqlalchemy.engine import Engine

from backend.services.scalar_results_service import ScalarResultsService
from database.models.conditions import ExperimentalConditions
from database.models.experiments import Experiment, ModificationsLog
from database.models.results import ExperimentalResults, ScalarResults

DATES = {
    "measurement_date": datetime(2026, 10, 7),
    "gc_run_date": datetime(2026, 10, 13),
}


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


def _seed(db, experiment_id: str, number: int) -> Experiment:
    exp = Experiment(experiment_id=experiment_id, experiment_number=number)
    db.add(exp)
    db.flush()
    db.add(ExperimentalConditions(
        experiment_fk=exp.id, experiment_id=exp.experiment_id, experiment_type="HPHT",
        rock_mass_g=10.0, water_volume_mL=100.0,
    ))
    db.flush()
    ScalarResultsService.create_scalar_result_ex(
        db, experiment_id, {"time_post_reaction": 7.0, **DATES, "final_ph": 7.0},
    )
    db.flush()
    db.expire_all()  # stored dates reload tz-aware, as in production
    return exp


def _log_count(db, exp: Experiment) -> int:
    return db.query(ModificationsLog).filter_by(experiment_fk=exp.id).count()


def _scalar_updates(statements: list[str]) -> list[str]:
    return [s for s in statements if s.lstrip().upper().startswith("UPDATE SCALAR_RESULTS")]


def _stored(db, exp: Experiment) -> ScalarResults:
    db.expire_all()
    return (
        db.query(ScalarResults).join(ExperimentalResults)
        .filter(ExperimentalResults.experiment_fk == exp.id).one()
    )


def test_same_dates_fill_blanks_write_nothing(db_session):
    exp = _seed(db_session, "HPHT_NOOP1", 9301001)
    before = _log_count(db_session, exp)
    with count_queries() as statements:
        upsert = ScalarResultsService.create_scalar_result_ex(
            db_session, exp.experiment_id,
            {"time_post_reaction": 7.0, **DATES, "final_ph": 7.0, "_fill_blanks_only": True},
        )
        db_session.flush()
    assert upsert.fields_updated == []
    assert upsert.conflicts == []
    assert _log_count(db_session, exp) == before
    assert _scalar_updates(statements) == []


def test_same_dates_without_flag_write_nothing(db_session):
    exp = _seed(db_session, "HPHT_NOOP2", 9301002)
    before = _log_count(db_session, exp)
    with count_queries() as statements:
        upsert = ScalarResultsService.create_scalar_result_ex(
            db_session, exp.experiment_id,
            {"time_post_reaction": 7.0, **DATES, "final_ph": 7.0},
        )
        db_session.flush()
    assert upsert.fields_updated == []
    assert _log_count(db_session, exp) == before
    assert _scalar_updates(statements) == []


def test_changed_date_is_still_written_and_logged(db_session):
    exp = _seed(db_session, "HPHT_NOOP3", 9301003)
    before = _log_count(db_session, exp)
    upsert = ScalarResultsService.create_scalar_result_ex(
        db_session, exp.experiment_id,
        {"time_post_reaction": 7.0, "measurement_date": datetime(2026, 10, 8)},
    )
    db_session.flush()
    assert "measurement_date" in upsert.fields_updated
    assert _stored(db_session, exp).measurement_date.date() == datetime(2026, 10, 8).date()
    assert _log_count(db_session, exp) == before + 1


def test_overwrite_same_date_is_not_rewritten_but_blank_still_clears(db_session):
    exp = _seed(db_session, "HPHT_NOOP4", 9301004)
    with count_queries() as statements:
        upsert = ScalarResultsService.create_scalar_result_ex(
            db_session, exp.experiment_id,
            {
                "time_post_reaction": 7.0, **DATES,
                "_overwrite": True,
                "_sheet_fields": frozenset({"measurement_date", "gc_run_date", "final_ph"}),
            },
        )
        db_session.flush()
    assert upsert.fields_updated == ["final_ph"]
    assert _stored(db_session, exp).final_ph is None
    assert not any("measurement_date" in s for s in _scalar_updates(statements))
