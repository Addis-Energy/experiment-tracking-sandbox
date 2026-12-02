import { describe, it, expect } from 'vitest'
import { buildToDateSeries } from '../toDateSeries'
import { DISSOLUTION_004, LETTERLESS, sample } from './fixtures'

const sampleSd = (xs: number[]) => {
  const m = xs.reduce((s, v) => s + v, 0) / xs.length
  return Math.sqrt(xs.reduce((s, v) => s + (v - m) ** 2, 0) / (xs.length - 1))
}

describe('buildToDateSeries', () => {
  it('the 004 shape: one series per letter, points by cumulative day, mean ± sd across letters', () => {
    const { points, series } = buildToDateSeries(DISSOLUTION_004, 'gpt')
    expect(series).toEqual(['a', 'b', 'c'])
    expect(points.map((p) => p.day)).toEqual([4, 7, 9, 14])

    const d14 = points.find((p) => p.day === 14)!
    expect(d14.b).toBeCloseTo(19.13)
    expect(d14.c).toBeCloseTo(19.47)
    expect(d14.a).toBeNull()
    expect(d14.mean).toBeCloseTo((19.13 + 19.47) / 2)
    expect(d14.sd).toBeCloseTo(sampleSd([19.13, 19.47]))
    expect(d14['b__id']).toBe('SERUM_Dissolution_004b-3-t5')

    const d4 = points.find((p) => p.day === 4)!
    expect(d4.a).toBeCloseTo(9.56)
    expect(d4.mean).toBeCloseTo(9.56)
    expect(d4.sd).toBeNull()
  })

  it('the umol metric reads h2_to_date_micromoles', () => {
    const { points } = buildToDateSeries(DISSOLUTION_004, 'umol')
    expect(points.find((p) => p.day === 9)!.b).toBeCloseTo(174)
  })

  it('leaves a treatment variant out of the series and the mean', () => {
    const rows = [
      ...DISSOLUTION_004,
      sample({
        experiment_id: 'SERUM_Dissolution_004a-2_Desorption', series_key: 'a', is_variant: true,
        in_mean: false, cumulative_day: 4, cumulative_day_bucket: 4, h2_to_date_grams_per_ton: 100,
      }),
    ]
    const d4 = buildToDateSeries(rows, 'gpt').points.find((p) => p.day === 4)!
    expect(d4.a).toBeCloseTo(9.56)
    expect(d4.mean).toBeCloseTo(9.56)
    expect(d4['a__id']).toBe('SERUM_Dissolution_004a-t4')
  })

  it('skips a row with no cumulative day bucket', () => {
    const rows = [sample({ series_key: 'a', cumulative_day_bucket: null, h2_to_date_grams_per_ton: 5 })]
    expect(buildToDateSeries(rows, 'gpt').points).toEqual([])
  })

  it('plots an outlier under its series but leaves it out of the mean', () => {
    const rows = DISSOLUTION_004.map((r) =>
      r.experiment_id.endsWith('c-3-t5') ? { ...r, is_outlier: true, in_mean: false } : r,
    )
    const d14 = buildToDateSeries(rows, 'gpt').points.find((p) => p.day === 14)!
    expect(d14.c).toBeCloseTo(19.47)
    expect(d14.mean).toBeCloseTo(19.13)
    expect(d14.sd).toBeNull()
  })

  it('a letterless -t set is one series named after the stem, with no sd anywhere', () => {
    const { points, series } = buildToDateSeries(LETTERLESS, 'gpt')
    expect(series).toEqual(['SERUM_pH_002'])
    expect(points.map((p) => p.day)).toEqual([1, 3, 7])
    expect(points.every((p) => p.sd === null)).toBe(true)
    expect(points[0]['SERUM_pH_002__id']).toBe('SERUM_pH_002-t1')
  })

  it('sorts the stem series before the letters', () => {
    const rows = [
      ...DISSOLUTION_004,
      sample({
        experiment_id: 'SERUM_Dissolution_004', replicate_label: null, series_key: 'SERUM_Dissolution_004',
        cumulative_day: 2, cumulative_day_bucket: 2, h2_to_date_grams_per_ton: 1,
      }),
    ]
    expect(buildToDateSeries(rows, 'gpt').series).toEqual(['SERUM_Dissolution_004', 'a', 'b', 'c'])
  })

  it('the fe metric reads fe_yield_h2_to_date_pct and drops series with no value', () => {
    const rows = DISSOLUTION_004.map((r) =>
      r.series_key === 'b' ? { ...r, fe_yield_h2_to_date_pct: (r.cumulative_day ?? 0) / 10 } : r,
    )
    const { points, series } = buildToDateSeries(rows, 'fe')
    expect(series).toEqual(['b'])
    expect(points.find((p) => p.day === 14)!.b).toBeCloseTo(1.4)
  })
})
