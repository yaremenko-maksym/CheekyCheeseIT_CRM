import { useBlocker, type ShouldBlockFn } from '@tanstack/react-router'
import { useEffect } from 'react'
import { useReloadGuard } from './use-reload-guard'

// Search params keep the page, and its form, mounted.
const leavesPage: ShouldBlockFn = ({ current, next }) => current.pathname !== next.pathname

const tabOf = (search: object) => (search as { tab?: unknown }).tab
const leavesSection: ShouldBlockFn = (move) =>
  leavesPage(move) || tabOf(move.current.search) !== tabOf(move.next.search)

/**
 * While `active` nothing leaves the page in one step: an in-app link and the browser's Back wait for
 * the caller's question (`status === 'blocked'`, then `proceed` or `reset`), closing or reloading
 * the tab gets the browser's own, and the service-worker reload is held.
 * `ofSection`: the form stands in one section of the page, so another `?tab=` takes it away too.
 * `isActiveNow`: `active` before the render that brings it, for an edit and a press in one task.
 */
export function useLeaveGuard(active: boolean, ofSection = false, isActiveNow?: () => boolean) {
  const leaves = ofSection ? leavesSection : leavesPage
  const blocker = useBlocker({
    shouldBlockFn: isActiveNow ? (move) => isActiveNow() && leaves(move) : leaves,
    disabled: !active && !isActiveNow,
    withResolver: true,
    // Closing the tab has its own handler below.
    // Stryker disable next-line BooleanLiteral: that handler already asks, so a second identical prompt is not observable.
    enableBeforeUnload: false,
  })
  // A save that finishes under the open question leaves nothing to lose.
  useEffect(() => {
    if (!active) blocker.proceed?.()
  }, [active, blocker])

  // Stryker disable next-line StringLiteral: the reason only names the hold in a debugger.
  useReloadGuard(active, 'dirty-form')
  useEffect(() => {
    if (!active) return undefined
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      // Chrome requires returnValue to be set for the native prompt to show.
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [active])

  return blocker
}
