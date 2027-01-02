import { createElement, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

const { get } = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api: { get } }))
import { useArchivedHolder } from '../useArchivedHolder'

const HOLDER = { id: 'u-1', email: 'Iryna@example.com', archivedAt: '2026-01-01' }
const show = (email: string, enabled: boolean, cached?: object[]) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  // The list of the «Усі» view.
  if (cached) client.setQueryData(['users-admin', { archived: 'all' }], cached)
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children)
  return renderHook(() => useArchivedHolder(email, enabled), { wrapper }).result
}

beforeEach(() => get.mockReset())

it('finds the archived person by the email, blanks and case aside, in the list of the page', () => {
  expect(show(' iryna@EXAMPLE.com ', true, [HOLDER]).current).toBe(HOLDER)
  expect(get).not.toHaveBeenCalled()
})

it('nobody before a request was refused, nor for an active person', () => {
  expect(show(HOLDER.email, false, [HOLDER]).current).toBeNull()
  expect(show(HOLDER.email, true, [{ ...HOLDER, archivedAt: null }]).current).toBeNull()
})

it('loads the list when no view has it yet', async () => {
  get.mockResolvedValue({ data: [HOLDER] })
  const result = show(HOLDER.email, true)
  await waitFor(() => expect(result.current).toEqual(HOLDER))
  expect(get).toHaveBeenCalledExactlyOnceWith('/users?archived=all')
})
