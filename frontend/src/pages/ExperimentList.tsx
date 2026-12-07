import { Fragment, useEffect, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router-dom'
import { experimentsApi, type ExperimentListItem, type ExperimentStatus } from '@/api/experiments'
import { experimentHomePath } from '@/utils/experimentId'
import { reactorFilterParam } from '@/utils/reactorSlots'
import {
  Table, TableHead, TableBody, TableRow, Th, Td,
  Badge, Button, Input, Select, PageSpinner, StatusBadge, useToast,
} from '@/components/ui'
import { DateRangeFilter } from '@/components/filters/DateRangeFilter'
import { SAMPLE_DATE_PRESETS } from '@/components/filters/dateRanges'
import { labDateOf } from '@/utils/labDate'
import { useListFilters, type FilterUpdates } from '@/hooks/useListFilters'

/** sessionStorage key holding the list's last query string. */
const FILTERS_STORAGE_KEY = 'experimentList.filters'

const STATUS_OPTIONS = [
  { value: 'QUEUED', label: 'Queued' },
  { value: 'ONGOING', label: 'Ongoing' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'CANCELLED', label: 'Cancelled' },
]

const STATUS_TEXT_CLASS: Record<string, string> = {
  ONGOING:   'text-status-ongoing',
  COMPLETED: 'text-status-completed',
  CANCELLED: 'text-status-cancelled',
  QUEUED:    'text-status-queued',
}
// Issue #152: background / blank experiments.
const BACKGROUND_OPTIONS = [
  { value: 'true', label: 'Backgrounds only' },
  { value: 'false', label: 'Samples only' },
]

const TYPE_OPTIONS = [
  { value: 'Serum', label: 'Serum' },
  { value: 'HPHT', label: 'HPHT' },
  { value: 'Autoclave', label: 'Autoclave' },
  { value: 'Core Flood', label: 'Core Flood' },
]
const PAGE_SIZES = [25, 50, 100]

/** Paginated, filterable experiment list with status badges and quick-nav links. */
export function ExperimentListPage() {
  const navigate = useNavigate()

  // Filters live in the URL (Back returns to the same view) and are remembered
  // for the tab's session, so leaving via the breadcrumb or sidebar keeps them.
  const filters = useListFilters(FILTERS_STORAGE_KEY)
  const statusFilter = filters.get('status')
  const typeFilter = filters.get('type')
  const experimentIdFilter = filters.get('id')
  const sampleFilter = filters.get('sample')
  const reactorFilter = filters.get('reactor')
  const descriptionFilter = filters.get('description')
  const dateFrom = filters.get('from')
  const dateTo = filters.get('to')
  // Issue #168: latest sample (last result) date bounds.
  const lastFrom = filters.get('last_from')
  const lastTo = filters.get('last_to')
  const backgroundFilter = filters.get('background')
  const limitParam = Number(filters.get('limit'))
  const limit = PAGE_SIZES.includes(limitParam) ? limitParam : PAGE_SIZES[0]
  const pageParam = Math.floor(Number(filters.get('page')))
  const skip = (pageParam > 1 ? pageParam - 1 : 0) * limit
  const groupReplicates = filters.get('group') !== '0'
  const [expandedGroups, setExpandedGroups] = useState<Set<number>>(new Set())

  /** Change filter fields and go back to page 1. */
  const setFilters = (updates: FilterUpdates) => filters.set({ ...updates, page: '' })
  const goToSkip = (nextSkip: number) => {
    const page = Math.floor(nextSkip / limit) + 1
    filters.set({ page: page > 1 ? String(page) : '' })
  }

  const queryKey = ['experiments', statusFilter, typeFilter, experimentIdFilter, sampleFilter, reactorFilter, descriptionFilter, dateFrom, dateTo, lastFrom, lastTo, backgroundFilter, skip, limit, groupReplicates]
  const { data, isLoading, error } = useQuery({
    queryKey,
    enabled: !filters.restoring,
    queryFn: () => experimentsApi.list({
      status: statusFilter || undefined,
      experiment_type: typeFilter || undefined,
      search: experimentIdFilter || undefined,
      sample_id: sampleFilter || undefined,
      reactor: reactorFilterParam(reactorFilter),
      description: descriptionFilter || undefined,
      date_from: dateFrom || undefined,
      date_to: dateTo || undefined,
      last_result_from: lastFrom || undefined,
      last_result_to: lastTo || undefined,
      is_background: backgroundFilter ? backgroundFilter === 'true' : undefined,
      skip,
      limit,
      group_replicates: groupReplicates || undefined,
    }),
  })

  const totalPages = data ? Math.ceil(data.total / limit) : 0
  const currentPage = Math.floor(skip / limit) + 1
  const hasActiveFilters = !!(statusFilter || typeFilter || experimentIdFilter || sampleFilter || reactorFilter || descriptionFilter || dateFrom || dateTo || lastFrom || lastTo || backgroundFilter)

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-ink-primary">Experiments</h1>
          <p className="text-xs text-ink-muted mt-0.5">
            {data ? `${data.total} total` : '…'}
          </p>
        </div>
        <Button
          variant="primary"
          size="sm"
          onClick={() => navigate('/experiments/new')}
          leftIcon={
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path d="M6 1v10M1 6h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
            </svg>
          }
        >
          New Experiment
        </Button>
      </div>

      {/* Filters */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-40">
            <Select
              label=""
              aria-label="Status filter"
              options={STATUS_OPTIONS}
              placeholder="All statuses"
              value={statusFilter}
              onChange={(e) => setFilters({ status: e.target.value })}
            />
          </div>
          <div className="w-44">
            <Select
              label=""
              aria-label="Background filter"
              options={BACKGROUND_OPTIONS}
              placeholder="Samples and backgrounds"
              value={backgroundFilter}
              onChange={(e) => setFilters({ background: e.target.value })}
            />
          </div>
          <div className="w-40">
            <Select
              label=""
              options={TYPE_OPTIONS}
              placeholder="All types"
              value={typeFilter}
              onChange={(e) => setFilters({ type: e.target.value })}
            />
          </div>
          <div className="w-44">
            <TextFilterInput
              placeholder="Experiment ID…"
              value={experimentIdFilter}
              onCommit={(v) => setFilters({ id: v })}
            />
          </div>
          <div className="w-36">
            <TextFilterInput
              placeholder="Sample ID…"
              value={sampleFilter}
              onCommit={(v) => setFilters({ sample: v })}
            />
          </div>
          <div className="w-24">
            <TextFilterInput
              placeholder="Reactor"
              value={reactorFilter}
              onCommit={(v) => setFilters({ reactor: v })}
            />
          </div>
          <div className="w-44">
            <TextFilterInput
              placeholder="Description…"
              value={descriptionFilter}
              onCommit={(v) => setFilters({ description: v })}
            />
          </div>
          <label className="flex items-center gap-1.5 text-xs text-ink-secondary pb-2 cursor-pointer select-none">
            <input
              type="checkbox"
              aria-label="Group replicates"
              checked={groupReplicates}
              onChange={(e) => setFilters({ group: e.target.checked ? '' : '0' })}
              className="accent-brand-red"
            />
            Group replicates
          </label>
          {hasActiveFilters && (
            <Button
              variant="ghost"
              size="sm"
              aria-label="Clear filters"
              // Page size and "Group replicates" are view settings, not filters: kept.
              onClick={() => setFilters({
                status: '', type: '', id: '', sample: '', reactor: '', description: '',
                background: '', from: '', to: '', last_from: '', last_to: '',
              })}
            >
              Clear
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-stretch gap-3">
          <DateRangeFilter
            title="Experiment start date"
            hint="When the run began"
            value={{ begin: dateFrom, end: dateTo }}
            onChange={(r) => setFilters({ from: r.begin, to: r.end })}
          />
          <DateRangeFilter
            title="Last sample date"
            hint="Its most recent dated result"
            value={{ begin: lastFrom, end: lastTo }}
            onChange={(r) => setFilters({ last_from: r.begin, last_to: r.end })}
            presets={SAMPLE_DATE_PRESETS}
          />
        </div>
      </div>

      {isLoading && <PageSpinner />}
      {error && <p className="text-sm text-red-400 py-4">Failed to load experiments</p>}

      {data && (
        <>
          <Table>
            <TableHead>
              <tr>
                <Th>#</Th>
                <Th>Experiment ID</Th>
                <Th>Description</Th>
                <Th>Sample</Th>
                <Th>Reactor</Th>
                <Th>Status</Th>
                <Th>Start date</Th>
                <Th>Last sample</Th>
                <Th>Additives</Th>
              </tr>
            </TableHead>
            <TableBody>
              {data.items.length === 0 ? (
                <TableRow>
                  <Td colSpan={9} className="text-center py-8 text-ink-muted">No experiments found</Td>
                </TableRow>
              ) : (
                data.items.map((exp) => {
                  const hasReplicates = !!exp.replicates?.length
                  const expanded = expandedGroups.has(exp.id)
                  return (
                    <Fragment key={exp.id}>
                      <ExperimentRow
                        exp={exp}
                        expanded={expanded}
                        onToggle={() =>
                          setExpandedGroups((prev) => {
                            const next = new Set(prev)
                            if (next.has(exp.id)) next.delete(exp.id)
                            else next.add(exp.id)
                            return next
                          })
                        }
                      />
                      {hasReplicates && expanded &&
                        exp.replicates!.map((rep) => <ExperimentRow key={rep.id} exp={rep} child />)}
                    </Fragment>
                  )
                })
              )}
            </TableBody>
          </Table>

          {/* Pagination */}
          <div className="flex items-center justify-between text-xs text-ink-muted pt-1">
            <div className="flex items-center gap-2">
              <span>Rows per page:</span>
              {PAGE_SIZES.map((size) => (
                <button
                  key={size}
                  onClick={() => setFilters({ limit: size === PAGE_SIZES[0] ? '' : String(size) })}
                  className={`px-2 py-0.5 rounded ${limit === size ? 'bg-surface-raised text-ink-primary' : 'hover:text-ink-secondary'}`}
                >
                  {size}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-3">
              <span>Page {currentPage} of {totalPages || 1}</span>
              <Button
                variant="ghost"
                size="xs"
                disabled={skip === 0}
                onClick={() => goToSkip(Math.max(0, skip - limit))}
              >
                ←
              </Button>
              <Button
                variant="ghost"
                size="xs"
                disabled={skip + limit >= data.total}
                onClick={() => goToSkip(skip + limit)}
              >
                →
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

/** Delay before a typed text filter is written to the URL (and fetched). */
const TEXT_FILTER_DEBOUNCE_MS = 300

interface TextFilterInputProps {
  placeholder: string
  /** The value in the URL. */
  value: string
  /** Called with the typed value once typing pauses. */
  onCommit: (value: string) => void
}

/**
 * A text filter that keeps what is typed in local state and writes it to the URL
 * after a pause. Binding the input straight to the URL loses keystrokes: the app
 * runs react-router with `v7_startTransition`, so each URL update renders late and
 * the input briefly shows the previous value, overwriting fast typing.
 */
function TextFilterInput({ placeholder, value, onCommit }: TextFilterInputProps) {
  const [draft, setDraft] = useState(value)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Take a value from the URL (Back, Clear, restore) only when no write of ours
  // is pending; otherwise a late URL update would overwrite the typing.
  useEffect(() => {
    if (timer.current === null) setDraft(value)
  }, [value])

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current)
  }, [])

  return (
    <Input
      placeholder={placeholder}
      value={draft}
      onChange={(e) => {
        const next = e.target.value
        setDraft(next)
        if (timer.current !== null) clearTimeout(timer.current)
        timer.current = setTimeout(() => {
          timer.current = null
          onCommit(next)
        }, TEXT_FILTER_DEBOUNCE_MS)
      }}
    />
  )
}

/** A single experiment row; shared by group-parent and expanded-child rendering. */
function ExperimentRow({ exp, child, expanded, onToggle }: {
  exp: ExperimentListItem
  child?: boolean
  expanded?: boolean
  onToggle?: () => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { error: toastError } = useToast()

  // Issue #98: a row that stands for more than one experiment must not offer an
  // inline status edit -- the PATCH would silently hit only the representative
  // vial (D3). Grouped rows carry `replicates`.
  const isLetterGroupRow = !!exp.replicates?.length
  // AC1: the '-t<days>' token is an internal encoding and never reaches this page.
  const displayId = exp.group_display_id ?? exp.experiment_id
  // Issue #98: the inline PATCH targets `exp.experiment_id`. Offer it only when
  // the label the user sees IS that row -- otherwise the edit would silently
  // write somewhere other than what the row appears to name. A parent-led group
  // (label SERUM_001 == the parent's own id) therefore keeps the dropdown it had
  // before this issue; a stem-labeled orphan set (label SERUM_001, representative
  // SERUM_001a) and a flat collapsed row (label SERUM_001a, representative
  // SERUM_001a-t1) do not.
  const statusReadOnly = displayId !== exp.experiment_id
  // Issue #101: a row standing for several letterless '-t<days>' vials IS a group
  // even though it has no replicate letters, and its label is the stem -- which is
  // exactly what /experiments/groups/{base_id} is addressed by. Without this the
  // row navigated to its representative vial, so the other vials and the
  // cross-timepoint rollup were unreachable from the list.
  //
  // The `replicate_label === null` and `statusReadOnly` guards keep a LETTERED
  // collapsed row out: in flat mode SERUM_001a-t1/-t3 collapse to the label
  // "SERUM_001a", which names a vial, not a base ID -- routing that to the group
  // page would ask for a group that does not exist.
  const isVialSetRow =
    !isLetterGroupRow &&
    (exp.vial_count ?? 1) > 1 &&
    statusReadOnly &&
    exp.replicate_label === null
  const isGroupRow = isLetterGroupRow || isVialSetRow
  const target = isGroupRow
    ? `/experiments/groups/${encodeURIComponent(displayId)}`
    : experimentHomePath(exp.experiment_type, exp.experiment_id, exp.base_experiment_id)
  // Issue #98: letters when the group has them, else the replicate rows' own labels.
  const replicateLetters = exp.replicate_letters ?? exp.replicates?.map((r) => r.replicate_label) ?? []

  const statusMutation = useMutation({
    mutationFn: ({ experimentId, status }: { experimentId: string; status: ExperimentStatus }) =>
      experimentsApi.patchStatus(experimentId, status),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['experiments'] }),
    // Without this a 409 from the occupancy check (issue #97) is swallowed: the
    // select snaps back and the user is told nothing. The server's detail
    // names the occupying experiment and its start date, so show it verbatim
    // in the body — matching the title/body convention used elsewhere in this
    // codebase (e.g. ReactorGrid.tsx's dateMutation/crMutation handlers).
    onError: (err: Error) => {
      toastError('Update failed', err.message || 'Could not update status')
    },
  })

  return (
    <TableRow className="cursor-pointer" onClick={() => navigate(target)}>
      <Td className={`font-mono-data text-ink-muted ${child ? 'pl-6' : ''}`}>{exp.experiment_number}</Td>
      <Td>
        <span className={`font-mono-data text-red-400 hover:text-red-300 ${child ? 'pl-6 inline-flex items-center gap-1' : ''}`}>
          {child && <span className="text-ink-muted">↳ {exp.replicate_label}</span>}
          {isGroupRow ? (
            // Issue #159: say what a click on a group row does. The row click
            // still goes to the same place; this is the cue.
            <Link to={target} title="Open group page" onClick={(e) => e.stopPropagation()}>
              {displayId}
            </Link>
          ) : (
            displayId
          )}
        </span>
        {isLetterGroupRow ? (
          <button
            aria-label={`group · ${replicateLetters.length}: show replicates of ${displayId}`}
            aria-expanded={expanded ?? false}
            title={`${replicateLetters.length} replicates: ${replicateLetters.join(', ')}`}
            onClick={(e) => {
              e.stopPropagation()
              onToggle?.()
            }}
            className="ml-2 inline-flex items-center gap-1.5 px-2 py-0.5 text-2xs font-medium rounded border uppercase tracking-wider bg-surface-overlay text-ink-secondary border-surface-border cursor-pointer hover:text-ink-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-red-500"
          >
            group · {replicateLetters.length}
            <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
          </button>
        ) : (
          // Issue #101: a letterless vial set has nothing to expand (every vial
          // carries the same label once the '-t<days>' token is stripped); the
          // per-vial breakdown is the group page this row links to.
          isVialSetRow && <Badge className="ml-2">group · {exp.vial_count} vials</Badge>
        )}
        {exp.is_background && <Badge variant="info" className="ml-2">BG</Badge>}
      </Td>
      <Td
        className="text-xs text-ink-secondary"
        title={exp.description ?? undefined}
      >
        <div className="min-w-[16rem] max-w-[36rem] whitespace-normal line-clamp-2">
          {exp.description ?? <span className="text-ink-muted">—</span>}
        </div>
      </Td>
      <Td className="font-mono-data text-xs">
        {exp.sample_id ?? <span className="text-ink-muted">—</span>}
      </Td>
      <Td className="font-mono-data text-xs">
        {exp.reactor_number == null ? (
          <span className="text-ink-muted">—</span>
        ) : (
          exp.reactor_slot ?? exp.reactor_number
        )}
      </Td>
      <Td onClick={(e) => e.stopPropagation()}>
        {statusReadOnly ? (
          // Read-only: the displayed label doesn't name the row a PATCH would hit (issue #98 D3).
          exp.status ? <StatusBadge status={exp.status} /> : <span className="text-ink-muted">—</span>
        ) : (
          <div className="relative inline-block">
            <select
              aria-label="Row status"
              className={[
                'appearance-none bg-surface-overlay border border-surface-border rounded',
                'pl-2 pr-6 py-0.5 text-xs font-medium focus:outline-none focus:ring-1 focus:ring-brand-red/50',
                STATUS_TEXT_CLASS[exp.status ?? ''] ?? 'text-ink-secondary',
              ].join(' ')}
              value={exp.status ?? ''}
              onMouseDown={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onChange={(e) =>
                statusMutation.mutate({ experimentId: exp.experiment_id, status: e.target.value as ExperimentStatus })
              }
            >
              {STATUS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
            <span className="pointer-events-none absolute inset-y-0 right-1.5 flex items-center text-ink-muted text-2xs">▾</span>
          </div>
        )}
      </Td>
      {/* Lab-local, matching the server's start date filter. */}
      <Td className="font-mono-data text-xs text-ink-muted">{exp.date ? labDateOf(exp.date) : '—'}</Td>
      {/* Issue #168: a lab-local date from the server; a group or vial row carries its latest. */}
      <Td className="font-mono-data text-xs text-ink-muted">{exp.last_result_date ?? '—'}</Td>
      <Td className="text-xs text-ink-secondary max-w-48 truncate" title={exp.additives_summary ?? undefined}>
        {exp.additives_summary ?? <span className="text-ink-muted">—</span>}
      </Td>
    </TableRow>
  )
}
