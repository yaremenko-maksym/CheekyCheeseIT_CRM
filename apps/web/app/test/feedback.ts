import { act, renderHook } from '@testing-library/react'
import { afterEach } from 'vitest'
import { i18n } from '@/lib/i18n'
import { clearSnackbars, useVisibleFeedback } from '@/lib/undo-toast'

const mount = () => renderHook(() => useVisibleFeedback())
let reader: ReturnType<typeof mount> | undefined
afterEach(() => {
  reader = undefined
  // What one test said is not there for the next one.
  act(clearSnackbars)
})

/**
 * What the snackbars say now. One reader per test: a mount changes the page, and inside `waitFor`
 * that wakes it again without end, so a failing test ate the memory instead of failing.
 */
export const feedback = () => (reader ??= mount()).result.current
/** The same as a person reads it. */
export const said = () => feedback().map((entry) => i18n._(entry.message))
