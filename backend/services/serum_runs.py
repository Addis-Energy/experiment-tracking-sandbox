"""Sequential serum vial runs (2026-12-01).

A lettered vial recrimped and re-run (SERUM_X_004b-t7 -> 004b-2-t2 -> 004b-3-t5)
forms a chain through parent_experiment_fk. v_serum_run_samples holds one row
per primary result of each chain with the running H2 sums. Read-only.
"""
from __future__ import annotations

from typing import Mapping

from sqlalchemy import text
from sqlalchemy.orm import Session


def run_rows(db: Session, base_id: str) -> list[Mapping]:
    """The group's run rows, ordered by letter, cumulative day, result id.
    Empty when the group has no chain of two or more runs."""
    return list(db.execute(text(
        "SELECT * FROM v_serum_run_samples WHERE base_experiment_id = :b "
        "ORDER BY replicate_label, cumulative_time_post_reaction_days, result_id"
    ), {"b": base_id}).mappings())
