import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DOUBLE_PRESS_MS } from '@/lib/double-press'

interface Row {
  id: string
  archivedAt?: Date | string | null | undefined
}

interface Kept<T> {
  view: string
  rows: ReadonlyMap<string, T>
  /** Brought back longer ago than a double press takes. */
  quiet: ReadonlySet<string>
}

const nobody = <T>(view: string): Kept<T> => ({ view, rows: new Map(), quiet: new Set() })

/**
 * The rows of an archive after a restore. Who was brought back stays in the list, so that nobody else
 * comes under the finger that pressed, until the list is asked for anew: `view` is what it is asked
 * with (filter, search, sort). A read in the background neither takes such a row away nor moves it: the
 * page sorts these rows as it sorts all of them. A read that shows a later archive wins.
 *
 * `holdsActive`: the list has active rows too, so nobody leaves it by a restore. There the row says
 * so only until the double press is over and the list has the active row.
 */
export function useRestoredRows<T extends Row>(
  rows: readonly T[] | undefined,
  view: string,
  holdsActive = false,
): { rows: readonly T[] | undefined; restored: ReadonlySet<string>; onRestored: (row: T) => void } {
  const [kept, setKept] = useState<Kept<T>>(() => nobody(view))
  const isOver = ({ id, archivedAt }: T) => {
    const now = rows?.find((row) => row.id === id)
    if (!now) return false
    return now.archivedAt
      ? String(now.archivedAt) !== String(archivedAt)
      : holdsActive && kept.quiet.has(id)
  }
  const over = [...kept.rows.values()].filter(isOver)
  if (kept.view !== view) setKept(nobody(view))
  else if (over.length > 0) {
    // For good: a later read without the person must not bring the old row back.
    setKept({ ...kept, rows: new Map([...kept.rows].filter(([, row]) => !over.includes(row))) })
  }
  // An answer that comes after the view has changed is not for the new one.
  const onRestored = useCallback(
    (row: T) => {
      const change = (next: (now: Kept<T>) => Partial<Kept<T>>) =>
        setKept((now) => (now.view === view ? { ...now, ...next(now) } : now))
      change(({ rows, quiet }) => ({
        rows: new Map([...rows, [row.id, row]]),
        quiet: new Set([...quiet].filter((id) => id !== row.id)),
      }))
      setTimeout(
        () => change(({ quiet }) => ({ quiet: new Set([...quiet, row.id]) })),
        DOUBLE_PRESS_MS,
      )
    },
    [view],
  )
  const restored = useMemo(() => new Set(kept.rows.keys()), [kept])
  const all = useMemo(
    () => rows && [...kept.rows.values(), ...rows.filter(({ id }) => !kept.rows.has(id))],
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
