"""v_serum_group_samples (2026-12-02): every primary result of a serum group.

H2 to date: a re-run chain (004b-t7 -> 004b-2-t2 -> 004b-3-t5) sums its runs;
any other vial is already "to date" (destructive sampling) and keeps its own
value; a treatment variant gets NULL. Cumulative day walks only the letter's
chain, never the group parent. See docs/superpowers/specs/2026-12-02-serum-
group-page-design.md.

Views are DDL created inside the test transaction (rolled back per test).
"""
import datetime

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from database import Base
from database.experiment_id_parser import parse_lineage_fields, split_timepoint_token
from database.models import Experiment, ExperimentalResults, ScalarResults
from database.models.enums import ExperimentStatus
from backend.services.result_merge_utils import normalize_timepoint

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


_numbers = iter(range(963000, 964000))


def _make(db, experiment_id, **flags):
    exp = Experiment(
        experiment_id=experiment_id,
        experiment_number=next(_numbers),
        status=ExperimentStatus.COMPLETED,
        date=datetime.date(2026, 11, 9),
        **flags,
    )
    db.add(exp)
    db.flush()
    return exp


def _result(db, exp, days, gpt=None, umol=None, fe=None):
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
    # Derived columns written directly: the calculation engine would recompute
    # them from inputs these tests do not seed.
    db.execute(text(
        "UPDATE scalar_results SET h2_grams_per_ton_yield = :g, h2_micromoles = :u, "
        "ferrous_iron_yield_h2_pct = :f WHERE result_id = :r"),
        {"g": gpt, "u": umol, "f": fe, "r": result.id})
    return result


def _rows(db, group_id):
    return db.execute(text(
        "SELECT * FROM v_serum_group_samples WHERE group_id = :g ORDER BY experiment_id, result_id"
    ), {"g": group_id}).mappings().all()


def _by_id(rows):
    return {r["experiment_id"]: r for r in rows}


def _seed_004(db, base):
    a = _make(db, f"{base}a-t4")
    _result(db, a, 4.0, 9.56, 3.0)
    for letter, values in (("b", (9.93, 7.47, 1.73)), ("c", (10.18, 6.62, 2.67))):
        root = _make(db, f"{base}{letter}-t7")
        run2 = _make(db, f"{base}{letter}-2-t2")
        run3 = _make(db, f"{base}{letter}-3-t5")
        for exp, days, g in ((root, 7.0, values[0]), (run2, 2.0, values[1]), (run3, 5.0, values[2])):
            _result(db, exp, days, g, g / 3)
    db.flush()


def test_mixed_group_004_shape(db):
    base = "SGV1_004"
    _seed_004(db, base)
    rows = _by_id(_rows(db, base))
    got = {k: (r["cumulative_day"], r["h2_to_date_grams_per_ton"]) for k, r in rows.items()}
    assert got[f"{base}a-t4"] == pytest.approx((4.0, 9.56), abs=0.01)
    assert got[f"{base}b-t7"] == pytest.approx((7.0, 9.93), abs=0.01)
    assert got[f"{base}b-2-t2"] == pytest.approx((9.0, 17.40), abs=0.01)
    assert got[f"{base}b-3-t5"] == pytest.approx((14.0, 19.13), abs=0.01)
    assert got[f"{base}c-2-t2"] == pytest.approx((9.0, 16.80), abs=0.01)
    assert got[f"{base}c-3-t5"] == pytest.approx((14.0, 19.47), abs=0.01)
    assert [rows[f"{base}b{s}"]["run_number"] for s in ("-t7", "-2-t2", "-3-t5")] == [1, 2, 3]
    assert rows[f"{base}a-t4"]["run_number"] is None
    assert rows[f"{base}a-t4"]["is_chain"] is False
    assert rows[f"{base}b-3-t5"]["is_chain"] is True
    assert rows[f"{base}b-2-t2"]["series_key"] == "b"
    assert rows[f"{base}b-2-t2"]["h2_to_date_micromoles"] == pytest.approx((9.93 + 7.47) / 3, abs=0.01)


def test_destructive_letters_use_own_values(db):
    base = "SGV2_001"
    for days, g in ((1.0, 1.0), (3.0, 2.0), (7.0, 3.0)):
        _result(db, _make(db, f"{base}a-t{int(days)}"), days, g)
    rows = _rows(db, base)
    assert [(r["cumulative_day"], r["h2_to_date_grams_per_ton"]) for r in
            sorted(rows, key=lambda r: r["cumulative_day"])] == [(1.0, 1.0), (3.0, 2.0), (7.0, 3.0)]
    assert all(r["run_number"] is None and r["is_chain"] is False for r in rows)


def test_letterless_t_set_is_one_series(db):
    base = "SGV3_002"
    for d in (1, 3, 7):
        _result(db, _make(db, f"{base}-t{d}"), float(d), 1.0)
    rows = _rows(db, base)
    assert len(rows) == 3
    assert {r["series_key"] for r in rows} == {base}


def test_variant_has_null_to_date(db):
    base = "SGV4_001"
    _make(db, base)
    _result(db, _make(db, f"{base}a-t7"), 7.0, 5.0)
    variant = _make(db, f"{base}a-2_Desorption")
    _result(db, variant, 2.0, 0.4)
    row = _by_id(_rows(db, base))[f"{base}a-2_Desorption"]
    assert row["is_variant"] is True
    assert row["in_mean"] is False
    assert row["h2_to_date_grams_per_ton"] is None
    assert row["h2_to_date_micromoles"] is None
    assert row["h2_grams_per_ton_yield"] == pytest.approx(0.4)


def test_outlier_and_background_in_mean(db):
    base = "SGV5_001"
    _result(db, _make(db, f"{base}a-t7"), 7.0, 1.0)
    _result(db, _make(db, f"{base}b-t7", is_outlier=True), 7.0, 1.0)
    _result(db, _make(db, f"{base}c-t7", is_background=True), 7.0, 1.0)
    rows = _by_id(_rows(db, base))
    assert rows[f"{base}a-t7"]["in_mean"] is True
    assert rows[f"{base}b-t7"]["in_mean"] is False
    assert rows[f"{base}c-t7"]["in_mean"] is False

    only_bkg = "SGV6_001"
    _result(db, _make(db, f"{only_bkg}a-t7", is_background=True), 7.0, 1.0)
    _result(db, _make(db, f"{only_bkg}b-t7", is_background=True), 7.0, 1.0)
    assert all(r["in_mean"] for r in _rows(db, only_bkg))


def test_group_parent_time_does_not_shift_x(db):
    base = "SGV7_004"
    stem = _make(db, base)
    _result(db, stem, 30.0, 1.0)
    root = _make(db, f"{base}b-t7")
    run2 = _make(db, f"{base}b-2-t2")
    _result(db, root, 7.0, 2.0)
    _result(db, run2, 2.0, 3.0)
    rows = _by_id(_rows(db, base))
    assert rows[f"{base}b-t7"]["cumulative_day"] == pytest.approx(7.0)
    assert rows[f"{base}b-2-t2"]["cumulative_day"] == pytest.approx(9.0)
    assert rows[base]["series_key"] == base


def test_bucket_matches_normalize_timepoint(db):
    base = "SGV8_004"
    root = _make(db, f"{base}b-t7")
    run2 = _make(db, f"{base}b-2-t2")
    _result(db, root, 5.00004, 1.0)
    _result(db, run2, 2.0, 1.0)
    rows = _by_id(_rows(db, base))
    assert rows[f"{base}b-2-t2"]["cumulative_day_bucket"] == pytest.approx(normalize_timepoint(7.00004))
    assert rows[f"{base}b-t7"]["cumulative_day_bucket"] == pytest.approx(normalize_timepoint(5.00004))


def test_chain_missing_value_is_null_not_carried(db):
    """Final review #1: a run with no H2 (pH only, GC pending) and a chain with
    no Fe yield must give NULL to-date, never 0 or the previous run's sum."""
    base = "SGV10_004"
    root = _make(db, f"{base}b-t7")
    run2 = _make(db, f"{base}b-2-t2")
    run3 = _make(db, f"{base}b-3-t5")
    _result(db, root, 7.0, 9.93, 3.3)
    _result(db, run2, 2.0, None, None)
    _result(db, run3, 5.0, 1.73, 0.6)
    rows = _by_id(_rows(db, base))
    assert rows[f"{base}b-2-t2"]["h2_to_date_grams_per_ton"] is None
    assert rows[f"{base}b-2-t2"]["h2_to_date_micromoles"] is None
    # An earlier gap still carries forward as 0: run 3 = 9.93 + 0 + 1.73.
    assert rows[f"{base}b-3-t5"]["h2_to_date_grams_per_ton"] == pytest.approx(11.66, abs=0.01)
    assert all(r["fe_yield_h2_to_date_pct"] is None for r in rows.values())


def test_run_with_two_results_is_not_double_counted(db):
    """Final review #2: within one run the headspace accumulates, so only an
    ancestor's last (max-time) reading counts toward later runs, and a run's
    own earlier reading is not added to its later one."""
    base = "SGV11_004"
    root = _make(db, f"{base}b-t7")
    run2 = _make(db, f"{base}b-2-t2")
    _result(db, root, 4.0, 5.0)
    _result(db, root, 7.0, 9.0)
    _result(db, run2, 2.0, 3.0)
    rows = sorted(_rows(db, base), key=lambda r: r["cumulative_day"])
    assert [(r["cumulative_day"], r["h2_to_date_grams_per_ton"]) for r in rows] == [
        (4.0, pytest.approx(5.0)), (7.0, pytest.approx(9.0)), (9.0, pytest.approx(12.0)),
    ]


def test_letterless_rerun_chains_to_the_stem(db):
    """Final review #3: a letterless -N (SERUM_JW_010-2) is a re-run of the stem,
    as with HPHT segments: it chains, sums, and shares the stem's series."""
    base = "SGV12_010"
    stem = _make(db, base)
    run2 = _make(db, f"{base}-2")
    _result(db, stem, 7.0, 4.0)
    _result(db, run2, 3.0, 1.5)
    rows = _by_id(_rows(db, base))
    assert rows[f"{base}-2"]["is_chain"] is True
    assert rows[f"{base}-2"]["run_number"] == 2
    assert rows[base]["run_number"] == 1
    assert rows[f"{base}-2"]["cumulative_day"] == pytest.approx(10.0)
    assert rows[f"{base}-2"]["h2_to_date_grams_per_ton"] == pytest.approx(5.5)
    assert rows[f"{base}-2"]["series_key"] == base


@pytest.mark.parametrize("experiment_id", [
    "SGV9_001a", "SGV9_001a-2-t2", "SGV9_001a-2_Desorption", "SGV9_Dissolution_Exp2",
    "SGV9_pH_002-t3", "SGV9_pH_002",
])
def test_is_variant_agrees_with_parser(db, experiment_id):
    exp = _make(db, experiment_id)
    _result(db, exp, 1.0, 1.0)
    row = db.execute(text(
        "SELECT is_variant FROM v_serum_group_samples WHERE experiment_id = :e"
    ), {"e": experiment_id}).scalar_one()
    expected = parse_lineage_fields(split_timepoint_token(experiment_id)[0])[2] is not None
    assert row is expected


def test_columns_in_documented_order(db):
    cols = list(db.execute(text("SELECT * FROM v_serum_group_samples LIMIT 0")).keys())
    assert cols == [
        "result_id", "experiment_id", "experiment_fk", "group_id", "replicate_label", "series_key",
        "run_number", "is_chain", "is_variant", "is_outlier", "is_background", "in_mean",
        "time_post_reaction_days", "cumulative_day", "cumulative_day_bucket", "sample_date",
        "gc_run_date", "sample_tube_number", "h2_concentration", "h2_micromoles",
        "h2_grams_per_ton_yield", "ferrous_iron_yield_h2_pct", "final_ph",
        "final_conductivity_mS_cm", "sampling_volume_mL", "h2_to_date_grams_per_ton",
        "h2_to_date_micromoles", "fe_yield_h2_to_date_pct",
    ]
