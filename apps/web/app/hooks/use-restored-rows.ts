import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'

interface Kept<T> {
  view: string
  rows: ReadonlyMap<string, T>
}

/**
 * The rows of an archive after a restore. Who was brought back stays in the list, so that nobody else
 * comes under the finger that pressed, until the list is asked for anew: `view` is what it is asked
 * with (filter, search, sort). A read in the background neither takes such a row away nor moves it: the
 * page sorts these rows as it sorts all of them.
 */
export function useRestoredRows<T extends { id: string }>(
  rows: readonly T[] | undefined,
  view: string,
): { rows: readonly T[] | undefined; restored: ReadonlySet<string>; onRestored: (row: T) => void } {
  const [kept, setKept] = useState<Kept<T>>({ view, rows: new Map() })
  if (kept.view !== view) setKept({ view, rows: new Map() })
  // An answer that comes after the view has changed is not for the new one.
  const onRestored = useCallback(
    (row: T) =>
      setKept((now) =>
        now.view === view ? { view, rows: new Map([...now.rows, [row.id, row]]) } : now,
      ),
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
