import { describe, it, expect } from 'vitest'
import type { SerumRunSample } from '@/api/experiments'
import { buildRunSeries, runLetters } from '../runSeries'

let nextId = 1

function row(
  letter: string,
  run: number,
  day: number | null,
  gpt: number | null,
  umol: number | null = null,
): SerumRunSample {
  const suffix = run === 1 ? '' : `-${run}`
  return {
    result_id: nextId++,
    experiment_id: `SERUM_Dissolution_004${letter}${suffix}-t${day ?? 0}`,
    base_experiment_id: 'SERUM_Dissolution_004',
    replicate_label: letter,
    chain_root_id: `SERUM_Dissolution_004${letter}-t7`,
    run_number: run,
    time_post_reaction_days: null,
    cumulative_time_post_reaction_days: day,
    sample_date: null,
    h2_concentration: null,
    h2_micromoles: null,
    h2_grams_per_ton_yield: null,
    final_ph: null,
    cumulative_h2_micromoles: umol,
    cumulative_h2_grams_per_ton: gpt,
  }
}

// b: 9.93 -> 17.40 -> 19.13 g/t; c chosen so mean/sd are easy to check.
const ROWS: SerumRunSample[] = [
  row('c', 1, 7, 11.93, 100),
  row('b', 1, 7, 9.93, 80),
  row('b', 2, 9, 17.4, 140),
  row('c', 2, 9, 19.4, 160),
  row('b', 3, 14, 19.13, 150),
  row('c', 3, 14, 21.13, 170),
]

describe('buildRunSeries', () => {
  it('keys points by cumulative day with per-day mean and sample sd', () => {
    const points = buildRunSeries(ROWS, 'gpt')
    expect(points.map((p) => p.day)).toEqual([7, 9, 14])
    expect(points[0].b).toBe(9.93)
    expect(points[0].c).toBe(11.93)
    expect(points[0].mean).toBeCloseTo(10.93, 10)
    // Two values 2 apart: sample sd = 2 / sqrt(2).
    expect(points[0].sd).toBeCloseTo(Math.SQRT2, 10)
    expect(points[1].mean).toBeCloseTo(18.4, 10)
    expect(points[1].sd).toBeCloseTo(Math.SQRT2, 10)
    expect(points[2].b).toBe(19.13)
    expect(points[2].mean).toBeCloseTo(20.13, 10)
  })

  it('leaves sd null for a single letter', () => {
    const points = buildRunSeries(ROWS.filter((r) => r.replicate_label === 'b'), 'gpt')
    expect(points.map((p) => [p.day, p.b, p.mean, p.sd])).toEqual([
      [7, 9.93, 9.93, null],
      [9, 17.4, 17.4, null],
      [14, 19.13, 19.13, null],
    ])
  })

  it('skips rows with no cumulative day', () => {
    const points = buildRunSeries([...ROWS, row('b', 4, null, 25)], 'gpt')
    expect(points.map((p) => p.day)).toEqual([7, 9, 14])
  })

  it('uses cumulative micromoles for the umol metric', () => {
    const points = buildRunSeries(ROWS, 'umol')
    expect(points[0].b).toBe(80)
    expect(points[0].c).toBe(100)
    expect(points[0].mean).toBe(90)
    expect(points[0].sd).toBeCloseTo(Math.sqrt(200), 10)
  })

  it('gives a letter without a value at a day null and leaves it out of the mean', () => {
    const points = buildRunSeries([row('b', 1, 7, 10), row('c', 1, 8, 12)], 'gpt')
    expect(points[0]).toEqual({ day: 7, b: 10, c: null, mean: 10, sd: null })
    expect(points[1]).toEqual({ day: 8, b: null, c: 12, mean: 12, sd: null })
  })
})

describe('runLetters', () => {
  it('returns the distinct letters sorted', () => {
    expect(runLetters(ROWS)).toEqual(['b', 'c'])
  })
})
