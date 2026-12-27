import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DOUBLE_PRESS_MS } from '@/lib/double-press'

interface Row {
  id: string
  archivedAt?: Date | string | null | undefined
}

interface Kept<T> {
  view: string
  /** `quiet`: brought back longer ago than a double press takes. */
  rows: ReadonlyMap<string, { row: T; quiet: boolean }>
}

const nobody = <T>(view: string): Kept<T> => ({ view, rows: new Map() })

/**
 * The rows of an archive after a restore. Who was brought back stays in the list, so that nobody else
 * comes under the finger that pressed, until the list is asked for anew: `view` is what it is asked
 * with (filter, search, sort). A read in the background neither takes such a row away nor moves it: the
 * page sorts these rows as it sorts all of them. A read that shows a later archive wins. In a list
 * that has the active rows too, the active one takes the place once the double press is over.
 */
export function useRestoredRows<T extends Row>(
  rows: readonly T[] | undefined,
  view: string,
): { rows: readonly T[] | undefined; restored: ReadonlySet<string>; onRestored: (row: T) => void } {
  const [kept, setKept] = useState<Kept<T>>(() => nobody(view))
  const staying = [...kept.rows].filter(([id, { row, quiet }]) => {
    const now = rows?.find((one) => one.id === id)
    if (!now) return true
    return now.archivedAt ? String(now.archivedAt) === String(row.archivedAt) : !quiet
  })
  if (kept.view !== view) setKept(nobody(view))
  // For good: a later read without the person must not bring the old row back.
  else if (staying.length < kept.rows.size) setKept({ view, rows: new Map(staying) })
  const onRestored = useCallback(
    (row: T) => {
      const keep = (quiet: boolean) =>
        setKept((now) => {
          // Neither an answer for an earlier view nor the end of a wait for a row that has left.
          if (now.view !== view || (quiet && now.rows.get(row.id)?.row !== row)) return now
          return { view, rows: new Map([...now.rows, [row.id, { row, quiet }]]) }
        })
      keep(false)
      setTimeout(() => keep(true), DOUBLE_PRESS_MS)
    },
    [view],
  )
  const restored = useMemo(() => new Set(kept.rows.keys()), [kept])
  const all = useMemo(
    () =>
      rows && [
        ...[...kept.rows.values()].map(({ row }) => row),
        ...rows.filter(({ id }) => !kept.rows.has(id)),
      ],
    [rows, kept],
  )
  return { rows: all, restored, onRestored }
}

/** The pressed button of a restored row is gone: its focus goes to the link of the same row. */
export function useRowFocus<T extends HTMLElement>(restored: boolean) {
  const row = useRef<T>(null)
  const before = useRef(restored)
  useLayoutEffect(() => {
    const lost = !document.activeElement || document.activeElement === document.body
    if (restored && !before.current && lost)
      row.current?.querySelector<HTMLElement>('a, button')?.focus({ preventScroll: true })
    before.current = restored
  }, [restored])
  return row
}
