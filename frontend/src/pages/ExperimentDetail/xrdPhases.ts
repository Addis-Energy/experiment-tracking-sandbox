import type { XRDPhase } from '@/api/analysis'

/** The phases measured at one timepoint of an experiment. */
export interface XrdTimepoint {
  /** Days after the reaction started; null for phases stored without a timepoint. */
  day: number | null
  /** ISO date of the measurement, from the first phase that has one. */
  measurementDate: string | null
  /** Rwp (goodness of fit) is a property of the refinement, so it repeats on every
   *  phase row of a timepoint; the first one present stands for the group. */
  rwp: number | null
  /** Largest amount first; phases with no amount last. */
  phases: XRDPhase[]
}

function byAmountThenName(a: XRDPhase, b: XRDPhase): number {
  if (a.amount === null && b.amount !== null) return 1
  if (a.amount !== null && b.amount === null) return -1
  if (a.amount !== null && b.amount !== null && a.amount !== b.amount) return b.amount - a.amount
  return a.mineral_name.localeCompare(b.mineral_name)
}

/** Group an experiment's XRD phase rows by timepoint, earliest day first and the
 *  no-timepoint group last. */
export function groupXrdPhases(phases: XRDPhase[]): XrdTimepoint[] {
  const groups = new Map<number | null, XRDPhase[]>()
  for (const phase of phases) {
    const key = phase.time_post_reaction_days
    const rows = groups.get(key)
    if (rows) rows.push(phase)
    else groups.set(key, [phase])
  }
  return [...groups.entries()]
    .sort(([a], [b]) => {
      if (a === null) return b === null ? 0 : 1
      if (b === null) return -1
      return a - b
    })
    .map(([day, rows]) => ({
      day,
      measurementDate: rows.find((r) => r.measurement_date !== null)?.measurement_date ?? null,
      rwp: rows.find((r) => r.rwp !== null)?.rwp ?? null,
      phases: [...rows].sort(byAmountThenName),
    }))
}
