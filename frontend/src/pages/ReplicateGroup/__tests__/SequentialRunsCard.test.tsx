import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'

vi.mock('@/api/experiments', () => ({
  experimentsApi: {
    getGroupRuns: vi.fn(),
  },
}))

import { SequentialRunsCard } from '../SequentialRunsCard'
import { experimentsApi } from '@/api/experiments'
import type { SerumRunSample } from '@/api/experiments'

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 0 } },
})

function renderCard(baseId = 'SERUM_Dissolution_004') {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <SequentialRunsCard baseId={baseId} />
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

function run(
  id: number, experimentId: string, run: number, days: number, cumDays: number,
  gpt: number, cumGpt: number,
): SerumRunSample {
  return {
    result_id: id,
    experiment_id: experimentId,
    base_experiment_id: 'SERUM_Dissolution_004',
    replicate_label: 'b',
    chain_root_id: 'SERUM_Dissolution_004b-t7',
    run_number: run,
    time_post_reaction_days: days,
    cumulative_time_post_reaction_days: cumDays,
    sample_date: null,
    h2_concentration: null,
    h2_micromoles: null,
    h2_grams_per_ton_yield: gpt,
    final_ph: null,
    cumulative_h2_micromoles: null,
    cumulative_h2_grams_per_ton: cumGpt,
  }
}

const RUNS: SerumRunSample[] = [
  run(1, 'SERUM_Dissolution_004b-t7', 1, 7, 7, 9.93, 9.93),
  run(2, 'SERUM_Dissolution_004b-2-t2', 2, 2, 9, 7.47, 17.4),
  run(3, 'SERUM_Dissolution_004b-3-t5', 3, 5, 14, 1.73, 19.13),
]

beforeEach(() => {
  queryClient.clear()
  vi.clearAllMocks()
})

describe('SequentialRunsCard', () => {
  it('renders the header and one row per run', async () => {
    vi.mocked(experimentsApi.getGroupRuns).mockResolvedValue(RUNS)
    renderCard()

    expect(await screen.findByText('Sequential runs')).toBeInTheDocument()
    expect(experimentsApi.getGroupRuns).toHaveBeenCalledWith('SERUM_Dissolution_004')
    for (const id of ['SERUM_Dissolution_004b-t7', 'SERUM_Dissolution_004b-2-t2', 'SERUM_Dissolution_004b-3-t5']) {
      expect(screen.getByRole('link', { name: id })).toBeInTheDocument()
    }
    // 1 dp display of the cumulative chain 9.93 -> 17.40 -> 19.13.
    expect(screen.getByTitle('17.4')).toHaveTextContent('17.4')
    expect(screen.getByTitle('19.13')).toHaveTextContent('19.1')
    expect(screen.getAllByRole('row')).toHaveLength(RUNS.length + 1)
  })

  it('toggles the chart metric', async () => {
    const user = userEvent.setup()
    vi.mocked(experimentsApi.getGroupRuns).mockResolvedValue(RUNS)
    renderCard()

    const umol = await screen.findByRole('button', { name: 'H₂ µmol' })
    expect(screen.getByRole('button', { name: 'H₂ g/t' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(umol)
    expect(umol).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('figure', { name: 'Cumulative H₂ µmol' })).toBeInTheDocument()
  })

  it('renders nothing when the group has no sequential runs', async () => {
    vi.mocked(experimentsApi.getGroupRuns).mockResolvedValue([])
    const { container } = renderCard()

    await waitFor(() => expect(experimentsApi.getGroupRuns).toHaveBeenCalled())
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByText('Sequential runs')).not.toBeInTheDocument()
  })

  it('renders nothing when the request fails', async () => {
    vi.mocked(experimentsApi.getGroupRuns).mockRejectedValue(new Error('boom'))
    const { container } = renderCard()

    await waitFor(() => expect(experimentsApi.getGroupRuns).toHaveBeenCalled())
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(container).toBeEmptyDOMElement()
  })
})
