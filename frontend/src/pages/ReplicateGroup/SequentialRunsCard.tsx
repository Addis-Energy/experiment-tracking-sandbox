import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import { experimentsApi } from '@/api/experiments'
import { chartColors } from '@/assets/brand'
import {
  Card, CardHeader, CardBody, Table, TableHead, TableBody, TableRow, Th, Td,
} from '@/components/ui'
import { SegmentLink } from '@/components/runs/SegmentLink'
import { formatNumber, formatPrecise, fullValueTitle } from '@/utils/numberFormat'
import { buildRunSeries, runLetters, type RunMetric } from './runSeries'

const METRICS: readonly { key: RunMetric; label: string; unit: string }[] = [
  { key: 'gpt', label: 'H₂ g/t', unit: 'g/t' },
  { key: 'umol', label: 'H₂ µmol', unit: 'µmol' },
]

const TICK = { fill: chartColors.label, fontSize: 11 }

const chip = (on: boolean) =>
  `rounded-full border px-2.5 py-0.5 text-xs font-mono-data ${
    on
      ? 'border-red-400 text-ink-primary bg-surface-raised'
      : 'border-surface-border text-ink-muted hover:text-ink-secondary'
  }`

/** Cumulative H₂ across a group's sequential serum runs (decrimp + recrimp re-runs
 *  of a vial). Renders nothing unless the group has such runs. */
export function SequentialRunsCard({ baseId }: { baseId: string }) {
  const [metricKey, setMetricKey] = useState<RunMetric>('gpt')
  const { data: rows } = useQuery({
    queryKey: ['replicate-group-runs', baseId],
    queryFn: () => experimentsApi.getGroupRuns(baseId),
    retry: false,
  })
  const letters = useMemo(() => runLetters(rows ?? []), [rows])
  const points = useMemo(() => buildRunSeries(rows ?? [], metricKey), [rows, metricKey])

  if (!rows?.length) return null
  const metric = METRICS.find((m) => m.key === metricKey) ?? METRICS[0]

  return (
    <Card padding="none">
      <CardHeader label="Sequential runs">
        <div className="flex items-center gap-2" role="group" aria-label="Metric">
          {METRICS.map((m) => (
            <button
              key={m.key}
              type="button"
              aria-pressed={m.key === metricKey}
              onClick={() => setMetricKey(m.key)}
              className={chip(m.key === metricKey)}
            >
              {m.label}
            </button>
          ))}
        </div>
      </CardHeader>
      <CardBody className="space-y-4">
        <figure className="space-y-2" aria-label={`Cumulative ${metric.label}`}>
          <figcaption className="text-xs text-ink-secondary">
            Cumulative H₂ <span className="text-ink-muted">({metric.unit})</span>
          </figcaption>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={points} margin={{ top: 8, right: 16, bottom: 16, left: 0 }}>
                <CartesianGrid stroke={chartColors.grid} strokeDasharray="3 3" />
                <XAxis
                  dataKey="day"
                  type="number"
                  domain={['auto', 'auto']}
                  stroke={chartColors.axis}
                  tick={TICK}
                  label={{ value: 'Cumulative day', position: 'insideBottom', offset: -8, ...TICK }}
                />
                <YAxis stroke={chartColors.axis} tick={TICK} width={56} />
                <Tooltip
                  contentStyle={{ background: chartColors.tooltipBg, border: 'none' }}
                  labelFormatter={(d) => `Day ${formatPrecise(typeof d === 'number' ? d : null)}`}
                  formatter={(v, name) => [
                    `${formatNumber(typeof v === 'number' ? v : null)} ${metric.unit}`,
                    name,
                  ]}
                />
                <Legend verticalAlign="top" wrapperStyle={{ fontSize: 11, color: chartColors.label }} />
                {letters.map((letter, i) => (
                  <Line
                    key={letter}
                    // Straight segments: a curve would invent H₂ between samples.
                    type="linear"
                    dataKey={letter}
                    name={letter}
                    stroke={chartColors.series[i % chartColors.series.length]}
                    strokeWidth={1.5}
                    dot={{
                      r: 3,
                      fill: chartColors.series[i % chartColors.series.length],
                      stroke: chartColors.series[i % chartColors.series.length],
                    }}
                    connectNulls
                    isAnimationActive={false}
                  />
                ))}
                <Line
                  type="linear"
                  dataKey="mean"
                  name="mean"
                  stroke={chartColors.mean}
                  strokeWidth={2}
                  strokeDasharray="5 4"
                  dot={{ r: 3, fill: chartColors.mean, stroke: chartColors.mean }}
                  connectNulls
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </figure>

        <Table>
          <TableHead>
            <tr>
              <Th>Letter</Th>
              <Th>Run</Th>
              <Th>Experiment ID</Th>
              <Th>Run days</Th>
              <Th>Cumulative day</Th>
              <Th>H₂ (g/t)</Th>
              <Th>Cumulative H₂ (g/t)</Th>
            </tr>
          </TableHead>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.result_id}>
                <Td className="font-mono-data">{row.replicate_label}</Td>
                <Td className="font-mono-data">{row.run_number}</Td>
                <Td><SegmentLink id={row.experiment_id} /></Td>
                <Td className="font-mono-data">{formatPrecise(row.time_post_reaction_days)}</Td>
                <Td className="font-mono-data">
                  {formatPrecise(row.cumulative_time_post_reaction_days)}
                </Td>
                <Td className="font-mono-data" title={fullValueTitle(row.h2_grams_per_ton_yield)}>
                  {formatNumber(row.h2_grams_per_ton_yield)}
                </Td>
                <Td
                  className="font-mono-data"
                  title={fullValueTitle(row.cumulative_h2_grams_per_ton)}
                >
                  {formatNumber(row.cumulative_h2_grams_per_ton)}
                </Td>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardBody>
    </Card>
  )
}
