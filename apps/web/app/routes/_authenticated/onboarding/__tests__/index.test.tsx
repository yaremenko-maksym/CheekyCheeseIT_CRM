/**
 * The onboarding wizard with its real layout and its real steps: which step a status opens, and
 * where the user goes when the status cannot be read again after a step (PR #1730 QA-M-1, QA-L-1,
 * QA-L-2, QA-L-6).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { apiGet, apiPost } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api: { get: apiGet, post: apiPost } }))
// one object, as the real context gives: a new one per render would fetch the PDF again and again
vi.mock('@/context/auth', () => {
  const user = { id: 'u1', role: 'SENIOR', email: 'u1@test.com', legalFullName: 'Іван Іванов' }
  return { useAuth: () => ({ user, isLoading: false }) }
})
vi.mock('@/lib/use-logout', () => ({ useLogout: () => vi.fn() }))

import { TooltipProvider } from '@/components/ui/tooltip'
import { queryClient } from '@/lib/query-client'
import { Route as LayoutRoute } from '../route'
import { Route as WizardRoute } from '../index'

const both = { requiresContract: true, requiresTos: true, contractReady: true }
const contractOnly = { ...both, requiresTos: false }
const tosOnly = { requiresContract: false, requiresTos: true, contractReady: false }
const complete = { requiresContract: false, requiresTos: false, contractReady: false }

const answers = (data: unknown) => () => Promise.resolve({ status: 200, data })
const fails = () => Promise.reject(new Error('status down'))
let status: () => Promise<unknown>
// a failed read is retried once, a second later
const SLOW = { timeout: 4000 }
const statusCalls = () => apiGet.mock.calls.filter(([url]) => url === '/onboarding/status').length

beforeEach(async () => {
  await loadCatalog('uk')
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock-url')
  globalThis.URL.revokeObjectURL = vi.fn()
  queryClient.clear()
  queryClient.setQueryData(['auth', 'me'], { id: 'u1' })
  apiPost.mockReset().mockResolvedValue({ status: 201, data: { contractNumber: 'CHK-1-2026' } })
  apiGet.mockReset().mockImplementation((url: string) => {
    if (url === '/onboarding/status') return status()
    if (url === '/tos/current') return Promise.resolve({ data: { id: 't', bodyMarkdown: 'Terms' } })
    return Promise.resolve({
      data: new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
      headers: {},
    })
  })
})
afterEach(() => queryClient.clear())

async function openWizard(first: object, url = '/onboarding', failedReads = 0) {
  status = () => (statusCalls() > failedReads ? answers(first)() : fails())
  const root = createRootRoute({ component: Outlet })
  const Layout = LayoutRoute.options.component!
  const Wizard = WizardRoute.options.component!
  const layout = createRoute({
    getParentRoute: () => root,
    path: '/onboarding',
    component: () => <Layout />,
  })
  const wizard = createRoute({
    getParentRoute: () => layout,
    path: '/',
    validateSearch: WizardRoute.options.validateSearch!,
    component: () => <Wizard />,
  })
  vi.spyOn(WizardRoute, 'useSearch').mockImplementation((() => wizard.useSearch()) as never)
  const home = createRoute({
    getParentRoute: () => root,
    path: '/',
    // the real dashboard takes time to load too: without it the "done" screen is never seen
    loader: () => new Promise<void>((resolve) => setTimeout(resolve, 20)),
    component: () => <div>home</div>,
  })
  const router = createRouter({
    routeTree: root.addChildren([layout.addChildren([wizard]), home]),
    history: createMemoryHistory({ initialEntries: [url] }),
  })
  // every state the page went through, so a frame that is gone again counts too
  const seen: string[] = []
  const look = () => {
    if (screen.queryAllByTestId(/^onboarding-step-(contract|tos|done)$/).length > 0)
      seen.push(document.body.textContent ?? '')
  }
  const observer = new MutationObserver(look)
  observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  render(
    <QueryClientProvider client={queryClient}>
      <I18nTestProvider>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  await screen.findByTestId('onboarding-title', {}, SLOW)
  return { path: () => router.state.location.pathname, seen }
}

const press = async (checkbox: string, button: string) => {
  fireEvent.click(screen.getByTestId(checkbox))
  await waitFor(() => expect(screen.getByTestId(button)).toBeEnabled())
  fireEvent.click(screen.getByTestId(button))
}
const signContract = async () => {
  await screen.findByTestId('sign-contract-form')
  await press('confirm-checkbox', 'sign-button')
}
const acceptTos = async () => {
  await screen.findByTestId('accept-tos-button', {}, SLOW)
  await press('accept-tos-checkbox', 'accept-tos-button')
}
const CONTRACT = 'Підписання контракту'
const DONE = 'Онбординг завершено'

describe('onboarding wizard', () => {
  it('opens on the ToS without a frame of the contract step (QA-L-2)', async () => {
    const { seen } = await openWizard(tosOnly)
    expect(await screen.findByTestId('accept-tos-button')).toBeInTheDocument()
    expect(screen.getByTestId('onboarding-step-indicator')).toHaveTextContent('Крок 2 із 2')
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.filter((text) => text.includes(CONTRACT))).toEqual([])
  })

  it('opens on the contract first when both are open', async () => {
    await openWizard(both)
    expect(await screen.findByTestId('sign-contract-form')).toBeInTheDocument()
    expect(screen.getByTestId('onboarding-step-indicator')).toHaveTextContent('Крок 1 із 2')
  })

  it('?step=tos opens the ToS first, then the contract that is still open', async () => {
    const { path } = await openWizard(both, '/onboarding?step=tos')
    await screen.findByTestId('accept-tos-button')
    expect(screen.queryByTestId('onboarding-step-contract')).not.toBeInTheDocument()
    status = answers(contractOnly)
    await acceptTos()
    expect(await screen.findByTestId('sign-contract-form')).toBeInTheDocument()
    expect(path()).toBe('/onboarding')
  })

  describe.each([
    ['the status answers', (data: object) => answers(data)],
    ['the status cannot be read again', () => fails],
  ])('%s', (_name, next) => {
    it('contract, then ToS, then in', async () => {
      const { path } = await openWizard(both)
      status = next(tosOnly)
      await signContract()
      await screen.findByTestId('accept-tos-button', {}, SLOW)
      status = next(complete)
      await acceptTos()
      expect(await screen.findByText('home', {}, SLOW)).toBeInTheDocument()
      expect(path()).toBe('/')
    })

    it('the contract as the last step lets the user in and never shows the ToS', async () => {
      const { seen } = await openWizard(contractOnly)
      status = next(complete)
      await signContract()
      expect(await screen.findByText('home', {}, SLOW)).toBeInTheDocument()
      expect(seen.filter((text) => text.includes('Прийняти Умови'))).toEqual([])
    })

    it('the done screen does not name a step "0" (QA-L-6)', async () => {
      const { seen } = await openWizard(tosOnly)
      status = next(complete)
      await acceptTos()
      await screen.findByText('home', {}, SLOW)
      const done = seen.filter((text) => text.includes(DONE))
      expect(done.length).toBeGreaterThan(0)
      expect(done.filter((text) => !text.includes('Крок 2 із 2'))).toEqual([])
    })
  })

  it('opens without a reload once a status that failed at first answers', async () => {
    // the read and its retry fail, so the wizard mounts without a status and asks again
    await openWizard(both, '/onboarding', 2)
    expect(await screen.findByTestId('sign-contract-form')).toBeInTheDocument()
  })

  it('asks for the status again after a step, and for nothing else', async () => {
    await openWizard(both)
    queryClient.setQueryData(['other'], 1)
    const before = statusCalls()
    status = answers({ ...both, requiresContract: false })
    await signContract()
    await waitFor(() => expect(statusCalls()).toBeGreaterThan(before))
    expect(queryClient.getQueryState(['other'])?.isInvalidated).toBe(false)
  })

  it.each([
    ['the contract', contractOnly, signContract],
    ['the ToS', tosOnly, acceptTos],
  ])(
    '%s accepted by one account does not count for the account signed in meanwhile (SR-L-2)',
    async (_step, owed, press) => {
      await openWizard(owed)
      let answer = (_: unknown) => {}
      apiPost.mockReturnValue(new Promise((resolve) => (answer = resolve)))
      await press()
      await waitFor(() => expect(apiPost).toHaveBeenCalled())

      // another tab: the second account still owes the same step, and its status cannot be read
      queryClient.setQueryData(['auth', 'me'], { id: 'u2' })
      status = fails
      const before = statusCalls()
      answer({ status: 201, data: { contractNumber: 'CHK-1-2026' } })
      await waitFor(() => expect(statusCalls()).toBeGreaterThan(before))
      expect(queryClient.getQueryData(['onboarding-status'])).toEqual(owed)
    },
  )
})
