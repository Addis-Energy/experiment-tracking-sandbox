import type { SerumGroupSample } from '@/api/experiments'

export type ToDateMetric = 'gpt' | 'umol' | 'fe'

/** One chart point at a cumulative day: each series' H₂ to date, the mean and sample
 *  SD over the vials that count toward the mean, and under `${series}__id` the
 *  experiment ID behind each series value (for the tooltip). */
export interface ToDatePoint {
  day: number
  mean: number | null
  sd: number | null
  [seriesKey: string]: number | string | null
}

export const idKey = (series: string) => `${series}__id`

function valueOf(row: SerumGroupSample, metric: ToDateMetric): number | null {
  if (metric === 'gpt') return row.h2_to_date_grams_per_ton
  if (metric === 'umol') return row.h2_to_date_micromoles
  return row.fe_yield_h2_to_date_pct
}

const meanOf = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / xs.length

/** H₂ to date per series, grouped on `cumulative_day_bucket` (the rollup's timepoint
 *  tolerance) and sorted by day.
 *  - Variants and rows with no bucket or no value are skipped.
 *  - Several rows of one series in one bucket (repeated primary results) plot their
 *    mean, and the tooltip names every ID.
 *  - Outliers and excluded backgrounds still plot under their series; `in_mean`
 *    decides who counts toward mean/sd. `sd` is the sample SD, null when n < 2.
 *  - Series: stem keys (the parent and letterless vials) first, then letters. */
export function buildToDateSeries(
  rows: SerumGroupSample[],
  metric: ToDateMetric,
): { points: ToDatePoint[]; series: string[] } {
  const letters = new Set<string>()
  const byDay = new Map<number, SerumGroupSample[]>()
  for (const row of rows) {
    const day = row.cumulative_day_bucket
    if (row.is_variant || day == null || valueOf(row, metric) == null) continue
    if (row.replicate_label != null && row.replicate_label === row.series_key) letters.add(row.series_key)
    byDay.set(day, [...(byDay.get(day) ?? []), row])
  }

  const keys = new Set([...byDay.values()].flat().map((r) => r.series_key))
  const series = [...keys].sort((a, b) => {
    const la = letters.has(a), lb = letters.has(b)
    if (la !== lb) return la ? 1 : -1
    return a.localeCompare(b)
  })

  const points = [...byDay.entries()]
    .sort(([a], [b]) => a - b)
    .map(([day, dayRows]) => {
      const point: ToDatePoint = { day, mean: null, sd: null }
      for (const key of series) {
        const mine = dayRows.filter((r) => r.series_key === key)
        point[key] = mine.length ? meanOf(mine.map((r) => valueOf(r, metric) as number)) : null
        point[idKey(key)] = mine.length ? mine.map((r) => r.experiment_id).join(', ') : null
      }
      const counted = dayRows.filter((r) => r.in_mean).map((r) => valueOf(r, metric) as number)
      if (counted.length > 0) {
        const mean = meanOf(counted)
        point.mean = mean
        if (counted.length > 1) {
          point.sd = Math.sqrt(counted.reduce((s, v) => s + (v - mean) ** 2, 0) / (counted.length - 1))
        }
      }
      return point
    })

  return { points, series }
}
