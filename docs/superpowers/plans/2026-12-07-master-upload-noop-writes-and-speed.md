# Master Results Upload: No-op Writes, Speed-ups, Audit Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop Master Results uploads from writing unchanged dates and junk audit rows, roughly halve the upload's SQL round trips, and remove the ~195k junk audit rows already stored.

**Architecture:** Three independent fixes. (1) `create_scalar_result_ex` skips a field write when `same_stored_value` says the incoming value equals the stored one. (2) The Master parser opts out of the per-row cumulative-time recompute with a new `_defer_chain_update` control key and recomputes each lineage chain once after its row loop; the scalar service also stops looking up a timepoint's candidate rows twice. (3) A dry-run-by-default data migration deletes the existing same-day, date-only `scalar_results` audit rows.

**Tech Stack:** Python 3.11+, SQLAlchemy 2.x ORM, PostgreSQL, pytest.

**Spec:** None separate. The decisions come from the 2026-12-07 session (Mat): the Background section below records the measurements and the sign-offs.

## Background (measured 2026-12-07)

- `docs/sample_data/Master_Results_Tracker_v5.xlsx` (937 vial-days written), run against the local dev DB with rollback: **13,068 queries** (~14 per vial-day), 18.7 s local; the same upload took **167 s on Azure** (single worker, burstable tiers), close to Azure's ~230 s request limit.
- Per vial-day: `update_cumulative_times_for_chain` 4 queries (3,748 total); `find_timepoint_candidates` twice (1,874); a same-day date UPDATE plus a `modifications_log` INSERT on ~all updated rows (~1,800).
- Bug: `scalar_results_service.py:198-206` writes the incoming value even when `same_stored_value(stored, incoming)` is true. A naive sheet date replacing a tz-aware stored date on the same day makes SQLAlchemy emit an UPDATE, and line 214 (`old_val != new_val`, naive vs aware) records it, so a `ModificationsLog` row is written. The dev DB (prod copy to 2026-12-01) holds **195,110 of 201,127** `scalar_results` / `updated` audit rows that are same-day date-only no-ops. They also flood the dashboard's Recent Activity feed (`dashboard.py:334`, last 20 log rows).
- **Sign-offs (Mat, 2026-12-07):** edit the locked `backend/services/bulk_uploads/master_bulk_upload.py` for the deferred chain recompute (Task 3); delete the junk audit rows in production via a data migration (Task 5).

## Global Constraints

- `backend/services/bulk_uploads/master_bulk_upload.py` is locked: the ONLY permitted edits are the ones in Task 3. Preserve every property in `docs/LOCKED_COMPONENTS.md` footnotes ², ⁵, ⁶, ⁸ (per-vial-day SAVEPOINT, merge rules, notes mirror, fill-blanks).
- `_id_match.py` is locked and is NOT edited (its 77 fallback full-table scans are out of scope).
- `database/models/` is not touched. No Alembic migration.
- Other callers of `create_scalar_result_ex` (`scalar_results.py` bulk parser, `bulk_create_scalar_results_ex`, tests) keep their per-row cumulative recompute: the new key defaults to off.
- Never run two pytest processes at once (shared `experiments_test` DB). Run pytest with `.venv\Scripts\python.exe -m pytest`.
- Lint changed Python with `.venv\Scripts\python.exe -m flake8 --max-line-length=120`; the count must not exceed develop's for the same files.
- Commits: inline format `[fix] <imperative, <50 chars>` with `- Tests added:` / `- Docs updated:` lines and the Co-Authored-By trailer; use `git commit -F <scratchpad file>`.

## Review Focus

1. An OVERWRITE=TRUE row carrying the same dates: must also produce no UPDATE and no audit row, while a blank declared cell on an overwrite still clears (Task 1 test `test_overwrite_same_date_is_not_rewritten_but_blank_still_clears`).
2. A vial-day whose SAVEPOINT rolls back must not stop the rest of its chain from getting correct cumulative times (Task 3 test `test_failed_row_does_not_block_chain_recompute`).
3. A dry run (`dry_run=true`) must still report the same counts. The deferred recompute runs inside the transaction the router rolls back (Task 3 test `test_deferred_recompute_matches_per_row_result` covers correctness; dry-run rollback is unchanged router behaviour).
4. An audit row that mixes a same-day date with a real field change, or whose date moved to a different day, must survive the cleanup (Task 5 test `test_build_plan_keeps_real_changes`).
5. A brand-new vial-day (created, not updated) must still become the primary timepoint row when the duplicate lookup is removed (Task 4 test `test_new_row_is_primary_without_second_lookup`).

---

### Task 0: Branch and commit this plan

- [ ] **Step 1:** From a clean `develop`: `git checkout -b fix/master-upload-noop-and-speed develop`
- [ ] **Step 2:** `git add docs/superpowers/plans/2026-12-07-master-upload-noop-writes-and-speed.md` and commit `[chore] Add master upload speed-up plan`.

### Task 1: Skip no-op field writes in `create_scalar_result_ex`

**Files:**
- Modify: `backend/services/scalar_results_service.py:183-206` (both branches of the update path)
- Test: `tests/services/test_scalar_noop_writes.py` (create)

**Interfaces:**
- Consumes: `same_stored_value(stored, incoming) -> bool` (same file, unchanged).
- Produces: unchanged `ScalarUpsertResult`; `fields_updated` is now empty when every incoming value equals the stored one.

- [ ] **Step 1: Write the failing tests.** In `tests/services/test_scalar_noop_writes.py`, use the `db_session` fixture from `tests/services/conftest.py` (or the nearest conftest that provides it; `tests/services/test_timepoint_guard.py` already uses one). Seed an `Experiment` + `ExperimentalConditions` (`rock_mass_g=10.0`, `water_volume_mL=100.0`, `experiment_type="HPHT"`). Create the first result with `create_scalar_result_ex(db, eid, {"time_post_reaction": 7.0, "measurement_date": datetime(2026, 10, 7), "gc_run_date": datetime(2026, 10, 13), "final_ph": 7.0})`, `db.flush()`, then `db.expire_all()` so the stored dates reload tz-aware (see memory note on API date tests). Count `ModificationsLog` rows for the experiment before and after each call. Use the `count_queries()` context manager pattern from `tests/api/test_query_counts.py:25` (copy it locally; it listens on `Engine` `before_cursor_execute`).
  - `test_same_dates_fill_blanks_write_nothing`: re-call with the same three values plus `"_fill_blanks_only": True`. Assert `upsert.fields_updated == []`, `upsert.conflicts == []`, no new `ModificationsLog` row, and no statement starting `UPDATE scalar_results` was executed.
  - `test_same_dates_without_flag_write_nothing`: same as above without `_fill_blanks_only` (the `scalar_results.py` path).
  - `test_changed_date_is_still_written_and_logged`: re-call with `measurement_date=datetime(2026, 10, 8)` and no flag. Assert `"measurement_date" in upsert.fields_updated`, the stored date reads back as 2026-10-08 after `expire_all()`, and exactly one new `ModificationsLog` row.
  - `test_overwrite_same_date_is_not_rewritten_but_blank_still_clears`: re-call with `"_overwrite": True`, `"_sheet_fields": frozenset({"measurement_date", "gc_run_date", "final_ph"})`, the same dates, and no `final_ph` key. Assert `fields_updated == ["final_ph"]` (cleared to None), and that no executed UPDATE statement's text contains `measurement_date`.
- [ ] **Step 2:** Run `.venv\Scripts\python.exe -m pytest tests/services/test_scalar_noop_writes.py -v`. Expected: the two same-date tests and the overwrite test FAIL (an UPDATE / audit row is produced); the changed-date test passes.
- [ ] **Step 3: Implement.** In both the overwrite loop (`:194-196`) and the non-overwrite loop (`:198-206`), skip the `setattr` when `same_stored_value(old_snapshot[field], incoming)` is true. In the overwrite loop, `incoming` is `result_data.get(field)`. Keep the fill-blanks conflict check exactly as it is, before the skip. Leave the change-tracking block at `:211-219` unchanged: an unwritten field keeps its original object, so `old_val != new_val` is False.
- [ ] **Step 4:** Re-run the new file (all 4 PASS), then `tests/services/bulk_uploads/test_master_bulk_upload.py` and `tests/services/test_timepoint_guard.py tests/test_time_field_guardrails.py` (all PASS).
- [ ] **Step 5:** Commit `[fix] Skip unchanged values in scalar upserts`.

### Task 2: Batch cumulative-time recompute helper and the defer key

**Files:**
- Modify: `backend/services/result_merge_utils.py` (add a function after `update_cumulative_times_for_chain`, `:283-343`)
- Modify: `backend/services/scalar_results_service.py:105-130` (pop the new key) and `:299-300` (honour it)
- Test: `tests/services/test_cumulative_chain_batch.py` (create)

**Interfaces:**
- Produces: `update_cumulative_times_for_chains(db: Session, experiment_fks: Iterable[int]) -> int` in `result_merge_utils.py`. It loads the given experiments in ONE query, groups them by `series_key(experiment)` (already used at `:300`), calls `update_cumulative_times_for_chain(db, fk)` once per distinct key using any one fk of that group, and returns the number of chains recomputed. Empty input returns 0 and issues no query.
- Produces: control key `_defer_chain_update` (bool, default False) in `create_scalar_result_ex`'s `result_data`. It is popped with the other control keys; when True, the trailing `update_cumulative_times_for_chain(db, experiment.id)` call is skipped and the caller must call `update_cumulative_times_for_chains`.

- [ ] **Step 1: Write the failing tests** (reuse the `_chain(db, base, start, depth)` and `_cumulative(db, exp)` helpers' approach from `tests/api/test_query_counts.py:281-306`: copy them locally).
  - `test_chains_helper_recomputes_each_chain_once`: two chains (`HPHT_CB1` depth 3, `HPHT_CB2` depth 2) with results; null out every `cumulative_time_post_reaction_days`; call the helper with all five fks. Assert it returns 2, every cumulative value equals what `update_cumulative_times_for_chain` gives for that chain, and exactly 2 `SELECT ... max(experimental_results.time_post_reaction_days)` statements ran.
  - `test_chains_helper_empty_input_runs_no_query`: `update_cumulative_times_for_chains(db, [])` returns 0 with 0 statements.
  - `test_defer_key_skips_chain_recompute`: `create_scalar_result_ex(db, eid, {"time_post_reaction": 7.0, "final_ph": 7.0, "_defer_chain_update": True})` runs no `max(experimental_results.time_post_reaction_days)` statement, and the new result's `cumulative_time_post_reaction_days` is None until the helper is called, after which it equals 7.0 for a root experiment.
- [ ] **Step 2:** Run the file. Expected: FAIL (helper not defined; key not recognised).
- [ ] **Step 3:** Implement the helper and the key as specified in Interfaces. Document `_defer_chain_update` next to the other control-key comments (`:105-130`).
- [ ] **Step 4:** Run the new file plus `tests/api/test_query_counts.py` (PASS).
- [ ] **Step 5:** Commit `[fix] Add batched cumulative-time recompute`.

### Task 3: Master parser recomputes each chain once (locked file, signed off)

**Files:**
- Modify: `backend/services/bulk_uploads/master_bulk_upload.py`: the `result_data` control keys (`:1205-1210`), the success path after `savepoint.commit()` (`:1251-1252`), and one block after the vial-day loop (after `:1314`, before the merge-summary warning at `:1320`)
- Modify: `docs/LOCKED_COMPONENTS.md` (add footnote ⁹ to the `master_bulk_upload.py` row and the footnote text)
- Test: `tests/services/bulk_uploads/test_master_bulk_upload.py` (append a section)

**Interfaces:**
- Consumes: `update_cumulative_times_for_chains` and `_defer_chain_update` from Task 2.

- [ ] **Step 1: Write the failing tests** (append; use the file's existing `_seed_experiment`, `_master_excel_v3`, `_v3_row`, `_result_for` helpers).
  - `test_master_upload_recomputes_cumulative_once_per_chain`: seed `HPHT_CQ1` and child `HPHT_CQ1-2` (parent wired, as `_chain` does). Upload a sheet with 3 days for `HPHT_CQ1` and 3 for `HPHT_CQ1-2`. Under `count_queries()`, assert exactly 1 `max(experimental_results.time_post_reaction_days)` statement (it was 6).
  - `test_deferred_recompute_matches_per_row_result`: same seed and sheet; assert every result's `cumulative_time_post_reaction_days` equals what calling `update_cumulative_times_for_chain(db, child.id)` produces afterwards (i.e. calling it again changes nothing), and child day 3 equals parent max day + 3.
  - `test_failed_row_does_not_block_chain_recompute`: the same sheet plus, between the parent and child rows, one row for an unseeded ID `HPHT_CQ9` (`create_scalar_result_ex` raises "not found and could not be auto-created" inside that vial-day's SAVEPOINT). Assert that row is in `errors` and the other rows' cumulative times are still correct.
- [ ] **Step 2:** Run the three tests. Expected: the query-count test FAILS (6 statements); the other two may pass already.
- [ ] **Step 3: Implement**, exactly three edits:
  1. Add `result_data["_defer_chain_update"] = True` alongside `_overwrite` / `_fill_blanks_only` (after `sheet_fields` is computed, so it never enters the declared sheet fields).
  2. Declare `chain_fks: set[int] = set()` before the loop; after `savepoint.commit()` add `chain_fks.add(exp_result.experiment_fk)`. Only committed vial-days are recorded.
  3. After the loop, in its own `db.begin_nested()` SAVEPOINT, call `update_cumulative_times_for_chains(db, chain_fks)`. On any exception, roll back that savepoint and append one warning: `"Cumulative times could not be recalculated for this upload ({exc}); they update on the next result write for each experiment."` Do not add an error and do not fail the upload: every vial-day is already committed to its savepoint.
- [ ] **Step 4:** Add footnote ⁹ to `docs/LOCKED_COMPONENTS.md`: the sign-off (Mat, 2026-12-07, Azure upload speed), the three edits, and the load-bearing rule "a vial-day records its experiment in `chain_fks` only after its SAVEPOINT commits; the recompute runs once, after the loop, in its own SAVEPOINT". The docs hook copies it to `docs/project_context/`.
- [ ] **Step 5:** Run all of `tests/services/bulk_uploads/` (PASS, including the row-merge and fill-blanks sections).
- [ ] **Step 6:** Commit `[fix] Recompute cumulative times once per chain`.

### Task 4: Stop looking up a timepoint's candidates twice

**Files:**
- Modify: `backend/services/result_merge_utils.py:171-199` (`ensure_primary_result_for_timepoint`)
- Modify: `backend/services/scalar_results_service.py:165-171`, `:293-297`, `:428-464` (`_find_or_create_experimental_result`)
- Test: `tests/services/test_scalar_noop_writes.py` (append)

**Interfaces:**
- Produces: `ensure_primary_result_for_timepoint(db, experiment_fk, time_post_reaction, candidates: Optional[List[ExperimentalResults]] = None) -> Optional[ExperimentalResults]`. When `candidates` is given, the function skips `find_timepoint_candidates` and ranks the list it was given. `None` keeps today's behaviour (ICP and other callers are unchanged).
- Produces: `ScalarResultsService._find_or_create_experimental_result(...) -> Tuple[ExperimentalResults, List[ExperimentalResults]]` returning the chosen row and the candidate list, with a newly created row appended. It is private, and its only caller is `create_scalar_result_ex`; `icp_service.py` has its own method of the same name and is not touched.

- [ ] **Step 1: Write the failing tests.**
  - `test_scalar_upsert_looks_up_timepoint_once`: an existing result at day 7; under `count_queries()`, re-upsert day 7. Assert exactly 1 statement selecting from `experimental_results` with a `time_post_reaction_bucket_days BETWEEN` filter (it was 2).
  - `test_new_row_is_primary_without_second_lookup`: upsert day 14 for an experiment with no day-14 row; assert the new row has `is_primary_timepoint_result is True` and `time_post_reaction_bucket_days == 14.0`.
  - `test_existing_primary_kept_when_icp_row_exists`: seed day-7 rows, one with `icp_data` only and one with `scalar_data` only; upsert scalar day 7. Assert the same primary row is chosen as on develop: the ICP-only row gets the scalar data (`choose_parent_candidate` prefers the opposite type), and exactly one row in the bucket has `is_primary_timepoint_result`.
- [ ] **Step 2:** Run them. Expected: the lookup-count test FAILS; the other two pass on develop and must keep passing.
- [ ] **Step 3:** Implement as specified in Interfaces. `create_scalar_result_ex` passes the returned candidates to `ensure_primary_result_for_timepoint`.
- [ ] **Step 4:** Run `tests/services/` (all PASS; not in parallel with anything).
- [ ] **Step 5:** Commit `[fix] Reuse timepoint candidates in scalar upsert`.

### Task 5: Data migration deleting the junk audit rows

**Files:**
- Create: `database/data_migrations/delete_noop_date_audit_rows_026.py`
- Test: `tests/data_migrations/test_delete_noop_date_audit_rows_026.py`

**Interfaces:**
- Produces: `SOURCE_TAG = "delete_noop_date_audit_rows_026"`; `DATE_FIELDS = frozenset({"measurement_date", "nmr_run_date", "icp_run_date", "gc_run_date", "xrd_run_date"})`; `is_noop_date_row(old_values: Optional[dict], new_values: Optional[dict]) -> bool`; `build_plan(db) -> Plan` (dataclass: `target_ids: list[int]`, `by_month: dict[str, int]`, `kept_other_day: int`, `kept_mixed: int`); `apply_plan(db, plan) -> int` (deleted count; flushes, does not commit); `main(apply: bool)`.

Follow `database/data_migrations/delete_zero_notes_022.py` for structure: module docstring (background, rules, why not Alembic, idempotent, deploy order, usage), `sys.path` insert, `argparse --apply`, dry run by default, before/after counts, exit 2 on a count mismatch.

Rules:
- Target = `modified_table == 'scalar_results'` AND `modification_type == 'updated'` AND `is_noop_date_row(old, new)`.
- `is_noop_date_row` is true when `new_values` is a non-empty dict, every key is in `DATE_FIELDS`, `old_values` holds every one of those keys with a non-None value, and `str(old[k])[:10] == str(new[k])[:10]` for each key. Otherwise false.
- Report also counts the date-only rows that moved to a different day (`kept_other_day`), and the rows whose `new_values` mix date keys with any other key (`kept_mixed`), so Mat can see what is NOT deleted.
- Delete in batches of 5,000 ids with a Core `delete(ModificationsLog).where(ModificationsLog.id.in_(batch))`. Do NOT write one snapshot per deleted row (that would recreate the junk). Write ONE `ModificationsLog` summary row: `modified_by=SOURCE_TAG`, `modification_type='delete'`, `modified_table='modifications_log'`, `experiment_fk=None`, `old_values={"deleted": n, "min_id": ..., "max_id": ..., "by_month": {...}}`, `new_values=None`. The recovery path is Azure PostgreSQL point-in-time restore (35-day retention, `scripts/azure/provision.sh:115`). The docstring says so.
- Deploy order (docstring): Task 1 must be live on Azure first, or the next upload recreates rows.

- [ ] **Step 1: Write the failing tests** (`migration_session` fixture from `tests/data_migrations/conftest.py`):
  - `test_is_noop_date_row` (parametrized): same day with tz vs naive → True; different day → False; old missing a key → False; mixed `{"measurement_date": same, "final_ph": 7.0}` → False; empty/None new → False.
  - `test_dry_run_changes_nothing`: seed 3 junk rows and 1 real row; `main(apply=False)` leaves the `modifications_log` count unchanged and prints the targets count of 3.
  - `test_build_plan_keeps_real_changes`: seed junk, other-day, mixed and other-table (`experiment_notes`) rows; assert only the junk ids are targets, `kept_other_day == 1`, and `kept_mixed == 1`.
  - `test_apply_deletes_targets_and_writes_one_summary`: after `apply_plan` + commit, the junk ids are gone, all others remain, and exactly one row has `modified_by == SOURCE_TAG` with `old_values["deleted"] == 3`.
  - `test_second_run_is_a_no_op`.
- [ ] **Step 2:** Run. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement per the rules.
- [ ] **Step 4:** Run the test file (PASS). Then a dry run against the local dev DB: `$env:PYTHONPATH=(Get-Location).Path; .venv\Scripts\python.exe database\data_migrations\delete_noop_date_audit_rows_026.py`. Expected: targets ≈ 195,110 (matches the 2026-12-07 measurement), plus the kept counts. Do NOT pass `--apply`, even on dev, without Mat's go-ahead.
- [ ] **Step 5:** Commit `[chore] Add audit-row cleanup migration 026`.

### Task 6: Measure, document, finish

**Files:**
- Modify: `docs/working/issue-log.md` (append entry), `.claude/rules/MODELS-results.md` (one bullet under ScalarResults: unchanged values are not rewritten or audited, and the 026 cleanup)

- [ ] **Step 1: Re-measure.** Run the bare timing script from the 2026-12-07 session: a rolled-back `MasterBulkUploadService.from_bytes_ex` on `docs/sample_data/Master_Results_Tracker_v5.xlsx` with a `before/after_cursor_execute` counter, asserting `engine.url.host == "localhost"`. If the scratchpad copy is gone, re-create it from that description. Expected: same created/updated/error counts as before (47 / 890 / 84 on the 2026-12-07 file, unless the file changed), and queries roughly 13,068 → ≤ 7,500. Record the numbers in the issue log.
- [ ] **Step 2:** Run the six-dir scoped pytest suite (memory: `pg-backup-restore-test-order-fragility`) and `tests/api/`; flake8 at 120 on every changed Python file vs develop.
- [ ] **Step 3:** Issue-log entry: why, the measurements before/after, the files changed, the locked-file sign-off, deploy order (Tasks 1–4 deploy first; run 026 dry-run on Azure via `docs/deployment/AZURE_RUNBOOK.md` R4, Mat audits, then `--apply`), and known gaps (`_id_match` full scans; the ICP service still recomputes chains per row).
- [ ] **Step 4:** Commit `[chore] Log master upload speed-up work`, then `/complete-task` (merge to develop). `/deploy` and the production 026 run are Mat's call, in that order.
