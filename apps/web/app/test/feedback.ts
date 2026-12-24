import { renderHook } from '@testing-library/react'
import { afterEach } from 'vitest'
import { useVisibleFeedback } from '@/lib/undo-toast'

const mount = () => renderHook(() => useVisibleFeedback())
let reader: ReturnType<typeof mount> | undefined
afterEach(() => void (reader = undefined))

/**
 * What the snackbars say now. One reader per test: a mount changes the page, and inside `waitFor`
 * that wakes it again without end, so a failing test ate the memory instead of failing.
 */
export const feedback = () => (reader ??= mount()).result.current
