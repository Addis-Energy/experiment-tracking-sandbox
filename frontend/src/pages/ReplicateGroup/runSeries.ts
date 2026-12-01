import type { SerumRunSample } from '@/api/experiments'

export type RunMetric = 'gpt' | 'umol'

/** One chart point: each letter's cumulative H₂ at this cumulative day, plus the
 *  mean and sample SD across the letters that have a value here. */
export interface RunPoint {
  day: number
  mean: number | null
  sd: number | null
  [letter: string]: number | null
}

function cumulativeValue(row: SerumRunSample, metric: RunMetric): number | null {
  return metric === 'gpt' ? row.cumulative_h2_grams_per_ton : row.cumulative_h2_micromoles
}

/** Replicate letters present in the rows, sorted. */
export function runLetters(rows: SerumRunSample[]): string[] {
  return Array.from(new Set(rows.map((r) => r.replicate_label))).sort()
}

/** Cumulative H₂ per letter keyed by cumulative day, sorted by day. Rows with no
 *  cumulative day are skipped. `sd` is the sample SD (n - 1); null when n < 2. */
export function buildRunSeries(rows: SerumRunSample[], metric: RunMetric): RunPoint[] {
  const letters = runLetters(rows)
  const byDay = new Map<number, Map<string, number | null>>()
  for (const row of rows) {
    const day = row.cumulative_time_post_reaction_days
    if (day == null) continue
    const values = byDay.get(day) ?? new Map<string, number | null>()
    values.set(row.replicate_label, cumulativeValue(row, metric))
    byDay.set(day, values)
  }

  return Array.from(byDay.entries())
    .sort(([a], [b]) => a - b)
    .map(([day, values]) => {
      const point: RunPoint = { day, mean: null, sd: null }
      const present: number[] = []
      for (const letter of letters) {
        const v = values.get(letter) ?? null
        point[letter] = v
        if (v != null) present.push(v)
      }
      if (present.length > 0) {
        const mean = present.reduce((s, v) => s + v, 0) / present.length
        point.mean = mean
        if (present.length > 1) {
          const ss = present.reduce((s, v) => s + (v - mean) ** 2, 0)
          point.sd = Math.sqrt(ss / (present.length - 1))
        }
      }
      return point
    })
}
