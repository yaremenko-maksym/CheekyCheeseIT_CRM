import { Fragment, type ReactElement } from 'react'
import { expect } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, QueryObserver, useQuery } from '@tanstack/react-query'
import type { SessionUser } from '@crm/shared'
import { installMatchMedia } from '@/components/shell/__tests__/shell-test-utils'
import { TooltipProvider } from '@/components/ui/tooltip'
import { I18nTestProvider } from '@/test/i18n'
import { api, later, person, server, status } from './onboarding-server'

/** One step alone, for the account of the session, with the caches the wizard would have filled. */
export function renderStep(step: (user: SessionUser) => ReactElement, user = person()) {
  installMatchMedia(1280)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  server.me = () => user
  client.setQueryData(['auth', 'me'], user)
  client.setQueryData(['onboarding-status'], status())
  // as the layout does it: another account gets another step
  function Session() {
    const { data } = useQuery({
      queryKey: ['auth', 'me'],
      queryFn: async () => (await api.get('/auth/me')).data as SessionUser | null,
      staleTime: Infinity,
    })
    return data ? <Fragment key={data.id}>{step(data)}</Fragment> : null
  }
  const view = render(
    <I18nTestProvider>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <main tabIndex={-1}>
            <Session />
          </main>
        </TooltipProvider>
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  const show = (of: SessionUser) =>
    act(async () => {
      server.me = () => of
      client.setQueryData(['auth', 'me'], of)
      // the client tells its readers in the next task
      await new Promise((done) => setTimeout(done))
    })
  return { ...view, client, show }
}

/** Another page's reads: one that is done and one on its way. A step must leave both alone. */
export function otherReads(client: QueryClient) {
  client.setQueryData(['other'], 1)
  void client.fetchQuery({ queryKey: ['other-pending'], queryFn: () => later().promise })
  return () => ({
    refreshed: client.getQueryState(['other'])!.isInvalidated,
    stopped: client.isFetching({ queryKey: ['other-pending'] }) === 0,
  })
}
export const UNTOUCHED = { refreshed: false, stopped: false }

/** The wizard around the step: it reads the status again after a step that is done. */
export const watchStatus = (client: QueryClient) =>
  new QueryObserver(client, {
    queryKey: ['onboarding-status'],
    queryFn: async () => (await api.get('/onboarding/status')).data as unknown,
    staleTime: Infinity,
  }).subscribe(() => {})

/** Opens the contract, sees it load, and closes it again: that opens the consent. */
export async function readContract() {
  await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
  click('open-contract-button')
  fireEvent.load(screen.getByTitle(/персонального контракту|personal contract/))
  fireEvent.keyDown(byId('contract-preview-dialog'), { key: 'Escape' })
  await waitFor(() =>
    expect(screen.queryByTestId('contract-preview-dialog')).not.toBeInTheDocument(),
  )
}

export const byId = (id: string) => screen.getByTestId(id)
export const click = (id: string) => fireEvent.click(byId(id))
/** No visible «·», «—», «…» and no name of an enum. */
export const FORBIDDEN = /[·—…]|\b(ADMIN|SENIOR|JUNIOR|HR|DROP|MANAGER|MSA)\b/
