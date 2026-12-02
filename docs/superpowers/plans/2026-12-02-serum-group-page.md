# Serum Group Page Rework Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The serum group page and the Results tab's group view show every vial's results, labelled by experiment ID, in an HPHT-style Samples table plus an "H₂ to date" chart that is correct for destructive vials and for sequential re-runs.

**Architecture:**
- A new startup view `v_serum_group_samples` replaces `v_serum_run_samples`. It covers every primary result in a group and computes the cumulative day and H₂ to date in SQL.
- `GET /api/experiments/groups/{base_id}/samples` serves it with notes and ICP attached.
- A shared `SerumGroupResults` component renders the table, the charts and the replicate statistics on both pages. It retires `GroupedResultsView`, `SequentialRunsCard` and `runSeries`.

**Tech Stack:** PostgreSQL views (startup `_VIEWS` + Alembic), FastAPI/Pydantic, React 18 + React Query + Recharts, pytest, vitest.

**Spec:** `docs/superpowers/specs/2026-12-02-serum-group-page-design.md` (approved by Mat 2026-12-02).

## Global Constraints

- Group key: `COALESCE(base_experiment_id, experiment_id) = base_id`, the same key as `v_results_scalar_rollup` and `group_exists`.
- Primary results only (`er.is_primary_timepoint_result`).
- **H₂ to date:**
  - a chain member: the running sum of H₂ along its letter's chain;
  - any other non-variant vial: its own value;
  - a variant: NULL.
- **Cumulative day (x):**
  - a non-chain vial: its own `time_post_reaction_days`;
  - a chain member: its own time plus the sum of each chain ancestor's max primary `time_post_reaction_days`, walking only within the chain (never the group parent).
- `cumulative_day_bucket` = cumulative day rounded to `TIMEPOINT_BUCKET_DECIMALS` (4), the same as `normalize_timepoint`.
- `in_mean` = `NOT is_outlier AND NOT is_variant AND (NOT is_background OR group_all_background)`, where `group_all_background` follows the issue #152 rule over the group's non-outlier experiments.
- `series_key` = `replicate_label` if set, else the `experiment_id` with the `-t` token stripped (`TIMEPOINT_TOKEN_SQL_PATTERN`). The parent and letterless vials therefore share a series named after the stem.
- `is_variant` (SQL) must agree with `parse_lineage_fields(...)[2] is not None` on the timepoint-stripped ID.
- No new packages. Brand tokens only. Never run two pytest processes at once. Lint Python with `flake8 --max-line-length=120`.

## Review Focus

1. **A letterless `-t` set (`SERUM_pH_002-t1/-t3/-t7`):** one series named after the stem, and no sd. Pinned in Tasks 1 and 3.
2. **A group whose only non-outlier vials are backgrounds:** those vials stay in the mean (`in_mean` true). Pinned in Task 1.
3. **A treatment variant `SERUM_X_001a-2_Desorption`:** shown in the table, NULL to-date, absent from the chart. Pinned in Tasks 1 and 3.
4. **A group with results but no H₂:** the table renders and the chart shows "No H₂ measurements in this group yet." Pinned in Task 4.
5. **A non-serum group on the Results tab** (e.g. an HPHT stem with lettered replicates): the new view still renders and does not crash on empty `fe` values. Pinned in Task 4.

---

### Task 1: View `v_serum_group_samples` (replaces `v_serum_run_samples`)

**Files:**
- Modify: `database/event_listeners.py`. Replace the `v_serum_run_samples` entry in `_VIEWS` with `v_serum_group_samples`, keep the `DROP VIEW IF EXISTS v_serum_run_samples` cleanup, and add the old name to the legacy drop list next to `v_primary_experiment_results`.
- Create: `alembic/versions/<rev>_serum_group_samples_view.py`. Set `down_revision = "42a6e403aa9f"`. Upgrade drops `v_serum_run_samples` and creates the new view; downgrade drops the new view and recreates `_V_SERUM_RUN_SAMPLES_OLD`, copied from `42a6e403aa9f`.
- Modify: `tests/models/test_serum_run_samples_view.py`. It now compares `42a6e403aa9f`'s SQL to the new migration's `_V_SERUM_RUN_SAMPLES_OLD` (see the memory "Migration view parity tests chain").
- Create: `tests/models/test_serum_group_samples_view.py` (parity with `_VIEWS`).
- Delete: `tests/views/test_v_serum_run_samples.py`. Create: `tests/views/test_v_serum_group_samples.py`.

**Interfaces:**
- Produces: view columns, in order:
  - identity: `result_id, experiment_id, experiment_fk, group_id, replicate_label, series_key, run_number`;
  - flags: `is_chain, is_variant, is_outlier, is_background, in_mean`;
  - time: `time_post_reaction_days, cumulative_day, cumulative_day_bucket, sample_date, gc_run_date, sample_tube_number`;
  - measurements: `h2_concentration, h2_micromoles, h2_grams_per_ton_yield, ferrous_iron_yield_h2_pct, final_ph, "final_conductivity_mS_cm", "sampling_volume_mL"`;
  - to-date: `h2_to_date_grams_per_ton, h2_to_date_micromoles, fe_yield_h2_to_date_pct`.
- `run_number`: 1 for a chain root, N for `-N`, NULL when not in a chain.

- [ ] **Step 1: Write the failing view tests** (seed through the ORM, flush, query the view). Each test is listed with what it asserts.
  - `test_mixed_group_004_shape`. Seed:
    - `a-t4` (g/t 9.56, time 4);
    - `b-t7`, `b-2-t2`, `b-3-t5` (g/t 9.93 / 7.47 / 1.73);
    - `c-t7`, `c-2-t2`, `c-3-t5` (g/t 10.18 / 6.62 / 2.67).

    Assert:
    - (cumulative_day, h2_to_date_grams_per_ton) for a = (4, 9.56), for b = (7, 9.93), (9, 17.40), (14, 19.13), and for c = (7, 10.18), (9, 16.80), (14, 19.47), using `pytest.approx(abs=0.01)`;
    - run_number 1/2/3 for b and NULL for a;
    - `is_chain` false for a and true for b and c.
  - `test_destructive_letters_use_own_values`: `a-t1, a-t3, a-t7` with g/t 1/2/3 give to-date 1/2/3 at days 1/3/7, run_number NULL.
  - `test_letterless_t_set_is_one_series`: `SERUM_X_002-t1/-t3/-t7` share `series_key == "SERUM_X_002"`.
  - `test_variant_has_null_to_date`: `SERUM_X_001a-2_Desorption` (with a stem row present) gives `is_variant` true, `in_mean` false, both to-date columns NULL, and the raw g/t kept.
  - `test_outlier_and_background_in_mean`: an outlier vial gives `in_mean` false. In a group with one background and one sample vial, the background gives `in_mean` false. In a group of only backgrounds, every row gives `in_mean` true.
  - `test_group_parent_time_does_not_shift_x`: a stem row with a result at time 30 plus `b-t7`, `b-2-t2` gives cumulative days 7 and 9 (not 37/39).
  - `test_bucket_matches_normalize_timepoint`: a chain giving cumulative day 7.00004 has `cumulative_day_bucket == normalize_timepoint(7.00004)`.
  - `test_is_variant_agrees_with_parser`: for IDs `["SERUM_X_001a", "SERUM_X_001a-2-t2", "SERUM_X_001a-2_Desorption", "SERUM_Dissolution_Exp2", "SERUM_pH_002-t3"]`, the view's `is_variant` equals `parse_lineage_fields(split_timepoint_token(id)[0])[2] is not None`.
- [ ] **Step 2: Run** `.venv\Scripts\python.exe -m pytest tests/views/test_v_serum_group_samples.py -q -p no:cacheprovider`. Expected: FAIL (the relation does not exist).
- [ ] **Step 3: Implement the view.** Build it as a recursive CTE adapted from the reviewed `v_serum_run_samples` SQL, with these steps:
  - `maxt`: per-experiment max primary time.
  - `anc`: walk the same-letter, same-base parent chain, carrying `offset = sum(maxt of ancestors)`.
  - `chains`: chain roots with 2 or more members.
  - Non-chain rows: offset 0.
  - Window running sums `PARTITION BY chain_root_fk ORDER BY cumulative_day, result_id` for chain members only.
  - `is_variant`: the timepoint-stripped ID matches `'_[A-Za-z][^_-]*$'` and, with that suffix removed, still has 2 or more underscore segments.
  - Interpolate `TIMEPOINT_TOKEN_SQL_PATTERN` (f-string) as the existing views do.
  - Write the migration with the same SQL in `_V_SERUM_GROUP_SAMPLES`.
- [ ] **Step 4: Run** `tests/views/test_v_serum_group_samples.py tests/models/` → PASS.
- [ ] **Step 5: Commit** `[feat] Add serum group samples view`, plus `.claude/rules/MODELS-views.md` (replace the `v_serum_run_samples` section) and `docs/CALCULATIONS.md` ("Serum run values" becomes "Serum group values (H₂ to date)").

### Task 2: Route `GET /groups/{base_id}/samples` (replaces `/runs`)

**Files:**
- Modify: `backend/services/serum_runs.py`. Rename it to `backend/services/serum_group_samples.py` with `group_samples(db, base_id) -> list[dict]`.
- Modify: `backend/api/schemas/experiments.py`. Replace `SerumRunSampleResponse` with `SerumGroupSampleResponse`.
- Modify: `backend/api/routers/experiments.py`. Replace `get_group_runs` with `get_group_samples`.
- Delete: `tests/api/test_group_runs.py`. Create: `tests/api/test_group_samples.py`.

**Interfaces:**
- Consumes: Task 1 view; `run_service.attach_notes(db, rows)`.
- Produces: `SerumGroupSampleResponse` holds:
  - every view column except `experiment_fk`, with the same names;
  - `notes: list[RunSampleNote]` (the same note schema HPHT samples use);
  - `icp: dict[str, float] | None`, element→ppm from `ICPResults.all_elements` for that `result_id`, one batched query; NULL when no ICP row.
- Ordering: `series_key NULLS FIRST`, letterless/parent series first (`replicate_label IS NULL` first), then `cumulative_day DESC, result_id DESC` (newest first within a series).

- [ ] **Step 1: Failing API tests.**
  - `test_samples_shape_and_order`: 004 shape. The first row is the letterless/a series; b rows appear in day order 14, 9, 7; `notes` and `icp` keys are present.
  - `test_samples_404_unknown_group`.
  - `test_samples_icp_attached`: seed an `ICPResults` with `all_elements {"fe": 11.2}`, giving `icp == {"fe": 11.2}`.
  - `test_runs_route_removed`: assert via the FastAPI route registry (never HTTP 404; see memory "SPA catch-all") that no route path ends with `/groups/{base_id}/runs`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. 404 via `group_exists`, as the other `/groups` routes do.
- [ ] **Step 4:** Run `tests/api/test_group_samples.py tests/api/test_experiments.py` → PASS.
- [ ] **Step 5:** Commit `[feat] Serve serum group samples`. Update `docs/api/API_REFERENCE.md` (replace the `/runs` section).

### Task 3: Frontend data layer — adapter, columns, series

**Files:**
- Modify: `frontend/src/api/experiments.ts`. Replace `SerumRunSample`/`getGroupRuns` with `SerumGroupSample`/`getGroupSamples(baseId)`, using fields identical to Task 2.
- Modify: `frontend/src/components/results/sampleRows.ts`. Add `fromSerumGroup(s: SerumGroupSample): SampleRow<SerumGroupSample>` and two optional `SampleRow` fields, `runNumber?: number | null` and `runDays?: number | null`:
  - `day` = `cumulative_day`;
  - `cumH2Gt` = `h2_to_date_grams_per_ton`;
  - `runDays` = `time_post_reaction_days`;
  - `h2GtPerDay` = null;
  - `liqMl` = `sampling_volume_mL`;
  - `runDates` = GC only.
- Modify: `frontend/src/components/results/RunSamplesTable.tsx`:
  - `SampleKind` gains `'serum'`;
  - new columns after `day`: `runDays` ("Run days") and `run` ("Run"), with `scope: 'run', kinds: ['serum']`;
  - `cumH2Gt` header reads "H₂ to date g/t" when kind is `'serum'` (a `head` function or a serum-only column, builder's choice);
  - `fe2H2Pct` kinds add `'serum'`;
  - `h2GtPerDay` excludes `'serum'`.
- Create: `frontend/src/components/serum/toDateSeries.ts`.
- Delete: `frontend/src/pages/ReplicateGroup/runSeries.ts` and its test.

**Interfaces:**
- Produces: `buildToDateSeries(rows: SerumGroupSample[], metric: 'gpt' | 'umol' | 'fe'): { points: ToDatePoint[]; series: string[] }`.
  - `ToDatePoint = { day: number; mean: number | null; sd: number | null; [seriesKey: string]: number | null }`, with the companion key `${seriesKey}__id: string` holding the experiment ID behind each value, for the tooltip.
  - Grouping is by `cumulative_day_bucket`. Rows with `is_variant` or a null bucket are skipped.
  - `mean`/`sd` (sample, n−1) are taken over `in_mean` rows with a value; `sd` is null when n < 2.
  - `series` are sorted: non-letter keys first, then letters.

- [ ] **Step 1: Failing vitest cases.**
  - `toDateSeries.test.ts`: the 004 shape gives day 14 mean = mean(19.13, 19.47) with an sd; day 4 has only series a with sd null; `points[i]['b__id'] === 'SERUM_Dissolution_004b-3-t5'` at day 14.
  - A variant row is excluded.
  - An outlier row is plotted under its series but excluded from the mean.
  - A letterless set gives one series and null sd everywhere.
  - The `fe` metric reads `fe_yield_h2_to_date_pct`.
  - `sampleRows` test: `fromSerumGroup` maps `day`/`cumH2Gt`/`runDays`/`runNumber`.
  - `RunSamplesTable` test: kind `'serum'` shows the "Run days" and "Run" headers and hides "g/t/day".
- [ ] **Step 2:** `npx vitest run src/components/serum src/components/results` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run again → PASS; `npm run lint && npm run type-check` exit 0.
- [ ] **Step 5:** Commit `[feat] Add serum group sample rows and series`.

### Task 4: `SerumGroupResults` and wiring on both pages

**Files:**
- Create: `frontend/src/components/serum/SerumH2Charts.tsx`, `frontend/src/components/serum/ReplicateStatsTable.tsx` and `frontend/src/components/serum/SerumGroupResults.tsx`.
- Modify: `frontend/src/pages/ReplicateGroup/index.tsx`. Order: header, then the Conditions card (the existing shared-conditions panel moved up), then `SerumGroupResults`, then `Collapsible` "Vials" (the existing members table).
- Remove: `SequentialRunsCard` and the old Rollup card.
- Modify: `frontend/src/pages/ExperimentDetail/ResultsTab.tsx`. Grouped mode renders `<SerumGroupResults baseId={baseId} />`.
- Delete: `frontend/src/pages/ExperimentDetail/GroupedResultsView.tsx`, its tests and `SequentialRunsCard.tsx` with its test. Update `ReplicateGroupPage.test.tsx` and the `ResultsTab` tests that mock `GroupedResultsView` or `getGroupRuns`.

**Interfaces:**
- Consumes: Task 3 `fromSerumGroup`, `buildToDateSeries`, `getGroupSamples`; `experimentsApi.getGroup` / `getGroupRollup` / `getGroupH2BackgroundRollup` (existing).
- Produces: `SerumGroupResults({ baseId }: { baseId: string })`. One React Query `['replicate-group-samples', baseId]`, `retry: false`. Renders:
  1. **Card "Samples":** `RunSamplesTable` with `kind="serum"`, `scope="run"`; `icpByResult` built from the rows' `icp`; Outlier/Background/Variant badges via `detailsExtra` or the segment cell (builder's choice); `emptyText` "No samples in this group yet".
  2. **Card "H₂ to date":** `SerumH2Charts`, with a g/t | µmol toggle on the main chart and a second chart for the `fe` metric only when any row has `fe_yield_h2_to_date_pct`. One `Line` per series (`chartColors.series[i % len]`), named by the series key; a dashed `chartColors.mean` line with an `ErrorBar` sd; x label "Cumulative day". The custom tooltip lists `experiment_id: value unit` for each series at that day. When no row has H₂: "No H₂ measurements in this group yet."
  3. **`Collapsible` "Replicate statistics"** (`defaultOpen={false}`): `ReplicateStatsTable({ baseId })`, today's table body and `NetCells` moved from `GroupedResultsView` unchanged, including the net H₂ columns and the "background has no H₂ data" note.

- [ ] **Step 1: Failing vitest cases.**
  - `SerumGroupResults.test.tsx`: renders a Samples row link for each experiment ID; renders "H₂ to date"; the g/t→µmol toggle switches `aria-pressed`; a no-H₂ group shows the empty copy; a group with an HPHT-type row and null `fe` renders without the Fe chart; Replicate statistics starts collapsed and shows the rollup rows when opened.
  - `ReplicateGroupPage.test.tsx`: the Conditions card appears before Samples; "Vials" is collapsible; there is no "Rollup" or "Sequential runs" text.
  - `ResultsTab` test: grouped mode renders `SerumGroupResults` (mock `getGroupSamples`).
- [ ] **Step 2:** `npx vitest run src/components/serum src/pages/ReplicateGroup src/pages/ExperimentDetail` → FAIL.
- [ ] **Step 3:** Implement and delete the retired files.
- [ ] **Step 4:** Run the full `npx vitest run`, then `npm run lint`, then `npm run type-check` → all exit 0.
- [ ] **Step 5:** Commit `[feat] Rework serum group view on both pages`.

### Task 5: Verify in the browser, docs, issue log

- [ ] Full scoped pytest: `tests/services/ tests/regression/ tests/api/ tests/models/ tests/views/ tests/data_migrations/` → pass.
- [ ] DevTools on dev (reach pages by in-app links; see memory "Hard reload 401s"):
  - `SERUM_Dissolution_004` must show b at 9.9 / 17.4 / 19.1 and c at 10.2 / 16.8 / 19.5, with the tooltip naming `SERUM_Dissolution_004b-3-t5` at day 14;
  - one destructive-only lettered group;
  - one letterless `-t` group (`SERUM_pH_002`);
  - one single-vial group;
  - the Results tab grouped mode of `SERUM_Dissolution_004b-t7`.
- [ ] Update `docs/user_guide` if it describes the Rollup card (grep "Rollup"). Add the issue-log entry, including the duplicate-primary-results follow-up. Commit `[chore] Log serum group page rework`.
