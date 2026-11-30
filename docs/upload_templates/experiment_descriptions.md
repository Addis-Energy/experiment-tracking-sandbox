# Experiment Descriptions Upload Template

**Source:** [backend/services/bulk_uploads/experiment_descriptions.py](../../backend/services/bulk_uploads/experiment_descriptions.py)
**Endpoint:** `POST /api/bulk-uploads/experiment-descriptions` (Bulk Uploads page, under *Less-used uploads*)

## Overview
Sets each listed experiment's `description` note: the `experiment_notes` row with `note_type='description'` that the app shows as the experiment's summary. An experiment can have only one (`uq_one_description_per_experiment`). `created_by` is the uploader's email.

## File Format
- **Format:** CSV or Excel. For Excel, the first sheet is read (the template's second sheet is `INSTRUCTIONS`).
- **Template:** `GET /api/bulk-uploads/templates/experiment-descriptions`

## Column Specifications

### Required Columns
- `experiment_id`
- `description`

### Column Aliases
Matched case-insensitively after trimming:
- **Experiment ID:** `experiment_id`, `experiment id`, `exp_id`, `exp id`
- **Description:** `description`, `description note`, `experiment description`, `note`

## Parsing Logic
- **Matching:** `_id_match.find_experiment_matches`. An exact ID wins; otherwise the match ignores case, symbols and zero padding. An ID matching several experiments is a row error naming them all.
- **One row per experiment:** rows whose IDs normalize alike (`HPHT_001`, `hpht-1`) reject the whole file before anything is written.
- **Blank cells:** empty, whitespace-only, and `nan` count as blank. A row blank in both columns is ignored (Excel trailing rows). A description without an ID is an error.

## Write Logic
| Situation | Result |
|---|---|
| Blank description | Skipped (`blank description`). Nothing is deleted. |
| No description yet | Created. Audit `modification_type='create'`. |
| Description exists, `overwrite_existing=false` (default) | Skipped. |
| Description exists, overwrite on, same text | Skipped (`unchanged`). No audit row. |
| Description exists, overwrite on, new text | Text replaced in place (same note id), `created_by` set to the uploader. Audit `modification_type='update'`, with `old_values` holding the old text and author. |

Any row error (unknown or ambiguous ID, missing ID) rolls back the whole file, as with the other uploads. `dry_run=true` runs everything and then rolls back.

## Output
The service returns `(created, updated, skipped, errors, feedbacks)`. Each feedback is `{row, experiment_id, status, reason?}`.
