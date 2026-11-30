# Experiment Descriptions Bulk Upload Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an "Experiment Descriptions" upload under *Less-used uploads*. It takes a two-column sheet (`experiment_id`, `description`) and writes each experiment's `description` note.

**Architecture:** A new service, `backend/services/bulk_uploads/experiment_descriptions.py`, modelled on `timepoint_modifications.py`. It parses the file, resolves IDs with `_id_match.find_experiment_matches`, writes through `backend/services/notes.add_note`, and logs every write to `ModificationsLog`. This is a new file, so no locked parser is edited. A new router endpoint, `POST /api/bulk-uploads/experiment-descriptions`, uses the shared `_finalize_write` (dry run, or any row error, rolls the whole file back). A new `UploadRow` on the Bulk Uploads page carries a "Replace existing descriptions" checkbox, like the ICP and XRD toggles.

**Tech Stack:** FastAPI, SQLAlchemy, pandas/openpyxl, React 18 + React Query, pytest, vitest.

**Spec:** The decisions in this plan (user request 2026-11-30 plus Mat's answers); there is no separate spec document:
- Template: column 1 `experiment_id`, column 2 `description`.
- If an experiment already has a description, the row is skipped by default. When the page toggle **Replace existing descriptions** is on, the existing note's text is replaced in place.
- A blank description cell skips the row. It never deletes anything.

## Global Constraints

- No schema change, no new package, no edit to any existing file in `backend/services/bulk_uploads/` (locked).
- At most one `description` note per experiment (`uq_one_description_per_experiment`). The service must never attempt a second one.
- `created_by` of a written or replaced note is the uploader's Firebase email (`current_user.email`), as with Timepoint Modifications.
- Every created or replaced note writes one `ModificationsLog` row (`modified_table="experiment_notes"`).
- Run pytest with `.venv/Scripts/python -m pytest`. Never run two pytest processes at once (shared `experiments_test` DB).
- Commit format: `[feat] <imperative, <50 chars>` with the `Tests added` / `Docs updated` lines and the Co-Authored-By trailer. Use `git commit -F <scratchpad file>`.
- Docs edits go through Write/Edit only, so the `project_context` sync hook fires.

## Review Focus

1. **The same experiment twice in one file**, including different spellings that normalize alike (`HPHT_001` / `hpht-1`). Expected: the whole file is rejected, naming the rows. Otherwise the second row would silently skip or overwrite the first. Test: Task 1 `test_duplicate_experiment_in_file_rejected`.
2. **Replace on, with text identical to the stored text.** Expected: skipped as "unchanged", with no audit row and no re-signing. Test: Task 1 `test_replace_with_identical_text_is_unchanged`.
3. **Blank-looking description cells** (empty, whitespace, pandas NaN, the text `nan`). Expected: skipped, never written as `'nan'`, never deleting. Test: Task 1 `test_blank_description_skips_and_never_deletes`.
4. **Excel trailing empty rows, and a description with no ID.** Expected: a row blank in both columns is ignored and not counted. An ID-less row with text is an error. Test: Task 1 `test_fully_blank_rows_ignored_and_missing_id_is_error`.
5. **Replacing a researcher's hand-written description.** Expected: the text and `created_by` become the uploader's, and the audit row keeps the old text and old author. Test: Task 1 `test_replace_on_overwrites_in_place_and_audits_old_author`.

---

### Task 1: Service — `ExperimentDescriptionsService`

**Files:**
- Create: `backend/services/bulk_uploads/experiment_descriptions.py`
- Test: `tests/services/bulk_uploads/test_experiment_descriptions.py` (use `make_excel` from `.excel_helpers`; seed `Experiment` rows as `test_timepoint_modifications.py::_seed_experiment_with_result` does, minus the result)

**Interfaces:**
- Consumes: `find_experiment_matches(db, raw_id) -> list[Experiment]` and `normalize_id(raw) -> str` from `backend/services/bulk_uploads/_id_match.py`; `add_note(db, experiment, text, *, note_type, created_by)` from `backend/services/notes.py`.
- Produces:
  - `ExperimentDescriptionsService.bulk_set_from_bytes(db: Session, file_bytes: bytes, overwrite_existing: bool = False, uploaded_by: str = "bulk_upload") -> tuple[int, int, int, list[str], list[dict]]`, returning `(created, updated, skipped, errors, feedbacks)`.
  - Module constants `EXPERIMENT_ID_ALIASES = {"experiment_id", "experiment id", "exp_id", "exp id"}` and `DESCRIPTION_ALIASES = {"description", "description note", "experiment description", "note"}`, matched case-insensitively on stripped headers.
  - Feedback dicts look like `{"row": int, "experiment_id": str, "status": "created"|"updated"|"skipped", "reason"?: str}`. Skip reasons are exactly `"blank description"`, `"description already exists; turn on Replace existing descriptions to replace it"` and `"unchanged"`.

Row semantics (row numbers are `idx + 2`):
- File read: same xlsx/xls/csv sniffing as `timepoint_modifications.py`. A failure returns `(0,0,0,["Failed to read file: …"],[])`.
- Missing column → `["Missing required columns: experiment_id, description"]` (only the missing ones).
- Duplicate pre-scan keyed on `normalize_id(experiment_id)`: any duplicate rejects the whole file before any write. The first error is `"File lists the same experiment more than once. Keep one row per experiment and re-upload."`, followed by one `"Row N: duplicate of row M (ID)"` per duplicate.
- ID and description both blank → ignored, not counted. ID blank, text present → error `"Row N: missing experiment_id"`.
- Text blank (None, NaN, whitespace, `"nan"`) → skipped, reason `"blank description"`.
- 0 matches → error `"Row N: experiment 'X' not found"`. More than 1 → the ambiguity error worded as in `timepoint_modifications.py:174-177`.
- No existing description → `add_note(..., note_type=NoteType.description, created_by=uploaded_by)`, audit `modification_type="create"` with `old_values=None` and `new_values={"note_type": "description", "note_text": text}`, status `created`.
- Existing description and `overwrite_existing=False` → skipped, "already exists" reason.
- Existing, overwrite on, identical text → skipped, reason `"unchanged"`, no audit row.
- Existing, overwrite on, different text → set `note_text` and `created_by=uploaded_by` on the same row, then flush. Audit `modification_type="update"` with `old_values={"note_id", "note_text", "created_by"}` (old) and `new_values` (new). Status `updated`.

- [ ] **Step 1: Write the failing tests**

All take `db_session`. The assertions are on the returned tuple, on the `ExperimentNotes` rows for the experiment (`note_type == NoteType.description`), and on `ModificationsLog` rows with `modified_table == "experiment_notes"`:
- `test_creates_description_for_experiment_without_one`: `created == 1`, one note with `(NoteType.description, "Olivine + NiCl2, 200 C", "a@b.com")`, one audit row with `modification_type == "create"`.
- `test_existing_description_skipped_without_replace`: seed a description `"old"` by `"r@b.com"`. Expect `skipped == 1`, the text is still `"old"`, the feedback reason names the toggle, and no audit row.
- `test_replace_on_overwrites_in_place_and_audits_old_author`: the same note id, text `"new"`, `created_by == "a@b.com"`. The audit row has `old_values["note_text"] == "old"` and `old_values["created_by"] == "r@b.com"`.
- `test_replace_with_identical_text_is_unchanged`: `skipped == 1`, reason `"unchanged"`, `created_by` still `"r@b.com"`, no audit row.
- `test_blank_description_skips_and_never_deletes`: rows `["E1", None]`, `["E2", "   "]` and `["E3", "nan"]`, with an existing description on E1 and `overwrite_existing=True`. Expect `skipped == 3`, E1's note untouched, and no note text equal to `"nan"`.
- `test_fully_blank_rows_ignored_and_missing_id_is_error`: rows `[None, "text"]` then `[None, None]` (the blank row last, since pandas may drop it on read either way). Expect `skipped == 0` and `errors == ["Row 2: missing experiment_id"]`.
- `test_duplicate_experiment_in_file_rejected`: `"HPHT_DESC001"` and `"hpht-desc-1"` resolve to one experiment. Expect `errors[0]` to start with `"File lists the same experiment more than once"` and no note written.
- `test_unknown_and_ambiguous_ids_are_errors`: the unknown ID gives `"Row 2: experiment 'NOPE_1' not found"`. For the ambiguous case, seed two IDs that normalize alike (see `test_timepoint_modifications.py::test_ambiguous_experiment_id_reports_candidates`); expect `"ambiguous"` in the error.
- `test_missing_description_column_returns_error`: headers `["experiment_id", "notes_text"]`. Expect one error containing `"description"`.
- `test_header_aliases_accepted`: headers `["Experiment ID", "Description"]`. Expect `created == 1`.

- [ ] **Step 2: Run them to verify they fail**

Run: `.venv/Scripts/python -m pytest tests/services/bulk_uploads/test_experiment_descriptions.py -v`
Expected: collection error / `ModuleNotFoundError: backend.services.bulk_uploads.experiment_descriptions`.

- [ ] **Step 3: Implement the service** per the Interfaces block and the row semantics above. Copy the file-loading block and `_resolve_col` pattern from `timepoint_modifications.py` (a copy, not an import: that module is locked and its helpers are private). Write a module docstring stating the three decisions in the Spec line.

- [ ] **Step 4: Run tests to verify they pass**

Run: `.venv/Scripts/python -m pytest tests/services/bulk_uploads/test_experiment_descriptions.py -v`, then `.venv/Scripts/flake8 backend/services/bulk_uploads/experiment_descriptions.py`
Expected: 10 passed; flake8 clean.

- [ ] **Step 5: Commit**: `[feat] Add experiment descriptions upload service`.

---

### Task 2: API — endpoint and template

**Files:**
- Modify: `backend/api/routers/bulk_uploads.py`. Add the endpoint after `upload_timepoint_modifications` (~line 559), and add a branch in `_get_template_bytes` (~line 933).
- Test: `tests/api/test_bulk_uploads.py`. Add `"/api/bulk-uploads/experiment-descriptions"` to the auth-rejection endpoint list (~line 959) and `"experiment-descriptions"` to `_TEMPLATE_TYPES` (~line 1018).
- Docs: `docs/api/API_REFERENCE.md` (an entry beside Timepoint Modifications), `docs/upload_templates/experiment_descriptions.md` (new, in the style of `timepoint_modifications.md`).

**Interfaces:**
- Consumes: `ExperimentDescriptionsService.bulk_set_from_bytes` (Task 1), with a lazy import inside the endpoint as the neighbours do.
- Produces: `POST /api/bulk-uploads/experiment-descriptions`, with multipart `file`, form `overwrite_existing: bool = False` and `dry_run: bool = False`. It returns `UploadResponse(created, updated, skipped, errors, feedbacks, message="Experiment Descriptions: {c} created, {u} updated, {s} skipped", dry_run)` via `_finalize_message`. On an exception it returns `_upload_failed(db, "experiment_descriptions_upload_failed", exc)`. `GET /api/bulk-uploads/templates/experiment-descriptions` is built with `_simple_template(headers=["experiment_id", "description"], required={"experiment_id", "description"}, example_row=["HPHT_001", "Olivine + 0.1 M NiCl2, 200 °C, 3 MPa N2"], instructions=[...])`. The instruction rows cover: the header row, each column, "existing descriptions are skipped unless Replace existing descriptions is ticked on the page", "a blank description skips the row and never deletes", "one row per experiment", and "any row error discards the whole file".

- [ ] **Step 1: Write the failing tests** (mock the service through `patch.dict(sys.modules, {...})` exactly as in `test_timepoint_modifications_returns_upload_response_shape`):
  - `test_experiment_descriptions_returns_upload_response_shape`: the mock returns `(2, 1, 1, [], [])`. Expect `body["created"] == 2`, `body["updated"] == 1`, `body["skipped"] == 1`, and `"Experiment Descriptions" in body["message"]`.
  - `test_experiment_descriptions_passes_overwrite_and_uploader`: post `overwrite_existing="true"`. Expect the mock to have been called with `overwrite_existing=True, uploaded_by=<the test user's email>`.
  - `test_experiment_descriptions_dry_run_rolls_back`: mirror `test_timepoint_modifications_dry_run_rolls_back`, asserting commit is not called and rollback is called.
  - `test_experiment_descriptions_template_columns`: download the template and expect sheet 1 row 1 to be `["experiment_id", "description"]` and an `INSTRUCTIONS` sheet to exist.
  - The parametrized auth and template tests pick up the new entries.

- [ ] **Step 2: Run to verify failure**: `.venv/Scripts/python -m pytest tests/api/test_bulk_uploads.py -k "experiment_descriptions or experiment-descriptions" -v`. Expected: 404/401 mismatches.

- [ ] **Step 3: Implement** the endpoint and the template branch.

- [ ] **Step 4: Run** the file `tests/api/test_bulk_uploads.py -v`. Expected: all pass. Then write the two docs.

- [ ] **Step 5: Commit**: `[feat] Add experiment descriptions upload endpoint`.

---

### Task 3: Frontend — Less-used row with replace toggle

**Files:**
- Modify: `frontend/src/api/bulkUploads.ts`. Add `uploadExperimentDescriptions` after `uploadTimepointModifications` (~line 168) and add `'experiment-descriptions'` to the `TemplateType` union.
- Modify: `frontend/src/pages/BulkUploads.tsx`. Add a `descOverwrite` state, a `DescriptionOverwriteToggle` component in the style of `IcpOverwriteToggle`, and a new `UploadRow` directly after Timepoint Modifications (item 8).
- Test: `frontend/src/pages/__tests__/BulkUploads.test.tsx`. Add `uploadExperimentDescriptions: vi.fn()` to the mock, and add the title to the hidden/visible assertions.
- Docs: `docs/user_guide/BULK_UPLOADS.md` (a section for the new upload), `.claude/rules/MODELS-notes.md` (add "the Experiment Descriptions uploader's email" to the `created_by` list and to the `description` write paths in the Dual-write/Write paths bullet).

**Interfaces:**
- Consumes: the Task 2 endpoint and template type.
- Produces: `bulkUploadsApi.uploadExperimentDescriptions(file: File, overwriteExisting: boolean): Promise<BulkUploadResult>`, which posts `fileForm(file)` with `overwrite_existing` appended as `'true'|'false'` (follow how `uploadIcpOes` sends its overwrite flag). The row has `id="experiment-descriptions"` and `title="Experiment Descriptions"`, with description `"Bulk-add or replace each experiment's description note"`, accept `.xlsx,.xls,.csv`, and `templateType="experiment-descriptions"`. Checkbox label: `Replace existing descriptions`. Off text: "Experiments that already have a description are skipped." On text (amber, as ICP): "Existing descriptions for experiments in this file will be replaced with the text from this upload. The old text is kept in the audit log." Help text: "Required columns: experiment_id, description (one row per experiment). A blank description skips the row; nothing is deleted. Any row error (unknown or ambiguous ID) discards the whole file." `skippedMessage` when the toggle is off: "Some rows were skipped because the experiment already has a description or the cell was blank. Tick 'Replace existing descriptions' to replace existing ones."

- [ ] **Step 1: Write the failing tests** in `BulkUploads.test.tsx`:
  - In `hides demoted widgets until…`: `expect(screen.queryByText('Experiment Descriptions')).toBeNull()` before expanding and `getByText` after.
  - New `describe('BulkUploadsPage — experiment descriptions upload')` with `it('sends the replace flag the checkbox shows')`. Expand *Less-used uploads*, open the row, upload a file (same input lookup as the ICP test) and expect `uploadExperimentDescriptions` to have been called with `(expect.any(File), false)`. Tick `Replace existing descriptions`, upload again, and expect it called with `(expect.any(File), true)`.

- [ ] **Step 2: Run to verify failure**: `cd frontend; npx vitest run src/pages/__tests__/BulkUploads.test.tsx`. Expected: the new assertions FAIL.

- [ ] **Step 3: Implement** the API function, toggle and row.

- [ ] **Step 4: Verify**: `npx vitest run src/pages/__tests__/` passes, and `npm run lint` and `npm run type-check` exit 0 (baseline is zero).

- [ ] **Step 5: Commit**: `[feat] Add experiment descriptions upload row`.

---

### Task 4: End-to-end check

- [ ] **Step 1:** Run the backend scoped suite once: `.venv/Scripts/python -m pytest tests/services tests/api tests/models tests/regression tests/views tests/data_migrations -q`. Expected: no new failures (baseline about 1964 passed).
- [ ] **Step 2:** In Chrome DevTools on the running dev app (reach Bulk Uploads by in-app link):
  - Download the template.
  - Upload a two-row CSV for a dev experiment without a description, with the toggle off. Expect "1 created" and the description shown on the experiment page.
  - Re-upload with different text and the toggle off. Expect the row skipped.
  - Upload with the toggle on. Expect "1 updated" and the new text shown.
  - Restore the experiment's original description afterwards (or use an experiment with none and delete the note through the Notes tab).
- [ ] **Step 3:** Hand off to `/complete-task` (issue-log entry, docs check, merge to develop).
