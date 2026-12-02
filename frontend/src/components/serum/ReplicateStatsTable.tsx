import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { experimentsApi } from '@/api/experiments'
import type { H2BackgroundRollup } from '@/api/experiments'
import { Table, TableHead, TableBody, TableRow, Th, Td, Spinner, Num } from '@/components/ui'
import { formatNumber, formatPrecise, fullValueTitle } from '@/utils/numberFormat'

const fmt = formatNumber

/** `mean ± sd`, or the mean alone when the bucket held one vial. A NULL sd used
 *  to be coerced to 0 and rendered as "± 0.0", which claims a measured spread of
 *  zero where none was computed at all (issue #101). Mean and sd show full
 *  precision on hover. */
function fmtMeanSd(mean: number | null | undefined, sd: number | null | undefined) {
  if (mean == null) return '—'
  const title = sd == null ? fullValueTitle(mean) : `${fullValueTitle(mean)} ± ${fullValueTitle(sd)}`
  return <span title={title}>{sd == null ? fmt(mean) : `${fmt(mean)} ± ${fmt(sd)}`}</span>
}

/** The group's per-timepoint mean ± sd from v_results_scalar_rollup, with the net
 *  (background-adjusted) H₂ columns when the group has an H₂ background link
 *  (issue #144). Moved unchanged from the retired GroupedResultsView. */
export function ReplicateStatsTable({ baseId }: { baseId: string }) {
  // Shares its key with the group page and the Results tab, so this is no extra request there.
  const { data: group, isError: groupFailed } = useQuery({
    queryKey: ['replicate-group-detail', baseId],
    queryFn: () => experimentsApi.getGroup(baseId),
  })
  const hasBackground = !!group?.h2_background

  const { data: bkgRollup } = useQuery({
    queryKey: ['group-h2-bkg-rollup', baseId],
    queryFn: () => experimentsApi.getGroupH2BackgroundRollup(baseId),
    enabled: hasBackground,
  })
  // The background rollup excludes NULL buckets, so a NULL-bucket row never matches.
  const bkgNoData =
    hasBackground && bkgRollup !== undefined && !bkgRollup.some((b) => b.bkg_n_values != null)
  const bkgByBucket = useMemo(() => {
    const map = new Map<number, H2BackgroundRollup>()
    if (hasBackground) {
      (bkgRollup ?? []).forEach((b) => {
        if (b.time_post_reaction_bucket_days != null) map.set(b.time_post_reaction_bucket_days, b)
      })
    }
    return map
  }, [bkgRollup, hasBackground])

  const { data: rollup, isLoading, isError: rollupFailed } = useQuery({
    queryKey: ['group-rollup', baseId],
    queryFn: () => experimentsApi.getGroupRollup(baseId),
  })

  if (isLoading) return <Spinner />
  // A failed fetch is not an empty result: a 404 from /groups/{base_id} once read
  // as "this group has no data", which is what disguised issue #101.
  if (rollupFailed || groupFailed) {
    return (
      <p className="text-sm text-red-400 py-4">
        Could not load grouped results. Try reloading; if it persists the group may no
        longer exist.
      </p>
    )
  }
  if (!rollup?.length) {
    return <p className="text-sm text-ink-muted py-4">No primary results to aggregate yet.</p>
  }

  return (
    <div className="space-y-3">
      {bkgNoData && (
        <p className="text-xs text-status-warning">background has no H₂ data</p>
      )}
      <Table>
        <TableHead>
          <tr>
            <Th>Time (d)</Th>
            <Th>n</Th>
            <Th>H₂ (ppm)</Th>
            <Th>H₂ (µmol)</Th>
            <Th>H₂ (g/t)</Th>
            <Th>Fe²⁺ → H₂ (%)</Th>
            <Th>pH</Th>
            {hasBackground && (
              <>
                <Th>Net H₂ (µmol)</Th>
                <Th>Net H₂ (g/t)</Th>
                <Th>Net Fe²⁺ → H₂ (%)</Th>
                <Th>Background</Th>
              </>
            )}
          </tr>
        </TableHead>
        <TableBody>
          {rollup.map((r) => (
            <TableRow key={`${r.base_experiment_id}-${r.time_post_reaction_bucket_days}`}>
              <Td className="font-mono-data">{formatPrecise(r.time_post_reaction_bucket_days)}</Td>
              <Td className="font-mono-data text-ink-muted">n = {r.n_vials}</Td>
              <Td className="font-mono-data">
                {fmtMeanSd(r.mean_h2_ppm, r.sd_h2_ppm)}
              </Td>
              <Td className="font-mono-data">
                {fmtMeanSd(r.mean_h2_micromoles, r.sd_h2_micromoles)}
              </Td>
              <Td className="font-mono-data">
                {fmtMeanSd(r.mean_h2_grams_per_ton, r.sd_h2_grams_per_ton)}
              </Td>
              <Td className="font-mono-data">
                {fmtMeanSd(r.mean_fe_yield_h2_pct, r.sd_fe_yield_h2_pct)}
              </Td>
              <Td className="font-mono-data"><Num value={r.mean_final_ph} /></Td>
              {hasBackground && <NetCells bkg={bkgByBucket.get(r.time_post_reaction_bucket_days!)} />}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

/** Net H2 + Background cells for one bucket; "—" when no background row matches. */
function NetCells({ bkg }: { bkg: H2BackgroundRollup | undefined }) {
  return (
    <>
      <Td className="font-mono-data">
        {fmtMeanSd(bkg?.mean_net_h2_micromoles, bkg?.sd_net_h2_micromoles)}
      </Td>
      <Td className="font-mono-data">
        {fmtMeanSd(bkg?.mean_net_h2_grams_per_ton, bkg?.sd_net_h2_grams_per_ton)}
      </Td>
      <Td className="font-mono-data">
        {fmtMeanSd(bkg?.mean_net_fe_yield_h2_pct, bkg?.sd_net_fe_yield_h2_pct)}
      </Td>
      <Td className="text-xs space-x-1.5">
        {bkg && bkg.bkg_time_gap_days != null && bkg.bkg_time_gap_days !== 0 && (
          <span className="text-status-warning">bkg day {bkg.bkg_time_bucket_days ?? '—'}</span>
        )}
        {bkg?.below_background && <span className="text-ink-secondary">≤ bkg</span>}
        {bkg?.bkg_n_values === 1 && (
          <span className="text-ink-muted">background SD unavailable (n=1)</span>
        )}
        {bkg && bkg.bkg_n_values == null && (
          <span className="text-status-warning">no bkg match</span>
        )}
        {!bkg && '—'}
      </Td>
    </>
  )
}
