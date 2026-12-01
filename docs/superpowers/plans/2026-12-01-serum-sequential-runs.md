# Serum Sequential Runs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A lettered serum vial re-run (`SERUM_Dissolution_004b-2-t2`, decrimped and recrimped with fresh septa) chains to its previous run like an HPHT segment, so cumulative time and cumulative H₂ run across a letter's runs.

**Architecture:** Lineage gains a "previous run of the same letter, else the letter's root vial" rule. The existing `update_cumulative_times_for_chain` then yields cumulative days unchanged. A new startup/Alembic view `v_serum_run_samples` sums H₂ per chain (like `v_hpht_samples`). A new group route serves it, and the replicate group page draws it.

**Tech Stack:** SQLAlchemy/PostgreSQL views, Alembic, FastAPI, React + React Query + Recharts, pytest, vitest.

**Spec:** the conversation of 2026-12-01 (session `fix-sequential-serum`). Mat's decisions: parent = previous run (HPHT rule), group page shows per-letter running sum plus mean ± sd across letters.

## Global Constraints

- The ID grammar is unchanged: `SERUM_X_004b-2-t2` already parses to base `SERUM_X_004`, seq 2, letter `b`, `id_timepoint_days` 2.
- Time token = run duration in days. Cumulative day = sum of run durations along the chain; days spent decrimped between runs are not counted (HPHT convention).
- H₂ per run is incremental (the headspace is refreshed at each recrimp), so a running sum = H₂ to date.
- No edits under `backend/services/bulk_uploads/` (locked), `database/models/` or `enums.py`. Migrations are additive and have a downgrade.
- `database/` must not import from `backend/` at module level.
- Never run two pytest processes at once (shared `experiments_test`).
- Lint changed Python with `flake8 --max-line-length=120`; frontend `npm run lint` and `npm run type-check` exit 0.

## Review Focus

1. A run inserted before its predecessor (`b-3-t5`, then `b-2-t2`): `b-3` must re-link to `b-2`. Pinned in Task 1.
2. A rename of `004b-t2` → `004b-2-t2` (the real prod case) must re-link `004b-3-t5` and recompute cumulative times. Pinned in Tasks 1 and 3.
3. A letter with no sequential runs (destructive `a-t4`, `a-t7` vials) must not appear in the run view and must not change the rollup. Pinned in Task 3.
4. Several root `-t` vials on one letter: the earliest-dated one (then lowest id) is the root. Pinned in Task 1.
5. Treatment combos (`004b-2_Desorption`) keep their existing group-parent link. Pinned in Task 1.

---

### Task 1: Lineage — previous run of the same letter

**Files:**
- Modify: `database/lineage_utils.py` (`update_experiment_lineage` replicate branch; new helpers)
- Modify: `backend/api/routers/experiments.py` (rename path: recompute cumulative times after lineage)
- Test: `tests/test_serum_sequential_lineage.py`

**Interfaces:**
- Produces: `find_letter_run_parent(db, base_id: str, letter: str, derivation_num: int, exclude=None) -> Experiment | None` — the highest lower `-N` run of the letter (no treatment) or, failing that, the letter's root vial: the exact `{base}{letter}` row first, then the earliest-dated (lowest id on tie) `{base}{letter}-t<days>` row with no `-N`. Pending `db.new` rows count.
- Produces: `relink_letter_runs(db, base_id: str, letter: str) -> int` — recomputes the parent of every `-N` run of that letter (no treatment), returns the count changed.
- `update_experiment_lineage` calls `relink_letter_runs` after setting any lettered row without a treatment.

- [ ] Tests (each seeds through the ORM and flushes):
  - `test_run2_links_to_root_t_vial`: `b-t7`, `b-2-t2` → parent of `b-2-t2` is `b-t7`.
  - `test_run3_links_to_run2`: + `b-3-t5` → parent `b-2-t2`.
  - `test_run3_before_run2_relinks`: insert `b-t7`, `b-3-t5`, flush, then `b-2-t2` → `b-3-t5.parent` is `b-2-t2`.
  - `test_rename_t2_to_run2_relinks_run3`: `b-t7`, `b-t2`, `b-3-t5`; rename `b-t2` → `b-2-t2`, flush, `update_experiment_lineage` → chain `b-3`→`b-2`→`b-t7`.
  - `test_bare_letter_root_preferred`: `SERUM_X_001b` and `SERUM_X_001b-t7` both exist → `b-2` links to `SERUM_X_001b` (P5 behavior kept).
  - `test_earliest_root_vial_wins`: `b-t7` (date 11-09) and `b-t4` (date 11-12) → `b-2` links to `b-t7`.
  - `test_treatment_combo_keeps_group_parent`: `SERUM_X_001b-2_Desorption` with stem row present → parent is the stem.
  - `test_letters_do_not_cross`: `c-2-t2` never links to a `b` row.
  - `test_cumulative_days_follow_chain`: results with times 7/2/5 → after `update_cumulative_times_for_chain`, cumulative 7/9/14.
- [ ] Implement; the rename route calls `update_cumulative_times_for_chain(db, exp.id)` after lineage (before commit).
- [ ] Run `tests/test_serum_sequential_lineage.py tests/test_lineage_migration.py tests/test_experiment_id_parser.py tests/test_experiment_rename.py tests/api/test_experiments.py tests/services/bulk_uploads/` → pass.
- [ ] Update `.claude/rules/MODELS-lineage.md` (P5 bullet: `a-3 → a-2` now). Commit `[fix] Chain serum re-runs to previous run`.

### Task 2: Backfill existing rows

**Files:**
- Create: `database/data_migrations/relink_serum_runs_025.py` (dry-run default, `--apply`)
- Test: `tests/data_migrations/test_relink_serum_runs_025.py`

**Interfaces:**
- Produces: `relink_serum_runs(db, dry_run: bool = True) -> dict` with keys `relinked: list[tuple[str, str | None, str]]` (experiment_id, old parent id, new parent id) and `chains_recalculated: int`. It runs `update_experiment_lineage` on every lettered experiment with a sequential number and no treatment, then `update_cumulative_times_for_chain` once per touched base.

- [ ] Test: seeded orphan `b-3-t5` gets linked and its cumulative time becomes 7+5; dry run changes nothing.
- [ ] Run on the dev DB (12-01 dump) in dry run; record the output in the issue log. Commit `[fix] Add serum run relink backfill`.

### Task 3: Run view + API route

**Files:**
- Modify: `database/event_listeners.py` (`_VIEWS`: add `v_serum_run_samples` after `v_hpht_samples`)
- Create: `alembic/versions/<rev>_add_serum_run_samples_view.py` (down_revision `e4b9c2d7a6f1`; upgrade drops-if-exists then creates; downgrade drops)
- Modify: `backend/api/schemas/experiments.py`, `backend/api/routers/experiments.py` (`GET /groups/{base_id}/runs`, registered with the other `/groups` routes)
- Tests: `tests/views/test_v_serum_run_samples.py`, `tests/models/test_serum_run_samples_view.py` (migration SQL == `_VIEWS` entry), `tests/api/test_group_runs.py`

**View definition (`v_serum_run_samples`):** one row per primary result of a lettered experiment that belongs to a chain. Recursive CTE walks `parent_experiment_fk` up from each lettered experiment while the parent has the same `base_experiment_id` and `replicate_label` → `chain_root_fk`. Keep only chains with ≥ 2 experiments. Columns: `result_id, experiment_id, experiment_fk, base_experiment_id, replicate_label, chain_root_fk, chain_root_id, run_number` (parsed `-N`, 1 for the root), `time_post_reaction_days, cumulative_time_post_reaction_days, sample_date, h2_concentration, h2_micromoles, h2_grams_per_ton_yield, final_ph, cumulative_h2_micromoles, cumulative_h2_grams_per_ton`. Window `PARTITION BY chain_root_fk ORDER BY cumulative_time_post_reaction_days, result_id`, `SUM(COALESCE(x,0))`. LEFT JOIN `scalar_results`.

**Interfaces:**
- Produces: `GET /api/experiments/groups/{base_id}/runs` → `list[SerumRunSampleResponse]` (fields = the view's columns minus `experiment_fk`, `chain_root_fk`), ordered by `replicate_label, cumulative_time_post_reaction_days, result_id`. 404 when `group_exists` is false; `[]` when the group has no chains.

- [ ] View test on seeded `b-t7 / b-2-t2 / b-3-t5` with g/t 9.93, 7.47, 1.73: cumulative days 7/9/14, cumulative g/t 9.93/17.40/19.13; a destructive-only letter `a-t4, a-t7` yields no rows; `v_results_scalar_rollup` rows unchanged.
- [ ] Migration parity test; Alembic upgrade/downgrade rehearsed per the memory recipe.
- [ ] API test: shape, ordering, 404, empty list.
- [ ] Run `tests/views tests/models tests/api` → pass. Update `MODELS-views.md`, `docs/CALCULATIONS.md` ("Serum run values"), `docs/api/API_REFERENCE.md`. Commit `[feat] Add serum run samples view and route`.

### Task 4: Group page — Sequential runs card

**Files:**
- Modify: `frontend/src/api/experiments.ts` (`SerumRunSample` type, `experimentsApi.getGroupRuns(baseId)`)
- Create: `frontend/src/pages/ReplicateGroup/SequentialRunsCard.tsx`, `frontend/src/pages/ReplicateGroup/runSeries.ts`
- Modify: `frontend/src/pages/ReplicateGroup/index.tsx` (render the card under Rollup only when runs exist)
- Tests: `frontend/src/pages/ReplicateGroup/__tests__/runSeries.test.ts`, `.../SequentialRunsCard.test.tsx`

**Interfaces:**
- Consumes: the Task 3 route.
- Produces: `buildRunSeries(rows: SerumRunSample[]): { day: number; mean: number | null; sd: number | null; [letter: string]: number | null }[]`. Points are keyed by cumulative day; the mean and sample sd across letters with a value at that day; sd is null when n = 1.

- [ ] `runSeries` tests: b and c at 7/9/14 → mean and sd per day; one letter only → sd null.
- [ ] Card: a Recharts line chart (cumulative H₂ g/t vs cumulative day, one line per letter plus the mean) with a metric toggle g/t ↔ µmol, and a table: Letter, Run, Experiment ID (SegmentLink), Run days, Cumulative day, H₂ g/t, Cumulative H₂ g/t. Brand tokens only (`chartColors`).
- [ ] The card is hidden when the route returns `[]`.
- [ ] `npx vitest run src/pages/ReplicateGroup`, `npm run lint`, `npm run type-check` → exit 0. Commit `[feat] Show sequential serum runs on group page`.

### Task 5: Verify on the 12-01 data, docs, issue log

- [ ] On dev, rename `SERUM_Dissolution_004b-t2`/`004c-t2` → `-2-t2` through the PATCH route, then run the Task 2 backfill with `--apply`. Confirm the chains, 7/9/14 and b = 9.93/17.40/19.13 g/t in the route output, and the page in DevTools.
- [ ] Issue-log entry; final scoped pytest run.
