"""One-time cleanup: delete the junk `scalar_results` audit rows that record a
date being "changed" to the same calendar day (2026-12-07).

Background
----------
Until 2026-12-07 `ScalarResultsService.create_scalar_result_ex` rewrote every
field a re-upload carried, even when `same_stored_value` called it equal. A
Master Results sheet date arrives naive; Postgres returns the stored date
tz-aware. Assigning the naive value over the aware one made SQLAlchemy emit an
UPDATE, and the change tracker (`old != new`) logged a ModificationsLog row for
it. Every vial-day of every upload wrote one. On the 2026-12-01 production copy
195,110 of 201,127 `scalar_results` / `updated` audit rows are these no-ops; they
also flood the dashboard's Recent Activity feed. The service fix stops new ones;
this script removes the stored ones.

Rules
-----
TARGET (deleted):
    modified_table = 'scalar_results' AND modification_type = 'updated'
    AND new_values is a non-empty dict whose keys are all date fields
    (measurement_date, nmr_run_date, icp_run_date, gc_run_date, xrd_run_date)
    AND old_values holds every one of those keys, non-NULL, on the same
    calendar day (first 10 characters of the ISO string).

REPORTED ONLY, never touched:
    * kept_other_day: date-only rows where a date moved to a different day
      (or the old value was NULL / missing): real changes.
    * kept_mixed: rows whose new_values mix date keys with any other field.

Audit: no per-row snapshot (that would recreate the junk). ONE summary
ModificationsLog row: modified_by='delete_noop_date_audit_rows_026',
modification_type='delete', modified_table='modifications_log',
experiment_fk=NULL, old_values={deleted, min_id, max_id, by_month},
new_values=None. Recovery path: Azure PostgreSQL point-in-time restore
(35-day retention, scripts/azure/provision.sh).

Why this is not an Alembic migration
------------------------------------
It deletes rows, so a downgrade could not restore them; it must be audited by
a human before applying (dry run first); and it is a one-off against data, not
a schema change.

Idempotent: a second --apply finds no targets and deletes nothing (it still
writes no summary row when nothing is deleted).

Deploy order: the create_scalar_result_ex no-op fix (2026-12-07) must be live
on Azure first, otherwise the next Master Results upload recreates the rows.
Run on Azure via docs/deployment/AZURE_RUNBOOK.md R4 (App Service SSH console).

Usage
-----
    # Dry run (default): prints the report, writes nothing
    PYTHONPATH=. python database/data_migrations/delete_noop_date_audit_rows_026.py

    # Apply -- ONLY after Mat has audited the dry-run report
    PYTHONPATH=. python database/data_migrations/delete_noop_date_audit_rows_026.py --apply
"""
from __future__ import annotations

import argparse
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from sqlalchemy import delete, func, select  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from database import get_db  # noqa: E402
from database.models.experiments import ModificationsLog  # noqa: E402

SOURCE_TAG = "delete_noop_date_audit_rows_026"
DATE_FIELDS = frozenset({"measurement_date", "nmr_run_date", "icp_run_date", "gc_run_date", "xrd_run_date"})
BATCH_SIZE = 5_000


@dataclass
class Plan:
    target_ids: list[int] = field(default_factory=list)
    by_month: dict[str, int] = field(default_factory=dict)
    kept_other_day: int = 0
    kept_mixed: int = 0


def is_noop_date_row(old_values: Optional[dict], new_values: Optional[dict]) -> bool:
    """True when the row changes only date fields, each to the same calendar day."""
    if not isinstance(new_values, dict) or not new_values:
        return False
    if not set(new_values) <= DATE_FIELDS or not isinstance(old_values, dict):
        return False
    for key, new in new_values.items():
        old = old_values.get(key)
        if old is None or new is None or str(old)[:10] != str(new)[:10]:
            return False
    return True


def build_plan(db: Session) -> Plan:
    """Read-only. Everything --apply will do is decided here."""
    plan = Plan()
    rows = db.execute(
        select(ModificationsLog.id, ModificationsLog.created_at,
               ModificationsLog.old_values, ModificationsLog.new_values)
        .where(ModificationsLog.modified_table == "scalar_results",
               ModificationsLog.modification_type == "updated")
        .order_by(ModificationsLog.id)
    ).all()
    for row_id, created_at, old, new in rows:
        if is_noop_date_row(old, new):
            plan.target_ids.append(row_id)
            month = created_at.strftime("%Y-%m") if created_at else "unknown"
            plan.by_month[month] = plan.by_month.get(month, 0) + 1
        elif isinstance(new, dict) and new and set(new) & DATE_FIELDS:
            if set(new) <= DATE_FIELDS:
                plan.kept_other_day += 1
            else:
                plan.kept_mixed += 1
    return plan


def print_report(plan: Plan) -> None:
    print("## delete_noop_date_audit_rows_026 -- report\n")
    print(f"targets (deleted on --apply): {len(plan.target_ids)}")
    print(f"kept, date moved to another day: {plan.kept_other_day}")
    print(f"kept, date mixed with other fields: {plan.kept_mixed}")
    if plan.target_ids:
        print(f"target id range: {plan.target_ids[0]}..{plan.target_ids[-1]}")
    print("\nTargets by month (audit row created_at):")
    for month in sorted(plan.by_month):
        print(f"  {month}: {plan.by_month[month]}")


def apply_plan(db: Session, plan: Plan) -> int:
    """Delete every target in batches and write one summary row. Flushes, does NOT commit."""
    ids = plan.target_ids
    if not ids:
        return 0
    deleted = 0
    for start in range(0, len(ids), BATCH_SIZE):
        batch = ids[start:start + BATCH_SIZE]
        result = db.execute(
            delete(ModificationsLog)
            .where(ModificationsLog.id.in_(batch))
            .execution_options(synchronize_session=False)
        )
        deleted += result.rowcount
    db.add(ModificationsLog(
        experiment_id=None,
        experiment_fk=None,
        modified_by=SOURCE_TAG,
        modification_type="delete",
        modified_table="modifications_log",
        old_values={
            "deleted": deleted,
            "min_id": min(ids),
            "max_id": max(ids),
            "by_month": dict(sorted(plan.by_month.items())),
        },
        new_values=None,
    ))
    db.flush()
    return deleted


def _total(db: Session) -> int:
    return db.execute(select(func.count()).select_from(ModificationsLog)).scalar_one()


def main(apply: bool, db: Optional[Session] = None) -> None:
    """Dry run unless `apply`. `db` is for tests; the CLI opens its own session."""
    owns_session = db is None
    if owns_session:
        db = next(get_db())
    try:
        before = _total(db)
        plan = build_plan(db)
        print_report(plan)
        print(f"\nmodifications_log rows before: {before}")
        if not apply:
            print("\nDry run — pass --apply to commit changes.")
            return
        deleted = apply_plan(db, plan)
        db.commit()
        after = _total(db)
        remaining = len(build_plan(db).target_ids)
        # The total is informational only: the live app keeps writing audit
        # rows while this runs, so before - deleted need not equal after.
        print(f"modifications_log rows after: {after} (other activity may add rows meanwhile)")
        if deleted != len(plan.target_ids) or remaining != 0:
            print(f"WARNING: the delete was committed, but deleted {deleted} vs planned "
                  f"{len(plan.target_ids)}, and {remaining} targets remain. Re-run the dry run.",
                  file=sys.stderr)
            sys.exit(2)
        print(f"\nApplied. {deleted} audit rows deleted (matches the dry-run plan).")
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)
    finally:
        if owns_session:
            db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--apply", action="store_true", help="Commit changes (default: dry run)")
    args = parser.parse_args()
    main(apply=args.apply)
