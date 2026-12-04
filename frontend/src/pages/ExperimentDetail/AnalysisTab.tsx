import { useQuery } from '@tanstack/react-query'
import { analysisApi } from '@/api/analysis'
import { Table, TableBody, TableHead, TableRow, Td, TdValue, Th } from '@/components/ui/Table'
import { labDateOf } from '@/utils/labDate'
import { groupXrdPhases } from './xrdPhases'

interface Props { experimentId: string }

/** "Day 7 · measured 2026-10-05 · Rwp 4.2", leaving out whatever is not recorded. */
function timepointHeading(day: number | null, date: string | null, rwp: number | null): string {
  return [
    day === null ? 'No timepoint recorded' : `Day ${day}`,
    date === null ? null : `measured ${labDateOf(date)}`,
    rwp === null ? null : `Rwp ${rwp}`,
  ].filter(Boolean).join(' · ')
}

/** Analysis tab: XRD mineral phases by timepoint, and external analyses, for an experiment. */
export function AnalysisTab({ experimentId }: Props) {
  const { data: xrd } = useQuery({
    queryKey: ['xrd', experimentId],
    queryFn: () => analysisApi.getXRD(experimentId),
  })
  const { data: external } = useQuery({
    queryKey: ['external-analysis', experimentId],
    queryFn: () => analysisApi.getExternal(experimentId),
  })

  const timepoints = groupXrdPhases(xrd ?? [])
  const hasData = timepoints.length + (external?.length ?? 0) > 0
  if (!hasData) return <p className="text-sm text-ink-muted p-4">No external analyses linked</p>

  return (
    <div className="p-4 space-y-4">
      {timepoints.map((tp) => (
        <section key={tp.day ?? 'none'} aria-label={`XRD ${tp.day === null ? 'no timepoint' : `day ${tp.day}`}`}>
          <h3 className="text-xs font-semibold text-ink-secondary mb-1.5">
            XRD <span className="font-normal text-ink-muted ml-1">{timepointHeading(tp.day, tp.measurementDate, tp.rwp)}</span>
          </h3>
          <Table>
            <TableHead>
              <tr>
                <Th>Mineral</Th>
                <Th className="text-right">Amount (%)</Th>
              </tr>
            </TableHead>
            <TableBody>
              {tp.phases.map((p) => (
                <TableRow key={p.id}>
                  <Td>{p.mineral_name}</Td>
                  <TdValue>{p.amount === null ? '—' : Number(p.amount.toFixed(2))}</TdValue>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ))}
      {(external ?? []).map((e) => (
        <div key={e.id} className="text-xs border-b border-surface-border pb-2">
          <span className="font-semibold text-ink-secondary">{e.analysis_type ?? 'Analysis'}</span>
          <span className="text-ink-muted ml-2">{e.analysis_date ?? '—'} · {e.laboratory ?? '—'}</span>
        </div>
      ))}
    </div>
  )
}
