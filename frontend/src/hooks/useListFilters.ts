import { useCallback, useEffect, useRef } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'

/** Filter values as URL query-string fields; '' means "not set". */
export type FilterUpdates = Record<string, string>

export interface ListFilters {
  /** The current value of a query-string field, or '' when absent. */
  get: (key: string) => string
  /** Apply several field changes in ONE URL write ('' removes a field). */
  set: (updates: FilterUpdates) => void
  /**
   * True on the first render of a bare-URL visit with saved filters, before the
   * saved query string is put back. Hold off fetching while it is true, or the
   * unfiltered list loads (and flashes) first.
   */
  restoring: boolean
}

function readSaved(storageKey: string): string | null {
  try {
    return window.sessionStorage.getItem(storageKey)
  } catch {
    return null
  }
}

function writeSaved(storageKey: string, search: string): void {
  try {
    if (search) window.sessionStorage.setItem(storageKey, search)
    else window.sessionStorage.removeItem(storageKey)
  } catch {
    // Storage blocked (private window, policy): the URL still carries the filters.
  }
}

/**
 * List-page filters held in the URL query string, so the browser Back button
 * returns to the same filtered view and a filtered list can be shared as a link.
 *
 * The last query string is also kept in sessionStorage under `storageKey`. When
 * the page is opened with no query string (breadcrumb, sidebar), the saved one
 * is put back, so leaving the list by any route and returning keeps the filters
 * for the rest of the browser tab's session.
 *
 * Every write uses `replace`, so typing into a text filter does not add one
 * history entry per keystroke.
 */
export function useListFilters(storageKey: string): ListFilters {
  const [searchParams, setSearchParams] = useSearchParams()
  const { search } = useLocation()
  // Decided once, on the first render: a bare-URL visit with saved filters.
  // It stays set until the restored query string actually reaches the URL. The
  // app's router uses `v7_startTransition`, so that update lands a render or more
  // after it is requested; clearing the flag any earlier lets an unfiltered
  // fetch through, and persisting the still-empty URL would erase the saved one.
  const pendingRestore = useRef<boolean | null>(null)
  if (pendingRestore.current === null) {
    pendingRestore.current = !search && !!readSaved(storageKey)
  }

  useEffect(() => {
    if (pendingRestore.current) {
      const saved = readSaved(storageKey)
      if (!search && saved) {
        setSearchParams(new URLSearchParams(saved), { replace: true })
        return
      }
      pendingRestore.current = false
    }
    writeSaved(storageKey, search.replace(/^\?/, ''))
  }, [search, storageKey, setSearchParams])

  const get = useCallback((key: string) => searchParams.get(key) ?? '', [searchParams])

  const set = useCallback(
    (updates: FilterUpdates) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          for (const [key, value] of Object.entries(updates)) {
            if (value) next.set(key, value)
            else next.delete(key)
          }
          return next
        },
        { replace: true },
      )
    },
    [setSearchParams],
  )

  const restoring = pendingRestore.current && !search

  return { get, set, restoring }
}
