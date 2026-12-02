import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { experimentsApi } from '@/api/experiments'
import { Card, CardBody, CardHeader, Spinner } from '@/components/ui'
import { RunSamplesTable } from '@/components/results/RunSamplesTable'
import { fromSerumGroup } from '@/components/results/sampleRows'
import { Collapsible } from '@/components/runs/Collapsible'
import { ReplicateStatsTable } from './ReplicateStatsTable'
import { SerumH2Charts } from './SerumH2Charts'

/** A replicate group's results, shared by the group page and the Results tab's
 *  grouped mode: every vial's samples by experiment ID, H₂ to date against
 *  cumulative day, and the per-timepoint replicate statistics (collapsed). One
 *  request for the samples; no per-vial fan-out. */
export function SerumGroupResults({ baseId }: { baseId: string }) {
  const { data: samples, isLoading, isError } = useQuery({
    queryKey: ['replicate-group-samples', baseId],
    queryFn: () => experimentsApi.getGroupSamples(baseId),
    retry: false,
  })
  const rows = useMemo(() => (samples ?? []).map(fromSerumGroup), [samples])
  const icpByResult = useMemo(
    () => new Map((samples ?? []).flatMap((s) => (s.icp ? [[s.result_id, s.icp] as const] : []))),
    [samples],
  )

  if (isLoading) return <Spinner />
  // A failed fetch is not an empty group (the lesson of issue #101).
  if (isError) {
    return (
      <p className="text-sm text-red-400 py-4">
        Could not load this group&apos;s samples. Try reloading; if it persists the group may no
        longer exist.
      </p>
    )
  }

  return (
    <div className="space-y-4">
      <Card padding="none">
        <CardHeader label="Samples" />
        <div className="p-4">
          <RunSamplesTable
            rows={rows}
            scope="run"
            kind="serum"
            icpByResult={icpByResult}
            emptyText="No samples in this group yet"
          />
        </div>
      </Card>

      <Card padding="none">
        <CardHeader label="H₂ to date" />
        <CardBody>
          <SerumH2Charts rows={samples ?? []} />
        </CardBody>
      </Card>

      <Collapsible title="Replicate statistics" defaultOpen={false}>
        <ReplicateStatsTable baseId={baseId} />
      </Collapsible>
    </div>
  )
}
