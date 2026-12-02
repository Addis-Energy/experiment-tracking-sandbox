import { useMemo, useState } from 'react'
import {
  CartesianGrid, ErrorBar, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import type { SerumGroupSample } from '@/api/experiments'
import { chartColors } from '@/assets/brand'
import { formatNumber, formatPrecise } from '@/utils/numberFormat'
import { buildToDateSeries, idKey, type ToDateMetric, type ToDatePoint } from './toDateSeries'

interface MetricSpec {
  key: ToDateMetric
  /** Toggle text. */
  label: string
  title: string
  unit: string
}

const MAIN_METRICS: readonly MetricSpec[] = [
  { key: 'gpt', label: 'g/t', title: 'H₂ to date', unit: 'g/t' },
  { key: 'umol', label: 'µmol', title: 'H₂ to date', unit: 'µmol' },
]
const FE_METRIC: MetricSpec = { key: 'fe', label: '%', title: 'Fe²⁺ → H₂ yield to date', unit: '%' }

const TICK = { fill: chartColors.label, fontSize: 11 }
const colorOf = (i: number) => chartColors.series[i % chartColors.series.length]

const chip = (on: boolean) =>
  `rounded-full border px-2.5 py-0.5 text-xs font-mono-data ${
    on
      ? 'border-brand-red text-ink-primary bg-surface-raised'
      : 'border-surface-border text-ink-muted hover:text-ink-secondary'
  }`

interface ToDateTooltipProps {
  active: boolean | undefined
  point: ToDatePoint | undefined
  series: string[]
  unit: string
}

/** Every series' value at the hovered day, named by the experiment ID behind it. */
export function ToDateTooltip({ active, point, series, unit }: ToDateTooltipProps) {
  if (!active || !point) return null
  const val = (v: unknown) => `${formatNumber(typeof v === 'number' ? v : null)} ${unit}`
  return (
    <div className="rounded border border-surface-border bg-surface-raised px-3 py-2 text-xs space-y-0.5">
      <p className="text-ink-secondary">Cumulative day {formatPrecise(point.day)}</p>
      {series.map((key) => {
        const id = point[idKey(key)]
        if (point[key] == null || typeof id !== 'string') return null
        return (
          <p key={key} className="font-mono-data">
            <span className="text-ink-primary">{id}</span>
            <span className="text-ink-secondary">: {val(point[key])}</span>
          </p>
        )
      })}
      {point.mean != null && (
        <p className="font-mono-data text-ink-secondary pt-0.5 border-t border-surface-border">
          mean {point.sd == null ? val(point.mean) : `${formatNumber(point.mean)} ± ${val(point.sd)}`}
        </p>
      )}
    </div>
  )
}

function ToDateChart({
  rows, spec, height,
}: { rows: SerumGroupSample[]; spec: MetricSpec; height: string }) {
  const { points, series } = useMemo(() => buildToDateSeries(rows, spec.key), [rows, spec.key])
  const hasSpread = points.some((p) => p.sd != null)
  return (
    <div className={height}>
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
          <YAxis
            stroke={chartColors.axis}
            tick={TICK}
            width={56}
            label={{ value: spec.unit, angle: -90, position: 'insideLeft', ...TICK }}
          />
          <Tooltip
            content={(p) => (
              <ToDateTooltip
                active={p.active}
                point={p.payload?.[0]?.payload as ToDatePoint | undefined}
                series={series}
                unit={spec.unit}
              />
            )}
          />
          {/* Above the plot, clear of the x-axis title (issue #160). */}
          <Legend verticalAlign="top" wrapperStyle={{ fontSize: 11, color: chartColors.label }} />
          {series.map((key, i) => (
            <Line
              key={key}
              // Straight segments: a curve would invent H₂ between samples.
              type="linear"
              dataKey={(p: ToDatePoint) => p[key]}
              name={key}
              stroke={colorOf(i)}
              strokeWidth={1.5}
              dot={{ r: 3, fill: colorOf(i), stroke: colorOf(i) }}
              connectNulls
              isAnimationActive={false}
            />
          ))}
          <Line
            type="linear"
            dataKey="mean"
            name={hasSpread ? 'mean ± sd' : 'mean'}
            stroke={chartColors.mean}
            strokeWidth={2}
            strokeDasharray="5 4"
            dot={{ r: 3, fill: chartColors.mean, stroke: chartColors.mean }}
            connectNulls
            isAnimationActive={false}
          >
            {hasSpread && <ErrorBar dataKey="sd" stroke={chartColors.mean} strokeWidth={1.5} width={6} />}
          </Line>
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

/** H₂ to date against cumulative day for a serum group: one line per replicate
 *  letter (the parent and letterless vials form one series named after the stem),
 *  a dashed mean ± sd, and a second chart for the Fe²⁺ yield when any vial has one.
 *  Variants are left out; outliers plot but are not in the mean. */
export function SerumH2Charts({ rows }: { rows: SerumGroupSample[] }) {
  const usable = rows.filter((r) => !r.is_variant)
  const hasGpt = usable.some((r) => r.h2_to_date_grams_per_ton != null)
  const hasUmol = usable.some((r) => r.h2_to_date_micromoles != null)
  const hasFe = usable.some((r) => r.fe_yield_h2_to_date_pct != null)
  // null until the user picks: a group with no rock mass has no g/t, so it opens on µmol.
  const [picked, setPicked] = useState<ToDateMetric | null>(null)

  if (!hasGpt && !hasUmol) {
    return <p className="text-sm text-ink-muted py-6 text-center">No H₂ measurements in this group yet.</p>
  }
  const metric = MAIN_METRICS.find((m) => m.key === (picked ?? (hasGpt ? 'gpt' : 'umol'))) ?? MAIN_METRICS[0]

  return (
    <div className={`grid grid-cols-1 gap-6 ${hasFe ? 'xl:grid-cols-3' : ''}`}>
      <figure className={`space-y-2 ${hasFe ? 'xl:col-span-2' : ''}`} aria-label={`${metric.title} (${metric.unit})`}>
        <div className="flex items-center justify-end gap-2" role="group" aria-label="Unit">
          {MAIN_METRICS.map((m) => (
            <button
              key={m.key}
              type="button"
              aria-pressed={m.key === metric.key}
              onClick={() => setPicked(m.key)}
              className={chip(m.key === metric.key)}
            >
              {m.label}
            </button>
          ))}
        </div>
        <ToDateChart rows={rows} spec={metric} height="h-72" />
      </figure>
      {hasFe && (
        <figure className="space-y-2" aria-label={`${FE_METRIC.title} (${FE_METRIC.unit})`}>
          <figcaption className="text-xs text-ink-secondary">
            {FE_METRIC.title} <span className="text-ink-muted">({FE_METRIC.unit})</span>
          </figcaption>
          <ToDateChart rows={rows} spec={FE_METRIC} height="h-64" />
        </figure>
      )}
    </div>
  )
}
