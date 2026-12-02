# Serum Group Page Rework — Design

**Date:** 2026-12-02 · **Requested by:** Mat · **Status:** draft for approval

## Intent

The serum replicate group page (`/experiments/groups/{baseId}`, `frontend/src/pages/ReplicateGroup`) should make every result in one group of serum vials easy to read. Each vial's values must be labelled with its experiment ID, and a single "H₂ to date" picture must work for both kinds of vial:

- **Destructively sampled vials** (`004a-t4`, `SERUM_pH_002-t1/-t3/-t7`). The vial is opened once, so its H₂ is everything produced since day 0, which is already "to date".
- **Sequential re-runs** (`004b-t7` → `004b-2-t2` → `004b-3-t5`). The vial is recrimped with fresh headspace, so each run's H₂ covers that run only. "To date" is the running sum along the chain, which `v_serum_run_samples` already computes (2026-12-01 work).

**Why now.** Sequential runs landed on 2026-12-01. The current Rollup chart plots each vial at its *own* day, so run 2 (2 days) sits before run 1 (7 days) and the chart zig-zags. The replicate lines are labelled "replicate a/b/c", not by experiment ID, and the IDs appear as a loose row of links above the chart.

## Goals

1. Lead with a **Samples table**: one row per primary result of every vial in the group, labelled by experiment ID, in the HPHT run-page style (`RunSamplesTable`, with note/MOD/ICP/details expanders).
2. Show an **"H₂ to date" chart**:
   - x = cumulative day, y = H₂ to date;
   - one line per replicate letter;
   - every point identifiable by its experiment ID (tooltip);
   - a dashed mean ± sd across letters wherever several letters share a cumulative day;
   - metric toggle g/t | µmol;
   - a second small chart for Fe²⁺ → H₂ yield to date when any vial has it (mirrors HPHT `H2Charts`).
3. Keep today's information, demoted to collapsible sections:
   - **Replicate statistics:** today's per-day mean ± sd table, including the net (background-adjusted) H₂ columns.
   - **Vials:** today's members table (status, outlier, background, divergent conditions).
4. One request for the samples data. No per-vial fan-out of `GET /experiments/{id}/results`, which today's rollup does (up to 15 requests).

## Non-goals

- No new page or nav entry, and no serum list page (Mat, 2026-12-02: "we don't need another dedicated page").
- No net (background-adjusted) H₂ in the chart. Net stays in the Replicate statistics section.
- No "to date" lines for pH or ppm, which are not additive. They appear in the table only.
- No inline sample entry or edit on this page (the HPHT page has "+ Add sample"). Vials are still edited on their own pages, so the read-only notice stays.
- No change to `v_results_scalar_rollup`, the background views, or anything outside serum groups.

## Anti-goals (would make it a failure even if it works)

- A chart where accumulating H₂ appears to drop, i.e. plotting a re-run's per-run value as if it were to-date.
- A point or line that can't be traced to the experiment ID behind it.
- Outlier or background vials silently counted in the mean. They are shown and tagged, but excluded from mean ± sd, matching `v_results_scalar_rollup` (issue #152 rule: backgrounds are excluded only when the group also has non-background, non-outlier vials).
- Regressing groups with no letters (`SERUM_pH_002-t1/-t3/-t7`, issue #101) or single-vial groups (the median group has 1 vial).

## Constraints

- Stack: React 18 + React Query + Recharts + Tailwind brand tokens (no hex, no inline styles), FastAPI + PostgreSQL views created at startup in `database/event_listeners.py` **and** by an additive Alembic migration with a parity test (`tests/models/`).
- `frontend/package.json` is unchanged (no new packages).
- Serum `experiment_type` has several spellings (SERUM / Serum / Serum Vial). The group page is type-agnostic today, so keep membership type-agnostic.
- Group membership is the existing definition: `COALESCE(base_experiment_id, experiment_id) = base_id`, the same key as `v_results_scalar_rollup` and `group_exists`.
- Never run two pytest processes at once (shared `experiments_test`).

## Approaches considered

- **A. Server-side samples view + one endpoint (chosen; Mat handed the how to Claude).** A view gives one row per primary result of every experiment in the group, with letter, run number, own day, cumulative day and H₂ to date. A re-run chain's to-date is the running sum (the `v_serum_run_samples` rule); every other vial's to-date is its own value. Served by `GET /api/experiments/groups/{base_id}/samples` with notes attached (reuse `run_service.attach_notes`). The frontend adapts rows into `SampleRow` and a new multi-letter chart. The cumulative rule lives in one place, is SQL-testable, and the page needs one request.
- **B. Assemble in the browser.** Fetch the group, each vial's results and `/runs`, then compute to-date in TypeScript. No backend change, but the cumulative rule would exist twice and the per-vial request fan-out stays.
- **Dropped:** extending the HPHT/CF `run_service` run model to serum. Its segment/run abstraction is one chain per base ID; a serum group is several parallel letter chains plus destructive vials.

## Decided

**By Mat:**
- Scope is one group's page only.
- The chart shows H₂ to date with experiment IDs labelled (option A).
- Layout as played back: Conditions, then Samples, then H₂ to date, then collapsible Replicate statistics and Vials.
- **The ExperimentDetail Results tab gets the same new view** (Mat, 2026-12-02).
  - Its group section (`ResultsTab.tsx`, which renders `GroupedResultsView` today) shows the same Samples table, H₂ to date charts and Replicate statistics for the experiment's group.
  - Both places render one shared component, e.g. `SerumGroupResults({ baseId })`.
  - `GroupedResultsView` and its per-vial fetches are retired, and `GroupedResultsView.test.tsx` is replaced by tests of the new component.

**By Claude (Mat can correct):**

1. **The view** `v_serum_group_samples` replaces `v_serum_run_samples`. Same columns plus the ones below, now covering every experiment in a group, not only chains:
   - `group_id` = `COALESCE(base_experiment_id, experiment_id)`;
   - `chain_root_fk` = the chain root for chain members, else the experiment's own id;
   - `is_chain` (boolean);
   - `run_number`: 1 for a root, N for `-N`, NULL for a non-chain vial;
   - `h2_to_date_grams_per_ton` and `h2_to_date_micromoles`;
   - `fe_yield_h2_to_date_pct`, which follows the same rule using `ferrous_iron_yield_h2_pct`;
   - the flags `is_outlier` and `is_background`;
   - `sample_date`, `gc_run_date`, `sample_tube_number`, `h2_concentration`, `final_ph`, `final_conductivity_mS_cm`, `sampling_volume_mL` (the `SampleRow` fields).
   - Treatment variants (`_Desorption`) are included as non-chain rows with their own values.
   - The old `/groups/{base_id}/runs` route and view are removed in the same change; only `SequentialRunsCard` uses them.
2. **Cumulative day** for a non-chain vial is its own `cumulative_time_post_reaction_days`, which for a parentless vial equals its own day.
3. **The Samples table** reuses `RunSamplesTable` through a new `fromSerumGroup` adapter in `sampleRows.ts`, with a new `SampleKind` `'serum'`. Its columns:
   - Experiment ID, Date, Cum. day, Run days, Run, H₂ ppm, µmol, g/t, H₂ to date g/t, Fe²⁺ H₂ %, pH, Conductivity, Result note;
   - the expanders HPHT already has;
   - Outlier/Background badges on the ID.
   - Ordering: grouped by letter, letterless vials first, newest cumulative day first within a letter.
4. **The chart** is a new `SerumH2Charts` component beside `H2Charts`, sharing its axis and tick style:
   - one `Line` per letter, colour `chartColors.series[i]`;
   - a dashed `chartColors.mean` line with `ErrorBar` sd;
   - a custom tooltip listing each point's experiment ID and value.
   - Letterless vials form one series named after the stem (`SERUM_pH_002`).
   - A pure function `buildToDateSeries(rows, metric)` does the per-day grouping and is unit-tested. It replaces `runSeries.ts`. Mean and sd exclude outlier rows, and background rows under the #152 rule.
5. **Conditions** reuses the existing shared-conditions panel, moved to the top as a card. Additives stay as they are.
6. **Replicate statistics** is today's `GroupedResultsView` table part, without its chart, controls or per-vial fetches, inside a `Collapsible`.
7. **The H₂ background** control stays in the header, unchanged.
8. **Groups with no H₂ yet:** the chart card shows "No H₂ measurements in this group yet." (the HPHT copy, adapted), and the table still shows the vials.
9. **Treatment variants** (`SERUM_001a-2_Desorption`, `_Text` IDs) follow the HPHT/CF rule.
   - The view carries an `is_variant` flag (same definition as `v_hpht_samples`), and the variant's `h2_to_date_*` and `fe_yield_h2_to_date_pct` are NULL.
   - Variants appear in the Samples table, tagged, but in neither the chart nor the mean, so a desorption reading never makes a letter's line drop.
10. **The group parent and letterless vials count in the mean.** This matches `v_results_scalar_rollup` (issue #83, confirmed intended), so the chart's mean agrees with the Replicate statistics table on the same page.
    - In a lettered group, the parent's own results form a series labelled with its experiment ID.
    - In a letterless `-t` set, the vials form one series labelled with the stem.
11. **"Letters share a day":** points are grouped for the mean on `normalize_timepoint(cumulative day)`, the same tolerance the rollup buckets use (`backend/services/result_merge_utils.py::normalize_timepoint`, rounding to `TIMEPOINT_BUCKET_DECIMALS`). The view exposes `cumulative_day_bucket` computed the same way: SQL `round()` to the same precision, checked by a Python/SQL agreement test. Exact float equality is not used.
12. **Repeated primary results** (e.g. `SERUM_Dissolution_001a/b/c` holding the same H₂ at day 6 and day 7) are kept as separate rows, as stored. Cleaning them up is a separate data task, listed under Follow-ups; this page shows the data as it is.
13. **Cumulative day for the chart** is measured independently of the group parent:
    - for a non-chain vial, its own `time_post_reaction_days`;
    - for a chain member, the sum of run durations from its chain root (root's max time + …), computed in the view by walking the chain.
    - The stored `cumulative_time_post_reaction_days` adds the group parent's time when the parent has results, so it would shift every lettered vial; the view does not use it for x.

## Follow-ups (not in this work)

- Duplicate primary results on `SERUM_Dissolution_001a/b/c`, `002a/b` (same H₂ at day 6 and 7) and the extra day-7 rows on `SERUM_pH_001a-t3`, `001c-t3`, `003a-t3`: needs a data review with the researcher.

## Left to the builder

- Exact Tailwind layout and spacing, following `HphtRunPage`.
- Whether `RunSamplesTable` needs a small extension for Run and Run days columns (preferred) or the adapter can reuse existing columns.
- The recursive CTE details, following the reviewed `v_serum_run_samples` SQL in `database/event_listeners.py`.
- Test fixtures. These must cover at least:
  - destructive-only letters;
  - mixed (SERUM_Dissolution_004 shape);
  - a letterless `-t` set;
  - a single vial;
  - outlier and background exclusion from the mean;
  - a treatment variant.

## Verification

- View tests on the shapes above. Expected values for 004:
  - a = 9.56 at day 4;
  - b = 9.93 / 17.40 / 19.13 at days 7 / 9 / 14;
  - c = 10.18 / 16.81 / 19.48;
  - the mean at day 14 is the mean of b and c only.
- Full scoped pytest, ReplicateGroup vitest, lint and type-check.
- DevTools on dev (12-01 data): SERUM_Dissolution_004, one destructive-only lettered group, one letterless `-t` group, and one single-vial group.
