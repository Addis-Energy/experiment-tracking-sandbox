import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

vi.mock('@/api/experiments', () => ({
  experimentsApi: {
    getGroupRollup: vi.fn(),
    getGroup: vi.fn(),
    getGroupH2BackgroundRollup: vi.fn(),
  },
}))

import { ReplicateStatsTable } from '../ReplicateStatsTable'
import { experimentsApi } from '@/api/experiments'
import type { H2BackgroundRollup, ReplicateGroupDetail, RollupTimepoint } from '@/api/experiments'

// The rollup table moved here from GroupedResultsView unchanged; these cases moved
// with it (issues #83, #101, #144).

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
function renderIt(baseId = 'SERUM_001') {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <ReplicateStatsTable baseId={baseId} />
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

const ROLLUP: RollupTimepoint[] = [{
  base_experiment_id: 'SERUM_001', time_post_reaction_bucket_days: 7,
  n_vials: 3, n_replicate_letters: 3, n_values: 3,
  mean_gross_ammonium_mM: 2.0, median_gross_ammonium_mM: 2.0, sd_gross_ammonium_mM: 1.0,
  mean_net_ammonium_mM: 1.5, sd_net_ammonium_mM: 0.5,
  mean_h2_ppm: 500.0, sd_h2_ppm: 25.0,
  mean_h2_micromoles: null, sd_h2_micromoles: null,
  mean_h2_grams_per_ton: 12.3, sd_h2_grams_per_ton: 2.5,
  mean_fe_yield_h2_pct: 1.23, sd_fe_yield_h2_pct: 0.45,
  mean_fe_yield_nh3_pct: null, sd_fe_yield_nh3_pct: null,
  mean_grams_per_ton_yield: 40.0, sd_grams_per_ton_yield: 4.0, mean_final_ph: 8.1,
}]

const GROUP: ReplicateGroupDetail = {
  base_experiment_id: 'SERUM_001', parent: null, members: [], member_count: 2,
  replicates: [], replicate_count: 2, shared_conditions: {}, divergent_fields: [],
  additives_summary: null, additive_names: null, additives_diverge: false, h2_background: null,
}

beforeEach(() => {
  queryClient.clear()
  vi.clearAllMocks()
  vi.mocked(experimentsApi.getGroupRollup).mockResolvedValue(ROLLUP)
  vi.mocked(experimentsApi.getGroup).mockResolvedValue(GROUP)
})

describe('ReplicateStatsTable', () => {
  it('renders mean ± sd with n per bucket', async () => {
    renderIt()
    await waitFor(() => expect(screen.getByText(/n = 3/)).toBeInTheDocument())
    expect(screen.getByText('500 ± 25')).toBeInTheDocument()
    expect(experimentsApi.getGroupRollup).toHaveBeenCalledWith('SERUM_001')
  })

  it('renders — when a mean is null', async () => {
    vi.mocked(experimentsApi.getGroupRollup).mockResolvedValue([{ ...ROLLUP[0], mean_h2_ppm: null, sd_h2_ppm: null }])
    renderIt()
    await waitFor(() => expect(screen.getByText(/n = 3/)).toBeInTheDocument())
    expect(screen.getAllByRole('cell')[2]).toHaveTextContent('—')
  })

  it('shows H₂ (g/t) and Fe²⁺ → H₂ (%) mean ± sd columns and no NH₄ (issue #83)', async () => {
    renderIt()
    await waitFor(() => expect(screen.getByText(/n = 3/)).toBeInTheDocument())
    expect(screen.getByRole('columnheader', { name: 'H₂ (g/t)' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Fe²⁺ → H₂ (%)' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: /NH₄/ })).not.toBeInTheDocument()
    expect(screen.getByText('12.3 ± 2.5')).toBeInTheDocument()
    expect(screen.getByText('1.2 ± 0.5')).toBeInTheDocument()
  })

  it('does not present a single value per bucket as mean ± sd (issue #101)', async () => {
    vi.mocked(experimentsApi.getGroupRollup).mockResolvedValue([1, 3, 7].map((day, i) => ({
      ...ROLLUP[0], time_post_reaction_bucket_days: day, n_vials: 1, n_values: 1,
      mean_h2_ppm: (i + 1) * 10, sd_h2_ppm: null, sd_h2_grams_per_ton: null, sd_fe_yield_h2_pct: null,
    })))
    renderIt('SERUM_pH_002')
    await waitFor(() => expect(screen.getAllByText(/n = 1/)).toHaveLength(3))
    expect(screen.getByText('30')).toBeInTheDocument()
    expect(screen.queryByText(/± 0\.0/)).not.toBeInTheDocument()
  })

  it('reports a failed fetch instead of claiming there is nothing to aggregate', async () => {
    vi.mocked(experimentsApi.getGroupRollup).mockRejectedValue(new Error('404'))
    renderIt()
    expect(await screen.findByText(/could not load grouped results/i)).toBeInTheDocument()
    expect(screen.queryByText(/no primary results to aggregate yet/i)).not.toBeInTheDocument()
  })

  it('still reports an empty rollup as empty', async () => {
    vi.mocked(experimentsApi.getGroupRollup).mockResolvedValue([])
    renderIt()
    expect(await screen.findByText(/no primary results to aggregate yet/i)).toBeInTheDocument()
  })
})

describe('ReplicateStatsTable — issue #144 net H₂ columns', () => {
  const LINK = { mode: 'group' as const, background_ref: 'BKG_001', created_by: null, updated_at: null }
  const BKG_ROW: H2BackgroundRollup = {
    base_experiment_id: 'SERUM_001', time_post_reaction_bucket_days: 7, n_values: 3,
    bkg_time_bucket_days: 0, bkg_time_gap_days: -3, bkg_n_values: 3,
    bkg_mean_h2_micromoles: 1.0, bkg_sd_h2_micromoles: 0.1,
    mean_net_h2_micromoles: 4.5, sd_net_h2_micromoles: 0.5,
    mean_net_h2_grams_per_ton: 7.7, sd_net_h2_grams_per_ton: 0.9,
    mean_net_fe_yield_h2_pct: 0.88, sd_net_fe_yield_h2_pct: 0.12,
    below_background: false,
  }
  const NO_MATCH_ROW: H2BackgroundRollup = {
    ...BKG_ROW,
    bkg_time_bucket_days: null, bkg_time_gap_days: null, bkg_n_values: null,
    bkg_mean_h2_micromoles: null, bkg_sd_h2_micromoles: null,
    mean_net_h2_micromoles: null, sd_net_h2_micromoles: null,
    mean_net_h2_grams_per_ton: null, sd_net_h2_grams_per_ton: null,
    mean_net_fe_yield_h2_pct: null, sd_net_fe_yield_h2_pct: null,
    below_background: null,
  }

  beforeEach(() => {
    vi.mocked(experimentsApi.getGroup).mockResolvedValue({ ...GROUP, h2_background: LINK })
    vi.mocked(experimentsApi.getGroupH2BackgroundRollup).mockResolvedValue([BKG_ROW])
  })

  it('makes no background request and shows no net columns without a link', async () => {
    vi.mocked(experimentsApi.getGroup).mockResolvedValue(GROUP)
    renderIt()
    await waitFor(() => expect(screen.getByText(/n = 3/)).toBeInTheDocument())
    expect(screen.queryByRole('columnheader', { name: 'Background' })).not.toBeInTheDocument()
    expect(experimentsApi.getGroupH2BackgroundRollup).not.toHaveBeenCalled()
  })

  it('renders net values and the gap chip', async () => {
    renderIt()
    expect(await screen.findByText('4.5 ± 0.5')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Background' })).toBeInTheDocument()
    expect(screen.getByText('bkg day 0').className).toContain('text-status-warning')
  })

  it('flags a value at or below background', async () => {
    vi.mocked(experimentsApi.getGroupH2BackgroundRollup).mockResolvedValue([{ ...BKG_ROW, below_background: true }])
    renderIt()
    expect(await screen.findByText('≤ bkg')).toBeInTheDocument()
  })

  it('notes when the background SD is unavailable', async () => {
    vi.mocked(experimentsApi.getGroupH2BackgroundRollup).mockResolvedValue([
      { ...BKG_ROW, bkg_n_values: 1, bkg_sd_h2_micromoles: null },
    ])
    renderIt()
    expect(await screen.findByText('background SD unavailable (n=1)')).toBeInTheDocument()
  })

  it('shows "no bkg match" for a row with no background match', async () => {
    vi.mocked(experimentsApi.getGroupH2BackgroundRollup).mockResolvedValue([NO_MATCH_ROW])
    renderIt()
    expect((await screen.findByText('no bkg match')).className).toContain('text-status-warning')
    expect(screen.queryByText(/^bkg day/)).not.toBeInTheDocument()
  })

  it('warns when the background has no H₂ data, and only then', async () => {
    vi.mocked(experimentsApi.getGroupH2BackgroundRollup).mockResolvedValue([NO_MATCH_ROW])
    const { unmount } = renderIt()
    expect((await screen.findByText('background has no H₂ data')).className).toContain('text-status-warning')
    unmount()
    queryClient.clear()
    vi.mocked(experimentsApi.getGroupH2BackgroundRollup).mockResolvedValue([BKG_ROW])
    renderIt()
    await screen.findByText('4.5 ± 0.5')
    expect(screen.queryByText('background has no H₂ data')).not.toBeInTheDocument()
  })
})
