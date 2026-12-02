import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

vi.mock('@/api/experiments', () => ({
  experimentsApi: {
    getGroupSamples: vi.fn(),
    getGroup: vi.fn(),
    getGroupRollup: vi.fn(),
    getGroupH2BackgroundRollup: vi.fn(),
  },
}))

import { SerumGroupResults } from '../SerumGroupResults'
import { ToDateTooltip } from '../SerumH2Charts'
import { buildToDateSeries } from '../toDateSeries'
import { experimentsApi } from '@/api/experiments'
import type { ReplicateGroupDetail, RollupTimepoint } from '@/api/experiments'
import { DISSOLUTION_004, sample } from './fixtures'

// Recharts' ResponsiveContainer renders nothing in a zero-size jsdom box.
beforeAll(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 800, height: 300, top: 0, left: 0, bottom: 300, right: 800, x: 0, y: 0, toJSON: () => {},
  } as DOMRect)
})

let queryClient: QueryClient
function renderIt(baseId = 'SERUM_Dissolution_004') {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <SerumGroupResults baseId={baseId} />
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

const GROUP: ReplicateGroupDetail = {
  base_experiment_id: 'SERUM_Dissolution_004', parent: null, members: [], member_count: 7,
  replicates: [], replicate_count: 3, shared_conditions: {}, divergent_fields: [],
  additives_summary: null, additive_names: null, additives_diverge: false, h2_background: null,
}

const ROLLUP: RollupTimepoint[] = [{
  base_experiment_id: 'SERUM_Dissolution_004', time_post_reaction_bucket_days: 7,
  n_vials: 3, n_replicate_letters: 3, n_values: 3,
  mean_gross_ammonium_mM: null, median_gross_ammonium_mM: null, sd_gross_ammonium_mM: null,
  mean_net_ammonium_mM: null, sd_net_ammonium_mM: null,
  mean_h2_ppm: 500, sd_h2_ppm: 25, mean_h2_micromoles: null, sd_h2_micromoles: null,
  mean_h2_grams_per_ton: 12.3, sd_h2_grams_per_ton: 2.5,
  mean_fe_yield_h2_pct: null, sd_fe_yield_h2_pct: null,
  mean_fe_yield_nh3_pct: null, sd_fe_yield_nh3_pct: null,
  mean_grams_per_ton_yield: null, sd_grams_per_ton_yield: null, mean_final_ph: 8.1,
}]

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(experimentsApi.getGroupSamples).mockResolvedValue(DISSOLUTION_004)
  vi.mocked(experimentsApi.getGroup).mockResolvedValue(GROUP)
  vi.mocked(experimentsApi.getGroupRollup).mockResolvedValue(ROLLUP)
  vi.mocked(experimentsApi.getGroupH2BackgroundRollup).mockResolvedValue([])
})

describe('SerumGroupResults', () => {
  it('fetches the samples once, by base ID, and links a Samples row per vial', async () => {
    renderIt()
    for (const r of DISSOLUTION_004) {
      expect(await screen.findByRole('link', { name: r.experiment_id })).toHaveAttribute(
        'href', `/experiments/${r.experiment_id}`,
      )
    }
    expect(experimentsApi.getGroupSamples).toHaveBeenCalledTimes(1)
    expect(experimentsApi.getGroupSamples).toHaveBeenCalledWith('SERUM_Dissolution_004')
    expect(screen.getByText('Samples')).toBeInTheDocument()
  })

  it('renders the H₂ to date chart for a group with H₂', async () => {
    renderIt()
    expect(await screen.findByText('H₂ to date')).toBeInTheDocument()
    expect(screen.getByRole('figure', { name: 'H₂ to date (g/t)' })).toBeInTheDocument()
    expect(screen.queryByText('No H₂ measurements in this group yet.')).not.toBeInTheDocument()
  })

  it('the g/t | µmol toggle switches aria-pressed and the chart unit', async () => {
    const user = userEvent.setup()
    renderIt()
    const gpt = await screen.findByRole('button', { name: 'g/t' })
    const umol = screen.getByRole('button', { name: 'µmol' })
    expect(gpt).toHaveAttribute('aria-pressed', 'true')
    expect(umol).toHaveAttribute('aria-pressed', 'false')
    await user.click(umol)
    expect(umol).toHaveAttribute('aria-pressed', 'true')
    expect(gpt).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('figure', { name: 'H₂ to date (µmol)' })).toBeInTheDocument()
  })

  it('a group with results but no H₂ keeps the table and says so in the chart card', async () => {
    vi.mocked(experimentsApi.getGroupSamples).mockResolvedValue([
      sample({ experiment_id: 'SERUM_Y_001a', cumulative_day: 3, cumulative_day_bucket: 3, final_ph: 7.2 }),
    ])
    renderIt('SERUM_Y_001')
    expect(await screen.findByText('No H₂ measurements in this group yet.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'SERUM_Y_001a' })).toBeInTheDocument()
    expect(screen.queryByRole('figure')).not.toBeInTheDocument()
  })

  it('shows the empty copy in the table for a group with no samples', async () => {
    vi.mocked(experimentsApi.getGroupSamples).mockResolvedValue([])
    renderIt('SERUM_Z_001')
    expect(await screen.findByText('No samples in this group yet')).toBeInTheDocument()
  })

  it('draws the Fe²⁺ chart only when a vial has an Fe²⁺ yield to date', async () => {
    vi.mocked(experimentsApi.getGroupSamples).mockResolvedValue(
      DISSOLUTION_004.map((r) => ({ ...r, fe_yield_h2_to_date_pct: (r.cumulative_day ?? 0) / 10 })),
    )
    renderIt()
    expect(await screen.findByRole('figure', { name: 'Fe²⁺ → H₂ yield to date (%)' })).toBeInTheDocument()
  })

  it('a non-serum group (HPHT stem, lettered replicates, null fe) renders without the Fe chart', async () => {
    vi.mocked(experimentsApi.getGroupSamples).mockResolvedValue([
      sample({
        experiment_id: 'HPHT_100b', group_id: 'HPHT_100', series_key: 'b', replicate_label: 'b',
        cumulative_day: 5, cumulative_day_bucket: 5, h2_grams_per_ton_yield: 2, h2_to_date_grams_per_ton: 2,
      }),
      sample({
        experiment_id: 'HPHT_100a', group_id: 'HPHT_100', series_key: 'a', replicate_label: 'a',
        cumulative_day: 5, cumulative_day_bucket: 5, h2_grams_per_ton_yield: 3, h2_to_date_grams_per_ton: 3,
      }),
    ])
    renderIt('HPHT_100')
    expect(await screen.findByRole('figure', { name: 'H₂ to date (g/t)' })).toBeInTheDocument()
    expect(screen.queryByRole('figure', { name: /Fe²⁺/ })).not.toBeInTheDocument()
  })

  it('badges an outlier vial in the Samples table', async () => {
    vi.mocked(experimentsApi.getGroupSamples).mockResolvedValue(
      DISSOLUTION_004.map((r, i) => (i === 0 ? { ...r, is_outlier: true, in_mean: false } : r)),
    )
    renderIt()
    expect(await screen.findByText('Outlier')).toBeInTheDocument()
  })

  it('reports a failed samples fetch instead of an empty group', async () => {
    vi.mocked(experimentsApi.getGroupSamples).mockRejectedValue(new Error('404'))
    renderIt()
    expect(await screen.findByText(/could not load this group's samples/i)).toBeInTheDocument()
    expect(screen.queryByText('No samples in this group yet')).not.toBeInTheDocument()
  })

  it('Replicate statistics starts collapsed and shows the rollup rows when opened', async () => {
    const user = userEvent.setup()
    renderIt()
    const toggle = await screen.findByRole('button', { name: /replicate statistics/i })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('n = 3')).not.toBeInTheDocument()
    await user.click(toggle)
    expect(await screen.findByText('n = 3')).toBeInTheDocument()
    expect(screen.getByText('500 ± 25')).toBeInTheDocument()
    await waitFor(() => expect(experimentsApi.getGroupRollup).toHaveBeenCalledWith('SERUM_Dissolution_004'))
  })
})

describe('ToDateTooltip', () => {
  it('names the experiment behind each series value at the hovered day, with the mean ± sd', () => {
    const { points, series } = buildToDateSeries(DISSOLUTION_004, 'gpt')
    const d14 = points.find((p) => p.day === 14)
    render(<ToDateTooltip active point={d14} series={series} unit="g/t" />)
    expect(screen.getByText('Cumulative day 14')).toBeInTheDocument()
    expect(screen.getByText('SERUM_Dissolution_004b-3-t5')).toBeInTheDocument()
    expect(screen.getByText('SERUM_Dissolution_004c-3-t5')).toBeInTheDocument()
    expect(screen.queryByText('SERUM_Dissolution_004a-t4')).not.toBeInTheDocument()
    expect(screen.getByText(/^mean 19\.3 ± /)).toBeInTheDocument()
  })

  it('renders nothing when inactive', () => {
    const { container } = render(<ToDateTooltip active={false} point={undefined} series={[]} unit="g/t" />)
    expect(container).toBeEmptyDOMElement()
  })
})
