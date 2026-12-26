/**
 * Two accounts, one browser: all tabs share the session cookie, so another account can be signed in
 * while the wizard is open (PR #1805 QA). The real wizard, layout and auth context run against an
 * API that answers for whoever the cookie names.
 */
import { beforeEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { API_ERROR_MESSAGES, CONTRACT_TEXT_HASH_HEADER } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { apiGet, apiPost } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api: { get: apiGet, post: apiPost } }))
vi.mock('@/lib/use-logout', () => ({ useLogout: () => vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

import { toast } from 'sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AuthProvider, createSessionRevalidator } from '@/context/auth'
import { i18n } from '@/lib/i18n'
import { Route as LayoutRoute } from '../route'
import { Route as WizardRoute } from '../index'

type Account = 'anna' | 'borys'
const NAMES: Record<Account, string> = { anna: 'Анна Перша', borys: 'Борис Другий' }
const PREVIEW = 'Попередній перегляд персонального контракту'
let cookie: Account
let owes: Record<Account, { requiresContract: boolean; requiresTos: boolean }>

const refused = (code: string) =>
  Promise.reject({ response: { status: 409, data: { statusCode: 409, code, message: 'x' } } })

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  cookie = 'anna'
  owes = {
    anna: { requiresContract: true, requiresTos: true },
    borys: { requiresContract: true, requiresTos: true },
  }
  // the address of a preview says whose contract is in it
  globalThis.URL.createObjectURL = vi.fn((blob: Blob) => `blob:${blob.type}`) as never
  globalThis.URL.revokeObjectURL = vi.fn()
  apiGet.mockImplementation(async (url: string, config?: { params?: { userId?: string } }) => {
    if (url === '/auth/me')
      return {
        status: 200,
        data: {
          id: cookie,
          role: 'SENIOR',
          locale: 'uk',
          email: `${cookie}@test.com`,
          legalFullName: NAMES[cookie],
        },
      }
    if (url === '/onboarding/status') return { data: { ...owes[cookie], contractReady: true } }
    if (url === '/tos/current') return { data: { id: 't', bodyMarkdown: 'Terms' } }
    if (config?.params?.userId !== cookie) return refused('CONTRACT_SIGN_ACCOUNT_CHANGED')
    return {
      data: new Blob(['%PDF'], { type: cookie }),
      headers: { [CONTRACT_TEXT_HASH_HEADER]: `hash-${cookie}` },
    }
  })
  apiPost.mockImplementation(async (url: string, body: { userId?: string }) => {
    if (body.userId !== cookie)
      return refused(
        url === '/tos/accept' ? 'TOS_ACCEPT_ACCOUNT_CHANGED' : 'CONTRACT_SIGN_ACCOUNT_CHANGED',
      )
    if (url === '/tos/accept') owes[cookie].requiresTos = false
    else owes[cookie].requiresContract = false
    return { data: { contractNumber: `CHK-${cookie}` } }
  })
})

/** Every pair of a name and a contract that was on screen together, for one frame too. */
async function openWizard(url = '/onboarding', purge = true) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (purge) createSessionRevalidator(queryClient) // purges the first account's data once another one answers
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
  const router = createRouter({
    routeTree: root.addChildren([layout.addChildren([wizard])]),
    history: createMemoryHistory({ initialEntries: [url] }),
  })
  const pairs = new Set<string>()
  new MutationObserver(() => {
    const preview = screen.queryByTitle(PREVIEW)?.getAttribute('src')
    const signer = screen.queryByTestId('signature-block')?.textContent
    const email = screen.queryByTestId('onboarding-user-email')?.textContent
    if (preview && signer) {
      const name = Object.values(NAMES).find((n) => signer.includes(n))
      pairs.add(`${email} | ${name} | ${preview}`)
    }
  }).observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
  })
  render(
    <QueryClientProvider client={queryClient}>
      <I18nTestProvider>
        <AuthProvider>
          <TooltipProvider>
            <RouterProvider router={router as never} />
          </TooltipProvider>
        </AuthProvider>
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  return pairs
}

const ANNAS = 'anna@test.com | Анна Перша | blob:anna'
const BORYSS = 'borys@test.com | Борис Другий | blob:borys'
const closePreview = async () => {
  fireEvent.keyDown(screen.getByTestId('contract-preview-dialog'), { key: 'Escape' })
  await waitFor(() => expect(screen.queryByTitle(PREVIEW)).toBeNull())
}
/** The contract opens over the page, and the page is back when it is closed. */
const preview = async (who: Account) => {
  await waitFor(() => {
    if (!screen.queryByTitle(PREVIEW)) fireEvent.click(screen.getByTestId('open-contract-button'))
    expect(screen.getByTitle(PREVIEW)).toHaveAttribute('src', `blob:${who}`)
  })
  await closePreview()
}
const press = async (checkbox: string, button: string, clicks = 1) => {
  const box = await screen.findByTestId(checkbox)
  if (checkbox === 'confirm-checkbox') {
    // the consent waits until the contract has been opened (owner, 2026-12-24)
    await waitFor(() =>
      expect(screen.getByTestId('open-contract-button')).not.toHaveAttribute('aria-busy'),
    )
    fireEvent.click(screen.getByTestId('open-contract-button'))
    fireEvent.load(screen.getByTitle(PREVIEW))
    await closePreview()
  }
  fireEvent.click(box)
  await waitFor(() => expect(screen.getByTestId(button)).toHaveAttribute('aria-disabled', 'false'))
  const target = screen.getByTestId(button)
  for (let i = 0; i < clicks; i++) fireEvent.click(target)
}
const sentTo = (url: string) => apiPost.mock.calls.filter(([to]) => to === url).map(([, b]) => b)

it('the contract opened by one account is not signed by the next one, who then sees only their own', async () => {
  const pairs = await openWizard()
  await preview('anna')
  cookie = 'borys'
  await press('confirm-checkbox', 'sign-button')

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      i18n._(API_ERROR_MESSAGES.CONTRACT_SIGN_ACCOUNT_CHANGED),
      { position: 'bottom-center' }, // the header above names who is signed in
    ),
  )
  await preview('borys')
  expect(owes.borys.requiresContract).toBe(true)
  expect(screen.getByTestId('confirm-checkbox')).not.toBeChecked()
  expect(screen.getByRole('main')).toHaveFocus()
  expect([...pairs]).toEqual([ANNAS, BORYSS])

  await press('confirm-checkbox', 'sign-button')
  await waitFor(() => expect(owes.borys.requiresContract).toBe(false))
  expect(sentTo('/contracts/sign').map((body) => body.userId)).toEqual(['anna', 'borys'])
})

it('a preview refused for a new account in the browser is followed by the page of that account', async () => {
  const answer = apiGet.getMockImplementation()!
  apiGet.mockImplementation((url: string, config?: object) => {
    if (url === '/onboarding/contract/pdf') cookie = 'borys' // signed in before the contract is asked for
    return answer(url, config)
  })
  const pairs = await openWizard()

  await preview('borys')
  expect([...pairs]).toEqual([BORYSS])
  expect(toast.error).not.toHaveBeenCalled() // nothing was being signed, so no word about signing
})

it('the ToS accepted by one account does not lead to the contract of the next one under the first name', async () => {
  owes.anna.requiresContract = false
  owes.borys.requiresTos = false
  const pairs = await openWizard()
  const accept = apiPost.getMockImplementation()!
  apiPost.mockImplementation(async (url: string, body: never) => {
    const answer = await accept(url, body)
    cookie = 'borys' // signed in from another tab before this answer arrives
    return answer
  })
  await press('accept-tos-checkbox', 'accept-tos-button')

  await preview('borys')
  expect(owes.anna.requiresTos).toBe(false)
  expect([...pairs]).toEqual([BORYSS])
})

it('a tick of one account does not stay for the next one on the same step', async () => {
  owes.anna.requiresContract = false
  owes.borys.requiresContract = false
  await openWizard()
  const accept = apiPost.getMockImplementation()!
  apiPost.mockImplementation(async (url: string, body: never) => {
    const answer = await accept(url, body)
    cookie = 'borys'
    return answer
  })
  await press('accept-tos-checkbox', 'accept-tos-button')

  await waitFor(() =>
    expect(screen.getByTestId('onboarding-user-email')).toHaveTextContent('borys@test.com'),
  )
  expect(await screen.findByTestId('accept-tos-checkbox')).not.toBeChecked()
  expect(owes.borys.requiresTos).toBe(true)
})

it.each([
  ['the ToS', '/onboarding?step=tos', '/tos/accept', 'accept-tos-checkbox', 'accept-tos-button'],
  ['the contract', '/onboarding', '/contracts/sign', 'confirm-checkbox', 'sign-button'],
])('five quick clicks send %s once and say so once', async (_, url, to, checkbox, button) => {
  await openWizard(url)
  await press(checkbox, button, 5)
  await waitFor(() => expect(toast.success).toHaveBeenCalled())
  expect(sentTo(to)).toHaveLength(1)
  expect(toast.success).toHaveBeenCalledTimes(1)
  expect(toast.error).not.toHaveBeenCalled()
})

it.each([
  ['the ToS', '/onboarding?step=tos', '/tos/accept', 'accept-tos-checkbox', 'accept-tos-button'],
  ['the contract', '/onboarding', '/contracts/sign', 'confirm-checkbox', 'sign-button'],
])('%s can be sent again after a refusal', async (_, url, to, checkbox, button) => {
  await openWizard(url)
  apiPost.mockRejectedValueOnce(new Error('network'))
  await press(checkbox, button)
  // the alert of the step says it, no longer a toast
  await screen.findByTestId(/^(accept-tos|sign-contract)-error$/)
  expect(screen.getByTestId(button)).toHaveAttribute('aria-disabled', 'false')
  fireEvent.click(screen.getByTestId(button))
  await waitFor(() => expect(sentTo(to)).toHaveLength(2))
})

it('a finished step hands the focus to the next one, the first step of a visit takes none', async () => {
  const scrollTo = vi.spyOn(window, 'scrollTo')
  await openWizard()
  await preview('anna')
  expect(document.body).toHaveFocus()
  expect(scrollTo).not.toHaveBeenCalledWith(0, 0)

  await press('confirm-checkbox', 'sign-button')
  await screen.findByTestId('accept-tos-form')
  expect(screen.getByRole('main')).toHaveFocus()
  expect(scrollTo).toHaveBeenCalledWith(0, 0) // the top of the page, not of the card
  expect(screen.getByRole('main')).toHaveAttribute('tabindex', '-1') // no stop of its own for Tab
})

it.each([
  ['read again', true],
  ['still the one of the first account', false],
])('the same step of another account takes the focus, its status %s', async (_, purge) => {
  owes.anna.requiresContract = false
  owes.borys.requiresContract = false
  const scrollTo = vi.spyOn(window, 'scrollTo')
  await openWizard('/onboarding', purge)
  await screen.findByTestId('accept-tos-form')
  scrollTo.mockClear()
  cookie = 'borys'
  await press('accept-tos-checkbox', 'accept-tos-button')

  await waitFor(() =>
    expect(screen.getByTestId('onboarding-user-email')).toHaveTextContent('borys@test.com'),
  )
  await waitFor(() => expect(screen.getByRole('main')).toHaveFocus())
  expect(scrollTo).toHaveBeenCalledWith(0, 0)
})

it('?step=tos: the contract after the terms takes the focus too', async () => {
  await openWizard('/onboarding?step=tos')
  await press('accept-tos-checkbox', 'accept-tos-button')
  await screen.findByTestId('sign-contract-form')
  expect(screen.getByRole('main')).toHaveFocus()
})

it('terms published during the contract step leave the focus on the control in use', async () => {
  owes.anna.requiresTos = false
  await openWizard()
  await preview('anna')
  const tick = screen.getByTestId('confirm-checkbox')
  tick.focus()
  owes.anna.requiresTos = true
  const asked = () => apiGet.mock.calls.filter(([url]) => url === '/onboarding/status').length
  const before = asked()
  // A connection that comes back reads the status again.
  onlineManager.setOnline(false)
  onlineManager.setOnline(true)
  await waitFor(() => expect(asked()).toBe(before + 1))
  await act(async () => {})
  expect(tick).toHaveFocus()

  await press('confirm-checkbox', 'sign-button')
  await screen.findByTestId('accept-tos-form') // the new status was read
  expect(screen.getByRole('main')).toHaveFocus()
})

it('terms published at the moment of the consent are shown and can be accepted', async () => {
  owes.anna.requiresContract = false
  let terms = 'Old terms'
  const answer = apiGet.getMockImplementation()!
  apiGet.mockImplementation(async (url: string, config?: object) =>
    url === '/tos/current' ? { data: { id: terms, bodyMarkdown: terms } } : answer(url, config),
  )
  apiPost.mockImplementationOnce(async () => {
    terms = 'New terms' // the status goes on asking for consent
    return { data: {} }
  })
  await openWizard()
  await screen.findByText('Old terms')
  const asked = () => apiGet.mock.calls.filter(([url]) => url === '/onboarding/status').length
  const before = asked()
  await press('accept-tos-checkbox', 'accept-tos-button')

  await screen.findByText('New terms')
  await waitFor(() => expect(screen.getByTestId('accept-tos-checkbox')).not.toBeChecked())
  expect(asked()).toBe(before + 1)
  await press('accept-tos-checkbox', 'accept-tos-button')
  await waitFor(() => expect(owes.anna.requiresTos).toBe(false))
})

it('a contract asked for again right after the signature can be signed', async () => {
  owes.anna.requiresTos = false
  apiPost.mockImplementationOnce(async () => ({ data: { contractNumber: 'CHK-1' } }))
  await openWizard()
  await preview('anna')
  await press('confirm-checkbox', 'sign-button')

  await waitFor(() => expect(toast.success).toHaveBeenCalled())
  await waitFor(() => expect(screen.getByTestId('confirm-checkbox')).not.toBeChecked())
  await press('confirm-checkbox', 'sign-button')
  await waitFor(() => expect(owes.anna.requiresContract).toBe(false))
})

it('refused for newer terms: the old text goes at once, a failed load says so and can be tried again', async () => {
  owes.anna.requiresContract = false
  let terms = 'Old terms'
  let load: () => Promise<unknown> = async () => ({ data: { id: terms, bodyMarkdown: terms } })
  const answer = apiGet.getMockImplementation()!
  apiGet.mockImplementation((url: string, config?: object) =>
    url === '/tos/current' ? load() : answer(url, config),
  )
  await openWizard()
  await screen.findByText('Old terms')
  const loaded = load
  let fail = (_: Error) => {}
  load = () => new Promise((_, reject) => (fail = reject))
  terms = 'New terms'
  apiPost.mockImplementationOnce(() => refused('TOS_VERSION_CHANGED'))
  await press('accept-tos-checkbox', 'accept-tos-button')

  // the redesign holds the place with a skeleton, no longer with a spinner and its text
  expect(await screen.findByTestId('tos-step-loading')).toBeInTheDocument()
  expect(screen.queryByText('Old terms')).not.toBeInTheDocument()
  expect(screen.getByRole('main')).toHaveFocus()

  fail(new Error('network'))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Не вдалося завантажити Умови використання',
  )
  load = loaded
  const retry = screen.getByTestId('accept-tos-retry')
  retry.focus()
  fireEvent.click(retry)
  await screen.findByText('New terms')
  expect(screen.getByRole('main')).toHaveFocus()
  expect(screen.getByTestId('accept-tos-checkbox')).not.toBeChecked()

  await press('accept-tos-checkbox', 'accept-tos-button')
  await waitFor(() => expect(owes.anna.requiresTos).toBe(false))
  expect(sentTo('/tos/accept').at(-1)).toEqual({ userId: 'anna', tosVersionId: 'New terms' })
})

it('the button keeps the focus while it sends and after a network error', async () => {
  await openWizard('/onboarding?step=tos')
  fireEvent.click(await screen.findByTestId('accept-tos-checkbox'))
  const button = screen.getByTestId('accept-tos-button')
  button.focus()
  let fail = (_: Error) => {}
  apiPost.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
  fireEvent.click(button)
  await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
  expect(button).toBeEnabled()
  expect(button).toHaveFocus()

  fail(new Error('network'))
  // the alert of the step says it, no longer a toast
  await screen.findByTestId('accept-tos-error')
  expect(button).toHaveAttribute('aria-disabled', 'false')
  expect(button).toHaveFocus()
})
