"""Bulk-set each experiment's 'description' note from a two-column sheet.

Columns: experiment_id, description. Decisions (Mat, 2026-11-30):

* An experiment that already has a description is skipped unless the caller
  passes overwrite_existing=True (the page's "Replace existing descriptions"
  toggle); a replace edits the existing note in place, re-signs it to the
  uploader, and keeps the old text and author in the audit row.
* A blank description cell skips the row. It never deletes a description.
* One row per experiment: two rows resolving to one experiment (including
  spellings that normalize alike) reject the whole file, since the database
  allows one description per experiment (uq_one_description_per_experiment).

Not one of the locked parsers: a new file that writes through
backend.services.notes, modelled on timepoint_modifications.py.
"""
from __future__ import annotations

import io
from typing import Any, Dict, List, Optional, Tuple

import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from database import Experiment, ExperimentNotes, ModificationsLog
from database.models.enums import NoteType
from backend.services.notes import add_note
from backend.services.bulk_uploads._id_match import find_experiment_matches, normalize_id

EXPERIMENT_ID_ALIASES = {"experiment_id", "experiment id", "exp_id", "exp id"}
DESCRIPTION_ALIASES = {"description", "description note", "experiment description", "note"}

_EXISTS_REASON = "description already exists; turn on Replace existing descriptions to replace it"


def _resolve_col(columns: List[str], aliases: set[str]) -> Optional[str]:
    for c in columns:
        if c.strip().lower() in aliases:
            return c
    return None


def _clean_cell(val: Any) -> Optional[str]:
    """Trimmed text, or None for None, NaN, whitespace, or stringified NaN."""
    if val is None or (isinstance(val, float) and pd.isna(val)):
        return None
    text = str(val).strip()
    if not text or text.lower() == "nan":
        return None
    return text


def _read_frame(file_bytes: bytes) -> pd.DataFrame:
    if file_bytes[:2] in (b"PK", b"\xd0\xcf"):  # xlsx / xls
        return pd.read_excel(io.BytesIO(file_bytes))
    try:
        return pd.read_csv(io.BytesIO(file_bytes))
    except UnicodeDecodeError:
        # Excel's "CSV (Comma delimited)" on Windows writes cp1252, and free-text
        # descriptions carry °, µ and smart quotes; falling through to read_excel
        # reported a misleading "Excel file format cannot be determined".
        return pd.read_csv(io.BytesIO(file_bytes), encoding="cp1252")
    except Exception:
        return pd.read_excel(io.BytesIO(file_bytes))


def _existing_description(db: Session, experiment: Experiment) -> Optional[ExperimentNotes]:
    return db.execute(
        select(ExperimentNotes).where(
            ExperimentNotes.experiment_fk == experiment.id,
            ExperimentNotes.note_type == NoteType.description,
        )
    ).scalars().first()


class ExperimentDescriptionsService:
    @staticmethod
    def bulk_set_from_bytes(
        db: Session,
        file_bytes: bytes,
        overwrite_existing: bool = False,
        uploaded_by: str = "bulk_upload",
    ) -> Tuple[int, int, int, List[str], List[Dict[str, Any]]]:
        """Write one 'description' note per listed experiment.

        Returns (created, updated, skipped, errors, feedbacks). Flushes but never
        commits; the router commits or rolls back the whole file.
        """
        created = updated = skipped = 0
        errors: List[str] = []
        feedbacks: List[Dict[str, Any]] = []

        try:
            df = _read_frame(file_bytes)
        except Exception as exc:
            return 0, 0, 0, [f"Failed to read file: {exc}"], []

        df.columns = [str(c).strip() for c in df.columns]
        cols = list(df.columns)
        exp_col = _resolve_col(cols, EXPERIMENT_ID_ALIASES)
        desc_col = _resolve_col(cols, DESCRIPTION_ALIASES)
        missing = [name for name, col in (("experiment_id", exp_col), ("description", desc_col)) if not col]
        if missing:
            return 0, 0, 0, [f"Missing required columns: {', '.join(missing)}"], []

        rows: List[Tuple[int, Optional[str], Optional[str]]] = [
            (idx + 2, _clean_cell(row.get(exp_col)), _clean_cell(row.get(desc_col)))
            for idx, row in df.iterrows()
        ]

        # --- One row per experiment: reject the file before any write ---------
        first_row: Dict[str, int] = {}
        duplicates: List[str] = []
        for row_num, exp_id, _text in rows:
            if not exp_id:
                continue
            key = normalize_id(exp_id)
            if key in first_row:
                duplicates.append(f"Row {row_num}: duplicate of row {first_row[key]} ({exp_id})")
            else:
                first_row[key] = row_num
        if duplicates:
            return 0, 0, 0, [
                "File lists the same experiment more than once. "
                "Keep one row per experiment and re-upload.",
                *duplicates,
            ], []

        for row_num, exp_id, text in rows:
            if not exp_id:
                if text:
                    errors.append(f"Row {row_num}: missing experiment_id")
                continue  # a fully blank row (Excel trailing rows) is not counted

            if not text:
                skipped += 1
                feedbacks.append({"row": row_num, "experiment_id": exp_id, "status": "skipped",
                                  "reason": "blank description"})
                continue

            matches = find_experiment_matches(db, exp_id)
            if len(matches) > 1:
                candidates = ", ".join(sorted(e.experiment_id for e in matches))
                errors.append(
                    f"Row {row_num}: experiment '{exp_id}' is ambiguous - it matches "
                    f"{len(matches)} experiments: {candidates}. Use the exact experiment_id."
                )
                continue
            if not matches:
                errors.append(f"Row {row_num}: experiment '{exp_id}' not found")
                continue
            experiment = matches[0]
            canonical = experiment.experiment_id

            existing = _existing_description(db, experiment)
            if existing is None:
                add_note(db, experiment, text, note_type=NoteType.description, created_by=uploaded_by)
                db.add(ModificationsLog(
                    experiment_id=canonical,
                    experiment_fk=experiment.id,
                    modified_by=uploaded_by,
                    modification_type="create",
                    modified_table="experiment_notes",
                    old_values=None,
                    new_values={"note_type": "description", "note_text": text},
                ))
                created += 1
                feedbacks.append({"row": row_num, "experiment_id": canonical, "status": "created"})
                continue

            if not overwrite_existing:
                skipped += 1
                feedbacks.append({"row": row_num, "experiment_id": canonical, "status": "skipped",
                                  "reason": _EXISTS_REASON})
                continue

            if (existing.note_text or "").strip() == text:
                skipped += 1
                feedbacks.append({"row": row_num, "experiment_id": canonical, "status": "skipped",
                                  "reason": "unchanged"})
                continue

            old_values = {"note_id": existing.id, "note_text": existing.note_text,
                          "created_by": existing.created_by}
            existing.note_text = text
            existing.created_by = uploaded_by
            db.flush()
            db.add(ModificationsLog(
                experiment_id=canonical,
                experiment_fk=experiment.id,
                modified_by=uploaded_by,
                modification_type="update",
                modified_table="experiment_notes",
                old_values=old_values,
                new_values={"note_id": existing.id, "note_text": text, "created_by": uploaded_by},
            ))
            updated += 1
            feedbacks.append({"row": row_num, "experiment_id": canonical, "status": "updated"})

        return created, updated, skipped, errors, feedbacks
