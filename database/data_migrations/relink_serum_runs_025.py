"""Data migration 025 — Chain existing sequential serum runs (2026-12-01).

What it does
------------
A lettered ``-N`` run (e.g. ``SERUM_Dissolution_004b-3-t5``, a vial decrimped
and recrimped with a fresh septum) now chains to the previous run of its
letter, else the letter's root vial (``database/lineage_utils.py::
find_letter_run_parent``). Rows created before that rule have no parent
(when the letter has no bare ``<stem><letter>`` row) or point at the letter
itself instead of the previous run. This script re-runs lineage on every
lettered run without a treatment, then recomputes cumulative times once per
touched series.

No schema changes. Dry run by default; nothing is committed without --apply.

How to run (project root, Windows)::

    .venv\\Scripts\\python database/data_migrations/relink_serum_runs_025.py
    .venv\\Scripts\\python database/data_migrations/relink_serum_runs_025.py --apply
"""

import os
import sys

project_root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
if project_root not in sys.path:
    sys.path.insert(0, project_root)

from sqlalchemy.orm import Session  # noqa: E402

from database.lineage_utils import parse_experiment_id, update_experiment_lineage  # noqa: E402
from database.models.experiments import Experiment  # noqa: E402
from backend.services.result_merge_utils import update_cumulative_times_for_chain  # noqa: E402


def relink_serum_runs(db: Session, dry_run: bool = True) -> dict:
    """Re-chain lettered sequential runs and recompute their series' cumulative times.

    Returns ``relinked`` (experiment_id, old parent experiment_id, new parent
    experiment_id) for every run whose parent changed, and
    ``chains_recalculated`` (number of base IDs recomputed). Commits only when
    ``dry_run`` is False; a dry run does the work inside a SAVEPOINT and rolls
    back only that, so it never discards the caller's other pending work.
    """
    savepoint = db.begin_nested()
    runs = []
    for exp in (
        db.query(Experiment)
        .filter(Experiment.replicate_label.isnot(None))
        .order_by(Experiment.id)
    ):
        _base, seq, treat, _letter = parse_experiment_id(exp.experiment_id)
        if seq is not None and treat is None:
            runs.append(exp)

    before = {exp.id: exp.parent.experiment_id if exp.parent else None for exp in runs}
    for exp in runs:
        update_experiment_lineage(db, exp)
    db.flush()

    relinked = []
    for exp in runs:
        db.refresh(exp, attribute_names=["parent"])
        new_parent = exp.parent.experiment_id if exp.parent else None
        if new_parent != before[exp.id]:
            relinked.append((exp.experiment_id, before[exp.id], new_parent))

    series = {}
    for exp in runs:
        series.setdefault(exp.base_experiment_id, exp.id)
    for anchor_id in series.values():
        update_cumulative_times_for_chain(db, anchor_id)

    db.flush()
    if dry_run:
        savepoint.rollback()
    else:
        savepoint.commit()
        db.commit()
    return {"relinked": relinked, "chains_recalculated": len(series)}


def main(apply: bool) -> None:
    from database import SessionLocal

    db = SessionLocal()
    try:
        summary = relink_serum_runs(db, dry_run=not apply)
    finally:
        db.close()
    mode = "APPLIED" if apply else "DRY RUN (nothing committed; pass --apply)"
    print(f"relink_serum_runs_025 — {mode}")
    for experiment_id, old, new in summary["relinked"]:
        print(f"  {experiment_id}: {old} -> {new}")
    print(f"Runs relinked: {len(summary['relinked'])}")
    print(f"Series recalculated: {summary['chains_recalculated']}")


if __name__ == "__main__":
    main(apply="--apply" in sys.argv)
