"""Add the v_serum_run_samples reporting view (serum sequential runs).

Additive: one view, no table or column changes. One row per primary result of a
lettered serum vial that belongs to a run chain (root vial SERUM_X_004b-t7,
re-runs 004b-2-t2 and 004b-3-t5 linked by parent_experiment_fk), with the
chain's running H2 sums. Each run's H2 is incremental (headspace refreshed at
the recrimp), so the running sums are the vial's H2 to date.

upgrade() drops the view first (IF EXISTS) because the API recreates every
_VIEWS entry on startup: on a database where the new code has already run, the
view exists before this migration does. downgrade() drops the view only. No
other view selects from it.

Revision ID: 42a6e403aa9f
Revises: e4b9c2d7a6f1
Create Date: 2026-12-01
"""
from typing import Sequence, Union

from alembic import op

revision: str = "42a6e403aa9f"
down_revision: Union[str, None] = "e4b9c2d7a6f1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Exactly database/event_listeners.py's _VIEWS["v_serum_run_samples"] (a test
# checks), with TIMEPOINT_TOKEN_SQL_PATTERN written out.
_V_SERUM_RUN_SAMPLES = r"""
    CREATE VIEW v_serum_run_samples AS
    WITH RECURSIVE anc AS (
        SELECT e.id AS experiment_fk, e.id AS ancestor_fk, 0 AS depth
        FROM experiments e
        WHERE e.replicate_label IS NOT NULL
        UNION ALL
        SELECT anc.experiment_fk, p.id, anc.depth + 1
        FROM anc
        JOIN experiments c ON c.id = anc.ancestor_fk
        JOIN experiments p ON p.id = c.parent_experiment_fk
                          AND p.base_experiment_id = c.base_experiment_id
                          AND p.replicate_label = c.replicate_label
        WHERE anc.depth < 50
    ), roots AS (
        SELECT DISTINCT ON (experiment_fk)
            experiment_fk,
            ancestor_fk                            AS chain_root_fk
        FROM anc
        ORDER BY experiment_fk, depth DESC
    ), chains AS (
        SELECT chain_root_fk
        FROM roots
        GROUP BY chain_root_fk
        HAVING count(*) >= 2
    ), s AS (
        SELECT
            er.id                                  AS result_id,
            e.experiment_id,
            er.experiment_fk,
            e.base_experiment_id,
            e.replicate_label,
            r.chain_root_fk,
            root.experiment_id                     AS chain_root_id,
            COALESCE(substring(
                regexp_replace(e.experiment_id, '-t[0-9]+(\.[0-9]+)?$', '')
                from '[0-9][a-z]-([0-9]+)$')::int, 1)
                                                   AS run_number,
            er.time_post_reaction_days,
            er.cumulative_time_post_reaction_days,
            sr.measurement_date                    AS sample_date,
            sr.h2_concentration,
            sr.h2_micromoles,
            sr.h2_grams_per_ton_yield,
            sr.final_ph
        FROM roots r
        JOIN chains ch                   ON ch.chain_root_fk = r.chain_root_fk
        JOIN experiments e               ON e.id = r.experiment_fk
        JOIN experiments root            ON root.id = r.chain_root_fk
        JOIN experimental_results er     ON er.experiment_fk = e.id
        LEFT JOIN scalar_results sr      ON sr.result_id = er.id
        WHERE er.is_primary_timepoint_result = TRUE
    ), w AS (
        SELECT
            s.*,
            SUM(COALESCE(s.h2_micromoles, 0)) OVER win
                                                   AS cumulative_h2_micromoles,
            SUM(COALESCE(s.h2_grams_per_ton_yield, 0)) OVER win
                                                   AS cumulative_h2_grams_per_ton
        FROM s
        WINDOW win AS (PARTITION BY chain_root_fk
                       ORDER BY cumulative_time_post_reaction_days, result_id
                       ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
    )
    SELECT
        result_id,
        experiment_id,
        experiment_fk,
        base_experiment_id,
        replicate_label,
        chain_root_fk,
        chain_root_id,
        run_number,
        time_post_reaction_days,
        cumulative_time_post_reaction_days,
        sample_date,
        h2_concentration,
        h2_micromoles,
        h2_grams_per_ton_yield,
        final_ph,
        cumulative_h2_micromoles,
        cumulative_h2_grams_per_ton
    FROM w
"""


def upgrade() -> None:
    op.execute("DROP VIEW IF EXISTS v_serum_run_samples CASCADE")
    op.execute(_V_SERUM_RUN_SAMPLES)


def downgrade() -> None:
    op.execute("DROP VIEW IF EXISTS v_serum_run_samples CASCADE")
