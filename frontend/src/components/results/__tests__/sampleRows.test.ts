import { describe, it, expect } from 'vitest'
import { fromSerumGroup } from '../sampleRows'
import { sample } from '@/components/serum/__tests__/fixtures'

describe('fromSerumGroup', () => {
  it('maps the cumulative day, H₂ to date, own run days and run number', () => {
    const s = sample({
      experiment_id: 'SERUM_Dissolution_004b-2-t2', run_number: 2, is_chain: true,
      time_post_reaction_days: 2, cumulative_day: 9, cumulative_day_bucket: 9,
      h2_grams_per_ton_yield: 7.47, h2_to_date_grams_per_ton: 17.4,
      sampling_volume_mL: 1.5, gc_run_date: '2026-11-20T00:00:00', sample_date: '2026-11-19T00:00:00',
      ferrous_iron_yield_h2_pct: 3.2,
    })
    const row = fromSerumGroup(s)
    expect(row.experimentId).toBe('SERUM_Dissolution_004b-2-t2')
    expect(row.day).toBe(9)
    expect(row.runDays).toBe(2)
    expect(row.runNumber).toBe(2)
    expect(row.h2Gt).toBe(7.47)
    expect(row.cumH2Gt).toBe(17.4)
    expect(row.h2GtPerDay).toBeNull()
    expect(row.fe2H2Pct).toBe(3.2)
    expect(row.liqMl).toBe(1.5)
    expect(row.date).toBe('2026-11-19T00:00:00')
    expect(row.runDates).toEqual([{ label: 'GC', value: '2026-11-20T00:00:00' }])
    expect(row.isPrimary).toBe(true)
    expect(row.source).toBe(s)
  })

  it('tags outlier, background and variant vials', () => {
    expect(fromSerumGroup(sample({})).tags).toEqual([])
    expect(fromSerumGroup(sample({ is_outlier: true, is_background: true, is_variant: true })).tags)
      .toEqual(['outlier', 'background', 'variant'])
    expect(fromSerumGroup(sample({ is_variant: true })).isVariant).toBe(true)
  })
})
