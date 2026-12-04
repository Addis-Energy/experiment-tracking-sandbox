import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('@/api/analysis', () => ({
  analysisApi: { getXRD: vi.fn(), getExternal: vi.fn() },
}))

import { analysisApi } from '@/api/analysis'
import type { XRDPhase } from '@/api/analysis'
import { AnalysisTab } from '../AnalysisTab'

let nextId = 1
const phase = (over: Partial<XRDPhase>): XRDPhase => ({
  id: nextId++, mineral_name: 'Quartz', amount: 10, time_post_reaction_days: 0,
  measurement_date: null, rwp: null, ...over,
})

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <AnalysisTab experimentId="HPHT_297-2" />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(analysisApi.getExternal).mockResolvedValue([])
})

describe('AnalysisTab XRD', () => {
  it('shows minerals and amounts, grouped by timepoint', async () => {
    vi.mocked(analysisApi.getXRD).mockResolvedValue([
      phase({ mineral_name: 'Quartz', amount: 12.5, time_post_reaction_days: 0 }),
      phase({ mineral_name: 'Magnetite', amount: 40, time_post_reaction_days: 0 }),
      phase({ mineral_name: 'Hematite', amount: 7, time_post_reaction_days: 14 }),
    ])
    renderTab()

    const day0 = await screen.findByRole('region', { name: 'XRD day 0' })
    const rows = within(day0).getAllByRole('row').slice(1)
    expect(rows.map((r) => r.textContent)).toEqual(['Magnetite40', 'Quartz12.5'])

    const day14 = screen.getByRole('region', { name: 'XRD day 14' })
    expect(within(day14).getByText('Hematite')).toBeInTheDocument()
    expect(within(day14).getByText('7')).toBeInTheDocument()
  })

  it('shows the measurement date and Rwp in the timepoint heading', async () => {
    vi.mocked(analysisApi.getXRD).mockResolvedValue([
      phase({ time_post_reaction_days: 7, measurement_date: '2026-10-05T00:00:00', rwp: 4.2 }),
    ])
    renderTab()
    expect(await screen.findByText('Day 7 · measured 2026-10-05 · Rwp 4.2')).toBeInTheDocument()
  })

  it('rounds refinement amounts to two decimals and drops trailing zeros', async () => {
    vi.mocked(analysisApi.getXRD).mockResolvedValue([
      phase({ mineral_name: 'Amorphous fraction', amount: 35.73574181890453 }),
      phase({ mineral_name: 'Phlogopite', amount: 0.2219969887733022 }),
      phase({ mineral_name: 'Fayalite', amount: 69.4 }),
    ])
    renderTab()
    const region = await screen.findByRole('region', { name: 'XRD day 0' })
    const rows = within(region).getAllByRole('row').slice(1)
    expect(rows.map((r) => r.textContent)).toEqual([
      'Fayalite69.4', 'Amorphous fraction35.74', 'Phlogopite0.22',
    ])
  })

  it('shows a dash for a phase with no amount', async () => {
    vi.mocked(analysisApi.getXRD).mockResolvedValue([phase({ mineral_name: 'Albite', amount: null })])
    renderTab()
    const region = await screen.findByRole('region', { name: 'XRD day 0' })
    expect(within(region).getByText('—')).toBeInTheDocument()
  })

  it('labels phases stored without a timepoint', async () => {
    vi.mocked(analysisApi.getXRD).mockResolvedValue([phase({ time_post_reaction_days: null })])
    renderTab()
    expect(await screen.findByText('No timepoint recorded')).toBeInTheDocument()
  })

  it('shows the empty state when there is no XRD and no external analysis', async () => {
    vi.mocked(analysisApi.getXRD).mockResolvedValue([])
    renderTab()
    expect(await screen.findByText('No external analyses linked')).toBeInTheDocument()
  })
})
