import { describe, it, expect } from 'vitest'
import type { XRDPhase } from '@/api/analysis'
import { groupXrdPhases } from '../xrdPhases'

let nextId = 1
const phase = (over: Partial<XRDPhase>): XRDPhase => ({
  id: nextId++, mineral_name: 'Quartz', amount: 10, time_post_reaction_days: 0,
  measurement_date: null, rwp: null, ...over,
})

describe('groupXrdPhases', () => {
  it('returns nothing for no phases', () => {
    expect(groupXrdPhases([])).toEqual([])
  })

  it('groups by timepoint, earliest day first, with no-timepoint rows last', () => {
    const groups = groupXrdPhases([
      phase({ time_post_reaction_days: null }),
      phase({ time_post_reaction_days: 14 }),
      phase({ time_post_reaction_days: 0 }),
      phase({ time_post_reaction_days: 14, mineral_name: 'Magnetite' }),
    ])
    expect(groups.map((g) => g.day)).toEqual([0, 14, null])
    expect(groups[1].phases).toHaveLength(2)
  })

  it('orders phases by amount, largest first, with a missing amount last', () => {
    const [group] = groupXrdPhases([
      phase({ mineral_name: 'Albite', amount: null }),
      phase({ mineral_name: 'Quartz', amount: 12.5 }),
      phase({ mineral_name: 'Magnetite', amount: 40 }),
    ])
    expect(group.phases.map((p) => p.mineral_name)).toEqual(['Magnetite', 'Quartz', 'Albite'])
  })

  it('breaks an amount tie by mineral name', () => {
    const [group] = groupXrdPhases([
      phase({ mineral_name: 'Quartz', amount: 5 }),
      phase({ mineral_name: 'Albite', amount: 5 }),
    ])
    expect(group.phases.map((p) => p.mineral_name)).toEqual(['Albite', 'Quartz'])
  })

  it('takes the date and Rwp from the first phase that has them', () => {
    const [group] = groupXrdPhases([
      phase({ measurement_date: null, rwp: null }),
      phase({ measurement_date: '2026-10-05T00:00:00', rwp: 4.2 }),
      phase({ measurement_date: '2026-10-06T00:00:00', rwp: 9.9 }),
    ])
    expect(group.measurementDate).toBe('2026-10-05T00:00:00')
    expect(group.rwp).toBe(4.2)
  })

  it('does not reorder the caller\'s array', () => {
    const input = [phase({ amount: 1 }), phase({ amount: 9 })]
    const before = input.map((p) => p.id)
    groupXrdPhases(input)
    expect(input.map((p) => p.id)).toEqual(before)
  })
})
