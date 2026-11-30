"""Tests for ExperimentDescriptionsService (bulk 'description' notes)."""
from __future__ import annotations

from sqlalchemy.orm import Session

from database import Experiment, ExperimentNotes, ModificationsLog
from database.models.enums import ExperimentStatus, NoteType
from backend.services.notes import add_note
from backend.services.bulk_uploads.experiment_descriptions import ExperimentDescriptionsService

from .excel_helpers import make_excel

HEADERS = ["experiment_id", "description"]
UPLOADER = "a@b.com"
RESEARCHER = "r@b.com"
EXISTS_REASON = "description already exists; turn on Replace existing descriptions to replace it"


def _seed(db: Session, experiment_id: str, exp_num: int, description: str | None = None) -> Experiment:
    exp = Experiment(experiment_id=experiment_id, experiment_number=exp_num, status=ExperimentStatus.ONGOING)
    db.add(exp)
    db.flush()
    if description is not None:
        add_note(db, exp, description, note_type=NoteType.description, created_by=RESEARCHER)
    return exp


def _descriptions(db: Session, exp: Experiment) -> list[ExperimentNotes]:
    return (
        db.query(ExperimentNotes)
        .filter(ExperimentNotes.experiment_fk == exp.id, ExperimentNotes.note_type == NoteType.description)
        .all()
    )


def _audit(db: Session, exp: Experiment) -> list[ModificationsLog]:
    return (
        db.query(ModificationsLog)
        .filter(ModificationsLog.experiment_fk == exp.id, ModificationsLog.modified_table == "experiment_notes")
        .all()
    )


def _run(db: Session, rows, headers=HEADERS, overwrite: bool = False):
    return ExperimentDescriptionsService.bulk_set_from_bytes(
        db, make_excel(headers, rows), overwrite_existing=overwrite, uploaded_by=UPLOADER,
    )


def test_creates_description_for_experiment_without_one(db_session: Session):
    exp = _seed(db_session, "HPHT_DESC001", 9701)

    created, updated, skipped, errors, feedbacks = _run(db_session, [["HPHT_DESC001", "Olivine + NiCl2, 200 C"]])

    assert errors == []
    assert (created, updated, skipped) == (1, 0, 0)
    assert feedbacks[0]["status"] == "created"
    assert [(n.note_type, n.note_text, n.created_by) for n in _descriptions(db_session, exp)] == [
        (NoteType.description, "Olivine + NiCl2, 200 C", UPLOADER)
    ]
    logs = _audit(db_session, exp)
    assert [log.modification_type for log in logs] == ["create"]
    assert logs[0].new_values == {"note_type": "description", "note_text": "Olivine + NiCl2, 200 C"}


def test_existing_description_skipped_without_replace(db_session: Session):
    exp = _seed(db_session, "HPHT_DESC002", 9702, description="old")

    created, updated, skipped, errors, feedbacks = _run(db_session, [["HPHT_DESC002", "new"]])

    assert errors == []
    assert (created, updated, skipped) == (0, 0, 1)
    assert feedbacks[0]["status"] == "skipped"
    assert feedbacks[0]["reason"] == EXISTS_REASON
    assert [n.note_text for n in _descriptions(db_session, exp)] == ["old"]
    assert _audit(db_session, exp) == []


def test_replace_on_overwrites_in_place_and_audits_old_author(db_session: Session):
    exp = _seed(db_session, "HPHT_DESC003", 9703, description="old")
    original_id = _descriptions(db_session, exp)[0].id

    created, updated, skipped, errors, _ = _run(db_session, [["HPHT_DESC003", "new"]], overwrite=True)

    assert errors == []
    assert (created, updated, skipped) == (0, 1, 0)
    notes = _descriptions(db_session, exp)
    assert [(n.id, n.note_text, n.created_by) for n in notes] == [(original_id, "new", UPLOADER)]
    logs = _audit(db_session, exp)
    assert [log.modification_type for log in logs] == ["update"]
    assert logs[0].old_values["note_text"] == "old"
    assert logs[0].old_values["created_by"] == RESEARCHER
    assert logs[0].new_values["note_text"] == "new"
    assert logs[0].new_values["created_by"] == UPLOADER


def test_replace_with_identical_text_is_unchanged(db_session: Session):
    exp = _seed(db_session, "HPHT_DESC004", 9704, description="same text")

    created, updated, skipped, errors, feedbacks = _run(
        db_session, [["HPHT_DESC004", "  same text "]], overwrite=True,
    )

    assert errors == []
    assert (created, updated, skipped) == (0, 0, 1)
    assert feedbacks[0]["reason"] == "unchanged"
    assert [n.created_by for n in _descriptions(db_session, exp)] == [RESEARCHER]
    assert _audit(db_session, exp) == []


def test_blank_description_skips_and_never_deletes(db_session: Session):
    e1 = _seed(db_session, "HPHT_DESC005", 9705, description="keep me")
    _seed(db_session, "HPHT_DESC006", 9706)
    _seed(db_session, "HPHT_DESC007", 9707)

    created, updated, skipped, errors, feedbacks = _run(
        db_session,
        [["HPHT_DESC005", None], ["HPHT_DESC006", "   "], ["HPHT_DESC007", "nan"]],
        overwrite=True,
    )

    assert errors == []
    assert (created, updated, skipped) == (0, 0, 3)
    assert {f["reason"] for f in feedbacks} == {"blank description"}
    assert [n.note_text for n in _descriptions(db_session, e1)] == ["keep me"]
    assert db_session.query(ExperimentNotes).filter(ExperimentNotes.note_text == "nan").count() == 0


def test_fully_blank_rows_ignored_and_missing_id_is_error(db_session: Session):
    created, updated, skipped, errors, _ = _run(db_session, [[None, "text"], [None, None]])

    assert (created, updated, skipped) == (0, 0, 0)
    assert errors == ["Row 2: missing experiment_id"]


def test_duplicate_experiment_in_file_rejected(db_session: Session):
    exp = _seed(db_session, "HPHT_DESC008", 9708)

    created, updated, skipped, errors, _ = _run(
        db_session, [["HPHT_DESC008", "first"], ["hpht-desc-8", "second"]],
    )

    assert (created, updated, skipped) == (0, 0, 0)
    assert errors[0].startswith("File lists the same experiment more than once")
    assert "Row 3: duplicate of row 2 (hpht-desc-8)" in errors
    assert _descriptions(db_session, exp) == []


def test_unknown_and_ambiguous_ids_are_errors(db_session: Session):
    db_session.add_all([
        Experiment(experiment_id="AMBDESC_1", experiment_number=8807001, status=ExperimentStatus.ONGOING),
        Experiment(experiment_id="AMBDESC_001", experiment_number=8807002, status=ExperimentStatus.ONGOING),
    ])
    db_session.flush()

    created, updated, skipped, errors, _ = _run(db_session, [["NOPE_1", "x"], ["ambdesc-01", "y"]])

    assert (created, updated, skipped) == (0, 0, 0)
    assert errors[0] == "Row 2: experiment 'NOPE_1' not found"
    assert "ambiguous" in errors[1].lower()
    assert "AMBDESC_1" in errors[1] and "AMBDESC_001" in errors[1]


def test_missing_description_column_returns_error(db_session: Session):
    created, updated, skipped, errors, _ = _run(
        db_session, [["HPHT_X", "text"]], headers=["experiment_id", "notes_text"],
    )

    assert (created, updated, skipped) == (0, 0, 0)
    assert len(errors) == 1
    assert "description" in errors[0]


def test_windows_encoded_csv_is_read(db_session: Session):
    """Excel's 'CSV (Comma delimited)' on Windows writes cp1252, not UTF-8."""
    exp = _seed(db_session, "HPHT_DESC010", 9710)
    csv_bytes = "experiment_id,description\nHPHT_DESC010,Olivine at 200 °C\n".encode("cp1252")

    created, _, _, errors, _ = ExperimentDescriptionsService.bulk_set_from_bytes(
        db_session, csv_bytes, uploaded_by=UPLOADER,
    )

    assert errors == []
    assert created == 1
    assert [n.note_text for n in _descriptions(db_session, exp)] == ["Olivine at 200 °C"]


def test_header_aliases_accepted(db_session: Session):
    exp = _seed(db_session, "HPHT_DESC009", 9709)

    created, _, _, errors, _ = _run(
        db_session, [["HPHT_DESC009", "aliased"]], headers=["Experiment ID", "Description"],
    )

    assert errors == []
    assert created == 1
    assert [n.note_text for n in _descriptions(db_session, exp)] == ["aliased"]
