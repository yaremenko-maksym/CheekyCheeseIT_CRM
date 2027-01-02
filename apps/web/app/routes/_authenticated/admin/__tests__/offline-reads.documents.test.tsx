/**
 * The reads of the templates and the terms offline, with the one retry the app gives every query.
 * The first try is let through by any network mode but the default; the retry only by `always`:
 * another mode would park it, and the page would show its placeholder for ever.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { act, render, waitFor } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { SessionUser } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN' } }) }))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}))

import { api } from '@/lib/axios'
import { AcceptTosStep } from '@/components/onboarding/AcceptTosStep'
import { useTemplatePublish } from '../components/contracts/use-template-publish'
import { Route as Templates } from '../contracts.index'
import { Route as Terms } from '../tos.index'

beforeEach(async () => {
  vi.clearAllMocks()
  await loadCatalog('uk')
})
vi.spyOn(Terms, 'useSearch').mockReturnValue({} as never)
afterEach(() => act(() => onlineManager.setOnline(true)))

function OneTemplate() {
  useTemplatePublish('SENIOR')
  return null
}
const Step = () => <AcceptTosStep user={{ id: 'user-1' } as SessionUser} />

it.each([
  ['the list of templates', Templates.options.component!],
  ['one template', OneTemplate],
  ['the terms', Terms.options.component!],
  ['the terms of the onboarding', Step],
] as const)('%s: tried twice, then failed, never parked', async (_name, Read) => {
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
  const query = () => client.getQueryCache().getAll()[0]!
  await waitFor(() => expect(query().state).toMatchObject({ status: 'error', fetchStatus: 'idle' }))
  expect(query().state.fetchFailureCount).toBe(2)
})
