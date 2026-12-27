import { useEffect, useEffectEvent, useRef } from 'react'
import { useNavigate } from '@tanstack/react-router'
import type { FinanceSearch } from './finance-search'

/**
 * The open detail and `?tx=` of the address. Where the detail is a screen of its own (phone, narrow
 * tablet) opening it adds a step to the history, so Back leaves the detail and not the list. Beside or
 * over the list it adds none. An address with a transaction opens it at every width.
 */
export function useDetailAddress({
  id,
  open,
  search,
  isPage,
}: {
  id: string | null
  open: (id: string | null) => void
  search: FinanceSearch
  isPage: boolean
}) {
  const navigate = useNavigate()
  /** The step this page added: closing takes it back instead of adding another. */
  const added = useRef(false)
  const shown = search.tx ?? null

  const follow = useEffectEvent((next: string | null) => {
    // An address this page did not write: the step before it may be another page.
    added.current = false
    open(next)
  })
  // The first address is the state the detail starts with.
  const last = useRef(shown)
  useEffect(() => {
    if (last.current === shown) return
    last.current = shown
    follow(shown)
  }, [shown])

  const record = useEffectEvent(() => {
    if (id === shown) return
    const { tx: _tx, ...list } = search
    // This page writes the address itself: the change is not one to follow.
    if (id && isPage) {
      last.current = id
      added.current = added.current || !shown
      void navigate({
        to: '/finance',
        search: { ...list, tx: id },
        replace: !!shown,
        resetScroll: false,
      })
    } else if (shown && added.current) {
      added.current = false
      // The step comes back later; by then another row may be open, and the address is not to follow.
      last.current = null
      window.history.back()
    } else if (shown) {
      last.current = null
      void navigate({ to: '/finance', search: list, replace: true, resetScroll: false })
    }
  })
  useEffect(() => record(), [id])
}
