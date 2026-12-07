import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { ToastProvider } from '@/components/ui'

vi.mock('@/api/experiments', () => ({
  experimentsApi: {
    list: vi.fn(),
    patchStatus: vi.fn(),
  },
}))

import { ExperimentListPage } from '../ExperimentList'
import { experimentsApi } from '@/api/experiments'
import type { ExperimentListItem } from '@/api/experiments'

const TOTAL = 80
const LIMIT = 25

function makeItems(skip: number, limit: number): ExperimentListItem[] {
  const count = Math.min(limit, Math.max(0, TOTAL - skip))
  return Array.from({ length: count }, (_, i) => ({
    id: skip + i + 1,
    experiment_id: `EXP_${String(skip + i + 1).padStart(3, '0')}`,
    experiment_number: skip + i + 1,
    status: 'ONGOING' as const,
    researcher: null,
    date: null,
    sample_id: null,
    created_at: '2026-01-01T00:00:00Z',
    experiment_type: null,
    reactor_number: null,
    additives_summary: null,
    description: null,
    base_experiment_id: null,
    parent_experiment_fk: null,
    replicate_label: null,
    is_outlier: false,
    id_timepoint_days: null,
  }))
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: 0 },
    mutations: { retry: false },
  },
})

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>{children}</ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>
  )
}

beforeEach(() => {
  queryClient.clear()
  // The page remembers its filters in sessionStorage; jsdom keeps it across tests.
  window.sessionStorage.clear()
})

describe('ExperimentListPage — pagination reset on filter', () => {
  beforeEach(() => {
    vi.mocked(experimentsApi.list).mockImplementation(async (params) => {
      const skip = params?.skip ?? 0
      const limit = params?.limit ?? LIMIT
      return { items: makeItems(skip, limit), total: TOTAL, skip, limit }
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('resets to page 1 when status filter is applied on page 2', async () => {
    render(<ExperimentListPage />, { wrapper })

    // Wait for initial page 1 load
    await waitFor(() => expect(screen.getByText('Page 1 of 4')).toBeInTheDocument())

    // Navigate to page 2
    fireEvent.click(screen.getByRole('button', { name: '→' }))
    await waitFor(() => expect(screen.getByText('Page 2 of 4')).toBeInTheDocument())

    // Apply status filter
    const statusSelect = screen.getByRole('combobox', { name: /status filter/i })
    fireEvent.change(statusSelect, { target: { value: 'COMPLETED' } })

    // Verify reset to page 1 and API called with skip=0
    await waitFor(() => expect(screen.getByText(/Page 1 of/)).toBeInTheDocument())
    const lastCall = vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]
    expect(lastCall?.skip).toBe(0)
    expect(lastCall?.status).toBe('COMPLETED')
  })

  it('resets to page 1 when experiment ID text filter is typed on page 2', async () => {
    const user = userEvent.setup()
    render(<ExperimentListPage />, { wrapper })

    // Wait for initial load and navigate to page 2
    await waitFor(() => expect(screen.getByText('Page 1 of 4')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: '→' }))
    await waitFor(() => expect(screen.getByText('Page 2 of 4')).toBeInTheDocument())

    // Type in the experiment ID filter
    const idInput = screen.getByPlaceholderText('Experiment ID…')
    await user.type(idInput, 'HP')

    // After typing, must be back on page 1 and API called with skip=0
    await waitFor(() => expect(screen.getByText(/Page 1 of/)).toBeInTheDocument())
    const lastCall = vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]
    expect(lastCall?.skip).toBe(0)
    expect(lastCall?.search).toBe('HP')
  })

  it('resets to page 1 when description filter is typed on page 2', async () => {
    const user = userEvent.setup()
    render(<ExperimentListPage />, { wrapper })

    // Wait for initial load and navigate to page 2
    await waitFor(() => expect(screen.getByText('Page 1 of 4')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: '→' }))
    await waitFor(() => expect(screen.getByText('Page 2 of 4')).toBeInTheDocument())

    // Type in the description filter
    const descInput = screen.getByPlaceholderText('Description…')
    await user.type(descInput, 'magnetite')

    // After typing, must be back on page 1 and API called with skip=0 and description passed through
    await waitFor(() => expect(screen.getByText(/Page 1 of/)).toBeInTheDocument())
    const lastCall = vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]
    expect(lastCall?.skip).toBe(0)
    expect(lastCall?.description).toBe('magnetite')
  })

  it('resets to page 1 when filters are cleared', async () => {
    render(<ExperimentListPage />, { wrapper })

    await waitFor(() => expect(screen.getByText('Page 1 of 4')).toBeInTheDocument())

    // Apply a filter (lands on page 1)
    const statusSelect = screen.getByRole('combobox', { name: /status filter/i })
    fireEvent.change(statusSelect, { target: { value: 'ONGOING' } })
    await waitFor(() => expect(screen.getByText(/Page 1 of/)).toBeInTheDocument())

    // Navigate to page 2 within the filtered set
    fireEvent.click(screen.getByRole('button', { name: '→' }))
    await waitFor(() => expect(screen.getByText('Page 2 of 4')).toBeInTheDocument())

    // Clear filters
    const clearButton = screen.getByRole('button', { name: /clear/i })
    fireEvent.click(clearButton)

    // Must reset to page 1 and API called with skip=0 and no status filter
    await waitFor(() => expect(screen.getByText(/Page 1 of/)).toBeInTheDocument())
    const lastCall = vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]
    expect(lastCall?.skip).toBe(0)
    expect(lastCall?.status).toBeUndefined()
  })

  it('resets to page 1 when page size is changed on page 2', async () => {
    render(<ExperimentListPage />, { wrapper })

    await waitFor(() => expect(screen.getByText('Page 1 of 4')).toBeInTheDocument())

    // Navigate to page 2
    fireEvent.click(screen.getByRole('button', { name: '→' }))
    await waitFor(() => expect(screen.getByText('Page 2 of 4')).toBeInTheDocument())

    // Change page size to 50
    fireEvent.click(screen.getByRole('button', { name: '50' }))

    // Must reset to page 1 and API called with skip=0, limit=50
    await waitFor(() => expect(screen.getByText(/Page 1 of/)).toBeInTheDocument())
    const lastCall = vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]
    expect(lastCall?.skip).toBe(0)
    expect(lastCall?.limit).toBe(50)
  })

  it('paginates forward and backward without resetting when no filter changes', async () => {
    render(<ExperimentListPage />, { wrapper })

    await waitFor(() => expect(screen.getByText('Page 1 of 4')).toBeInTheDocument())

    // Go to page 2
    fireEvent.click(screen.getByRole('button', { name: '→' }))
    await waitFor(() => expect(screen.getByText('Page 2 of 4')).toBeInTheDocument())
    let lastCall = vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]
    expect(lastCall?.skip).toBe(25)

    // Go to page 3
    fireEvent.click(screen.getByRole('button', { name: '→' }))
    await waitFor(() => expect(screen.getByText('Page 3 of 4')).toBeInTheDocument())
    lastCall = vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]
    expect(lastCall?.skip).toBe(50)

    // Go back to page 2
    fireEvent.click(screen.getByRole('button', { name: '←' }))
    await waitFor(() => expect(screen.getByText('Page 2 of 4')).toBeInTheDocument())
    lastCall = vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]
    expect(lastCall?.skip).toBe(25)
  })
}) // closes describe block

describe('ExperimentListPage — filters survive leaving the page', () => {
  const STORAGE_KEY = 'experimentList.filters'

  function SearchDisplay() {
    return <div data-testid="search">{useLocation().search}</div>
  }

  /** The list plus a stand-in detail page whose breadcrumb is a bare /experiments link. */
  function renderWithRoutes(initialEntry: string) {
    return render(
      // Same as main.tsx and App.tsx: StrictMode runs effects twice, and
      // v7_startTransition makes URL updates render late. Together they let an
      // unfiltered fetch slip out before a restore, and dropped keystrokes from
      // URL-bound text inputs.
      <React.StrictMode>
        <MemoryRouter
          initialEntries={[initialEntry]}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <QueryClientProvider client={queryClient}>
            <ToastProvider>
              <Routes>
                <Route path="/experiments" element={<><ExperimentListPage /><SearchDisplay /></>} />
                <Route path="/detail" element={<a href="#back">detail</a>} />
              </Routes>
              <NavLinks />
            </ToastProvider>
          </QueryClientProvider>
        </MemoryRouter>
      </React.StrictMode>,
    )
  }

  function NavLinks() {
    const navigate = useNavigate()
    return (
      <>
        <button onClick={() => navigate('/detail')}>open detail</button>
        <button onClick={() => navigate('/experiments')}>breadcrumb</button>
        <button onClick={() => navigate(-1)}>browser back</button>
      </>
    )
  }

  beforeEach(() => {
    vi.mocked(experimentsApi.list).mockImplementation(async (params) => {
      const skip = params?.skip ?? 0
      const limit = params?.limit ?? LIMIT
      return { items: makeItems(skip, limit), total: TOTAL, skip, limit }
    })
  })
  afterEach(() => {
    vi.clearAllMocks()
    vi.restoreAllMocks()
  })

  it('reads every filter from the URL', async () => {
    renderWithRoutes(
      '/experiments?status=COMPLETED&type=HPHT&id=HPHT_0&sample=R1&reactor=3&description=magnetite'
      + '&background=true&from=2026-01-01&to=2026-02-01&last_from=2026-03-01&last_to=2026-04-01'
      + '&limit=50&page=2&group=0',
    )
    await waitFor(() => expect(experimentsApi.list).toHaveBeenCalled())
    expect(vi.mocked(experimentsApi.list).mock.calls[0][0]).toMatchObject({
      status: 'COMPLETED', experiment_type: 'HPHT', search: 'HPHT_0', sample_id: 'R1',
      description: 'magnetite', is_background: true,
      date_from: '2026-01-01', date_to: '2026-02-01',
      last_result_from: '2026-03-01', last_result_to: '2026-04-01',
      skip: 50, limit: 50, group_replicates: undefined,
    })
    expect(screen.getByPlaceholderText('Experiment ID…')).toHaveValue('HPHT_0')
    expect(screen.getByRole('combobox', { name: /status filter/i })).toHaveValue('COMPLETED')
    expect(screen.getByRole('checkbox', { name: /group replicates/i })).not.toBeChecked()
  })

  it('writes a filter change to the URL and drops the page number', async () => {
    renderWithRoutes('/experiments?page=2')
    await waitFor(() => expect(screen.getByText('Page 2 of 4')).toBeInTheDocument())
    fireEvent.change(screen.getByRole('combobox', { name: /status filter/i }), {
      target: { value: 'ONGOING' },
    })
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent('?status=ONGOING'))
    expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe('status=ONGOING')
  })

  it('keeps every character of fast typing and fetches once per pause', async () => {
    const user = userEvent.setup({ delay: null })
    renderWithRoutes('/experiments')
    await waitFor(() => expect(screen.getByText('Page 1 of 4')).toBeInTheDocument())
    vi.mocked(experimentsApi.list).mockClear()

    const input = screen.getByPlaceholderText('Experiment ID…')
    await user.type(input, 'HPHT_1')
    expect(input).toHaveValue('HPHT_1')

    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent('?id=HPHT_1'))
    expect(input).toHaveValue('HPHT_1')
    const searches = vi.mocked(experimentsApi.list).mock.calls.map(([p]) => p?.search)
    expect(searches).toEqual(['HPHT_1'])
  })

  it('ignores a page size that is not offered', async () => {
    renderWithRoutes('/experiments?limit=100000')
    await waitFor(() => expect(experimentsApi.list).toHaveBeenCalled())
    expect(vi.mocked(experimentsApi.list).mock.calls[0][0]?.limit).toBe(LIMIT)
  })

  it('keeps the filters when coming back with the browser Back button', async () => {
    const user = userEvent.setup()
    renderWithRoutes('/experiments')
    await waitFor(() => expect(screen.getByText('Page 1 of 4')).toBeInTheDocument())
    await user.type(screen.getByPlaceholderText('Description…'), 'pyrite')
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent('?description=pyrite'))
    await user.click(screen.getByRole('button', { name: 'open detail' }))
    await user.click(screen.getByRole('button', { name: 'browser back' }))

    expect(await screen.findByPlaceholderText('Description…')).toHaveValue('pyrite')
    expect(vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]?.description).toBe('pyrite')
  })

  it('restores the filters when coming back through a bare /experiments link', async () => {
    const user = userEvent.setup()
    renderWithRoutes('/experiments')
    await waitFor(() => expect(screen.getByText('Page 1 of 4')).toBeInTheDocument())
    fireEvent.change(screen.getByRole('combobox', { name: /status filter/i }), {
      target: { value: 'COMPLETED' },
    })
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent('?status=COMPLETED'))
    fireEvent.click(await screen.findByRole('button', { name: '→' }))
    await waitFor(() => expect(screen.getByText('Page 2 of 4')).toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: 'open detail' }))
    vi.mocked(experimentsApi.list).mockClear()
    await user.click(screen.getByRole('button', { name: 'breadcrumb' }))

    await waitFor(() => expect(screen.getByText('Page 2 of 4')).toBeInTheDocument())
    expect(screen.getByTestId('search')).toHaveTextContent('?status=COMPLETED&page=2')
    expect(screen.getByRole('combobox', { name: /status filter/i })).toHaveValue('COMPLETED')
    // No unfiltered request goes out before the saved filters are put back.
    for (const [params] of vi.mocked(experimentsApi.list).mock.calls) {
      expect(params?.status).toBe('COMPLETED')
    }
  })

  it('Clear forgets the filters but keeps page size and grouping', async () => {
    const user = userEvent.setup()
    renderWithRoutes('/experiments?status=ONGOING&limit=50&group=0')
    await waitFor(() => expect(experimentsApi.list).toHaveBeenCalled())
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent('?limit=50&group=0'))

    await user.click(screen.getByRole('button', { name: 'open detail' }))
    await user.click(screen.getByRole('button', { name: 'breadcrumb' }))
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent('?limit=50&group=0'))
    expect(screen.getByRole('combobox', { name: /status filter/i })).toHaveValue('')
  })

  it('still works when sessionStorage is unavailable', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    renderWithRoutes('/experiments')
    await waitFor(() => expect(screen.getByText('Page 1 of 4')).toBeInTheDocument())
    fireEvent.change(screen.getByRole('combobox', { name: /status filter/i }), {
      target: { value: 'QUEUED' },
    })
    await waitFor(() => {
      expect(vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]?.status).toBe('QUEUED')
    })
  })
})

function makeGroupedItem(): ExperimentListItem {
  const base = {
    status: 'ONGOING' as const, researcher: null, date: null, sample_id: null,
    created_at: '2026-07-01T00:00:00Z', experiment_type: 'Serum', reactor_number: null,
    additives_summary: null, description: null,
    base_experiment_id: null as string | null, parent_experiment_fk: null as number | null,
    replicate_label: null as string | null, is_outlier: false,
    id_timepoint_days: null as number | null,
  }
  return {
    ...base, id: 1, experiment_id: 'SERUM_001', experiment_number: 100,
    group_display_id: 'SERUM_001', vial_count: 4,
    replicate_letters: ['a', 'b', 'c'],
    replicates: ['a', 'b', 'c'].map((letter, i) => ({
      ...base, id: 10 + i, experiment_id: `SERUM_001${letter}`, experiment_number: 101 + i,
      base_experiment_id: 'SERUM_001', parent_experiment_fk: 1, replicate_label: letter,
      group_display_id: `SERUM_001${letter}`, vial_count: 1,
    })),
  }
}

describe('ExperimentListPage — replicate grouping', () => {
  beforeEach(() => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [makeGroupedItem()], total: 1, skip: 0, limit: 25,
    })
  })
  afterEach(() => { vi.clearAllMocks() })

  it('sends group_replicates=true by default and renders the group summary', async () => {
    render(<ExperimentListPage />, { wrapper })
    await waitFor(() => expect(screen.getByText('SERUM_001')).toBeInTheDocument())
    expect(vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]?.group_replicates).toBe(true)
    expect(screen.getByRole('button', { name: /show replicates of SERUM_001/ }))
      .toHaveAttribute('title', '3 replicates: a, b, c')
    expect(screen.queryByText('SERUM_001a')).not.toBeInTheDocument()
  })

  it('expands a group to show child rows', async () => {
    const user = userEvent.setup()
    render(<ExperimentListPage />, { wrapper })
    await waitFor(() => expect(screen.getByText('SERUM_001')).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: /show replicates of SERUM_001/ }))
    expect(screen.getByText('SERUM_001a')).toBeInTheDocument()
    expect(screen.getByText('SERUM_001c')).toBeInTheDocument()
  })

  it('turning the toggle off sends group_replicates undefined', async () => {
    const user = userEvent.setup()
    render(<ExperimentListPage />, { wrapper })
    await waitFor(() => expect(screen.getByText('SERUM_001')).toBeInTheDocument())
    await user.click(screen.getByRole('checkbox', { name: /group replicates/i }))
    await waitFor(() => {
      expect(vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]?.group_replicates).toBeUndefined()
    })
  })
})

describe('ExperimentListPage — issue #98: the -t token is never rendered', () => {
  const base = {
    status: 'ONGOING' as const, researcher: null, date: null, sample_id: null,
    created_at: '2026-07-01T00:00:00Z', experiment_type: 'Serum', reactor_number: null,
    additives_summary: null, description: null,
    base_experiment_id: null as string | null, parent_experiment_fk: null as number | null,
    replicate_label: null as string | null, is_outlier: false,
  }

  afterEach(() => { vi.clearAllMocks() })

  it('renders group_display_id instead of the raw -t id, with no day chip', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [
        { ...base, id: 1, experiment_id: 'SERUM_001a-t7', experiment_number: 100,
          id_timepoint_days: 7, group_display_id: 'SERUM_001a', vial_count: 1 },
        { ...base, id: 2, experiment_id: 'SERUM_002', experiment_number: 101,
          id_timepoint_days: null, group_display_id: 'SERUM_002', vial_count: 1 },
      ],
      total: 2, skip: 0, limit: 25,
    })

    const { container } = render(<ExperimentListPage />, { wrapper })

    await waitFor(() => expect(screen.getByText('SERUM_001a')).toBeInTheDocument())
    expect(screen.getByText('SERUM_002')).toBeInTheDocument()
    // AC1: no -t substring and no day chip anywhere on the page.
    expect(container.textContent).not.toMatch(/-t\d/)
    expect(screen.queryByText(/^day /)).not.toBeInTheDocument()
  })

  it('falls back to experiment_id when group_display_id is absent', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [{ ...base, id: 1, experiment_id: 'SERUM_003', experiment_number: 102,
                id_timepoint_days: null }],
      total: 1, skip: 0, limit: 25,
    })
    render(<ExperimentListPage />, { wrapper })
    await waitFor(() => expect(screen.getByText('SERUM_003')).toBeInTheDocument())
  })
})

describe('ExperimentListPage — issue #98: group rows', () => {
  const base = {
    status: 'ONGOING' as const, researcher: null, date: null, sample_id: null,
    created_at: '2026-07-01T00:00:00Z', experiment_type: 'Serum', reactor_number: null,
    additives_summary: null, description: null,
    base_experiment_id: 'SERUM_001' as string | null,
    parent_experiment_fk: null as number | null,
    replicate_label: 'a' as string | null, is_outlier: false,
    id_timepoint_days: 1 as number | null,
  }

  function twoByTwo(): ExperimentListItem {
    return {
      ...base, id: 1, experiment_id: 'SERUM_001a-t1', experiment_number: 100,
      group_display_id: 'SERUM_001', vial_count: 4, replicate_letters: ['a', 'b'],
      replicates: [
        { ...base, id: 2, experiment_id: 'SERUM_001a-t1', experiment_number: 100,
          replicate_label: 'a', group_display_id: 'SERUM_001a', vial_count: 2 },
        { ...base, id: 3, experiment_id: 'SERUM_001b-t1', experiment_number: 102,
          replicate_label: 'b', group_display_id: 'SERUM_001b', vial_count: 2 },
      ],
    }
  }

  beforeEach(() => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [twoByTwo()], total: 1, skip: 0, limit: 25,
    })
  })
  afterEach(() => { vi.clearAllMocks() })

  it('badge counts distinct letters, not sibling rows', async () => {
    render(<ExperimentListPage />, { wrapper })
    await waitFor(() => expect(screen.getByText('SERUM_001')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: /show replicates of SERUM_001/ }))
      .toHaveAttribute('title', '2 replicates: a, b')
  })

  it('expands to one row per letter, still with no -t token', async () => {
    const user = userEvent.setup()
    const { container } = render(<ExperimentListPage />, { wrapper })
    await waitFor(() => expect(screen.getByText('SERUM_001')).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: /show replicates of SERUM_001/ }))
    expect(screen.getByText('SERUM_001a')).toBeInTheDocument()
    expect(screen.getByText('SERUM_001b')).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/-t\d/)
  })

  it('renders status read-only on a multi-vial row', async () => {
    render(<ExperimentListPage />, { wrapper })
    await waitFor(() => expect(screen.getByText('SERUM_001')).toBeInTheDocument())
    // The editable dropdown must be absent while the row stands for 4 vials.
    expect(screen.queryByRole('combobox', { name: /row status/i })).not.toBeInTheDocument()
  })

  it('keeps the status dropdown on a single-vial row', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [{ ...base, id: 9, experiment_id: 'SERUM_009', experiment_number: 109,
                replicate_label: null, id_timepoint_days: null,
                group_display_id: 'SERUM_009', vial_count: 1 }],
      total: 1, skip: 0, limit: 25,
    })
    render(<ExperimentListPage />, { wrapper })
    await waitFor(() => expect(screen.getByText('SERUM_009')).toBeInTheDocument())
    expect(screen.getByRole('combobox', { name: /row status/i })).toBeInTheDocument()
  })
})

describe('ExperimentListPage — issue #98: status editable iff label names the patched row', () => {
  const base = {
    status: 'ONGOING' as const, researcher: null, date: null, sample_id: null,
    created_at: '2026-07-01T00:00:00Z', experiment_type: 'Serum', reactor_number: null,
    additives_summary: null, description: null,
    base_experiment_id: null as string | null, parent_experiment_fk: null as number | null,
    replicate_label: null as string | null, is_outlier: false,
    id_timepoint_days: null as number | null,
  }

  afterEach(() => { vi.clearAllMocks() })

  it('a parent-led group (label == experiment_id) keeps the editable dropdown', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [{
        ...base, id: 1, experiment_id: 'SERUM_001', experiment_number: 100,
        group_display_id: 'SERUM_001', vial_count: 3,
        replicate_letters: ['a', 'b'],
        replicates: [
          { ...base, id: 2, experiment_id: 'SERUM_001a', experiment_number: 101,
            replicate_label: 'a', group_display_id: 'SERUM_001a', vial_count: 1 },
          { ...base, id: 3, experiment_id: 'SERUM_001b', experiment_number: 102,
            replicate_label: 'b', group_display_id: 'SERUM_001b', vial_count: 1 },
        ],
      }],
      total: 1, skip: 0, limit: 25,
    })
    render(<ExperimentListPage />, { wrapper })
    await waitFor(() => expect(screen.getByText('SERUM_001')).toBeInTheDocument())
    expect(screen.getByRole('combobox', { name: /row status/i })).toBeInTheDocument()
  })

  it('a stem-labeled orphan set (label != experiment_id) is read-only', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [{
        ...base, id: 1, experiment_id: 'SERUM_002a', experiment_number: 100,
        group_display_id: 'SERUM_002', vial_count: 2,
        replicate_letters: ['a', 'b'],
        replicates: [
          { ...base, id: 2, experiment_id: 'SERUM_002a', experiment_number: 100,
            replicate_label: 'a', group_display_id: 'SERUM_002a', vial_count: 1 },
          { ...base, id: 3, experiment_id: 'SERUM_002b', experiment_number: 101,
            replicate_label: 'b', group_display_id: 'SERUM_002b', vial_count: 1 },
        ],
      }],
      total: 1, skip: 0, limit: 25,
    })
    render(<ExperimentListPage />, { wrapper })
    await waitFor(() => expect(screen.getByText('SERUM_002')).toBeInTheDocument())
    expect(screen.queryByRole('combobox', { name: /row status/i })).not.toBeInTheDocument()
  })

  it('a flat collapsed row (label != experiment_id, no replicates) is read-only', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [{
        ...base, id: 1, experiment_id: 'SERUM_003a-t1', experiment_number: 100,
        group_display_id: 'SERUM_003a', vial_count: 2, id_timepoint_days: 1,
      }],
      total: 1, skip: 0, limit: 25,
    })
    render(<ExperimentListPage />, { wrapper })
    await waitFor(() => expect(screen.getByText('SERUM_003a')).toBeInTheDocument())
    expect(screen.queryByRole('combobox', { name: /row status/i })).not.toBeInTheDocument()
  })

  it('a standalone row (label == experiment_id, vial_count 1) is editable', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [{
        ...base, id: 1, experiment_id: 'SERUM_004', experiment_number: 100,
        group_display_id: 'SERUM_004', vial_count: 1,
      }],
      total: 1, skip: 0, limit: 25,
    })
    render(<ExperimentListPage />, { wrapper })
    await waitFor(() => expect(screen.getByText('SERUM_004')).toBeInTheDocument())
    expect(screen.getByRole('combobox', { name: /row status/i })).toBeInTheDocument()
  })
})

describe('ExperimentList — inline status 409 (issue #97)', () => {
  beforeEach(() => {
    vi.mocked(experimentsApi.list).mockImplementation(async (params) => {
      const skip = params?.skip ?? 0
      const limit = params?.limit ?? LIMIT
      return { items: makeItems(skip, limit), total: TOTAL, skip, limit }
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('shows the server message when an inline status change is rejected', async () => {
    const detail =
      "Reactor CF01 is already occupied by ONGOING experiment 'CF_018-3' (started 2026-07-24). Complete or cancel it before starting 'EXP_001'."
    // The axios response interceptor (frontend/src/api/client.ts) already copies
    // response.data.detail onto error.message by the time onError sees it, so a
    // faithful mock sets .message to the detail itself, not the generic Axios
    // "Request failed with status code 409" text (which never reaches onError
    // in real usage).
    vi.mocked(experimentsApi.patchStatus).mockRejectedValueOnce(
      Object.assign(new Error(detail), {
        response: { status: 409, data: { detail } },
      })
    )

    render(<ExperimentListPage />, { wrapper })
    await waitFor(() => expect(screen.getByText('EXP_001')).toBeInTheDocument())

    const selects = screen.getAllByLabelText('Row status')
    fireEvent.change(selects[0], { target: { value: 'COMPLETED' } })

    await waitFor(() =>
      expect(
        screen.getByText(/already occupied by ONGOING experiment 'CF_018-3'/)
      ).toBeInTheDocument()
    )
  })
})

describe('ExperimentListPage — issue #101: letterless timepoint vial rows', () => {
  const base = {
    status: 'ONGOING' as const, researcher: null, date: null, sample_id: null,
    created_at: '2026-07-01T00:00:00Z', experiment_type: 'Serum', reactor_number: null,
    additives_summary: null, description: null,
    base_experiment_id: 'SERUM_pH_002' as string | null,
    parent_experiment_fk: null as number | null,
    replicate_label: null as string | null, is_outlier: false,
    id_timepoint_days: 1 as number | null,
  }

  /** What the grouped list returns for SERUM_pH_002-t1/-t3/-t7/-t20: one row
   *  standing for four vials, with NO replicate letters and so no `replicates`. */
  function letterlessRow(): ExperimentListItem {
    return {
      ...base, id: 1, experiment_id: 'SERUM_pH_002-t1', experiment_number: 100,
      group_display_id: 'SERUM_pH_002', vial_count: 4,
    }
  }

  function renderWithRoutes() {
    return render(
      <MemoryRouter initialEntries={['/experiments']}>
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <Routes>
              <Route path="/experiments" element={<ExperimentListPage />} />
              <Route path="/experiments/groups/:baseId" element={<GroupRouteProbe />} />
              <Route path="/experiments/:id" element={<DetailRouteProbe />} />
            </Routes>
          </ToastProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    )
  }

  afterEach(() => { vi.clearAllMocks() })

  it('navigates to the group page, not to the first vial', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [letterlessRow()], total: 1, skip: 0, limit: 25,
    })
    const user = userEvent.setup()
    renderWithRoutes()

    await waitFor(() => expect(screen.getByText('SERUM_pH_002')).toBeInTheDocument())
    await user.click(screen.getByText('SERUM_pH_002'))

    expect(await screen.findByTestId('group-route')).toHaveTextContent('SERUM_pH_002')
    expect(screen.queryByTestId('detail-route')).not.toBeInTheDocument()
  })

  it('says how many vials the row stands for', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [letterlessRow()], total: 1, skip: 0, limit: 25,
    })
    render(<ExperimentListPage />, { wrapper })

    await waitFor(() => expect(screen.getByText('SERUM_pH_002')).toBeInTheDocument())
    expect(screen.getByText('group · 4 vials')).toBeInTheDocument()
    // No letters exist, so it must not claim replicates.
    expect(screen.queryByText(/replicates:/)).not.toBeInTheDocument()
  })

  it('still navigates a single-vial row to its own detail page', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [{ ...base, id: 2, experiment_id: 'SERUM_pH_009', experiment_number: 109,
                base_experiment_id: null, id_timepoint_days: null,
                group_display_id: 'SERUM_pH_009', vial_count: 1 }],
      total: 1, skip: 0, limit: 25,
    })
    const user = userEvent.setup()
    renderWithRoutes()

    await waitFor(() => expect(screen.getByText('SERUM_pH_009')).toBeInTheDocument())
    await user.click(screen.getByText('SERUM_pH_009'))

    expect(await screen.findByTestId('detail-route')).toHaveTextContent('SERUM_pH_009')
  })

  it('still navigates a lettered group row to the group page', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [{ ...base, id: 3, experiment_id: 'SERUM_001a-t1', experiment_number: 120,
                base_experiment_id: 'SERUM_001', replicate_label: 'a',
                group_display_id: 'SERUM_001', vial_count: 4,
                replicate_letters: ['a', 'b'],
                replicates: [
                  { ...base, id: 4, experiment_id: 'SERUM_001a-t1', experiment_number: 120,
                    replicate_label: 'a', group_display_id: 'SERUM_001a', vial_count: 2 },
                ] }],
      total: 1, skip: 0, limit: 25,
    })
    const user = userEvent.setup()
    renderWithRoutes()

    await waitFor(() => expect(screen.getByText('SERUM_001')).toBeInTheDocument())
    await user.click(screen.getByText('SERUM_001'))

    expect(await screen.findByTestId('group-route')).toHaveTextContent('SERUM_001')
  })
})

function GroupRouteProbe() {
  const { baseId } = useParams()
  return <div data-testid="group-route">{baseId}</div>
}

function HphtRouteProbe() {
  const { search } = useLocation()
  return <p data-testid="hpht-route">{search}</p>
}

function DetailRouteProbe() {
  const { id } = useParams()
  return <div data-testid="detail-route">{id}</div>
}

describe('ExperimentListPage — issue #122 PR-C: the Description column reads `description`', () => {
  it('renders the description text, and a dash when there is none', async () => {
    const [withDesc, without] = makeItems(0, 2)
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [{ ...withDesc, description: 'Pyrite + Cu catalyst, 90 °C' }, { ...without, description: null }],
      total: 2, skip: 0, limit: 25,
    })
    render(<ExperimentListPage />, { wrapper })
    expect(await screen.findByText('Pyrite + Cu catalyst, 90 °C')).toBeInTheDocument()
    expect(screen.getAllByText('—').length).toBeGreaterThan(0)
  })
})

describe('ExperimentListPage — background filter and badge (issue #152)', () => {
  beforeEach(() => {
    vi.mocked(experimentsApi.list).mockImplementation(async () => {
      const items = makeItems(0, 2)
      items[0] = { ...items[0], experiment_id: 'SERUM_BG_001', is_background: true }
      return { items, total: 2, skip: 0, limit: LIMIT }
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('sends is_background and badges background rows', async () => {
    render(<ExperimentListPage />, { wrapper })
    await waitFor(() => expect(screen.getByText('SERUM_BG_001')).toBeInTheDocument())
    expect(screen.getAllByText('BG')).toHaveLength(1)
    expect(vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]?.is_background).toBeUndefined()

    fireEvent.change(screen.getByRole('combobox', { name: /background filter/i }), {
      target: { value: 'true' },
    })
    await waitFor(() =>
      expect(vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]?.is_background).toBe(true),
    )
    fireEvent.change(screen.getByRole('combobox', { name: /background filter/i }), {
      target: { value: 'false' },
    })
    await waitFor(() =>
      expect(vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]?.is_background).toBe(false),
    )
  })
})

describe('ExperimentListPage — run links and group cues (issue #159)', () => {
  const row = (over: Partial<ExperimentListItem>): ExperimentListItem => ({
    id: 1, experiment_id: 'HPHT_297-2', experiment_number: 297, status: 'ONGOING',
    researcher: null, date: null, sample_id: null, created_at: '2026-07-01T00:00:00Z',
    experiment_type: 'HPHT', reactor_number: 7, additives_summary: null, description: null,
    base_experiment_id: 'HPHT_297', parent_experiment_fk: null, replicate_label: null,
    is_outlier: false, id_timepoint_days: null, ...over,
  })

  function renderWithRunRoutes() {
    return render(
      <MemoryRouter initialEntries={['/experiments']}>
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <Routes>
              <Route path="/experiments" element={<ExperimentListPage />} />
              <Route path="/experiments/groups/:baseId" element={<GroupRouteProbe />} />
              <Route path="/experiments/:id" element={<DetailRouteProbe />} />
              <Route path="/hpht/:baseId" element={<HphtRouteProbe />} />
              <Route path="/core-floods/:baseId" element={<HphtRouteProbe />} />
            </Routes>
          </ToastProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    )
  }

  afterEach(() => { vi.clearAllMocks() })

  it('shows the reactor as plain text, never a second link', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [
        row({}),
        row({ id: 2, experiment_id: 'CF_018-3', experiment_type: 'Core Flood', reactor_number: 2,
              base_experiment_id: 'CF_018' }),
        row({ id: 3, experiment_id: 'SERUM_099', experiment_type: 'Serum', reactor_number: 5,
              base_experiment_id: null }),
      ],
      total: 3, skip: 0, limit: 25,
    })
    render(<ExperimentListPage />, { wrapper })
    expect(await screen.findByText('7')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '7' })).toBeNull()
    expect(screen.queryByRole('link', { name: '2' })).toBeNull()
    expect(screen.getByText('5')).toBeInTheDocument()
  })

  it('opens the run with the segment selected from a core flood row', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [row({ experiment_id: 'CF_018-3', experiment_type: 'Core Flood', reactor_number: 2,
                    base_experiment_id: 'CF_018' })],
      total: 1, skip: 0, limit: 25,
    })
    const user = userEvent.setup()
    renderWithRunRoutes()
    await user.click(await screen.findByText('CF_018-3'))
    expect(await screen.findByTestId('hpht-route')).toHaveTextContent('?segment=CF_018-3')
  })

  it('marks a group row: linked ID, "group" badge, titled expander', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [row({
        id: 3, experiment_id: 'SERUM_001a-t1', experiment_type: 'Serum', reactor_number: null,
        base_experiment_id: 'SERUM_001', replicate_label: 'a', group_display_id: 'SERUM_001',
        vial_count: 4, replicate_letters: ['a', 'b'],
        replicates: [row({ id: 4, experiment_id: 'SERUM_001a-t1', experiment_type: 'Serum',
                           replicate_label: 'a', group_display_id: 'SERUM_001a', vial_count: 2 })],
      })],
      total: 1, skip: 0, limit: 25,
    })
    render(<ExperimentListPage />, { wrapper })
    const id = await screen.findByRole('link', { name: 'SERUM_001' })
    expect(id).toHaveAttribute('href', '/experiments/groups/SERUM_001')
    expect(id).toHaveAttribute('title', 'Open group page')
    expect(id.closest('td')).toHaveTextContent('group')
    expect(screen.getByRole('button', { name: /show replicates of SERUM_001/ }))
      .toHaveAttribute('title', '2 replicates: a, b')
  })

  it('leaves a plain row ID unlinked and unbadged', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [row({ experiment_type: 'Serum', base_experiment_id: null, experiment_id: 'SERUM_098' })],
      total: 1, skip: 0, limit: 25,
    })
    render(<ExperimentListPage />, { wrapper })
    await screen.findByText('SERUM_098')
    expect(screen.queryByRole('link', { name: 'SERUM_098' })).toBeNull()
    expect(screen.queryByText('group')).toBeNull()
  })
})

describe('ExperimentListPage — issue #168: start date and last sample date', () => {
  const base = makeItems(0, 1)[0]
  const one = (over: Partial<ExperimentListItem>) => ({
    items: [{ ...base, ...over }], total: 1, skip: 0, limit: 25,
  })

  beforeEach(() => {
    vi.mocked(experimentsApi.list).mockImplementation(async (params) => {
      const skip = params?.skip ?? 0
      const limit = params?.limit ?? LIMIT
      return { items: makeItems(skip, limit), total: TOTAL, skip, limit }
    })
  })
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('shows both range cards; presets only on Last sample date', async () => {
    render(<ExperimentListPage />, { wrapper })
    await screen.findByText('Page 1 of 4')
    const start = screen.getByRole('group', { name: 'Experiment start date' })
    const last = screen.getByRole('group', { name: 'Last sample date' })
    expect(within(start).getByText('Begin')).toBeInTheDocument()
    expect(within(start).queryByRole('button', { name: 'Last month' })).toBeNull()
    expect(within(last).getByRole('button', { name: 'Last month' })).toBeInTheDocument()
  })

  it('sends the last sample bounds and resets to page 1', async () => {
    render(<ExperimentListPage />, { wrapper })
    await screen.findByText('Page 1 of 4')
    fireEvent.click(screen.getByRole('button', { name: '→' }))
    await screen.findByText('Page 2 of 4')
    fireEvent.change(screen.getByLabelText('Last sample date begin'), {
      target: { value: '2026-10-01' },
    })
    fireEvent.change(screen.getByLabelText('Experiment start date end'), {
      target: { value: '2026-09-30' },
    })
    await waitFor(() => {
      const p = vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]
      expect(p).toEqual(expect.objectContaining({
        skip: 0, last_result_from: '2026-10-01', date_to: '2026-09-30',
      }))
    })
  })

  it('the page Clear also clears both date ranges', async () => {
    render(<ExperimentListPage />, { wrapper })
    await screen.findByText('Page 1 of 4')
    fireEvent.change(screen.getByLabelText('Last sample date end'), {
      target: { value: '2026-10-31' },
    })
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(screen.getByLabelText('Last sample date end')).toHaveValue('')
    await waitFor(() => {
      const p = vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]
      expect(p?.last_result_to).toBeUndefined()
    })
  })

  it('labels Start date (lab-local) and shows the Last sample column', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue(one({
      experiment_id: 'HPHT_900',
      // 22:00 ET on 10-01 is 10-02 in UTC.
      date: '2026-10-02T02:00:00Z',
      last_result_date: '2026-11-10',
    }))
    render(<ExperimentListPage />, { wrapper })
    const id = await screen.findByText('HPHT_900')
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent)
    expect(headers).toEqual(['#', 'Experiment ID', 'Description', 'Sample', 'Reactor',
      'Status', 'Start date', 'Last sample', 'Additives'])
    const tr = id.closest('tr')!
    expect(within(tr).getByText('2026-10-01')).toBeInTheDocument()
    expect(within(tr).getByText('2026-11-10')).toBeInTheDocument()
  })

  it('spans every column on the empty row', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({ items: [], total: 0, skip: 0, limit: 25 })
    render(<ExperimentListPage />, { wrapper })
    const cell = await screen.findByText('No experiments found')
    expect(cell.closest('td')).toHaveAttribute('colspan', '9')
  })
})

describe('ExperimentListPage — reactor labels', () => {
  const row = (over: Partial<ExperimentListItem>): ExperimentListItem => ({
    id: 1, experiment_id: 'HPHT_300', experiment_number: 300, status: 'ONGOING',
    researcher: null, date: null, sample_id: null, created_at: '2026-07-01T00:00:00Z',
    experiment_type: 'HPHT', reactor_number: 3, additives_summary: null, description: null,
    base_experiment_id: 'HPHT_300', parent_experiment_fk: null, replicate_label: null,
    is_outlier: false, id_timepoint_days: null, ...over,
  })

  afterEach(() => { vi.clearAllMocks() })

  it('shows the slot label, and the bare number only when there is no slot', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({
      items: [
        row({ reactor_slot: 'P03' }),
        row({ id: 2, experiment_id: 'AUTO_001', experiment_type: 'Autoclave',
              base_experiment_id: null, reactor_number: 5, reactor_slot: null }),
      ],
      total: 2, skip: 0, limit: 25,
    })
    render(<ExperimentListPage />, { wrapper })
    expect(await screen.findByText('P03')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'P03' })).toBeNull()
    expect(screen.queryByText('3')).toBeNull()
    expect(screen.getByText('5')).toBeInTheDocument()
  })

  it('sends a complete reactor label as `reactor`, and nothing while it is partial', async () => {
    vi.mocked(experimentsApi.list).mockResolvedValue({ items: [], total: 0, skip: 0, limit: 25 })
    render(<ExperimentListPage />, { wrapper })
    const box = await screen.findByPlaceholderText('Reactor')
    const last = () => vi.mocked(experimentsApi.list).mock.calls.at(-1)![0]

    await userEvent.type(box, 'P')
    await waitFor(() => expect(box).toHaveValue('P'))
    expect(last()?.reactor).toBeUndefined()

    await userEvent.type(box, '3')
    await waitFor(() => expect(last()?.reactor).toBe('P3'))
    expect(last()).not.toHaveProperty('reactor_number')
  })
})

describe('ExperimentListPage — one page per run (Task 8)', () => {
  const LONG = 'Pyrite + Cu catalyst at 90 C in brine, second pass after the stir shaft swap and a fresh seal'
  const plain = (over: Partial<ExperimentListItem>): ExperimentListItem => ({
    id: 1, experiment_id: 'SERUM_050', experiment_number: 50, status: 'ONGOING',
    researcher: null, date: null, sample_id: null, created_at: '2026-07-01T00:00:00Z',
    experiment_type: 'Serum', reactor_number: null, additives_summary: null, description: null,
    base_experiment_id: null, parent_experiment_fk: null, replicate_label: null,
    is_outlier: false, id_timepoint_days: null, ...over,
  })
  const VIAL_SET_ROW = plain({
    id: 2, experiment_id: 'SERUM_pH_002-t1', experiment_number: 100,
    base_experiment_id: 'SERUM_pH_002', group_display_id: 'SERUM_pH_002', vial_count: 4,
    id_timepoint_days: 1,
  })

  function renderList(items: ExperimentListItem[]) {
    vi.mocked(experimentsApi.list).mockResolvedValue({ items, total: items.length, skip: 0, limit: 25 })
    return render(
      <MemoryRouter initialEntries={['/experiments']}>
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <Routes>
              <Route path="/experiments" element={<ExperimentListPage />} />
              <Route path="/experiments/groups/:baseId" element={<GroupRouteProbe />} />
              <Route path="/hpht/:baseId" element={<HphtRouteProbe />} />
            </Routes>
          </ToastProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    )
  }
  afterEach(() => { vi.clearAllMocks() })

  it('the group flag expands the replicates; no replicates button remains', async () => {
    const user = userEvent.setup()
    renderList([makeGroupedItem()])
    const flag = await screen.findByRole('button', { name: /show replicates of SERUM_001/ })
    expect(flag).toHaveTextContent(/group · 3/i)
    // The accessible name starts with the visible text (WCAG label in name); keyboard focus shows.
    expect(flag).toHaveAccessibleName('group · 3: show replicates of SERUM_001')
    expect(flag.className).toContain('focus-visible:ring-1')
    expect(flag).toHaveAttribute('title', '3 replicates: a, b, c')
    expect(flag).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText(/replicates:/)).not.toBeInTheDocument()
    await user.click(flag)
    expect(flag).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('SERUM_001a')).toBeInTheDocument()
    expect(screen.queryByTestId('group-route')).not.toBeInTheDocument()
  })

  it('a letterless vial set shows a plain flag with the vial count', async () => {
    renderList([VIAL_SET_ROW])
    expect(await screen.findByText(/group · 4 vials/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /show replicates/i })).not.toBeInTheDocument()
  })

  it('the description clamps to two lines inside the cell, which carries the full text as its title', async () => {
    renderList([plain({ description: LONG })])
    const text = await screen.findByText(LONG)
    const cell = text.closest('td')!
    expect(cell).toHaveAttribute('title', LONG)
    expect(cell.className).not.toContain('line-clamp')
    expect(cell.className).not.toContain('truncate')
    expect(cell.className).not.toContain('whitespace-normal')
    expect(text).not.toBe(cell)
    expect(text.className).toContain('line-clamp-2')
    expect(text.className).toContain('whitespace-normal')
  })

  it('an HPHT row opens its run with the segment selected, and the reactor is not a second link', async () => {
    const user = userEvent.setup()
    renderList([plain({ experiment_id: 'HPHT_297-2', base_experiment_id: 'HPHT_297',
                        experiment_type: 'HPHT', reactor_number: 9, reactor_slot: 'R09' })])
    expect(screen.queryByRole('link', { name: 'R09' })).not.toBeInTheDocument()
    await user.click(await screen.findByText('HPHT_297-2'))
    expect(await screen.findByTestId('hpht-route')).toHaveTextContent('?segment=HPHT_297-2')
  })
})
