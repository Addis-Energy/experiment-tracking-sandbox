"""Samples of one serum group (serum group page, 2026-12-02).

v_serum_group_samples holds one row per primary result of every experiment,
with its cumulative day and H2 to date (a re-run chain sums its runs; any
other vial keeps its own value). This module reads one group's rows and
attaches each result's notes and ICP elements. Read-only.
"""
from __future__ import annotations

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from backend.services.run_service import attach_notes
from database.models.results import ICPResults

# Letterless / parent series first, then letters; newest cumulative day first
# within a series (the run pages also list newest first, issue #163).
_SQL = text(
    "SELECT * FROM v_serum_group_samples WHERE group_id = :g "
    "ORDER BY replicate_label NULLS FIRST, series_key, "
    "cumulative_day DESC NULLS LAST, result_id DESC"
)


def group_samples(db: Session, base_id: str) -> list[dict]:
    """The group's sample rows with ``notes`` and ``icp`` (element -> ppm, or None)."""
    rows = [dict(r) for r in db.execute(_SQL, {"g": base_id}).mappings()]
    for row in rows:
        row.pop("experiment_fk", None)
    rows = attach_notes(db, rows)
    icp_by_result: dict[int, dict] = {}
    ids = [r["result_id"] for r in rows]
    if ids:
        for result_id, elements in db.execute(
            select(ICPResults.result_id, ICPResults.all_elements)
            .where(ICPResults.result_id.in_(ids))
            .order_by(ICPResults.id)
        ):
            if elements:
                icp_by_result.setdefault(result_id, dict(elements))
    for row in rows:
        row["icp"] = icp_by_result.get(row["result_id"])
    return rows
