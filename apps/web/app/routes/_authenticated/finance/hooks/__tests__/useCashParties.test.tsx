/**
 * Manager finance parity (D-WEB): `useManagerPartyOptions` is the MANAGER's party picker —
 * himself first, then the active ADMINs from `/finance/cash-parties` minus himself — and empty
 * for every other role. The dialog specs mock `useQuery` wholesale, so only this file runs the
 * hook's own role gate and its loading fallback.
 */
import type { ReactNode } from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

type TestUser = { id: string; displayName: string; role: string }
let currentUser: TestUser | undefined
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: currentUser }) }))

const getCashPartiesMock = vi.fn()
vi.mock('../../api', () => ({
  financeApi: { getCashParties: () => getCashPartiesMock() },
}))

import { useManagerPartyOptions } from '../useCashParties'

const MANAGER = { id: 'mgr-1', displayName: 'Kostya', role: 'MANAGER' }
const ADMIN = { id: 'adm-1', displayName: 'Максим', role: 'ADMIN' }

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={qc}>
      <I18nTestProvider>{children}</I18nTestProvider>
    </QueryClientProvider>
  )
}

beforeEach(async () => {
  await loadCatalog('uk')
  getCashPartiesMock.mockReset()
  currentUser = undefined
})

describe('useManagerPartyOptions', () => {
  it('is empty for an ADMIN and never asks for the cash parties', async () => {
    currentUser = ADMIN
    getCashPartiesMock.mockResolvedValue([{ id: 'adm-2', displayName: 'Other' }])
    const { result } = renderHook(() => useManagerPartyOptions(true), { wrapper })
    expect(result.current).toEqual([])
    await new Promise((r) => setTimeout(r, 0))
    expect(getCashPartiesMock).not.toHaveBeenCalled()
    expect(result.current).toEqual([])
  })

  it('is empty without a signed-in user', () => {
    const { result } = renderHook(() => useManagerPartyOptions(true), { wrapper })
    expect(result.current).toEqual([])
  })

  it('a MANAGER gets exactly the self entry while the ADMIN list loads', () => {
    currentUser = MANAGER
    getCashPartiesMock.mockReturnValue(new Promise(() => {}))
    const { result } = renderHook(() => useManagerPartyOptions(true), { wrapper })
    expect(result.current).toEqual([{ id: 'mgr-1', displayName: 'Я (Kostya)', isSelf: true }])
  })

  it('a MANAGER gets himself first, then the ADMINs minus himself', async () => {
    currentUser = MANAGER
    getCashPartiesMock.mockResolvedValue([
      { id: 'adm-1', displayName: 'Максим' },
      { id: 'mgr-1', displayName: 'Kostya' },
      { id: 'adm-2', displayName: 'Олег' },
    ])
    const { result } = renderHook(() => useManagerPartyOptions(true), { wrapper })
    await waitFor(() => expect(result.current).toHaveLength(3))
    expect(result.current).toEqual([
      { id: 'mgr-1', displayName: 'Я (Kostya)', isSelf: true },
      { id: 'adm-1', displayName: 'Максим', isSelf: false },
      { id: 'adm-2', displayName: 'Олег', isSelf: false },
    ])
  })

  it('a MANAGER with the picker disabled does not ask for the cash parties', async () => {
    currentUser = MANAGER
    getCashPartiesMock.mockResolvedValue([{ id: 'adm-1', displayName: 'Максим' }])
    const { result } = renderHook(() => useManagerPartyOptions(false), { wrapper })
    await new Promise((r) => setTimeout(r, 0))
    expect(getCashPartiesMock).not.toHaveBeenCalled()
    expect(result.current).toEqual([{ id: 'mgr-1', displayName: 'Я (Kostya)', isSelf: true }])
  })
})
