"""Serum group samples view (replaces v_serum_run_samples)

Revision ID: 969571cd8713
Revises: 42a6e403aa9f
Create Date: 2026-12-02

View only. v_serum_group_samples gives one row per primary result of every
experiment with its group key, cumulative day and H2 to date (serum group page
rework, docs/superpowers/specs/2026-12-02-serum-group-page-design.md). It
replaces v_serum_run_samples, whose only reader (GET /groups/{base_id}/runs)
is removed in the same change. API startup (database/event_listeners.py) may
already have created the new view, so upgrade drops it first. Downgrade
restores v_serum_run_samples.
"""
from alembic import op

revision = "969571cd8713"
down_revision = "42a6e403aa9f"
branch_labels = None
depends_on = None

# Same SQL as database/event_listeners.py _VIEWS["v_serum_group_samples"]
# (TIMEPOINT_TOKEN_SQL_PATTERN written out); tests/models/
# test_serum_group_samples_view.py pins the two together.
_V_SERUM_GROUP_SAMPLES = r"""
        CREATE VIEW v_serum_group_samples AS
        WITH RECURSIVE x AS (
            SELECT
                e.*,
                regexp_replace(e.experiment_id, '-t[0-9]+(\.[0-9]+)?$', '')
                                                       AS stem,
                substring(regexp_replace(e.experiment_id, '-t[0-9]+(\.[0-9]+)?$', '')
                          from '_([^_]*)$')            AS last_seg
            FROM experiments e
        ), v AS (
            SELECT
                x.*,
                COALESCE(
                    x.last_seg IS NOT NULL
                    AND x.last_seg !~ '^[0-9]+[a-z]$'
                    AND x.last_seg !~ '^[0-9]+$'
                    AND position('-' in x.last_seg) = 0
                    AND position('_' in regexp_replace(x.stem, '_[^_]*$', '')) > 0,
                    false)                             AS is_variant
            FROM x
        ), lastv AS (
            SELECT DISTINCT ON (er.experiment_fk)
                er.experiment_fk,
                er.time_post_reaction_days             AS max_days,
                sr.h2_grams_per_ton_yield              AS gpt,
                sr.h2_micromoles                       AS umol,
                sr.ferrous_iron_yield_h2_pct           AS fe
            FROM experimental_results er
            LEFT JOIN scalar_results sr ON sr.result_id = er.id
            WHERE er.is_primary_timepoint_result = TRUE
            ORDER BY er.experiment_fk, er.time_post_reaction_days DESC NULLS LAST, er.id DESC
        ), anc AS (
            SELECT v.id AS experiment_fk, v.id AS ancestor_fk, 0 AS depth,
                   0::double precision AS off_days, 0::double precision AS off_gpt,
                   0::double precision AS off_umol, 0::double precision AS off_fe
            FROM v
            WHERE NOT v.is_variant
            UNION ALL
            SELECT anc.experiment_fk, p.id, anc.depth + 1,
                   anc.off_days + COALESCE(l.max_days, 0),
                   anc.off_gpt + COALESCE(l.gpt, 0),
                   anc.off_umol + COALESCE(l.umol, 0),
                   anc.off_fe + COALESCE(l.fe, 0)
            FROM anc
            JOIN v c ON c.id = anc.ancestor_fk
            JOIN v p ON p.id = c.parent_experiment_fk
                    AND p.base_experiment_id = c.base_experiment_id
                    AND p.replicate_label IS NOT DISTINCT FROM c.replicate_label
                    AND NOT p.is_variant
            LEFT JOIN lastv l ON l.experiment_fk = p.id
            WHERE anc.depth < 50
        ), roots AS (
            SELECT DISTINCT ON (experiment_fk)
                experiment_fk,
                ancestor_fk                            AS chain_root_fk,
                off_days, off_gpt, off_umol, off_fe
            FROM anc
            ORDER BY experiment_fk, depth DESC
        ), chains AS (
            SELECT chain_root_fk
            FROM roots
            GROUP BY chain_root_fk
            HAVING count(*) >= 2
        ), g AS (
            SELECT COALESCE(base_experiment_id, experiment_id) AS group_key,
                   bool_and(COALESCE(is_background, false))   AS all_background
            FROM experiments
            WHERE NOT COALESCE(is_outlier, false)
            GROUP BY 1
        ), s AS (
            SELECT
                er.id                                  AS result_id,
                v.experiment_id,
                er.experiment_fk,
                COALESCE(v.base_experiment_id, v.experiment_id)
                                                       AS group_id,
                v.replicate_label,
                COALESCE(v.replicate_label,
                         CASE WHEN ch.chain_root_fk IS NOT NULL THEN rootv.stem END,
                         v.stem)                       AS series_key,
                CASE WHEN ch.chain_root_fk IS NULL THEN NULL
                     WHEN v.id = r.chain_root_fk THEN 1
                     ELSE substring(v.stem from '-([0-9]+)$')::int
                END                                    AS run_number,
                ch.chain_root_fk IS NOT NULL           AS is_chain,
                v.is_variant,
                COALESCE(v.is_outlier, false)          AS is_outlier,
                COALESCE(v.is_background, false)       AS is_background,
                NOT COALESCE(v.is_outlier, false)
                    AND NOT v.is_variant
                    AND (NOT COALESCE(v.is_background, false)
                         OR COALESCE(g.all_background, false))
                                                       AS in_mean,
                er.time_post_reaction_days,
                CASE WHEN ch.chain_root_fk IS NOT NULL
                     THEN r.off_days + er.time_post_reaction_days
                     ELSE er.time_post_reaction_days
                END                                    AS cumulative_day,
                r.off_gpt,
                r.off_umol,
                r.off_fe,
                sr.measurement_date                    AS sample_date,
                sr.gc_run_date,
                er.sample_tube_number,
                sr.h2_concentration,
                sr.h2_micromoles,
                sr.h2_grams_per_ton_yield,
                sr.ferrous_iron_yield_h2_pct,
                sr.final_ph,
                sr."final_conductivity_mS_cm",
                sr."sampling_volume_mL"
            FROM experimental_results er
            JOIN v                      ON v.id = er.experiment_fk
            LEFT JOIN roots r           ON r.experiment_fk = v.id
            LEFT JOIN chains ch         ON ch.chain_root_fk = r.chain_root_fk
            LEFT JOIN v rootv           ON rootv.id = r.chain_root_fk
            LEFT JOIN g                 ON g.group_key = COALESCE(v.base_experiment_id, v.experiment_id)
            LEFT JOIN scalar_results sr ON sr.result_id = er.id
            WHERE er.is_primary_timepoint_result = TRUE
        )
        SELECT
            result_id,
            experiment_id,
            experiment_fk,
            group_id,
            replicate_label,
            series_key,
            run_number,
            is_chain,
            is_variant,
            is_outlier,
            is_background,
            in_mean,
            time_post_reaction_days,
            cumulative_day,
            round(cumulative_day::numeric, 4)::double precision
                                                       AS cumulative_day_bucket,
            sample_date,
            gc_run_date,
            sample_tube_number,
            h2_concentration,
            h2_micromoles,
            h2_grams_per_ton_yield,
            ferrous_iron_yield_h2_pct,
            final_ph,
            "final_conductivity_mS_cm",
            "sampling_volume_mL",
            CASE WHEN is_variant THEN NULL
                 WHEN is_chain THEN h2_grams_per_ton_yield + off_gpt
                 ELSE h2_grams_per_ton_yield END       AS h2_to_date_grams_per_ton,
            CASE WHEN is_variant THEN NULL
                 WHEN is_chain THEN h2_micromoles + off_umol
                 ELSE h2_micromoles END                AS h2_to_date_micromoles,
            CASE WHEN is_variant THEN NULL
                 WHEN is_chain THEN ferrous_iron_yield_h2_pct + off_fe
                 ELSE ferrous_iron_yield_h2_pct END    AS fe_yield_h2_to_date_pct
        FROM s
    """

# 42a6e403aa9f's view, restored on downgrade.
_V_SERUM_RUN_SAMPLES_OLD = r"""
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
    op.execute("DROP VIEW IF EXISTS v_serum_group_samples CASCADE")
    op.execute(_V_SERUM_GROUP_SAMPLES)


def downgrade() -> None:
    op.execute("DROP VIEW IF EXISTS v_serum_group_samples CASCADE")
    op.execute("DROP VIEW IF EXISTS v_serum_run_samples CASCADE")
    op.execute(_V_SERUM_RUN_SAMPLES_OLD)
