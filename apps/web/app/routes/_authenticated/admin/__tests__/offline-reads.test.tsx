/**
 * The reads of the admin offline, with the one retry the app gives every query. The first try is
 * let through by any network mode but the default; the retry only by `always`: another mode would
 * park it, and the page would show its placeholder for ever.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { useCompanyDetails } from '@/hooks/use-company-details'
import { useJobSourceDetail, useJobSourceHealth } from '@/hooks/use-job-source-admin'
import { useMeetingRecorderConnections } from '@/lib/meeting-recorder-api'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN' } }) }))

import { api } from '@/lib/axios'
import { Route } from '../login-as'

beforeEach(async () => {
  vi.clearAllMocks()
  await loadCatalog('uk')
})
afterEach(() => act(() => onlineManager.setOnline(true)))

const reads: Array<[string, () => unknown]> = [
  ['the company details', useCompanyDetails],
  ['the list of sources', useJobSourceHealth],
  ['one source', () => useJobSourceDetail('source-1')],
  ['the recorder connections', useMeetingRecorderConnections],
]
const pages = reads.map(([name, useRead]): [string, () => React.ReactNode] => [
  name,
  function Read() {
    useRead()
    return null
  },
])

it.each([...pages, ['the accounts to log in as', Route.options.component!] as const])(
  '%s: tried twice, then failed, never parked',
  async (_name, Read) => {
    vi.mocked(api.get).mockRejectedValue(new Error('Network Error'))
    act(() => onlineManager.setOnline(false))
    const client = new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 0 } } })
    render(
      <QueryClientProvider client={client}>
        <I18nTestProvider>
          <Read />
        </I18nTestProvider>
      </QueryClientProvider>,
    )
    await waitFor(() =>
      expect(client.getQueryCache().getAll()[0]?.state).toMatchObject({
        status: 'error',
        fetchStatus: 'idle',
      }),
    )
    expect(api.get).toHaveBeenCalledTimes(2)
  },
)
