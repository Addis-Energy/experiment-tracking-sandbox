import type { SerumGroupSample } from '@/api/experiments'

let nextId = 1

/** One GET /groups/{base_id}/samples row; every field a test does not set is empty. */
export function sample(over: Partial<SerumGroupSample>): SerumGroupSample {
  return {
    result_id: nextId++,
    experiment_id: 'SERUM_X_001a',
    group_id: 'SERUM_X_001',
    replicate_label: 'a',
    series_key: 'a',
    run_number: null,
    is_chain: false,
    is_variant: false,
    is_outlier: false,
    is_background: false,
    in_mean: true,
    time_post_reaction_days: null,
    cumulative_day: null,
    cumulative_day_bucket: null,
    sample_date: null,
    gc_run_date: null,
    sample_tube_number: null,
    h2_concentration: null,
    h2_micromoles: null,
    h2_grams_per_ton_yield: null,
    ferrous_iron_yield_h2_pct: null,
    final_ph: null,
    final_conductivity_mS_cm: null,
    sampling_volume_mL: null,
    h2_to_date_grams_per_ton: null,
    h2_to_date_micromoles: null,
    fe_yield_h2_to_date_pct: null,
    notes: [],
    icp: null,
    ...over,
  }
}

const B = 'SERUM_Dissolution_004'

/** A chain-member or destructive vial of the SERUM_Dissolution_004 shape. */
function vial(
  id: string, letter: string, run: number | null, own: number, cum: number, gt: number, toDate: number,
): SerumGroupSample {
  return sample({
    experiment_id: `${B}${id}`,
    group_id: B,
    replicate_label: letter,
    series_key: letter,
    run_number: run,
    is_chain: run != null,
    time_post_reaction_days: own,
    cumulative_day: cum,
    cumulative_day_bucket: cum,
    h2_grams_per_ton_yield: gt,
    h2_to_date_grams_per_ton: toDate,
    h2_to_date_micromoles: toDate * 10,
  })
}

/** SERUM_Dissolution_004 in server order: a (destructive), then b and c chains,
 *  newest cumulative day first within a series. */
export const DISSOLUTION_004: SerumGroupSample[] = [
  vial('a-t4', 'a', null, 4, 4, 9.56, 9.56),
  vial('b-3-t5', 'b', 3, 5, 14, 1.73, 19.13),
  vial('b-2-t2', 'b', 2, 2, 9, 7.47, 17.4),
  vial('b-t7', 'b', 1, 7, 7, 9.93, 9.93),
  vial('c-3-t5', 'c', 3, 5, 14, 2.67, 19.47),
  vial('c-2-t2', 'c', 2, 2, 9, 6.62, 16.8),
  vial('c-t7', 'c', 1, 7, 7, 10.18, 10.18),
]

/** SERUM_pH_002-t1/-t3/-t7: one experiment sampled three times, no letters. */
export const LETTERLESS: SerumGroupSample[] = [7, 3, 1].map((day, i) =>
  sample({
    experiment_id: `SERUM_pH_002-t${day}`,
    group_id: 'SERUM_pH_002',
    replicate_label: null,
    series_key: 'SERUM_pH_002',
    time_post_reaction_days: day,
    cumulative_day: day,
    cumulative_day_bucket: day,
    h2_grams_per_ton_yield: 3 - i,
    h2_to_date_grams_per_ton: 3 - i,
  }),
)
