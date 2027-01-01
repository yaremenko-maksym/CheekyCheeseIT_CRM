/**
 * The user form end to end (slice 4b): three create steps with one POST, its result and its
 * failures, the contract on demand, and an edit that confirms a new email and new money.
 * React Query is real; only the HTTP client, the router and the editor are replaced.
 */
import { feedback, said } from '@/test/feedback'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UserProfileDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { SAVED_VIEW_ERROR } from '@/test/saved-view-error'
import { clearSnackbars, dismissFeedback } from '@/lib/undo-toast'
import {
  checkWrite,
  dropWrite,
  putWrite,
  sendRequest,
  useWrites,
  type Write,
} from '@/lib/user-writes'
import { replaceOpenForm } from '../open-form'
import { UserDialog, type UserDialogProps } from '../UserDialog'

const { session, navigate, http, reloadGuard, blocker, sameUser } = vi.hoisted(() => ({
  sameUser: vi.fn(),
  blocker: vi.fn(),
  session: { user: { id: 'admin-1', role: 'ADMIN' } as { id: string; role: string } | null },
  reloadGuard: vi.fn(),
  navigate: vi.fn(),

  http: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
}))
vi.mock('@/context/auth', () => ({ useAuth: () => session, isStillSignedInAs: sameUser }))
/** Off but for the tests of it: the others answer a question as soon as it is there. */
const pace = vi.hoisted(() => ({ ms: -Infinity }))
vi.mock('@/lib/double-press', () => ({
  get DOUBLE_PRESS_MS() {
    return pace.ms
  },
}))
vi.mock('@/lib/axios', () => ({ api: http }))
vi.mock('@/hooks/use-reload-guard', () => ({ useReloadGuard: reloadGuard }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children?: React.ReactNode }) => <a href="#projects">{children}</a>,
  useBlocker: blocker,
  useNavigate: () => navigate,
}))
vi.mock('@/components/user-profile/contract/ContractEditor', () => ({
  ContractEditor: (p: {
    value: string
    onChange: (v: string) => void
    readOnly: boolean
    frozenBanner?: string
  }) => (
    <>
      <p>{p.frozenBanner}</p>
      <textarea
        data-testid="editor"
        value={p.value}
        readOnly={p.readOnly}
        onChange={(e) => p.onChange(e.target.value)}
      />
    </>
  ),
}))

const WIDTH = { mobile: 375, tablet: 768, desktop: 1280, large: 1440 }
const setDeviceClass = (device: keyof typeof WIDTH) =>
  (
    window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }
  ).happyDOM.setViewport({ width: WIDTH[device] })

const HR = '11111111-1111-4111-8111-111111111111'
const IBAN = `UA${'1'.repeat(27)}`
const RATES = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '20261222' }
const OLEH = {
  id: 'u1',
  email: 'oleh@example.com',
  displayName: 'Олег Ткач',
  role: 'JUNIOR',
  telegram: null,
  phone: null,
  techStack: [],
  technicalRoles: [],
  seniorSharePercent: 26,
  archivedAt: null,
} as unknown as UserProfileDto
const OLEH_FULL = {
  ...OLEH,
  monthlySalary: '1000.00',
  salaryCurrency: 'USD',
  paymentMethod: 'BANK_UAH_FOP',
  bankUahRecipient: 'Ткач Олег',
  bankUahIban: IBAN,
  bankUahRnokpp: '1234567890',
  legalFullName: 'Ткач Олег Петрович',
}
const CONTRACT = {
  id: '33333333-3333-4333-8333-333333333333',
  userId: '44444444-4444-4444-8444-444444444444',
  sourceTemplateId: '55555555-5555-4555-8555-555555555555',
  bodyMarkdown: 'Договір',
  status: 'DRAFT',
  signedContractId: null,
  createdByUserId: '66666666-6666-4666-8666-666666666666',
  createdAt: '2026-12-22T10:00:00.000Z',
  updatedAt: '2026-12-22T10:00:00.000Z',
}

const refused = (status: number, code: string) =>
  Object.assign(new Error('refused'), {
    isAxiosError: true,
    response: { status, data: { statusCode: status, code, message: code } },
  })
const NO_ANSWER = Object.assign(new Error('Network Error'), { isAxiosError: true })

/** The server refused and gave no reason of its own. */
const WORDLESS = { isAxiosError: true, response: { status: 400, data: {} } }

/** The unsettled writes, as the banners above the list see them. */
const writes = () => renderHook(() => useWrites()).result.current

let teamsAnswer: unknown[]
let contractAnswer: () => Promise<unknown>
let profileAnswer: () => Promise<unknown>

beforeEach(async () => {
  vi.clearAllMocks()
  for (const write of writes()) dropWrite(write.id)
  // An answered request of the same person: nothing of the last test may still run.
  for (const id of ['u1', 'u2', `contract ${CONTRACT.userId}`])
    await sendRequest(id, async () => {})
  clearSnackbars()
  blocker.mockReturnValue({ status: 'idle' })
  sameUser.mockResolvedValue(true)
  session.user = { id: 'admin-1', role: 'ADMIN' }
  setDeviceClass('desktop')
  await loadCatalog('uk')
  teamsAnswer = []
  contractAnswer = async () => ({ data: CONTRACT })
  profileAnswer = async () => ({ data: { user: OLEH_FULL, permissions: {}, data: {} } })
  http.get.mockImplementation(async (url: string) => {
    if (url === '/finance/exchange-rate') return { data: RATES }
    if (url.endsWith('/contract')) return contractAnswer()
    if (url === `/users/${OLEH.id}`) return profileAnswer()
    if (url === '/teams') return { data: teamsAnswer }
    if (url.startsWith('/users')) {
      return {
        data: [{ id: HR, role: 'HR', archivedAt: null, displayName: 'Ірина', email: 'i@x.io' }],
      }
    }
    return { data: [] }
  })
  http.post.mockResolvedValue({ data: { id: CONTRACT.userId } })
  http.patch.mockResolvedValue({ data: OLEH_FULL })
})

afterEach(() => {
  pace.ms = -Infinity
  onlineManager.setOnline(true)
  vi.restoreAllMocks()
})
const realNow = Date.now
/** So long after the last send that the server is done with it (H-1). */
const later = () => vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 76_000)
const STILL = 'Сервер ще може обробляти запит. Перевірте ще раз за хвилину.'
/** Why a save or a fresh form waits, and what to do with the button beside it. */
const HELD = 'Сервер ще може обробляти попередній запит. Спробуйте ще раз за хвилину.'

function open(props: Partial<UserDialogProps> = {}) {
  const onClose = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (over: Partial<UserDialogProps> = {}) => {
    const all = { mode: 'create', open: true, onClose, ...props, ...over } as UserDialogProps
    return (
      <QueryClientProvider client={client}>
        <UserDialog {...all} />
      </QueryClientProvider>
    )
  }
  const view = render(ui(), { wrapper: I18nTestProvider })
  return { onClose, client, again: (over: Partial<UserDialogProps>) => view.rerender(ui(over)) }
}

const type = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } })
const press = (testId: string) => fireEvent.click(screen.getByTestId(testId))
/** An edit form that may save: its full profile is there. */
const loaded = () =>
  waitFor(() =>
    expect(screen.getByTestId('user-dialog-submit')).not.toHaveAttribute('aria-disabled'),
  )
const stepShown = () => screen.getByTestId('wizard-stepper').dataset['step']
/** Lets a request that should not have been sent be sent. */
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
const guarded = () => reloadGuard.mock.lastCall

/** A JUNIOR paid by bank, up to the press that creates him. */
async function fillJunior() {
  await waitFor(() => expect(http.get).toHaveBeenCalledWith('/finance/exchange-rate'))
  type('user-dialog-name', 'Дарина Ярошенко')
  type('user-dialog-email', 'daryna@example.com')
  press('wizard-next-btn')
  expect(stepShown()).toBe('2')
  if (pace.ms > 0) afterDoublePress()
  press('wizard-next-btn')
  expect(stepShown()).toBe('3')
  type('user-dialog-legal-full-name', 'Ярошенко Дарина Іванівна')
  type('amount-currency-amount-input', '1000')
  type('user-dialog-bank-recipient', 'Ярошенко Дарина')
  type('user-dialog-bank-iban', IBAN)
  type('user-dialog-bank-rnokpp', '1234567890')
}
async function createJunior() {
  await fillJunior()
  if (pace.ms > 0) afterDoublePress()
  press('user-dialog-submit')
}

/** Reachable, so not in a hidden step. */
const reachable = (testId: string) =>
  [...screen.queryAllByRole('textbox'), ...screen.queryAllByRole('combobox')].includes(
    screen.getByTestId(testId),
  )

describe('create steps', () => {
  it.each(['max-lg', 'pointer-coarse'])('every control is a finger target: %s', (where) => {
    open()
    expect(screen.getAllByRole('group')[0]).toHaveClass(
      `${where}:[&_input:not([type=range])]:h-11`,
      `${where}:[&_[role=combobox]]:h-11`,
      `${where}:[&_[role=radio]]:min-h-11`,
    )
  })

  it('«Далі» keeps the step until its fields are right, and focuses the first of them', async () => {
    open()
    expect(screen.queryByText('Email обов’язковий')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    press('wizard-next-btn')
    expect(stepShown()).toBe('1')
    const name = screen.getByTestId('user-dialog-name')
    await waitFor(() => expect(name).toHaveFocus())
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name).toHaveAccessibleName(/Ім’я та прізвище/)
    expect(name.getAttribute('aria-describedby')).toBeTruthy()

    // The message follows the typing.
    type('user-dialog-name', 'Дарина')
    expect(name).not.toHaveAttribute('aria-invalid')
    type('user-dialog-email', 'daryna@example.com')
    press('wizard-next-btn')
    expect(stepShown()).toBe('2')
    expect(http.post).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: /Роль і команда/ })).toHaveFocus()
  })

  it('a later step shows no message before its own press', async () => {
    open()
    type('user-dialog-name', 'Дарина')
    type('user-dialog-email', 'daryna@example.com')
    press('wizard-next-btn')
    press('wizard-next-btn')
    const legal = screen.getByTestId('user-dialog-legal-full-name')
    expect(legal).not.toHaveAttribute('aria-invalid')
    press('user-dialog-submit')
    expect(legal).toHaveAttribute('aria-invalid', 'true')
    expect(http.post).not.toHaveBeenCalled()
  })

  it('«Назад» keeps what was typed; there is none on the first step', async () => {
    open()
    expect(screen.queryByTestId('wizard-back-btn')).toBeNull()
    type('user-dialog-name', 'Дарина')
    type('user-dialog-email', 'daryna@example.com')
    press('wizard-next-btn')
    press('wizard-back-btn')
    expect(stepShown()).toBe('1')
    expect(screen.getByTestId('user-dialog-name')).toHaveValue('Дарина')
  })

  it('an earlier field broken on the way back sends the last press to its step', async () => {
    open()
    await fillJunior()
    type('user-dialog-email', '')
    press('user-dialog-submit')
    expect(stepShown()).toBe('1')
    await waitFor(() => expect(screen.getByTestId('user-dialog-email')).toHaveFocus())
    expect(http.post).not.toHaveBeenCalled()
  })

  it('a double press on «Далі» goes one step on', () => {
    pace.ms = 500
    open()
    type('user-dialog-name', 'Дарина Ярошенко')
    type('user-dialog-email', 'daryna@example.com')
    press('wizard-next-btn')
    press('wizard-next-btn')
    expect(stepShown()).toBe('2')
    expect(screen.queryByRole('alert')).toBeNull()
    afterDoublePress()
    press('wizard-next-btn')
    expect(stepShown()).toBe('3')
  })

  it('a senior without an HR and technical roles: the focus goes to the HR, the first of the two', async () => {
    const user = userEvent.setup()
    // The only HR would be picked already.
    const answer = http.get.getMockImplementation()!
    http.get.mockImplementation(async (url: string) =>
      url.startsWith('/users')
        ? {
            data: ['Ірина', 'Оксана'].map((displayName, at) => ({
              id: `hr-${at}`,
              role: 'HR',
              archivedAt: null,
              displayName,
              email: `hr${at}@example.com`,
            })),
          }
        : answer(url),
    )
    open()
    type('user-dialog-name', 'Дарина Ярошенко')
    type('user-dialog-email', 'daryna@example.com')
    press('wizard-next-btn')
    await user.click(screen.getByTestId('user-dialog-role-trigger'))
    await user.click(await screen.findByRole('option', { name: 'Сеньйор' }))
    const add = await screen.findByTestId('user-dialog-hr-add-trigger')
    press('wizard-next-btn')
    await waitFor(() => expect(add).toHaveFocus())
    expect(add).toHaveAttribute('aria-invalid', 'true')
  })

  it('a double press on «Далі» does not create the user from a step that is filled already', async () => {
    open()
    await fillJunior()
    press('wizard-back-btn')
    expect(stepShown()).toBe('2')
    pace.ms = 500
    afterDoublePress()
    press('wizard-next-btn')
    expect(stepShown()).toBe('3')
    press('user-dialog-submit')
    await settle()
    expect(http.post).not.toHaveBeenCalled()
    afterDoublePress()
    press('user-dialog-submit')
    await waitFor(() => expect(http.post).toHaveBeenCalledOnce())
  })

  it('a held ⌘↵ or Ctrl+↵ is one press', () => {
    open()
    type('user-dialog-name', 'Дарина')
    type('user-dialog-email', 'daryna@example.com')
    const field = screen.getByTestId('user-dialog-name')
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true, metaKey: true, repeat: true })
    expect(stepShown()).toBe('1')
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true, metaKey: true })
    expect(stepShown()).toBe('2')
  })

  it('⌘↵ or Ctrl+↵ is «Далі»; a plain Enter and one that ends a composition are not', () => {
    open()
    type('user-dialog-name', 'Дарина')
    type('user-dialog-email', 'daryna@example.com')
    const field = screen.getByTestId('user-dialog-name')
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true, metaKey: true, isComposing: true })
    expect(stepShown()).toBe('1')
    fireEvent.keyDown(field, { key: 'a', ctrlKey: true, metaKey: true })
    expect(stepShown()).toBe('1')
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true, metaKey: true })
    expect(stepShown()).toBe('2')
  })
})

describe('what each step shows', () => {
  const shown = () => ({
    1: reachable('user-dialog-name'),
    2: reachable('user-dialog-role-trigger'),
    3: reachable('user-dialog-legal-full-name'),
  })

  it('one step at a time', async () => {
    open()
    expect(shown()).toEqual({ 1: true, 2: false, 3: false })
    type('user-dialog-name', 'Дарина Ярошенко')
    type('user-dialog-email', 'daryna@example.com')
    press('wizard-next-btn')
    expect(shown()).toEqual({ 1: false, 2: true, 3: false })
    expect(screen.queryByTestId('user-dialog-drop-note')).toBeNull()
    press('wizard-next-btn')
    expect(shown()).toEqual({ 1: false, 2: false, 3: true })
    expect(screen.getByTestId('user-dialog-submit')).toHaveAttribute('data-track', 'user-create')
  })

  it('a MANAGER viewer has one page, and no way back after a refusal', async () => {
    session.user = { id: 'm-1', role: 'MANAGER' }
    open()
    expect(screen.queryByTestId('wizard-stepper')).toBeNull()
    expect(shown()).toEqual({ 1: true, 2: true, 3: true })
    press('user-dialog-submit')
    expect(screen.getByTestId('user-dialog-name')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByTestId('wizard-back-btn')).toBeNull()
  })

  it('the way out is «Скасувати» until something was sent', async () => {
    open()
    expect(screen.getByTestId('user-dialog-cancel')).toHaveTextContent('Скасувати')
    http.post.mockRejectedValueOnce(refused(403, 'FORBIDDEN'))
    await createJunior()
    await screen.findByTestId('user-create-failed')
    expect(screen.getByTestId('user-dialog-cancel')).toHaveTextContent('Закрити')
  })
})

describe('a page reload', () => {
  it('waits for a changed form, and only while it is open', () => {
    const { again } = open()
    expect(guarded()).toEqual([false, 'dirty-form'])
    type('user-dialog-name', 'Дарина')
    expect(guarded()).toEqual([true, 'dirty-form'])
    again({ open: false } as Partial<UserDialogProps>)
    expect(guarded()).toEqual([false, 'dirty-form'])
  })
})

describe('the POST and its result', () => {
  it('one POST on the last step; the button keeps its label and refuses a second press', async () => {
    let answer!: (v: unknown) => void
    http.post.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const { onClose } = open()
    await createJunior()
    const submit = screen.getByTestId('user-dialog-submit')
    await waitFor(() => expect(submit).toHaveAttribute('aria-busy', 'true'))
    expect(submit).toHaveTextContent('Створити користувача')
    expect(submit).toHaveAttribute('aria-disabled', 'true')
    // Held, not disabled: the focus stays in the form (DS-M-4).
    expect(screen.getByTestId('user-dialog-email')).toBeEnabled()
    expect(screen.getByTestId('form-fields')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('user-dialog-cancel')).toHaveTextContent('Закрити')
    expect(within(screen.getByRole('dialog')).getByRole('status')).toHaveTextContent('Створюємо')
    press('user-dialog-submit')
    press('wizard-back-btn')
    expect(stepShown()).toBe('3')
    expect(onClose).not.toHaveBeenCalled()
    expect(http.post).toHaveBeenCalledTimes(1)
    expect(http.post).toHaveBeenCalledWith(
      '/users',
      expect.objectContaining({
        email: 'daryna@example.com',
        role: 'JUNIOR',
        monthlySalary: 1000,
        locale: 'uk',
        paymentMethod: 'BANK_UAH_FOP',
      }),
    )

    await act(async () => answer({ data: { id: CONTRACT.userId } }))
    const result = await screen.findByTestId('user-create-result')
    expect(result).toHaveTextContent('Користувача створено')
    expect(result).toHaveTextContent('Дарина Ярошенко')
    expect(result).toHaveTextContent('daryna@example.com')
    expect(result.textContent).toMatch(/1\s?000/)
    expect(result).toHaveTextContent('Не додано')
    expect(within(screen.getByRole('dialog')).getByRole('status')).toBeEmptyDOMElement()
    expect(guarded()).toEqual([false, 'dirty-form'])
    // No contract row is made until it is asked for.
    expect(http.get.mock.calls.some(([url]) => String(url).endsWith('/contract'))).toBe(false)
    press('user-create-done')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('refreshes the lists that show users', async () => {
    const { client } = open()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    await createJunior()
    await screen.findByTestId('user-create-result')
    expect(invalidate.mock.calls.map(([f]) => f?.queryKey?.[0])).toEqual([
      'users-admin',
      'users',
      'teams',
      'projects',
    ])
  })

  it('the result closes without a question', async () => {
    const { onClose } = open()
    await createJunior()
    await screen.findByTestId('user-create-result')
    press('dialog-close')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('user-dialog-leave')).toBeNull()
  })

  it('DROP: «Створити дропа», then his team opens', async () => {
    http.post.mockResolvedValue({ data: { user: { id: 'd1' }, teamId: 't1' } })
    const user = userEvent.setup()
    const { onClose } = open()
    type('user-dialog-name', 'Тарас Савчук')
    type('user-dialog-email', 'taras@example.com')
    press('wizard-next-btn')
    await user.click(screen.getByTestId('user-dialog-role-trigger'))
    await user.click(await screen.findByRole('option', { name: /Дроп/ }))
    await screen.findByTestId(`user-dialog-hr-chip-${HR}`)
    expect(screen.getByTestId('user-dialog-drop-note')).toHaveTextContent(
      'Для дропа не зберігаються особистий email і мова інтерфейсу з кроку «Особа». Якщо обрати іншу роль, вони повернуться.',
    )
    press('wizard-next-btn')
    type('user-dialog-legal-full-name', 'Савчук Тарас Іванович')
    type('user-dialog-bank-recipient', 'Савчук Тарас')
    type('user-dialog-bank-iban', IBAN)
    type('user-dialog-bank-rnokpp', '1234567890')
    expect(screen.getByTestId('user-dialog-submit')).toHaveTextContent('Створити дропа')
    press('user-dialog-submit')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(http.post).toHaveBeenCalledWith('/users/drops', expect.objectContaining({ hrIds: [HR] }))
    expect(said()).toEqual(['Дропа створено'])
    expect(navigate).toHaveBeenCalledWith({
      to: '/team/$teamId',
      params: { teamId: 't1' },
      ignoreBlocker: true,
    })
    expect(screen.queryByTestId('user-create-result')).toBeNull()
  })
})

describe('a create that failed', () => {
  it('the email is taken: only another email goes on, and everything else is kept', async () => {
    http.post.mockRejectedValueOnce(refused(409, 'USER_EMAIL_EXISTS'))
    open()
    await createJunior()
    const alert = await screen.findByTestId('user-create-email-taken')
    expect(alert).toHaveTextContent('daryna@example.com')
    expect(alert).toHaveFocus()
    expect(screen.queryByTestId('user-dialog-submit')).toBeNull()
    press('user-create-other-email')
    expect(stepShown()).toBe('1')
    const email = screen.getByTestId('user-dialog-email')
    expect(email).toHaveValue('')
    await waitFor(() => expect(email).toHaveFocus())
    expect(screen.queryByTestId('user-create-email-taken')).toBeNull()
    expect(email).not.toHaveAttribute('aria-invalid')
    expect(screen.getByTestId('user-dialog-name')).toHaveValue('Дарина Ярошенко')
    expect(screen.getByTestId('user-dialog-bank-iban')).toHaveValue(IBAN)
  })

  it('the alert about an email goes with that email', async () => {
    http.post.mockRejectedValueOnce(refused(409, 'USER_EMAIL_EXISTS'))
    open()
    await createJunior()
    await screen.findByTestId('user-create-email-taken')
    type('user-dialog-email', 'other@example.com')
    expect(screen.queryByTestId('user-create-email-taken')).toBeNull()
    expect(screen.getByTestId('user-dialog-submit')).toBeInTheDocument()
  })

  it.each(['EMAIL_TAKEN_BY_ANOTHER_USER', 'EMAIL_ALREADY_IN_USE'])(
    '%s: names the addresses that were sent',
    async (code) => {
      http.post.mockRejectedValueOnce(refused(409, code))
      open()
      type('user-dialog-personal-email', 'own@example.com')
      await createJunior()
      const alert = await screen.findByTestId('user-create-address-taken')
      expect(alert).toHaveTextContent('daryna@example.com або особистий email own@example.com')
      type('user-dialog-personal-email', '')
      expect(screen.queryByTestId('user-create-address-taken')).toBeNull()
    },
  )

  it('a taken address with a personal email: the user can be created without it', async () => {
    http.post.mockRejectedValueOnce(refused(409, 'EMAIL_TAKEN_BY_ANOTHER_USER'))
    open()
    type('user-dialog-personal-email', 'daryna.home@example.com')
    await createJunior()
    await screen.findByTestId('user-create-without-personal')
    press('user-create-without-personal')
    await screen.findByTestId('user-create-result')
    const [first, second] = http.post.mock.calls.map((call) => call[1])
    expect(first).toMatchObject({ personalEmail: 'daryna.home@example.com' })
    const { personalEmail: _, ...rest } = first
    expect(second).toEqual(rest)
  })

  it('a taken address with no personal email offers only another email', async () => {
    http.post.mockRejectedValueOnce(refused(409, 'EMAIL_TAKEN_BY_ANOTHER_USER'))
    open()
    await createJunior()
    await screen.findByTestId('user-create-other-email')
    expect(screen.queryByTestId('user-create-without-personal')).toBeNull()
    expect(screen.getByTestId('user-create-address-taken')).toHaveTextContent(
      'Нічого не створено. daryna@example.com уже використовує інший користувач. Введене залишилось у формі.',
    )
    expect(
      within(screen.getByTestId('user-create-address-taken')).getAllByRole('button'),
    ).toHaveLength(1)
  })

  it('a refusal that is not about an address stays while the addresses change', async () => {
    http.post.mockRejectedValueOnce(refused(403, 'FORBIDDEN'))
    open()
    await createJunior()
    await screen.findByTestId('user-create-failed')
    type('user-dialog-email', 'other@example.com')
    expect(screen.getByTestId('user-create-failed')).toBeInTheDocument()
  })

  it('a repeat that could not ask who is signed in: nothing was created', async () => {
    http.post.mockRejectedValueOnce(refused(403, 'FORBIDDEN'))
    open()
    await createJunior()
    await screen.findByTestId('user-create-failed')
    sameUser.mockRejectedValueOnce(NO_ANSWER)
    press('user-dialog-submit')
    await waitFor(() =>
      expect(screen.getByTestId('user-create-failed')).toHaveTextContent(
        'Не вдалося створити користувачаПеревірка не вдалася. Спробуйте ще раз. Нічого не створено, введене залишилось у формі.',
      ),
    )
    expect(http.post).toHaveBeenCalledTimes(1)
  })

  it('without a connection it says that nothing was sent, also for the next press', async () => {
    http.post.mockRejectedValue(NO_ANSWER)
    open()
    await fillJunior()
    act(() => onlineManager.setOnline(false))
    for (let time = 0; time < 2; time++) {
      press('user-dialog-submit')
      await waitFor(() =>
        expect(screen.getByTestId('user-create-failed')).toHaveTextContent(
          'Немає з’єднання, нічого не надіслано.',
        ),
      )
      await settle()
    }
    expect(screen.queryByTestId('user-create-unknown')).toBeNull()
    expect(http.post).not.toHaveBeenCalled()
  })

  it('a lost answer, then no connection: the first one may still have created the user', async () => {
    http.post.mockRejectedValueOnce(NO_ANSWER)
    open()
    await createJunior()
    await screen.findByTestId('user-create-unknown')
    act(() => onlineManager.setOnline(false))
    sameUser.mockRejectedValueOnce(NO_ANSWER)
    press('user-create-retry')
    await waitFor(() => expect(sameUser).toHaveBeenCalledOnce())
    await settle()
    expect(screen.getByTestId('user-create-unknown')).toBeInTheDocument()
    expect(screen.queryByTestId('user-create-failed')).toBeNull()
    expect(http.post).toHaveBeenCalledOnce()
  })

  it.each([
    ['FORBIDDEN_INSUFFICIENT_ROLE', 403, 'Недостатньо прав для виконання цієї дії'],
    ['MANAGER_ASSIGN_NOT_A_MANAGER', 400, 'Обрана людина не є активним менеджером'],
  ])(
    'a refusal with %s is said in the form, which keeps what was typed',
    async (code, status, text) => {
      http.post.mockRejectedValueOnce(refused(status, code))
      open()
      await createJunior()
      expect(await screen.findByTestId('user-create-failed')).toHaveTextContent(text)
      press('user-dialog-submit')
      await waitFor(() => expect(http.post).toHaveBeenCalledTimes(2))
      expect(http.post.mock.calls[1]?.[1]).toEqual(http.post.mock.calls[0]?.[1])
    },
  )

  it('a refusal without a reason: a general one', async () => {
    http.post.mockRejectedValueOnce(WORDLESS)
    open()
    await createJunior()
    expect(await screen.findByTestId('user-create-failed')).toHaveTextContent(
      'Не вдалося створити користувачаСервер відхилив запит. Нічого не створено, введене залишилось у формі.',
    )
  })

  describe('a DROP', () => {
    async function createDrop() {
      const user = userEvent.setup()
      open()
      type('user-dialog-name', 'Тарас Савчук')
      type('user-dialog-email', 'taras@example.com')
      type('user-dialog-personal-email', 'own@example.com')
      press('wizard-next-btn')
      await user.click(screen.getByTestId('user-dialog-role-trigger'))
      await user.click(await screen.findByRole('option', { name: /Дроп/ }))
      await screen.findByTestId(`user-dialog-hr-chip-${HR}`)
      press('wizard-next-btn')
      type('user-dialog-legal-full-name', 'Савчук Тарас Іванович')
      type('user-dialog-bank-recipient', 'Савчук Тарас')
      type('user-dialog-bank-iban', IBAN)
      type('user-dialog-bank-rnokpp', '1234567890')
      press('user-dialog-submit')
    }

    it.each([
      ['user-create-unknown', NO_ANSWER, 'Невідомо, чи дропа створено'],
      ['user-create-failed', refused(403, 'FORBIDDEN'), 'Не вдалося створити дропа'],
    ])('%s is about a drop', async (testId, error, title) => {
      http.post.mockRejectedValueOnce(error)
      await createDrop()
      expect(await screen.findByTestId(testId)).toHaveTextContent(title)
    })

    it('a taken address: his personal email was not sent, so it is not named', async () => {
      http.post.mockRejectedValueOnce(refused(409, 'EMAIL_TAKEN_BY_ANOTHER_USER'))
      await createDrop()
      const alert = await screen.findByTestId('user-create-address-taken')
      expect(alert).toHaveTextContent('taras@example.com')
      expect(alert).not.toHaveTextContent('own@example.com')
      expect(screen.queryByTestId('user-create-without-personal')).toBeNull()
    })
  })

  it('created without the personal email, refused again: the alert names one address', async () => {
    http.post.mockRejectedValue(refused(409, 'EMAIL_TAKEN_BY_ANOTHER_USER'))
    open()
    type('user-dialog-personal-email', 'daryna.home@example.com')
    await createJunior()
    await screen.findByTestId('user-create-without-personal')
    press('user-create-without-personal')
    await waitFor(() => expect(http.post).toHaveBeenCalledTimes(2))
    const alert = await screen.findByTestId('user-create-address-taken')
    await waitFor(() => expect(alert).not.toHaveTextContent('daryna.home@example.com'))
    http.post.mockResolvedValue({ data: { id: CONTRACT.userId } })
  })

  it('another refusal: its reason, and the form can be sent again', async () => {
    http.post.mockRejectedValueOnce(refused(403, 'FORBIDDEN'))
    const { onClose } = open()
    await createJunior()
    expect(await screen.findByTestId('user-create-failed')).toHaveTextContent('Нічого не створено')
    expect(screen.getByTestId('user-dialog-email')).toBeEnabled()
    press('user-dialog-submit')
    await screen.findByTestId('user-create-result')
    expect(http.post).toHaveBeenCalledTimes(2)
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each([
    ['no answer', NO_ANSWER],
    ['a 500', refused(500, 'INTERNAL')],
  ])('%s: the form is locked and the same request can be sent again', async (_, error) => {
    http.post.mockRejectedValueOnce(error)
    open()
    await createJunior()
    expect(await screen.findByTestId('user-create-unknown')).toHaveTextContent(
      'Невідомо, чи користувача створено',
    )
    expect(screen.getByTestId('user-dialog-email')).toBeDisabled()
    press('user-create-retry')
    await screen.findByTestId('user-create-result')
    expect(http.post.mock.calls[1]).toEqual(http.post.mock.calls[0])
  })

  it('a resend answered «email exists» is a fact, not a failure: the list shows who it is', async () => {
    http.post.mockRejectedValueOnce(NO_ANSWER)
    http.post.mockRejectedValueOnce(refused(409, 'USER_EMAIL_EXISTS'))
    const { onClose } = open()
    await createJunior()
    await screen.findByTestId('user-create-unknown')
    press('user-create-retry')
    const notice = await screen.findByTestId('user-create-exists')
    expect(notice).toHaveAttribute('role', 'status')
    expect(notice).toHaveTextContent('Користувач з email daryna@example.com уже є в списку.')
    expect(screen.queryByTestId('wizard-back-btn')).toBeNull()
    expect(screen.getByTestId('user-dialog-email')).toBeDisabled()
    expect(guarded()).toEqual([false, 'dirty-form'])
    press('user-create-show-in-list')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith({
      to: '/users',
      search: { q: 'daryna@example.com', status: 'all' },
    })
  })

  it('the second press on «Створити» does not press «Інший email» in its place', async () => {
    pace.ms = 500
    http.post.mockRejectedValueOnce(refused(409, 'USER_EMAIL_EXISTS'))
    open()
    await createJunior()
    await screen.findByTestId('user-create-email-taken')
    press('user-create-other-email')
    expect(screen.getByTestId('user-create-email-taken')).toBeInTheDocument()
    afterDoublePress()
    press('user-create-other-email')
    expect(screen.queryByTestId('user-create-email-taken')).toBeNull()
  })

  it('the second press on «Повторити» does not press «Показати в списку» in its place', async () => {
    pace.ms = 500
    http.post.mockRejectedValueOnce(NO_ANSWER)
    http.post.mockRejectedValueOnce(refused(409, 'USER_EMAIL_EXISTS'))
    const { onClose } = open()
    await createJunior()
    await screen.findByTestId('user-create-unknown')
    afterDoublePress()
    press('user-create-retry')
    await screen.findByTestId('user-create-exists')
    press('user-create-show-in-list')
    expect(onClose).not.toHaveBeenCalled()
    afterDoublePress()
    press('user-create-show-in-list')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('leaving while the outcome is unknown says so', async () => {
    http.post.mockRejectedValueOnce(NO_ANSWER)
    const { onClose } = open()
    await createJunior()
    await screen.findByTestId('user-create-unknown')
    press('dialog-close')
    const card = await screen.findByTestId('user-dialog-leave')
    expect(card).toHaveTextContent('Закрити форму?')
    expect(card).toHaveTextContent('daryna@example.com')
    press('user-dialog-leave-act')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

/** The half second in which a second press of the same double press is not taken. */
function afterDoublePress() {
  const ahead = Date.now() - realNow.call(Date) + 500
  vi.spyOn(Date, 'now').mockImplementation(() => realNow.call(Date) + ahead)
}

describe('the contract of the created user', () => {
  async function onContract() {
    const view = open()
    await createJunior()
    await screen.findByTestId('user-create-result')
    afterDoublePress()
    http.post.mockClear()
    press('user-create-add-contract')
    afterDoublePress()
    return view
  }

  // DS-M-6: «Зберегти чернетку» comes under the pointer that pressed «Додати контракт».
  it.each(['user-create-add-contract', 'user-create-done'])(
    'the second press on «Створити користувача» does not press %s',
    async (next) => {
      pace.ms = 500
      const { onClose } = open()
      await createJunior()
      await screen.findByTestId('user-create-result')
      press(next)
      expect(onClose).not.toHaveBeenCalled()
      expect(screen.getByTestId('user-create-result')).toBeInTheDocument()
    },
  )

  it('a double press on «Додати контракт» only opens the step, with the focus on its title', async () => {
    pace.ms = 500
    const { onClose } = open()
    await createJunior()
    await screen.findByTestId('user-create-result')
    afterDoublePress()
    http.post.mockClear()
    press('user-create-add-contract')
    press('wizard-save-draft-btn')
    press('wizard-mark-ready-btn')
    expect(onClose).not.toHaveBeenCalled()
    expect(http.post).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: /^Контракт/ })).toHaveFocus()
    afterDoublePress()
    await screen.findByTestId('editor')
    press('wizard-save-draft-btn')
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })

  // R3-CR-M-1: the primary of the step lies under the way back of the question about leaving.
  it.each(['wizard-save-draft-btn', 'wizard-mark-ready-btn'])(
    'the second tap on «Залишитися» does not press %s',
    async (write) => {
      pace.ms = 500
      const { onClose } = await onContract()
      fireEvent.change(await screen.findByTestId('editor'), { target: { value: 'Новий текст' } })
      press('dialog-close')
      await screen.findByTestId('user-dialog-leave-safe')
      afterDoublePress()
      press('user-dialog-leave-safe')
      press(write)
      await waitFor(() => expect(screen.queryByTestId('user-dialog-leave')).toBeNull())
      expect(http.patch).not.toHaveBeenCalled()
      expect(http.post).not.toHaveBeenCalled()
      afterDoublePress()
      press(write)
      await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
      expect(http.patch).toHaveBeenCalledOnce()
    },
  )

  it('«Позначити готовим» saves a changed text first', async () => {
    const { onClose } = await onContract()
    fireEvent.change(await screen.findByTestId('editor'), { target: { value: 'Новий текст' } })
    press('wizard-mark-ready-btn')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    const path = `/users/${CONTRACT.userId}/contract`
    expect(http.patch).toHaveBeenCalledWith(path, { bodyMarkdown: 'Новий текст' })
    expect(http.post).toHaveBeenCalledWith(`${path}/ready`)
    expect(said()).toEqual(['Користувача створено, контракт готовий до підписання'])
  })

  it('«Зберегти чернетку» with an untouched text sends nothing', async () => {
    const { onClose } = await onContract()
    await screen.findByTestId('editor')
    press('wizard-save-draft-btn')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(http.patch).not.toHaveBeenCalled()
    expect(http.post).not.toHaveBeenCalled()
    expect(said()).toEqual(['Користувача створено, контракт збережено як чернетку'])
  })

  it('neither ending works before the text is there', async () => {
    contractAnswer = () => new Promise(() => {})
    await onContract()
    await screen.findByTestId('user-contract-loading')
    press('wizard-mark-ready-btn')
    await settle()
    press('wizard-save-draft-btn')
    await settle()
    expect(http.post).not.toHaveBeenCalled()
    expect(said()).toEqual([])
  })

  it.each([
    ['wizard-mark-ready-btn', 'wizard-save-draft-btn'],
    ['wizard-save-draft-btn', 'wizard-mark-ready-btn'],
  ])('%s is the one that waits, and the text is locked', async (pressed, other) => {
    await onContract()
    fireEvent.change(await screen.findByTestId('editor'), { target: { value: 'Новий текст' } })
    expect(guarded()).toEqual([true, 'dirty-form'])
    expect(screen.getByTestId('editor')).not.toHaveAttribute('readonly')
    http.patch.mockReturnValue(new Promise(() => {}))
    press(pressed)
    await waitFor(() => expect(screen.getByTestId(pressed)).toHaveAttribute('aria-busy', 'true'))
    expect(screen.getByTestId(other)).not.toHaveAttribute('aria-busy')
    expect(screen.getByTestId(other)).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('editor')).toHaveAttribute('readonly')
    expect(within(screen.getByRole('dialog')).getByRole('status')).toHaveTextContent('Зберігаємо')
  })

  it('an untouched text closes without a question, by «Закрити»', async () => {
    const { onClose } = await onContract()
    await screen.findByTestId('editor')
    expect(guarded()).toEqual([false, 'dirty-form'])
    press('dialog-close')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a refusal without a reason still says what to do', async () => {
    await onContract()
    fireEvent.change(await screen.findByTestId('editor'), { target: { value: 'Новий текст' } })
    http.patch.mockRejectedValueOnce(WORDLESS)
    press('wizard-mark-ready-btn')
    expect(await screen.findByTestId('user-contract-save-failed')).toHaveTextContent(
      'Не вдалося зберегти контрактТекст залишився в редакторі. Спробуйте ще раз.',
    )
    http.post.mockRejectedValueOnce(WORDLESS)
    press('wizard-mark-ready-btn')
    expect(await screen.findByTestId('user-contract-ready-failed')).toHaveTextContent(
      'Не вдалося позначити контракт готовим до підписанняТекст збережено як чернетку. Спробуйте ще раз.',
    )
  })

  it('a failed save keeps the text; a failed «ready» says the draft is saved', async () => {
    const { onClose } = await onContract()
    fireEvent.change(await screen.findByTestId('editor'), { target: { value: 'Новий текст' } })
    http.patch.mockRejectedValueOnce(refused(403, 'FORBIDDEN'))
    press('wizard-mark-ready-btn')
    expect(await screen.findByTestId('user-contract-save-failed')).toBeInTheDocument()
    expect(http.post).not.toHaveBeenCalled()
    expect(screen.getByTestId('editor')).toHaveValue('Новий текст')
    http.post.mockRejectedValueOnce(refused(403, 'FORBIDDEN'))
    press('wizard-mark-ready-btn')
    expect(await screen.findByTestId('user-contract-ready-failed')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('no answer twice: each time a question, and a check in between', async () => {
    await onContract()
    fireEvent.change(await screen.findByTestId('editor'), { target: { value: 'Новий текст' } })
    http.patch.mockRejectedValue(NO_ANSWER)
    press('wizard-save-draft-btn')
    await screen.findByTestId('user-contract-unknown')
    contractAnswer = () => Promise.reject(NO_ANSWER)
    press('user-dialog-check')
    await waitFor(() =>
      expect(screen.getByTestId('user-contract-unknown')).toHaveTextContent('Перевірка не вдалася'),
    )
    contractAnswer = async () => ({ data: CONTRACT })
    later()
    press('user-dialog-check')
    expect(await screen.findByTestId('user-contract-save-failed')).toHaveFocus()
    press('wizard-save-draft-btn')
    expect(await screen.findByTestId('user-contract-unknown')).toHaveFocus()
    http.patch.mockReset()
  })

  it('a failed save can be left', async () => {
    const { onClose } = await onContract()
    fireEvent.change(await screen.findByTestId('editor'), { target: { value: 'Новий текст' } })
    http.patch.mockRejectedValueOnce(refused(403, 'FORBIDDEN'))
    press('wizard-save-draft-btn')
    await screen.findByTestId('user-contract-save-failed')
    press('dialog-close')
    press('user-dialog-leave-act')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(writes()).toEqual([])
    expect(screen.getByTestId('user-contract-save-failed')).toBeInTheDocument()
  })

  it('no template for the role: the result says so, with «Готово» only', async () => {
    contractAnswer = () => Promise.reject(refused(404, 'CONTRACT_TEMPLATE_MISSING'))
    await onContract()
    expect(await screen.findByText(/немає активного шаблону/)).toBeInTheDocument()
    expect(screen.getByTestId('user-create-done')).toBeInTheDocument()
    expect(screen.queryByTestId('user-create-add-contract')).toBeNull()
    expect(screen.queryByTestId('wizard-back-btn')).toBeNull()
  })

  const FINAL =
    'Контракт уже не чернетка, тому змінити його текст не можна. Щоб внести правки, поверніть контракт у чернетку в профілі.'

  it('a contract that is no draft any more is only read, says why and has nothing to save', async () => {
    contractAnswer = async () => ({ data: { ...CONTRACT, status: 'READY_TO_SIGN' } })
    const { onClose } = await onContract()
    expect(await screen.findByTestId('editor')).toHaveAttribute('readonly')
    expect(screen.getByText(FINAL)).toBeInTheDocument()
    expect(screen.getByText('Текст контракту')).toBeInTheDocument()
    expect(screen.queryByText(/Чернетку можна доробити/)).toBeNull()
    expect(screen.queryByTestId('wizard-save-draft-btn')).toBeNull()
    expect(screen.queryByTestId('wizard-mark-ready-btn')).toBeNull()
    expect(screen.queryByTestId('user-create-add-contract')).toBeNull()
    press('user-create-done')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(said()).toEqual([])
  })

  it('a draft has no such words', async () => {
    await onContract()
    await screen.findByTestId('editor')
    expect(screen.queryByText(FINAL)).toBeNull()
    expect(screen.getByText(/Чернетку можна доробити/)).toBeInTheDocument()
  })

  it('made ready by somebody else with another text: the check says so and keeps the typed one', async () => {
    const { onClose, client } = await onContract()
    client.setQueryData(['projects'], [])
    fireEvent.change(await screen.findByTestId('editor'), { target: { value: 'Новий текст' } })
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    press('wizard-mark-ready-btn')
    await screen.findByTestId('user-contract-unknown')
    contractAnswer = async () => ({ data: { ...CONTRACT, status: 'READY_TO_SIGN' } })
    later()
    press('user-dialog-check')
    await waitFor(() =>
      expect(screen.getByTestId('user-contract-save-failed')).toHaveTextContent(
        'Не вдалося зберегти контрактКонтракт уже готовий з іншим текстом. Ваш текст залишився в редакторі.',
      ),
    )
    expect(onClose).not.toHaveBeenCalled()
    expect(said()).toEqual([])
    expect(screen.getByTestId('editor')).toHaveValue('Новий текст')
    expect(screen.getByText('Ваш незбережений текст')).toBeInTheDocument()
    expect(screen.getByText(FINAL)).toBeInTheDocument()
    // Only the contract is read again.
    expect(client.getQueryState(['projects'])?.isInvalidated).toBe(false)
    press('user-create-done')
    expect(await screen.findByTestId('user-dialog-leave')).toBeInTheDocument()
  })

  it('a contract that did not load can be asked for again', async () => {
    contractAnswer = () => Promise.reject(NO_ANSWER)
    await onContract()
    await screen.findByTestId('user-contract-load-failed')
    contractAnswer = async () => ({ data: CONTRACT })
    press('user-contract-retry')
    expect(await screen.findByTestId('editor')).toHaveValue('Договір')
  })

  it('leaving an edited text asks; an untouched one does not', async () => {
    const { onClose } = await onContract()
    fireEvent.change(await screen.findByTestId('editor'), { target: { value: 'Новий текст' } })
    press('dialog-close')
    expect(await screen.findByTestId('user-dialog-leave')).toHaveTextContent(
      'Користувача вже створено',
    )
    press('user-dialog-leave-safe')
    fireEvent.change(screen.getByTestId('editor'), { target: { value: 'Договір' } })
    press('dialog-close')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

// H-5: the Teams page unmounts a closed form, and only the ADMIN's page has the banners.
describe('a MANAGER creates', () => {
  it('the form stays while the request runs, and shows its failure', async () => {
    session.user = { id: 'm-1', role: 'MANAGER' }
    let fail!: (reason: unknown) => void
    http.post.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    const { onClose } = open()
    await waitFor(() => expect(http.get).toHaveBeenCalledWith('/finance/exchange-rate'))
    type('user-dialog-name', 'Дарина Ярошенко')
    type('user-dialog-email', 'daryna@example.com')
    type('user-dialog-legal-full-name', 'Ярошенко Дарина Іванівна')
    type('amount-currency-amount-input', '1000')
    press('user-dialog-submit')
    await waitFor(() => expect(http.post).toHaveBeenCalledOnce())
    expect(screen.getByTestId('user-dialog-cancel')).toHaveAttribute('aria-disabled', 'true')
    press('dialog-close')
    fireEvent.keyDown(screen.getByTestId('user-dialog-name'), { key: 'Escape' })
    await settle()
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => fail(refused(403, 'FORBIDDEN')))
    expect(await screen.findByTestId('user-create-failed')).toBeInTheDocument()
    press('user-dialog-cancel')
    fireEvent.click(await screen.findByTestId('user-dialog-leave-act'))
    expect(onClose).toHaveBeenCalledOnce()
  })
})

describe('leaving', () => {
  it('an untouched form closes at once', () => {
    const { onClose } = open()
    press('user-dialog-cancel')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a typed form asks: «Залишитися» keeps it, «Вийти» loses it', async () => {
    const failed = vi.fn()
    window.addEventListener('error', failed)
    const { onClose } = open()
    type('user-dialog-name', 'Дарина')
    press('user-dialog-cancel')
    const card = await screen.findByTestId('user-dialog-leave')
    expect(card).toHaveTextContent('Користувача не створено. Введені дані буде втрачено.')
    expect(within(card).getByTestId('user-dialog-leave-safe')).toHaveFocus()
    press('user-dialog-leave-safe')
    await waitFor(() => expect(screen.queryByTestId('user-dialog-leave')).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('user-dialog-name')).toHaveValue('Дарина')
    press('user-dialog-cancel')
    fireEvent.click(await screen.findByTestId('user-dialog-leave-act'))
    expect(onClose).toHaveBeenCalledTimes(1)
    window.removeEventListener('error', failed)
    expect(failed).not.toHaveBeenCalled()
  })

  it('every open is a fresh form', () => {
    const { again } = open()
    type('user-dialog-name', 'Дарина')
    again({ open: false } as Partial<UserDialogProps>)
    again({ open: true } as Partial<UserDialogProps>)
    expect(screen.getByTestId('user-dialog-name')).toHaveValue('')
  })

  it('never opened: nothing is mounted and nothing is asked', () => {
    open({ open: false } as Partial<UserDialogProps>)
    expect(http.get).not.toHaveBeenCalled()
  })
})

describe('edit', () => {
  const openEdit = (over: Partial<UserDialogProps> = {}) =>
    open({ mode: 'edit', user: OLEH, open: undefined, ...over } as Partial<UserDialogProps>)
  const ready = () => screen.findByTestId('user-dialog-bank-iban')

  it('waits for the full profile: the list row is shown, but cannot be saved', async () => {
    let answer!: (v: unknown) => void
    profileAnswer = () => new Promise((resolve) => (answer = resolve))
    openEdit()
    expect(screen.getByTestId('user-dialog-name')).toHaveValue('Олег Ткач')
    expect(screen.getByTestId('user-edit-loading')).toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-submit')).toHaveAttribute('aria-disabled', 'true')
    press('user-dialog-submit')
    expect(http.patch).not.toHaveBeenCalled()
    await act(async () => answer({ data: { user: OLEH_FULL, permissions: {}, data: {} } }))
    expect(await ready()).toHaveValue(IBAN)
    expect(screen.queryByTestId('user-edit-loading')).toBeNull()
  })

  it('without a connection a save says that nothing was sent', async () => {
    http.patch.mockRejectedValue(NO_ANSWER)
    openEdit()
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    act(() => onlineManager.setOnline(false))
    press('user-dialog-submit')
    expect(await screen.findByText(/Немає з’єднання, нічого не надіслано/)).toBeInTheDocument()
    expect(http.patch).not.toHaveBeenCalled()
  })

  it('a profile that did not load can be asked for again', async () => {
    profileAnswer = () => Promise.reject(NO_ANSWER)
    openEdit()
    await screen.findByTestId('user-edit-load-failed')
    profileAnswer = async () => ({ data: { user: OLEH_FULL, permissions: {}, data: {} } })
    press('user-edit-retry-load')
    expect(await ready()).toHaveValue(IBAN)
    expect(screen.queryByTestId('user-edit-load-failed')).toBeNull()
  })

  // CR-M-1 (PR #1857): a pick made before the teams came was dropped, and the form said «saved».
  it('the HR of a senior waits for his team; a pick then goes with the save', async () => {
    const senior = { ...OLEH_FULL, role: 'SENIOR', technicalRoles: ['FRONTEND_ENGINEER'] }
    profileAnswer = async () => ({ data: { user: senior, permissions: {}, data: {} } })
    const answers: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = []
    const others = http.get.getMockImplementation() as (url: string) => Promise<unknown>
    http.get.mockImplementation((url: string) =>
      url === '/teams?archived=all'
        ? new Promise((resolve, reject) => answers.push({ resolve, reject }))
        : others(url),
    )
    openEdit({ user: senior as never })
    expect(await screen.findByTestId('user-dialog-hr-loading')).toBeInTheDocument()
    await loaded()
    // DS-M-5: what comes with the full profile stands under everything that is already there.
    expect(
      screen
        .getByTestId('user-dialog-hr-loading')
        .compareDocumentPosition(screen.getByRole('heading', { name: 'Фінанси' })),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(screen.queryByTestId('user-dialog-hr-add-trigger')).toBeNull()

    await act(async () => answers[0]?.reject(NO_ANSWER))
    const failed = await screen.findByTestId('user-dialog-hr-failed')
    expect(within(failed).getByRole('alert')).toHaveTextContent('Не вдалося завантажити команди')
    expect(screen.queryByTestId('user-dialog-hr-loading')).toBeNull()
    expect(screen.queryByTestId('user-dialog-hr-add-trigger')).toBeNull()
    const retry = screen.getByTestId('user-dialog-hr-retry')
    expect(retry).toHaveTextContent('Повторити')
    expect(retry).not.toHaveAttribute('aria-disabled')
    fireEvent.click(retry)
    await waitFor(() => expect(retry).toHaveAttribute('aria-disabled', 'true'))
    fireEvent.click(retry)
    expect(answers).toHaveLength(2)

    await act(async () => answers[1]?.resolve({ data: [] }))
    fireEvent.click(await screen.findByTestId('user-dialog-hr-add-trigger'))
    expect(screen.queryByTestId('user-dialog-hr-failed')).toBeNull()
    fireEvent.click(await screen.findByTestId(`user-dialog-hr-option-${HR}`))
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalledOnce())
    expect(http.patch.mock.calls[0]?.[1]).toEqual({ hrIds: [HR] })
  })

  // CR-L-1 (PR #1857)
  it('an emptied legal name is refused at its field, not passed over as saved', async () => {
    openEdit()
    await ready()
    type('user-dialog-legal-full-name', '')
    press('user-dialog-submit')
    const field = screen.getByTestId('user-dialog-legal-full-name')
    expect(field).toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(field).toHaveFocus())
    expect(http.patch).not.toHaveBeenCalled()
  })

  it('one page under its own name, with no message before «Зберегти»', async () => {
    openEdit()
    await ready()
    const dialog = screen.getByRole('dialog', { name: 'Редагувати користувача' })
    expect(within(dialog).getByText('Редагувати')).toBeInTheDocument()
    for (const id of ['user-dialog-name', 'user-dialog-role-trigger', 'user-dialog-bank-iban']) {
      expect(reachable(id)).toBe(true)
    }
    expect(screen.queryByTestId('wizard-stepper')).toBeNull()
    expect(screen.queryByTestId('wizard-back-btn')).toBeNull()
    expect(screen.queryByTestId('user-dialog-drop-note')).toBeNull()
    type('user-dialog-name', '')
    const name = screen.getByTestId('user-dialog-name')
    expect(name).not.toHaveAttribute('aria-invalid')
    press('user-dialog-submit')
    expect(name).toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(name).toHaveFocus())
    expect(http.patch).not.toHaveBeenCalled()
    expect(screen.queryByTestId('wizard-back-btn')).toBeNull()
  })

  it.each([
    ['his own ADMIN row', 'u1', 'ADMIN', true],
    ['another ADMIN', 'admin-1', 'ADMIN', false],
    ['his own row, not an ADMIN', 'u1', 'JUNIOR', false],
  ])('the role of %s', async (_, me, role, locked) => {
    session.user = { id: me, role: 'ADMIN' }
    const row = { ...OLEH_FULL, role }
    profileAnswer = async () => ({ data: { user: row, permissions: {}, data: {} } })
    openEdit({ user: { ...OLEH, role } } as Partial<UserDialogProps>)
    await loaded()
    const trigger = screen.getByTestId<HTMLButtonElement>('user-dialog-role-trigger')
    expect(trigger.disabled).toBe(locked)
  })

  it('stands while the session is still being read', async () => {
    session.user = null
    openEdit()
    expect(await ready()).toHaveValue(IBAN)
  })

  it('while it is saved: «Зберігаємо», and nothing leaves the page', async () => {
    http.patch.mockReturnValue(new Promise(() => {}))
    openEdit()
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    screen.getByTestId('user-dialog-name').focus()
    press('user-dialog-submit')
    await waitFor(() =>
      expect(screen.getByTestId('user-dialog-submit')).toHaveAttribute('aria-busy', 'true'),
    )
    expect(within(screen.getByRole('dialog')).getByRole('status')).toHaveTextContent('Зберігаємо')
    expect(screen.getByTestId('user-dialog-cancel')).toHaveTextContent('Закрити')
    expect(blocker.mock.lastCall?.[0]).toMatchObject({ disabled: false })
    expect(screen.getByTestId('user-dialog-name')).toHaveFocus()
  })

  // DS-M-5: at the opening the focus went to «Закрити».
  it('the first field takes the focus when the full profile has come', async () => {
    openEdit()
    screen.getByTestId('dialog-close').focus()
    await ready()
    await waitFor(() => expect(screen.getByTestId('user-dialog-name')).toHaveFocus())
  })

  it('a focus that has moved on is left alone when the full profile has come', async () => {
    openEdit()
    screen.getByTestId('user-dialog-cancel').focus()
    await ready()
    expect(screen.getByTestId('user-dialog-name')).toBeEnabled()
    expect(screen.getByTestId('user-dialog-cancel')).toHaveFocus()
  })

  it('on a tablet no field takes the focus: it would bring the keyboard up', async () => {
    setDeviceClass('tablet')
    openEdit()
    const nowhere = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(document.body)
    const looked = vi.spyOn(HTMLElement.prototype, 'querySelector')
    await ready()
    expect(screen.getByTestId('user-dialog-name')).toBeEnabled()
    nowhere.mockRestore()
    expect(looked).not.toHaveBeenCalledWith('input:not(:disabled)')
    looked.mockRestore()
  })

  // A browser finds no field here while a save holds the form; happy-dom does not know a disabled fieldset.
  it('with no field to take the focus the form still opens', async () => {
    const all = Reflect.get(HTMLElement.prototype, 'querySelector')
    const none = vi.spyOn(HTMLElement.prototype, 'querySelector').mockImplementation(function (
      this: HTMLElement,
      selector: string,
    ) {
      return selector === 'input:not(:disabled)' ? null : all.call(this, selector)
    })
    openEdit()
    await ready()
    expect(screen.getByTestId('user-dialog-name')).toBeEnabled()
    expect(none).toHaveBeenCalledWith('input:not(:disabled)')
    none.mockRestore()
  })

  // H-1: another ADMIN may have changed all of these since this form was opened.
  it('a save of the name sends no money, no payout details and no email, and asks nothing', async () => {
    openEdit()
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('user-dialog-money-confirm')).toBeNull()
    const sent = Object.keys(http.patch.mock.calls[0]?.[1] as object)
    for (const key of [
      'monthlySalary',
      'salaryCurrency',
      'dropSharePercent',
      'seniorSharePercent',
      'email',
      'paymentMethod',
      'bankUahIban',
    ]) {
      expect(sent).not.toContain(key)
    }
  })

  it('a salary stored elsewhere while the form is open stays: a new name goes alone', async () => {
    const { client } = openEdit()
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    const user = { ...OLEH_FULL, monthlySalary: '1200.00' }
    profileAnswer = async () => ({ data: { user, permissions: {}, data: {} } })
    await act(() => client.invalidateQueries({ queryKey: ['user-profile', 'u1'] }))
    expect(client.getQueryData(['user-profile', 'u1'])).toMatchObject({ user })
    // The answer is there, and the form has drawn itself with it.
    await settle()
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalled())
    expect(http.patch.mock.calls).toEqual([['/users/u1', { displayName: 'Олег Ткаченко' }]])
  })

  it('outer spaces in the stored payout details are no change: a new name goes alone', async () => {
    const user = { ...OLEH_FULL, bankUahRecipient: ' Ткач Олег ', bankUahBankName: 'Банк ' }
    profileAnswer = async () => ({ data: { user, permissions: {}, data: {} } })
    openEdit()
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    await settle()
    expect(screen.queryByTestId('user-dialog-money-confirm')).toBeNull()
    expect(http.patch.mock.calls).toEqual([['/users/u1', { displayName: 'Олег Ткаченко' }]])
  })

  // A check read the old salary, but the first save may still be on its way: the old value is sent.
  it.each([
    // The server has the old value now, so there is no change of money to ask about.
    ['put back to the old value', '1000', { monthlySalary: 1000 }, 0],
    ['changed again', '1700', { monthlySalary: 1700 }, 1],
  ])('after a save without an answer the salary is sent: %s', async (_, again, sent, asked) => {
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    openEdit()
    await ready()
    type('amount-currency-amount-input', '1500')
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    expect(await screen.findByTestId('user-edit-unknown')).toHaveTextContent(
      'Невідомо, чи зміни збережено' + 'Відповідь не надійшла. Введене залишилось у формі.',
    )
    // Until the server is asked there is nothing to change and nothing to send.
    expect(screen.getByTestId('user-dialog-name')).toBeDisabled()
    expect(screen.queryByTestId('user-dialog-submit')).toBeNull()
    later()
    press('user-dialog-check')
    expect(await screen.findByTestId('user-edit-failed')).toHaveTextContent(
      'Дані залишилися у формі, спробуйте ще раз.',
    )
    type('amount-currency-amount-input', again)
    expect(guarded()).toEqual([true, 'dirty-form'])
    press('user-dialog-submit')
    const cards = screen.queryAllByTestId('user-dialog-money-confirm')
    expect(cards.map((card) => /Було1\s?000/.test(card.textContent ?? ''))).toEqual(
      Array.from({ length: asked }, () => true),
    )
    for (const act of screen.queryAllByTestId('user-dialog-money-confirm-act')) fireEvent.click(act)
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
    expect(http.patch.mock.calls[1]?.[1]).toMatchObject(sent)
  })

  it.each([
    [
      'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
      409,
      'Запис змінився, поки ви з ним працювали. Оновіть сторінку та спробуйте ще раз',
    ],
    ['FORBIDDEN_INSUFFICIENT_ROLE', 403, 'Недостатньо прав для виконання цієї дії'],
  ])('a save refused with %s says so and keeps what was typed', async (code, status, text) => {
    http.patch.mockRejectedValueOnce(refused(status, code))
    openEdit()
    await ready()
    type('user-dialog-name', 'Нове Ім’я')
    press('user-dialog-submit')
    expect(await screen.findByTestId('user-edit-failed')).toHaveTextContent(text)
    expect(screen.getByTestId('user-dialog-name')).toHaveValue('Нове Ім’я')
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
  })

  it('after a refused save an old value is no change', async () => {
    http.patch.mockRejectedValueOnce(refused(403, 'FORBIDDEN'))
    openEdit()
    await ready()
    type('amount-currency-amount-input', '1500')
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    await screen.findByTestId('user-edit-failed')
    type('amount-currency-amount-input', '1000')
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
    expect(http.patch.mock.calls[1]?.[1]).not.toHaveProperty('monthlySalary')
  })

  // #1892: the API never shows it, so an empty field does not say that there is none.
  it('an emptied salary of an ADMIN is not sent and asks nothing', async () => {
    const admin = { ...OLEH_FULL, role: 'ADMIN' }
    profileAnswer = async () => ({ data: { user: admin, permissions: {}, data: {} } })
    openEdit({ user: { ...OLEH, role: 'ADMIN' } } as Partial<UserDialogProps>)
    await loaded()
    type('amount-currency-amount-input', '')
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
    expect(http.patch.mock.calls[0]?.[1]).toEqual({ displayName: 'Олег Ткаченко' })
  })

  describe('payout details that were changed while the form was open', () => {
    const NEW_IBAN = `UA${'2'.repeat(27)}`
    const OTHER_IBAN = `UA${'3'.repeat(27)}`
    const WALLET = `0x${'b'.repeat(40)}`
    const profile = (over: Record<string, unknown>) => async () => ({
      data: { user: { ...OLEH_FULL, ...over }, permissions: {}, data: {} },
    })
    const confirm = async () =>
      fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))

    it('the same details: read once more, then sent', async () => {
      openEdit()
      await ready()
      const reads = () => http.get.mock.calls.filter(([url]) => url === '/users/u1').length
      const before = reads()
      type('user-dialog-bank-recipient', 'Ткач О. П.')
      press('user-dialog-submit')
      // The account goes out with the set, so the question shows it.
      expect(await screen.findByTestId('money-change-bankUahIban')).toHaveTextContent(
        `Не змінюється${IBAN}`,
      )
      expect(reads()).toBe(before)
      await confirm()
      await waitFor(() => expect(http.patch).toHaveBeenCalledOnce())
      expect(reads()).toBeGreaterThan(before)
      expect(http.patch.mock.calls[0]?.[1]).toMatchObject({
        bankUahRecipient: 'Ткач О. П.',
        bankUahIban: IBAN,
      })
    })

    it('a save without payout details is not held by a read', async () => {
      openEdit()
      await ready()
      profileAnswer = () => Promise.reject(NO_ANSWER)
      type('user-dialog-name', 'Олег Ткаченко')
      press('user-dialog-submit')
      await waitFor(() => expect(http.patch).toHaveBeenCalledOnce())
    })

    it('another account: nothing goes, the current one stands with the typed value under it', async () => {
      openEdit()
      await ready()
      profileAnswer = profile({ bankUahIban: OTHER_IBAN })
      type('user-dialog-bank-recipient', 'Ткач О. П.')
      type('user-dialog-bank-iban', NEW_IBAN)
      press('user-dialog-submit')
      await confirm()
      expect(await screen.findByTestId('payout-moved')).toHaveTextContent('Нічого не надіслано')
      expect(screen.queryByTestId('user-dialog-money-confirm')).toBeNull()
      expect(http.patch).not.toHaveBeenCalled()
      expect(screen.getByTestId('user-dialog-bank-iban')).toHaveValue(OTHER_IBAN)
      expect(screen.getByTestId('field-note-bankUahIban')).toHaveTextContent(`Ваше: ${NEW_IBAN}`)

      // The next comparison starts from what is shown now.
      type('user-dialog-bank-iban', NEW_IBAN)
      press('user-dialog-submit')
      expect(await screen.findByTestId('money-change-bankUahIban')).toHaveTextContent(OTHER_IBAN)
      await confirm()
      await waitFor(() => expect(http.patch).toHaveBeenCalledOnce())
      expect(http.patch.mock.calls[0]?.[1]).toMatchObject({ bankUahIban: NEW_IBAN })
    })

    it('another currency and network: nothing goes', async () => {
      openEdit()
      await ready()
      profileAnswer = profile({ paymentMethod: 'USDT_ERC20', walletUsdtErc20: WALLET })
      type('user-dialog-bank-recipient', 'Ткач О. П.')
      press('user-dialog-submit')
      await confirm()
      expect(await screen.findByTestId('payout-moved')).toBeInTheDocument()
      expect(http.patch).not.toHaveBeenCalled()
      expect(screen.getByTestId('user-dialog-wallet')).toHaveValue(WALLET)
    })

    it('a read that fails sends nothing, and «Повторити» tries again', async () => {
      openEdit()
      await ready()
      const answer = profileAnswer
      profileAnswer = () => Promise.reject(NO_ANSWER)
      type('user-dialog-bank-iban', NEW_IBAN)
      press('user-dialog-submit')
      await confirm()
      expect(await screen.findByTestId('payout-not-checked')).toHaveTextContent(
        'Не вдалося перевірити поточні реквізити',
      )
      expect(http.patch).not.toHaveBeenCalled()
      expect(writes().some((write) => write.state === 'unknown')).toBe(false)
      expect(screen.getByTestId('user-dialog-bank-iban')).toHaveValue(NEW_IBAN)
      profileAnswer = answer
      press('payout-check-retry')
      await confirm()
      await waitFor(() => expect(http.patch).toHaveBeenCalledOnce())
    })
  })

  it('a manager share that was refused after the profile was saved', async () => {
    const boss = { ...OLEH_FULL, role: 'MANAGER', managerSharePercent: 30 }
    profileAnswer = async () => ({ data: { user: boss, permissions: {}, data: {} } })
    http.patch.mockImplementation(async (url: string) => {
      if (url.endsWith('/manager-share')) throw WORDLESS
      return { data: boss }
    })
    openEdit({ user: { ...OLEH, role: 'MANAGER' } } as Partial<UserDialogProps>)
    await ready()
    const share = screen.getByRole('spinbutton', { name: 'Частка менеджера у відсотках' })
    fireEvent.change(share, { target: { value: '45' } })
    fireEvent.blur(share)
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    expect(await screen.findByTestId('user-edit-share-failed')).toHaveTextContent(
      'Профіль збережено, але частку менеджера не збереженоСпробуйте зберегти частку ще раз',
    )
    // Refused, so it cannot have landed: the stored share put back is no change.
    http.patch.mockClear()
    fireEvent.change(share, { target: { value: '30' } })
    fireEvent.blur(share)
    press('user-dialog-submit')
    await settle()
    expect(http.patch.mock.calls.filter(([url]) => url.endsWith('/manager-share'))).toEqual([])
  })

  it('every save after the first asks who is signed in, a refused one too (H-4)', async () => {
    http.patch.mockRejectedValueOnce(WORDLESS)
    openEdit()
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    await screen.findByTestId('user-edit-failed')
    expect(sameUser).not.toHaveBeenCalled()
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    press('user-dialog-submit')
    await screen.findByTestId('user-edit-unknown')
    expect(sameUser).toHaveBeenCalledTimes(1)
    later()
    press('user-dialog-check')
    await screen.findByTestId('user-edit-failed')
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(3))
    expect(sameUser).toHaveBeenCalledTimes(2)
  })

  it('its own form comes back at once, not through the page', async () => {
    http.patch.mockReturnValueOnce(new Promise(() => {}))
    const onReopen = vi.fn()
    const { again, onClose } = openEdit({ onReopen })
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    await waitFor(() => expect(writes()).toMatchObject([{ state: 'pending' }]))
    again({ user: null })
    again({ user: OLEH })
    expect(screen.getByTestId('user-dialog-name')).toHaveValue('Олег Ткаченко')
    expect(onReopen).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a check right after the send keeps the form shut: the server may still save it (H-1)', async () => {
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    openEdit()
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    await screen.findByTestId('user-edit-unknown')
    press('user-dialog-check')
    await waitFor(() => expect(screen.getByTestId('user-edit-unknown')).toHaveTextContent(STILL))
    expect(screen.getByTestId('user-dialog-name')).toBeDisabled()
    expect(screen.queryByTestId('user-dialog-submit')).toBeNull()
    later()
    press('user-dialog-check')
    await screen.findByTestId('user-edit-failed')
    expect(screen.getByTestId('user-dialog-name')).toBeEnabled()
    expect(screen.getByTestId('user-dialog-name')).toHaveValue('Олег Ткаченко')
    expect(http.patch).toHaveBeenCalledTimes(1)
  })

  it('a manager share without an answer: a question, then the share alone again (H-3)', async () => {
    const boss = { ...OLEH_FULL, role: 'MANAGER', managerSharePercent: 30 }
    profileAnswer = async () => ({ data: { user: boss, permissions: {}, data: {} } })
    http.patch.mockResolvedValueOnce({ data: boss }).mockRejectedValueOnce(NO_ANSWER)
    openEdit({ user: { ...OLEH, role: 'MANAGER' } } as Partial<UserDialogProps>)
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    const share = screen.getByRole('spinbutton', { name: 'Частка менеджера у відсотках' })
    fireEvent.change(share, { target: { value: '45' } })
    fireEvent.blur(share)
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    expect(await screen.findByTestId('user-edit-unknown')).toHaveTextContent(
      'Профіль збережено, але невідомо, чи збережено частку менеджераВідповідь не надійшла.',
    )
    later()
    press('user-dialog-check')
    expect(await screen.findByTestId('user-edit-share-failed')).toHaveTextContent(
      'Профіль збережено, але частку менеджера не збереженоСпробуйте зберегти частку ще раз',
    )
    http.patch.mockClear()
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    await waitFor(() => expect(http.patch).toHaveBeenCalled())
    await settle()
    expect(http.patch.mock.calls).toEqual([
      ['/users/u1/manager-share', { managerSharePercent: 45 }],
    ])
  })

  // R4-H-3: whatever the profile PATCH answered is what the server has; nothing else is sent over it.
  it.each([
    ['without an answer', NO_ANSWER],
    ['refused', WORDLESS],
  ])(
    'after a share %s a later save sends the newly changed field and the share',
    async (_, end) => {
      const boss = { ...OLEH_FULL, role: 'MANAGER', managerSharePercent: 30 }
      const WALLET = `0x${'b'.repeat(40)}`
      profileAnswer = async () => ({ data: { user: boss, permissions: {}, data: {} } })
      // Someone else changed the telegram and the wallet since the form was opened.
      const answer = {
        ...boss,
        displayName: 'Олег Ткаченко',
        telegram: 'oleh_new',
        paymentMethod: 'USDT_ERC20',
        walletUsdtErc20: WALLET,
      }
      http.patch.mockResolvedValueOnce({ data: answer }).mockRejectedValueOnce(end)
      openEdit({ user: { ...OLEH, role: 'MANAGER' } } as Partial<UserDialogProps>)
      await ready()
      type('user-dialog-name', 'Олег Ткаченко')
      const share = screen.getByRole('spinbutton', { name: 'Частка менеджера у відсотках' })
      fireEvent.change(share, { target: { value: '45' } })
      fireEvent.blur(share)
      press('user-dialog-submit')
      fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
      if (end === NO_ANSWER) {
        await screen.findByTestId('user-edit-unknown')
        later()
        press('user-dialog-check')
      }
      await screen.findByTestId('user-edit-share-failed')
      expect(screen.getByTestId('user-dialog-wallet')).toHaveValue(WALLET)
      expect(share).toHaveValue(45)
      http.patch.mockClear()
      type('user-dialog-email', 'tkach@example.com')
      press('user-dialog-submit')
      fireEvent.click(await screen.findByTestId('email-change-warning-act'))
      const card = await screen.findByTestId('user-dialog-money-confirm')
      // The share alone is money that changes.
      expect(within(card).getAllByRole('listitem')).toHaveLength(1)
      press('user-dialog-money-confirm-act')
      await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
      expect(http.patch.mock.calls).toEqual([
        ['/users/u1', { email: 'tkach@example.com' }],
        ['/users/u1/manager-share', { managerSharePercent: 45 }],
      ])
    },
  )

  it('the old email typed back after the profile was saved and the share refused is sent', async () => {
    const boss = { ...OLEH_FULL, role: 'MANAGER', managerSharePercent: 30 }
    profileAnswer = async () => ({ data: { user: boss, permissions: {}, data: {} } })
    http.patch
      .mockResolvedValueOnce({ data: { ...boss, email: 'tkach@example.com' } })
      .mockRejectedValueOnce(WORDLESS)
    openEdit({ user: { ...OLEH, role: 'MANAGER' } } as Partial<UserDialogProps>)
    await ready()
    const save = async () => {
      press('user-dialog-submit')
      fireEvent.click(await screen.findByTestId('email-change-warning-act'))
      fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    }
    type('user-dialog-email', 'tkach@example.com')
    const share = screen.getByRole('spinbutton', { name: 'Частка менеджера у відсотках' })
    fireEvent.change(share, { target: { value: '45' } })
    fireEvent.blur(share)
    await save()
    await screen.findByTestId('user-edit-share-failed')
    http.patch.mockClear()
    type('user-dialog-email', OLEH.email)
    await save()
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
    expect(http.patch.mock.calls).toEqual([
      ['/users/u1', { email: OLEH.email }],
      ['/users/u1/manager-share', { managerSharePercent: 45 }],
    ])
  })

  // #1880: the profile is saved, but neither the answer nor a new look at it shows what is stored.
  describe.each([
    ['saved', null, []],
    ['refused', WORDLESS, [['/users/u1/manager-share', { managerSharePercent: 45 }]]],
  ])('a saved profile that cannot be shown, its share %s', (_, refusal, shareAgain) => {
    const saveUnseen = async () => {
      const boss = { ...OLEH_FULL, role: 'MANAGER', managerSharePercent: 30 }
      profileAnswer = async () => ({ data: { user: boss, permissions: {}, data: {} } })
      http.patch.mockRejectedValueOnce(SAVED_VIEW_ERROR)
      if (refusal) http.patch.mockRejectedValueOnce(refusal)
      openEdit({ user: { ...OLEH, role: 'MANAGER' } } as Partial<UserDialogProps>)
      await ready()
      profileAnswer = () => Promise.reject(NO_ANSWER)
      type('user-dialog-name', 'Олег Ткаченко')
      const share = screen.getByRole('spinbutton', { name: 'Частка менеджера у відсотках' })
      fireEvent.change(share, { target: { value: '45' } })
      fireEvent.blur(share)
      press('user-dialog-submit')
      fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
      await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
      await settle()
      expect(screen.getByTestId('user-dialog-name')).toHaveValue('Олег Ткаченко')
      expect(share).toHaveValue(45)
      http.patch.mockClear()
    }

    it('a later save sends only what is not stored', async () => {
      await saveUnseen()
      type('user-dialog-email', 'tkach@example.com')
      press('user-dialog-submit')
      fireEvent.click(await screen.findByTestId('email-change-warning-act'))
      if (refusal) fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
      await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1 + shareAgain.length))
      await settle()
      expect(http.patch.mock.calls).toEqual([
        ['/users/u1', { email: 'tkach@example.com' }],
        ...shareAgain,
      ])
    })

    it('closing asks only about a share that is not stored', async () => {
      await saveUnseen()
      press('user-dialog-cancel')
      expect(screen.queryByTestId('user-dialog-leave') !== null).toBe(refusal !== null)
    })
  })

  it('a share that may have landed is sent again when its old value is put back', async () => {
    const boss = { ...OLEH_FULL, role: 'MANAGER', managerSharePercent: 30 }
    profileAnswer = async () => ({ data: { user: boss, permissions: {}, data: {} } })
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    openEdit({ user: { ...OLEH, role: 'MANAGER' } } as Partial<UserDialogProps>)
    await ready()
    const share = screen.getByRole('spinbutton', { name: 'Частка менеджера у відсотках' })
    const set = (value: string) => {
      fireEvent.change(share, { target: { value } })
      fireEvent.blur(share)
    }
    set('45')
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    await screen.findByTestId('user-edit-unknown')
    later()
    press('user-dialog-check')
    await screen.findByTestId('user-edit-share-failed')
    http.patch.mockClear()
    set('30')
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalled())
    await settle()
    expect(http.patch.mock.calls).toEqual([
      ['/users/u1/manager-share', { managerSharePercent: 30 }],
    ])
  })

  it('a share that may still land over the one a conflict showed goes with the next save', async () => {
    const boss = {
      ...OLEH_FULL,
      role: 'MANAGER',
      managerSharePercent: 30,
      registrationAddress: 'м. Київ, вул. Садова, 1',
    }
    profileAnswer = async () => ({ data: { user: boss, permissions: {}, data: {} } })
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    openEdit({ user: { ...OLEH, role: 'MANAGER' } } as Partial<UserDialogProps>)
    await ready()
    const share = screen.getByRole('spinbutton', { name: 'Частка менеджера у відсотках' })
    fireEvent.change(share, { target: { value: '45' } })
    fireEvent.blur(share)
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    await screen.findByTestId('user-edit-unknown')
    profileAnswer = async () => ({ data: { user: { ...boss, managerSharePercent: 50 } } })
    press('user-dialog-check')
    await screen.findByTestId('user-edit-conflict')
    await settle()
    later()
    http.patch.mockReset().mockResolvedValue({ data: { ...boss, managerSharePercent: 50 } })
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
    // The profile was compared a moment ago: the fields nobody touched stay out of it.
    expect(http.patch.mock.calls[0]).toEqual(['/users/u1', { displayName: 'Олег Ткаченко' }])
    expect(http.patch.mock.calls[1]).toEqual([
      '/users/u1/manager-share',
      { managerSharePercent: 50 },
    ])
  })

  it('the old value typed back after a save without an answer is still a change', async () => {
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    openEdit()
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    await screen.findByTestId('user-edit-unknown')
    later()
    press('user-dialog-check')
    expect(await screen.findByTestId('user-edit-failed')).toHaveFocus()
    type('user-dialog-name', OLEH.displayName)
    expect(guarded()).toEqual([true, 'dirty-form'])
  })

  it('the same refusal again takes the focus again', async () => {
    http.patch.mockRejectedValueOnce(refused(403, 'FORBIDDEN'))
    http.patch.mockRejectedValueOnce(refused(403, 'FORBIDDEN'))
    openEdit()
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    expect(await screen.findByTestId('user-edit-failed')).toHaveFocus()
    screen.getByTestId('user-dialog-name').focus()
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByTestId('user-edit-failed')).toHaveFocus())
  })

  it('a refusal without a reason: a general one, and «Закрити»', async () => {
    http.patch.mockRejectedValueOnce(WORDLESS)
    openEdit()
    await ready()
    expect(screen.getByTestId('user-dialog-cancel')).toHaveTextContent('Скасувати')
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    expect(await screen.findByTestId('user-edit-failed')).toHaveTextContent(
      'Не вдалося зберегти зміниДані залишилися у формі, спробуйте ще раз.',
    )
    expect(screen.getByTestId('user-dialog-cancel')).toHaveTextContent('Закрити')
  })

  it('a plain change is saved at once', async () => {
    const { onClose } = openEdit()
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(http.patch).toHaveBeenCalledWith(
      '/users/u1',
      expect.objectContaining({ displayName: 'Олег Ткаченко' }),
    )
    expect(said()).toEqual(['Зміни збережено'])
  })

  it('money: «Було» and «Стане» before the PATCH; the way back sends nothing', async () => {
    openEdit()
    await ready()
    type('amount-currency-amount-input', '1500')
    press('user-dialog-submit')
    const row = await screen.findByTestId('money-change-monthlySalary')
    expect(screen.getByTestId('user-dialog-money-confirm')).toHaveTextContent('Олег Ткач:')
    expect(row.textContent?.replace(/\s/g, ' ')).toMatch(/Було.*1 ?000.*Стане.*1 ?500/)
    expect(screen.getByTestId('user-dialog-money-confirm-safe')).toHaveFocus()
    press('user-dialog-money-confirm-safe')
    await waitFor(() => expect(screen.queryByTestId('user-dialog-money-confirm')).toBeNull())
    expect(http.patch).not.toHaveBeenCalled()
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    await waitFor(() =>
      expect(http.patch).toHaveBeenCalledWith(
        '/users/u1',
        expect.objectContaining({ monthlySalary: 1500 }),
      ),
    )
    expect(http.patch).toHaveBeenCalledTimes(1)
  })

  it('a new email asks first, then the money; both are in one PATCH', async () => {
    openEdit()
    await ready()
    type('user-dialog-email', 'tkach@example.com')
    type('amount-currency-amount-input', '1500')
    press('user-dialog-submit')
    const card = await screen.findByTestId('email-change-warning')
    expect(card).toHaveTextContent('oleh@example.com')
    expect(card).toHaveTextContent('tkach@example.com')
    expect(card).toHaveTextContent('Олег Ткач може втратити вхід через Google')
    fireEvent.click(await screen.findByTestId('email-change-warning-act'))
    // Confirmed: it stays, whatever becomes of the money.
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-safe'))
    await waitFor(() => expect(screen.queryByTestId('user-dialog-money-confirm')).toBeNull())
    expect(screen.getByTestId('user-dialog-email')).toHaveValue('tkach@example.com')
    expect(http.patch).not.toHaveBeenCalled()
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('email-change-warning-act'))
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
    expect(http.patch.mock.calls[0]?.[1]).toMatchObject({
      email: 'tkach@example.com',
      monthlySalary: 1500,
    })
  })

  // R2-CR-M-1: on a phone both questions have their button in the same place.
  it('the second tap on the email question does not save the money nobody read; a later one does', async () => {
    pace.ms = 500
    openEdit()
    await ready()
    type('user-dialog-email', 'tkach@example.com')
    type('amount-currency-amount-input', '1500')
    press('user-dialog-submit')
    const email = await screen.findByTestId('email-change-warning-act')
    await waitFor(() => expect(email).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(email)
    const money = await screen.findByTestId('user-dialog-money-confirm-act')
    expect(money).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(money)
    await settle()
    expect(http.patch).not.toHaveBeenCalled()
    expect(screen.getByTestId('user-dialog-money-confirm')).toHaveTextContent('Стане')
    await waitFor(() => expect(money).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(money)
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
    expect(http.patch.mock.calls[0]?.[1]).toMatchObject({ monthlySalary: 1500 })
  })

  it('the second tap on «Зберегти» neither answers the money question nor takes the email back', async () => {
    pace.ms = 500
    openEdit()
    await ready()
    type('amount-currency-amount-input', '1500')
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    await settle()
    expect(http.patch).not.toHaveBeenCalled()
    afterDoublePress()
    press('user-dialog-money-confirm-safe')
    await waitFor(() => expect(screen.queryByTestId('user-dialog-money-confirm')).toBeNull())
    afterDoublePress()
    type('user-dialog-email', 'tkach@example.com')
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('email-change-warning-safe'))
    await settle()
    expect(screen.getByTestId('email-change-warning')).toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-email')).toHaveValue('tkach@example.com')
    later()
    fireEvent.click(screen.getByTestId('email-change-warning-safe'))
    expect(screen.getByTestId('user-dialog-email')).toHaveValue('oleh@example.com')
  })

  it('one question at a time: a close over the email question asks nothing more', async () => {
    const { onClose } = openEdit()
    await ready()
    type('user-dialog-email', 'tkach@example.com')
    press('user-dialog-submit')
    await screen.findByTestId('email-change-warning')
    press('dialog-close')
    await settle()
    expect(screen.getByTestId('email-change-warning')).toBeInTheDocument()
    expect(screen.queryByTestId('user-dialog-leave')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Escape is no double tap: it takes the email back at once', async () => {
    pace.ms = 500
    openEdit()
    await ready()
    type('user-dialog-email', 'tkach@example.com')
    press('user-dialog-submit')
    await screen.findByTestId('email-change-warning')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('email-change-warning')).toBeNull())
    expect(screen.getByTestId('user-dialog-email')).toHaveValue('oleh@example.com')
    expect(http.patch).not.toHaveBeenCalled()
  })

  it.each([
    ['the money question', 'user-dialog-money-confirm-safe', () => press('user-dialog-submit')],
    ['the question about leaving', 'user-dialog-leave-safe', () => press('user-dialog-cancel')],
  ])('the second tap on the way back of %s does not save', async (_name, safe, ask) => {
    pace.ms = 500
    openEdit()
    await ready()
    type('amount-currency-amount-input', '1500')
    ask()
    await screen.findByTestId(safe)
    afterDoublePress()
    press(safe)
    press('user-dialog-submit')
    await waitFor(() => expect(screen.queryByTestId(safe)).toBeNull())
    expect(screen.queryByTestId('user-dialog-money-confirm')).toBeNull()
    afterDoublePress()
    press('user-dialog-submit')
    expect(await screen.findByTestId('user-dialog-money-confirm')).toBeInTheDocument()
    expect(http.patch).not.toHaveBeenCalled()
  })

  it('the second tap on «Залишитися» does not create the user; a later one does', async () => {
    pace.ms = 500
    open()
    await fillJunior()
    afterDoublePress()
    press('dialog-close')
    await screen.findByTestId('user-dialog-leave-safe')
    afterDoublePress()
    press('user-dialog-leave-safe')
    press('user-dialog-submit')
    await waitFor(() => expect(screen.queryByTestId('user-dialog-leave')).toBeNull())
    expect(http.post).not.toHaveBeenCalled()
    afterDoublePress()
    press('user-dialog-submit')
    await waitFor(() => expect(http.post).toHaveBeenCalledOnce())
  })

  it('the second tap on «Залишитися» does not send a create without an answer again', async () => {
    pace.ms = 500
    http.post.mockRejectedValue(NO_ANSWER)
    open()
    await createJunior()
    await screen.findByTestId('user-create-unknown')
    press('dialog-close')
    await screen.findByTestId('user-dialog-leave-safe')
    afterDoublePress()
    press('user-dialog-leave-safe')
    press('user-create-retry')
    await waitFor(() => expect(screen.queryByTestId('user-dialog-leave')).toBeNull())
    expect(http.post).toHaveBeenCalledOnce()
    afterDoublePress()
    press('user-create-retry')
    await waitFor(() => expect(http.post).toHaveBeenCalledTimes(2))
  })

  // #1846, ported: here the question comes with the save, not with leaving the field.
  it.each([
    ['the button that asked', 'user-dialog-submit'],
    // Safari gives no focus to a clicked button.
    ['the form when the browser names no control', 'user-dialog'],
  ])('the email question gives the focus back to %s', async (_name, next) => {
    openEdit()
    await ready()
    type('user-dialog-email', 'tkach@example.com')
    act(() => {
      const email = screen.getByTestId('user-dialog-email')
      email.focus()
      email.blur()
      if (next === 'user-dialog-submit') screen.getByTestId(next).focus()
    })
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('email-change-warning-safe'))
    await waitFor(() => expect(screen.getByTestId(next)).toHaveFocus())
    expect(screen.queryByTestId('email-change-warning')).toBeNull()
    expect(http.patch).not.toHaveBeenCalled()
  })

  // The save runs on after the answer, and a refusal leaves the form open: never the page body.
  it.each([
    ['the button that asked', 'user-dialog-submit'],
    ['the form when the browser names no control', 'user-dialog'],
  ])('a confirmed email question gives the focus back to %s', async (_name, next) => {
    let refuse: (error: unknown) => void = () => undefined
    http.patch.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)))
    openEdit()
    await ready()
    type('user-dialog-email', 'tkach@example.com')
    act(() => {
      const email = screen.getByTestId('user-dialog-email')
      email.focus()
      email.blur()
      if (next === 'user-dialog-submit') screen.getByTestId(next).focus()
    })
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('email-change-warning-act'))
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByTestId(next)).toHaveFocus())
    expect(screen.queryByTestId('email-change-warning')).toBeNull()
    act(() => refuse(refused(403, 'FORBIDDEN')))
    await screen.findByTestId('user-edit-failed')
    expect(document.body).not.toHaveFocus()
  })

  it.each([
    [
      'a click outside',
      async () => {
        fireEvent.pointerDown(document.body)
        act(() => screen.getByTestId('user-dialog-email').blur())
        fireEvent.click(document.body)
        await act(() => new Promise((r) => setTimeout(r)))
      },
    ],
    [
      'Escape',
      async () => {
        fireEvent.keyDown(screen.getByTestId('user-dialog-email'), { key: 'Escape' })
        await act(() => new Promise((r) => setTimeout(r)))
      },
    ],
  ])(
    '%s straight from the changed email asks first, the form closes on the answer',
    async (_name, leave) => {
      const { onClose } = openEdit()
      await ready()
      type('user-dialog-email', 'tkach@example.com')
      act(() => screen.getByTestId('user-dialog-email').focus())
      await leave()
      expect(screen.getByTestId('user-dialog-leave')).toBeInTheDocument()
      expect(onClose).not.toHaveBeenCalled()
      press('user-dialog-leave-safe')
      await waitFor(() => expect(screen.queryByTestId('user-dialog-leave')).toBeNull())
      expect(screen.getByTestId('user-dialog-email')).toHaveValue('tkach@example.com')
      expect(onClose).not.toHaveBeenCalled()
      await leave()
      press('user-dialog-leave-act')
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(http.patch).not.toHaveBeenCalled()
    },
  )

  it.each([
    [
      'two presses on «Зберегти»',
      () => {
        const save = screen.getByTestId('user-dialog-submit')
        act(() => {
          save.click()
          save.click()
        })
      },
    ],
    [
      'Enter in the field',
      () => fireEvent.keyDown(screen.getByTestId('user-dialog-email'), { key: 'Enter' }),
    ],
    [
      'Ctrl+Enter twice',
      () => {
        for (let i = 0; i < 2; i += 1)
          fireEvent.keyDown(screen.getByTestId('user-dialog-email'), {
            key: 'Enter',
            ctrlKey: true,
            metaKey: true,
          })
      },
    ],
  ])(
    '%s sends nothing before the email question is answered, then one request',
    async (name, save) => {
      openEdit()
      await ready()
      type('user-dialog-email', 'tkach@example.com')
      save()
      await act(() => new Promise((r) => setTimeout(r)))
      expect(http.patch).not.toHaveBeenCalled()
      // A plain Enter saves nothing in this form: the button and the shortcut do.
      if (name === 'Enter in the field') press('user-dialog-submit')
      const answer = await screen.findByTestId('email-change-warning-act')
      expect(http.patch).not.toHaveBeenCalled()
      act(() => {
        answer.click()
        answer.click()
      })
      await waitFor(() => expect(http.patch).toHaveBeenCalled())
      await act(() => new Promise((r) => setTimeout(r)))
      expect(http.patch).toHaveBeenCalledTimes(1)
      expect(http.patch.mock.calls[0]?.[1]).toMatchObject({ email: 'tkach@example.com' })
    },
  )

  it.each([
    ['«Повернутися до форми»', () => press('email-change-warning-safe')],
    ['Esc', () => fireEvent.keyDown(screen.getByTestId('email-change-warning'), { key: 'Escape' })],
  ])('%s on the email question puts the old address back, the rest stays', async (_name, back) => {
    openEdit()
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    type('user-dialog-email', 'tkach@example.com')
    press('user-dialog-submit')
    await screen.findByTestId('email-change-warning')
    back()
    await waitFor(() => expect(screen.queryByTestId('email-change-warning')).toBeNull())
    expect(screen.getByTestId('user-dialog-email')).toHaveValue('oleh@example.com')
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
    expect(http.patch.mock.calls[0]?.[1]).toMatchObject({ displayName: 'Олег Ткаченко' })
    expect(http.patch.mock.calls[0]?.[1]).not.toHaveProperty('email')
  })

  it('an open question stays after the form in the page when the window changes its size', async () => {
    openEdit()
    await ready()
    type('user-dialog-email', 'tkach@example.com')
    press('user-dialog-submit')
    await screen.findByTestId('email-change-warning')
    // 1440 docks the form, 1024 and 640 change its container; each time it joins the page again.
    for (const width of [1440, 1280, 800, 375, 800]) {
      act(() =>
        (
          window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }
        ).happyDOM.setViewport({ width }),
      )
      await waitFor(() => {
        const form = screen.getByTestId('user-dialog')
        const question = screen.getByTestId('email-change-warning')
        expect(
          form.compareDocumentPosition(question) & Node.DOCUMENT_POSITION_FOLLOWING,
          String(width),
        ).toBeTruthy()
      })
    }
  })

  it.each(['USER_EMAIL_EXISTS', 'EMAIL_TAKEN_BY_ANOTHER_USER'])(
    'an email in use (%s): its field says so until it is changed',
    async (code) => {
      http.patch.mockRejectedValueOnce(refused(409, code))
      openEdit()
      await ready()
      // The blank is not sent, and the refusal is about what was sent.
      type('user-dialog-email', 'taken@example.com ')
      press('user-dialog-submit')
      fireEvent.click(await screen.findByTestId('email-change-warning-act'))
      const email = screen.getByTestId('user-dialog-email')
      await waitFor(() => expect(email).toHaveAttribute('aria-invalid', 'true'))
      expect(screen.getByText('Цей email уже зайнятий. Введіть інший')).toBeInTheDocument()
      expect(screen.queryByTestId('user-edit-failed')).toBeNull()
      press('user-dialog-submit')
      expect(http.patch).toHaveBeenCalledTimes(1)
      type('user-dialog-email', 'free@example.com')
      expect(email).not.toHaveAttribute('aria-invalid')
    },
  )

  it.each([
    ['user-edit-failed', refused(403, 'FORBIDDEN')],
    ['user-edit-unknown', NO_ANSWER],
  ])('%s: the alert, and the values stay', async (testId, error) => {
    http.patch.mockRejectedValueOnce(error)
    const { onClose } = openEdit()
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    expect(await screen.findByTestId(testId)).toHaveFocus()
    expect(screen.getByTestId('user-dialog-name')).toHaveValue('Олег Ткаченко')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a new email refused for another reason: the alert, not the field', async () => {
    http.patch.mockRejectedValueOnce(refused(403, 'FORBIDDEN'))
    openEdit()
    await ready()
    type('user-dialog-email', 'tkach@example.com')
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('email-change-warning-act'))
    expect(await screen.findByTestId('user-edit-failed')).toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-email')).not.toHaveAttribute('aria-invalid')
  })

  it('a changed HR list alone is a change to lose', async () => {
    const senior = { ...OLEH_FULL, role: 'SENIOR', paymentMethod: 'USDT_ERC20' }
    profileAnswer = async () => ({ data: { user: senior, permissions: {}, data: {} } })
    const user = userEvent.setup()
    const { onClose } = openEdit({ user: { ...OLEH, role: 'SENIOR' } } as Partial<UserDialogProps>)
    await screen.findByTestId('user-dialog-wallet')
    await user.click(await screen.findByTestId('user-dialog-hr-add-trigger'))
    await user.click(await screen.findByTestId(`user-dialog-hr-option-${HR}`))
    press('user-dialog-cancel')
    expect(await screen.findByTestId('user-dialog-leave')).toHaveTextContent(
      'Незбережені зміни буде втрачено.',
    )
    expect(onClose).not.toHaveBeenCalled()
  })

  // A save told by the banner, or by another page: the cache still holds what was before it.
  it('a person opened again waits for the values of now, never the cached ones', async () => {
    const { again } = openEdit()
    await ready()
    again({ user: null })
    let answer!: (value: unknown) => void
    profileAnswer = () => new Promise((resolve) => (answer = resolve))
    again({ user: OLEH })
    expect(await screen.findByTestId('user-edit-loading')).toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-submit')).toHaveAttribute('aria-disabled', 'true')
    await act(async () => answer({ data: { user: { ...OLEH_FULL, legalFullName: 'Ткач Нове' } } }))
    expect(await screen.findByTestId('user-dialog-legal-full-name')).toHaveValue('Ткач Нове')
  })

  it('the cached values do not stand in for a profile that failed to load', async () => {
    const { again } = openEdit()
    await ready()
    again({ user: null })
    profileAnswer = () => Promise.reject(NO_ANSWER)
    again({ user: OLEH })
    expect(await screen.findByTestId('user-edit-load-failed')).toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-submit')).toHaveAttribute('aria-disabled', 'true')
  })

  it('a later refetch that fails takes nothing from a form that is loaded', async () => {
    const { client } = openEdit()
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    profileAnswer = () => Promise.reject(NO_ANSWER)
    await act(() => client.invalidateQueries({ queryKey: ['user-profile', 'u1'] }))
    expect(screen.getByTestId('user-dialog-name')).toBeEnabled()
    expect(screen.getByTestId('user-dialog-name')).toHaveValue('Олег Ткаченко')
  })

  it('another user is another form', async () => {
    const { again } = openEdit()
    await ready()
    type('user-dialog-name', 'Олег Ткаченко')
    again({ user: { ...OLEH, id: 'u2', displayName: 'Анна Бондар' } } as Partial<UserDialogProps>)
    expect(screen.getByTestId('user-dialog-name')).toHaveValue('Анна Бондар')
  })
})

// H-2: without the rate 48 000 UAH used to be saved as 48 000 USD.
describe('no exchange rate', () => {
  const answer = (rate: () => Promise<unknown>) => {
    const others = http.get.getMockImplementation()!
    http.get.mockImplementation((url: string) =>
      url === '/finance/exchange-rate' ? rate() : others(url),
    )
  }
  const UAH_USER = { ...OLEH_FULL, salaryCurrency: 'UAH' }
  const openUah = async () => {
    profileAnswer = async () => ({ data: { user: UAH_USER, permissions: {}, data: {} } })
    open({ mode: 'edit', user: OLEH, open: undefined } as Partial<UserDialogProps>)
    await screen.findByTestId('user-dialog-bank-iban')
    type('amount-currency-amount-input', '48000')
  }

  it('still loading: the salary is refused, and says to wait', async () => {
    answer(() => new Promise(() => {}))
    await openUah()
    press('user-dialog-submit')
    expect(
      await screen.findByText('Курс валют ще завантажується. Зачекайте або вкажіть суму в USD.'),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('user-salary-rate-retry')).toBeNull()
    expect(screen.queryByTestId('user-dialog-money-confirm')).toBeNull()
    expect(http.patch).not.toHaveBeenCalled()
  })

  it('failed: says so with a retry, and the retry makes the save possible', async () => {
    answer(() => Promise.reject(NO_ANSWER))
    await openUah()
    const message = 'Не вдалося завантажити курс валют. Спробуйте ще раз або вкажіть суму в USD.'
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(screen.getByTestId('user-salary-rate-retry')).toHaveTextContent('Повторити')
    expect(screen.getByTestId('user-salary-rate-retry')).not.toHaveAttribute('aria-disabled')
    press('user-dialog-submit')
    expect(http.patch).not.toHaveBeenCalled()
    // The button stays under the pointer while its request runs.
    let late!: (value: unknown) => void
    answer(() => new Promise((resolve) => (late = resolve)))
    press('user-salary-rate-retry')
    await waitFor(() => expect(screen.queryByText(message)).toBeNull())
    expect(screen.getByTestId('user-salary-rate-retry')).toHaveAttribute('aria-disabled', 'true')
    late({ data: RATES })
    await waitFor(() => expect(screen.queryByTestId('user-salary-rate-retry')).toBeNull())
    press('user-dialog-submit')
    // The amount of the request stands beside the typed one.
    const row = await screen.findByTestId('money-change-monthlySalary')
    expect(row.textContent?.replace(/\s/g, ' ')).toMatch(/Стане48 ?000,00 UAH \(1 ?200,00 USD\)/)
    press('user-dialog-money-confirm-act')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
    expect(http.patch.mock.calls[0]?.[1]).toMatchObject({
      monthlySalary: 1200,
      // The API stores the amount in USD, so that is its currency.
      salaryCurrency: 'USD',
    })
  })

  it('USD needs none', async () => {
    answer(() => Promise.reject(NO_ANSWER))
    open()
    await createJunior()
    await screen.findByTestId('user-create-result')
    expect(http.post.mock.calls[0]?.[1]).toMatchObject({ monthlySalary: 1000 })
  })
})

// Frames create-result-*: the user exists, so nothing leads back to the steps.
describe('after the create', () => {
  async function onResult() {
    const view = open()
    await createJunior()
    await screen.findByTestId('user-create-result')
    return view
  }

  it('the result has no «Назад» and nothing to lose', async () => {
    const { onClose } = await onResult()
    expect(screen.queryByTestId('wizard-back-btn')).toBeNull()
    expect(screen.queryByTestId('wizard-stepper')).toBeNull()
    expect(guarded()).toEqual([false, 'dirty-form'])
    expect(screen.queryByRole('button', { name: 'Скасувати' })).toBeNull()
    press('user-create-done')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('nor has the result without a template', async () => {
    contractAnswer = () => Promise.reject(refused(422, 'CONTRACT_TEMPLATE_MISSING'))
    await onResult()
    press('user-create-add-contract')
    await waitFor(() => expect(screen.queryByTestId('user-create-add-contract')).toBeNull())
    expect(await screen.findByTestId('user-create-result')).toBeInTheDocument()
    expect(screen.queryByTestId('wizard-back-btn')).toBeNull()
  })

  it('the result shows the saved USD of an amount in another currency', async () => {
    const user = userEvent.setup()
    open()
    await fillJunior()
    await user.click(screen.getByRole('combobox', { name: 'Валюта' }))
    await user.click(await screen.findByRole('option', { name: 'UAH' }))
    type('amount-currency-amount-input', '40000')
    press('user-dialog-submit')
    const result = await screen.findByTestId('user-create-result')
    expect(result.textContent?.replace(/\s/g, ' ')).toMatch(/40 ?000,00 UAH \(1 ?000,00 USD\)/)
  })

  it('nor has the contract: a changed text is asked about by the way out', async () => {
    const { onClose } = await onResult()
    press('user-create-add-contract')
    fireEvent.change(await screen.findByTestId('editor'), { target: { value: 'Новий текст' } })
    expect(screen.queryByTestId('wizard-back-btn')).toBeNull()
    expect(guarded()).toEqual([true, 'dirty-form'])
    afterDoublePress()
    press('dialog-close')
    fireEvent.click(await screen.findByTestId('user-dialog-leave-safe'))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('editor')).toHaveValue('Новий текст')
  })

  // The text may still land after the check has read the old one.
  it('a contract save without an answer is not called failed while the server may be at it', async () => {
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    await onResult()
    press('user-create-add-contract')
    afterDoublePress()
    fireEvent.change(await screen.findByTestId('editor'), { target: { value: 'Новий текст' } })
    press('wizard-save-draft-btn')
    await screen.findByTestId('user-contract-unknown')
    press('user-dialog-check')
    await waitFor(() =>
      expect(screen.getByTestId('user-contract-unknown')).toHaveTextContent(STILL),
    )
    expect(screen.getByTestId('editor')).toHaveAttribute('readonly')
    later()
    press('user-dialog-check')
    expect(await screen.findByTestId('user-contract-save-failed')).toBeInTheDocument()
    expect(screen.getByTestId('editor')).toHaveValue('Новий текст')
  })
})

// M-2, spec 2.5: an archived person still holds the address.
describe('the email belongs to an archived person', () => {
  const TARAS = {
    id: 'u-arch',
    role: 'HR',
    displayName: 'Тарас Савчук',
    email: 'Daryna@Example.com',
    archivedAt: '2026-10-01T00:00:00.000Z',
  }
  const list = (rows: object[]) => {
    const others = http.get.getMockImplementation()!
    http.get.mockImplementation((url: string) =>
      url === '/users?archived=all' ? Promise.resolve({ data: rows }) : others(url),
    )
  }

  it('create: says who, and opens the profile', async () => {
    list([TARAS])
    http.post.mockRejectedValueOnce(refused(409, 'USER_EMAIL_EXISTS'))
    open()
    await createJunior()
    const alert = await screen.findByTestId('user-create-email-taken')
    await waitFor(() =>
      expect(alert).toHaveTextContent('залишилось у формі. Його має Тарас Савчук (архів)'),
    )
    press('user-email-holder-open')
    expect(navigate).toHaveBeenCalledWith({
      to: '/profile/$userId',
      params: { userId: 'u-arch' },
    })
  })

  it('edit: the same beside the field', async () => {
    list([TARAS])
    http.patch.mockRejectedValueOnce(refused(409, 'EMAIL_TAKEN_BY_ANOTHER_USER'))
    open({ mode: 'edit', user: OLEH, open: undefined } as Partial<UserDialogProps>)
    await screen.findByTestId('user-dialog-bank-iban')
    type('user-dialog-email', 'daryna@example.com')
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('email-change-warning-act'))
    expect(await screen.findByTestId('user-edit-email-holder')).toHaveTextContent(
      'Його має Тарас Савчук (архів)',
    )
    press('user-email-holder-open')
    expect(navigate).toHaveBeenCalledWith({
      to: '/profile/$userId',
      params: { userId: 'u-arch' },
    })
    type('user-dialog-email', 'free@example.com')
    expect(screen.queryByTestId('user-edit-email-holder')).toBeNull()
  })

  it.each([
    ['nobody in the list has it', { ...TARAS, email: 'other@example.com' }],
    ['the holder is not archived', { ...TARAS, archivedAt: null }],
  ])('%s: no name', async (_, row) => {
    list([row])
    http.post.mockRejectedValueOnce(refused(409, 'USER_EMAIL_EXISTS'))
    open()
    await createJunior()
    const alert = await screen.findByTestId('user-create-email-taken')
    await settle()
    expect(within(alert).queryByRole('button')).toBeNull()
    expect(alert.textContent).toMatch(/залишилось у формі\. $/)
  })

  const askedForAll = () => http.get.mock.calls.some(([url]) => url === '/users?archived=all')

  it('the whole list is asked for only after a refused email', async () => {
    http.post.mockRejectedValueOnce(refused(403, 'FORBIDDEN'))
    open()
    await createJunior()
    await screen.findByTestId('user-create-failed')
    expect(askedForAll()).toBe(false)
    http.post.mockRejectedValueOnce(refused(409, 'USER_EMAIL_EXISTS'))
    press('user-dialog-submit')
    await screen.findByTestId('user-create-email-taken')
    await waitFor(() => expect(askedForAll()).toBe(true))
  })

  it('a MANAGER does not ask for it: the list is not his', async () => {
    session.user = { id: 'm-1', role: 'MANAGER' }
    http.post.mockRejectedValueOnce(refused(409, 'USER_EMAIL_EXISTS'))
    open()
    await waitFor(() => expect(http.get).toHaveBeenCalledWith('/finance/exchange-rate'))
    type('user-dialog-name', 'Дарина Ярошенко')
    type('user-dialog-email', 'daryna@example.com')
    type('user-dialog-legal-full-name', 'Ярошенко Дарина Іванівна')
    type('amount-currency-amount-input', '1000')
    press('user-dialog-submit')
    await screen.findByTestId('user-create-email-taken')
    await settle()
    expect(askedForAll()).toBe(false)
  })
})

// H-3: a link, the browser's Back, a reload.
describe('leaving the page', () => {
  const blocked = { status: 'blocked', proceed: vi.fn(), reset: vi.fn() }
  const held = () => !(blocker.mock.lastCall?.[0] as { disabled: boolean }).disabled

  it('is held only while something would be lost', () => {
    open()
    expect(held()).toBe(false)
    type('user-dialog-name', 'Дарина')
    expect(held()).toBe(true)
  })

  it('asks; «Залишитися» stays, «Вийти» goes on', () => {
    const { onClose } = open()
    blocker.mockReturnValue(blocked)
    type('user-dialog-name', 'Дарина')
    expect(screen.getByTestId('user-dialog-leave')).toHaveTextContent('Введені дані буде втрачено')
    press('user-dialog-leave-safe')
    expect(blocked.reset).toHaveBeenCalledOnce()
    expect(blocked.proceed).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    press('user-dialog-leave-act')
    expect(blocked.proceed).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('while a save runs: says that it goes on, and its outcome is still told', async () => {
    http.patch.mockReturnValue(new Promise(() => {}))
    open({ mode: 'edit', user: OLEH, open: undefined } as Partial<UserDialogProps>)
    await screen.findByTestId('user-dialog-bank-iban')
    type('user-dialog-name', 'Олег Ткаченко')
    blocker.mockReturnValue(blocked)
    press('user-dialog-submit')
    await waitFor(() =>
      expect(screen.getByTestId('user-dialog-leave')).toHaveTextContent(
        'Запит ще виконується, закриття його не скасує.',
      ),
    )
    press('user-dialog-leave-act')
    expect(writes()).toMatchObject([{ state: 'pending' }])
  })
})

describe('something else takes the place of the form', () => {
  const question = () => screen.queryByTestId('user-dialog-leave')
  const replace = (go: () => void) => act(() => replaceOpenForm(go))

  it('with unsaved values it asks first: «Залишитися» keeps the form, «Вийти» goes on', () => {
    const { onClose } = open()
    const go = vi.fn()
    type('user-dialog-name', 'Дарина')
    replace(go)
    expect(question()).toHaveTextContent('Вийти без збереження?')
    // One question at a time: the first asked is the one that is answered.
    const later = vi.fn()
    replace(later)
    press('user-dialog-leave-safe')
    expect(question()).toBeNull()
    expect(go).not.toHaveBeenCalled()
    expect(screen.getByTestId('user-dialog-name')).toHaveValue('Дарина')

    replace(go)
    press('user-dialog-leave-act')
    expect(go).toHaveBeenCalledOnce()
    expect(later).not.toHaveBeenCalled()
    // What comes next closes this form in the same step.
    expect(onClose).not.toHaveBeenCalled()
  })

  it('an untouched form and a closed one do not ask', () => {
    const { again } = open()
    const go = vi.fn()
    replace(go)
    expect(go).toHaveBeenCalledOnce()
    type('user-dialog-name', 'Дарина')
    again({ open: false } as Partial<UserDialogProps>)
    replace(go)
    expect(go).toHaveBeenCalledTimes(2)
    expect(question()).toBeNull()
  })
})

describe('containers', () => {
  it.each([
    [undefined, false],
    [true, true],
  ])('at 1440 with docked=%s the list beside it is guarded: %s', (docked, guard) => {
    setDeviceClass('large')
    open(docked === undefined ? {} : { docked })
    type('user-dialog-name', 'Дарина')
    expect(screen.queryAllByTestId('user-dialog-guard')).toHaveLength(guard ? 1 : 0)
  })

  it.each(['mobile', 'tablet', 'desktop'] as const)('%s: a named dialog', (device) => {
    setDeviceClass(device)
    open()
    const dialog = screen.getByRole('dialog', { name: 'Новий користувач' })
    expect(within(dialog).getByText('Створення')).toBeInTheDocument()
    expect(within(dialog).getByTestId('user-dialog-name')).toBeInTheDocument()
  })

  it.each(['mobile', 'tablet'] as const)('%s: the lead is the only «Скасувати»', (device) => {
    setDeviceClass(device)
    const { onClose } = open()
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape asks the same question as «Скасувати»', async () => {
    const { onClose } = open()
    type('user-dialog-name', 'Дарина')
    fireEvent.keyDown(screen.getByTestId('user-dialog-name'), { key: 'Escape' })
    expect(await screen.findByTestId('user-dialog-leave')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})

// Spec §2.9.1, §2.9.2: the outcome of a closed form comes to the list, never to another container.
describe('a form closed with an unsettled write', () => {
  const MARTA = { ...OLEH, id: 'u2', displayName: 'Марта Лис', email: 'marta@example.com' }

  /** The page's part: one create and one edit container, both told when to come back. */
  function Page() {
    const [creating, setCreating] = useState(false)
    const [user, setUser] = useState<UserProfileDto | null>(null)
    return (
      <>
        <button onClick={() => setCreating(true)}>create</button>
        <button onClick={() => setUser(OLEH)}>edit</button>
        <button onClick={() => setUser(MARTA as UserProfileDto)}>edit other</button>
        <UserDialog
          mode="create"
          open={creating}
          onClose={() => setCreating(false)}
          onReopen={() => setCreating(true)}
        />
        <UserDialog mode="edit" user={user} onClose={() => setUser(null)} onReopen={setUser} />
      </>
    )
  }
  function openPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const ui = (page: React.ReactNode) => (
      <QueryClientProvider client={client}>{page}</QueryClientProvider>
    )
    const view = render(ui(<Page />), { wrapper: I18nTestProvider })
    return {
      leavePage: () => view.rerender(ui(null)),
      comeBack: () => view.rerender(ui(<Page />)),
    }
  }
  const go = (name: string) => fireEvent.click(screen.getByText(name))
  const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const name = () => screen.getByTestId('user-dialog-name')
  const first = () => String(writes()[0]?.id)
  const reopen = () => {
    const [write] = writes()
    act(() => write?.onOpen?.())
  }
  const check = () => {
    const id = first()
    return act(() => checkWrite(id))
  }
  const profile = (over: object) => async () => ({ data: { user: { ...OLEH_FULL, ...over } } })
  const snack = () => feedback()[0]?.message

  /** Saves a new name, closes the form at once, and hands over the answer. */
  async function closeEdit() {
    let ok!: (value: unknown) => void
    let fail!: (reason: unknown) => void
    http.patch.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        ok = resolve
        fail = reject
      }),
    )
    const page = openPage()
    go('edit')
    await loaded()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
    press('user-dialog-cancel')
    await closed()
    expect(writes()).toMatchObject([
      { kind: 'edit', state: 'pending', name: OLEH.displayName, open: false },
    ])
    return { ...page, ok, fail }
  }

  it('closes without a question, still guards the page, and a success leaves only a snackbar', async () => {
    const { ok } = await closeEdit()
    expect(blocker.mock.calls.some(([o]) => o.disabled === false)).toBe(true)
    await act(async () => ok({ data: { ...OLEH_FULL, displayName: 'Олег Ткаченко' } }))
    expect(writes()).toEqual([])
    expect(snack()).toMatchObject({ values: { displayName: 'Олег Ткаченко' } })
    expect(blocker).toHaveBeenLastCalledWith(expect.objectContaining({ disabled: true }))
  })

  // PR #1876: the answer carries an open proposal either way; only a save that sent the share says so.
  it.each([
    ['closed', 'the share', 'proposal'],
    ['closed', 'the name', 'saved'],
    ['opened for Марта Лис', 'the share', 'proposal'],
    ['opened for Марта Лис', 'the name', 'saved'],
  ])('the dialog is %s before the answer, %s was sent: %s', async (state, sent, told) => {
    const share = { seniorSharePercent: 26, pendingSeniorShare: { percent: 40 } }
    profileAnswer = profile({ role: 'SENIOR', ...share })
    let ok!: (value: unknown) => void
    http.patch.mockReturnValueOnce(new Promise((resolve) => (ok = resolve)))
    openPage()
    go('edit')
    await loaded()
    if (sent === 'the name') type('user-dialog-name', 'Олег Ткаченко')
    else {
      const field = screen.getByRole('spinbutton', { name: 'Частка сеньйора у відсотках' })
      fireEvent.change(field, { target: { value: '40' } })
    }
    press('user-dialog-submit')
    if (sent === 'the share') {
      fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    }
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
    press('user-dialog-cancel')
    await closed()
    if (state !== 'closed') {
      go('edit other')
      await screen.findByDisplayValue('Марта Лис')
    }
    await act(async () => ok({ data: { ...OLEH_FULL, role: 'SENIOR', ...share } }))
    const proposal = ['Збережено. Сеньйору запропоновано 40% замість чинних 26%']
    // A closed form says «saved» by name.
    expect(said()).toEqual(told === 'proposal' ? proposal : ['Зміни збережено: Олег Ткач'])
    expect(writes()).toEqual([])
    // One message for one save: no other waits behind it.
    act(() => dismissFeedback(feedback()[0]!.id))
    expect(feedback()).toEqual([])
  })

  it('its answer does not close the form opened after it', async () => {
    const { ok } = await closeEdit()
    go('edit other')
    await waitFor(() => expect(name()).toHaveValue('Марта Лис'))
    await act(async () => ok({ data: OLEH_FULL }))
    await settle()
    expect(name()).toHaveValue('Марта Лис')
  })

  it('a failure waits with the typed values; «Відкрити» brings them back', async () => {
    const { fail } = await closeEdit()
    blocker.mockClear()
    await act(async () => fail(refused(403, 'FORBIDDEN')))
    expect(writes()).toMatchObject([{ state: 'failed', holdsValues: true }])
    // The typed values are only here, so the page is not left without a question.
    expect(blocker).toHaveBeenLastCalledWith(expect.objectContaining({ disabled: false }))
    // Another form in between takes nothing from it.
    go('create')
    type('user-dialog-name', 'Хтось')
    reopen()
    // Its own typed values are asked about first.
    expect(screen.getAllByTestId('user-dialog-name')).toHaveLength(1)
    press('user-dialog-leave-act')
    await waitFor(() => expect(screen.getAllByTestId('user-dialog-name')).toHaveLength(2))
    const values = screen
      .getAllByTestId('user-dialog-name')
      .map((el) => (el as HTMLInputElement).value)
    expect(values).toContain('Олег Ткаченко')
    expect(screen.getByTestId('user-edit-failed')).toBeInTheDocument()
    expect(writes()).toMatchObject([{ open: true }])
  })

  it('two forms wait at once: each comes back with its own values', async () => {
    const { fail } = await closeEdit()
    let failOther!: (reason: unknown) => void
    http.patch.mockReturnValueOnce(new Promise((_, reject) => (failOther = reject)))
    profileAnswer = profile(MARTA)
    const others = http.get.getMockImplementation()!
    http.get.mockImplementation((url: string) =>
      url === '/users/u2' ? profile(MARTA)() : others(url),
    )
    go('edit other')
    await loaded()
    type('user-dialog-name', 'Марта Лисенко')
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
    press('user-dialog-cancel')
    await closed()
    expect(writes()).toHaveLength(2)

    await act(async () => fail(refused(403, 'FORBIDDEN')))
    await act(async () => failOther(refused(403, 'FORBIDDEN')))
    const back = (userId: string) => {
      const write = writes().find((one) => one.userId === userId)
      act(() => write?.onOpen?.())
    }
    back('u1')
    await waitFor(() => expect(name()).toHaveValue('Олег Ткаченко'))
    // From one straight to the other.
    back('u2')
    await waitFor(() => expect(name()).toHaveValue('Марта Лисенко'))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    // Nothing of the first was lost, so nothing was asked.
    back('u1')
    await waitFor(() => expect(name()).toHaveValue('Олег Ткаченко'))
  })

  it('a failure seen and left on purpose is forgotten, an open question is not', async () => {
    const { fail } = await closeEdit()
    await act(async () => fail(refused(403, 'FORBIDDEN')))
    reopen()
    await screen.findByTestId('user-edit-failed')
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    press('user-dialog-submit')
    await screen.findByTestId('user-edit-unknown')
    press('user-dialog-cancel')
    const card = await screen.findByTestId('user-dialog-leave')
    expect(card).toHaveTextContent('Ще невідомо, чи зміни збережено.')
    press('user-dialog-leave-act')
    await closed()
    expect(writes()).toMatchObject([{ state: 'unknown', open: false }])

    later()
    await check()
    expect(writes()).toMatchObject([{ state: 'unchanged' }])
    reopen()
    expect(await screen.findByTestId('user-edit-failed')).toBeInTheDocument()
    expect(name()).toHaveValue('Олег Ткаченко')
    press('user-dialog-cancel')
    press('user-dialog-leave-act')
    await closed()
    expect(writes()).toEqual([])
  })

  // R4-H-1: hiding the banner says nothing about the request.
  it('hidden while the server may be at it: the next form waits for the time, then is fresh', async () => {
    const { fail } = await closeEdit()
    await act(async () => fail(NO_ANSWER))
    const id = first()
    act(() => dropWrite(id))
    go('edit')
    expect(await screen.findByTestId('user-edit-held')).toHaveTextContent(HELD)
    expect(screen.queryByTestId('user-dialog-name')).toBeNull()
    press('user-dialog-open-fresh')
    expect(screen.queryByTestId('user-dialog-name')).toBeNull()
    later()
    press('user-dialog-open-fresh')
    await loaded()
    expect(name()).toHaveValue(OLEH.displayName)
    expect(screen.queryByTestId('user-edit-unknown')).toBeNull()
  })

  it('hidden after a refusal: a definite answer, so the next form is there at once', async () => {
    const { fail } = await closeEdit()
    await act(async () => fail(refused(403, 'FORBIDDEN')))
    const id = first()
    act(() => dropWrite(id))
    go('edit')
    await loaded()
    expect(screen.queryByTestId('user-edit-held')).toBeNull()
    expect(name()).toHaveValue(OLEH.displayName)
  })

  // H-1: never a second form, so never a second PATCH, for a person whose last edit is not settled.
  it('opening the same person leads back to the edit that is not settled', async () => {
    const { fail } = await closeEdit()
    go('edit')
    expect(await screen.findByTestId('user-dialog-name')).toHaveValue('Олег Ткаченко')
    expect(screen.getByTestId('form-fields')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('user-dialog-submit')).toHaveAttribute('aria-busy', 'true')
    press('user-dialog-cancel')
    await closed()
    await act(async () => fail(NO_ANSWER))
    go('edit')
    expect(await screen.findByTestId('user-edit-unknown')).toBeInTheDocument()
    expect(name()).toHaveValue('Олег Ткаченко')
    expect(writes()).toMatchObject([{ state: 'unknown', open: true }])
    expect(http.patch).toHaveBeenCalledTimes(1)
  })

  it('a settled one holds nothing: the same person opens in a fresh form', async () => {
    const { fail } = await closeEdit()
    await act(async () => fail(refused(403, 'FORBIDDEN')))
    go('edit')
    await loaded()
    expect(name()).toHaveValue(OLEH.displayName)
  })

  describe('its form went with the page', () => {
    const waiting = () => screen.findByTestId('user-edit-waiting')
    const gone = async () => {
      const page = await closeEdit()
      page.leavePage()
      page.comeBack()
      go('edit')
      return page
    }

    it('pending, then unknown: a check instead of a form; once saved it closes', async () => {
      const { fail } = await gone()
      expect(await waiting()).toHaveTextContent('Зберігаємо зміни: Олег Ткач')
      expect(screen.getByRole('dialog', { name: 'Редагувати користувача' })).toBeInTheDocument()
      expect(await waiting()).toHaveAttribute('role', 'status')
      expect(screen.queryByTestId('user-dialog-name')).toBeNull()
      expect(screen.getByTestId('user-dialog-check')).toHaveAttribute('aria-disabled', 'true')
      await act(async () => fail(NO_ANSWER))
      expect(await waiting()).toHaveTextContent('Невідомо, чи зміни збережено: Олег Ткач')

      press('user-dialog-check')
      expect(screen.getByTestId('user-dialog-check')).toHaveTextContent('Перевірити')
      expect(screen.getByTestId('user-dialog-check')).toHaveAttribute('aria-disabled', 'true')
      await waitFor(async () => expect(await waiting()).toHaveTextContent(STILL))
      expect(screen.getByTestId('user-dialog-check')).toHaveTextContent('Перевірити')

      profileAnswer = profile({ displayName: 'Олег Ткаченко' })
      press('user-dialog-check')
      await closed()
      expect(writes()).toEqual([])
      expect(http.patch).toHaveBeenCalledTimes(1)
      // A check is no answer to the request, so the next form waits for the time.
      go('edit')
      await screen.findByTestId('user-edit-held')
      later()
      press('user-dialog-open-fresh')
      await loaded()
    })

    it('not saved: «Відкрити» starts a fresh form', async () => {
      const { fail } = await gone()
      await act(async () => fail(NO_ANSWER))
      later()
      press('user-dialog-check')
      expect(await screen.findByTestId('user-dialog-open-fresh')).toHaveTextContent('Відкрити')
      expect(await waiting()).toHaveTextContent('«Відкрити» покаже дані з сервера.')
      press('user-dialog-open-fresh')
      await loaded()
      expect(name()).toHaveValue(OLEH.displayName)
      expect(writes()).toEqual([])
    })

    it('a form of someone else that waits is kept when the fresh one starts', async () => {
      const page = await closeEdit()
      page.leavePage()
      page.comeBack()
      const others = http.get.getMockImplementation()!
      http.get.mockImplementation((url: string) =>
        url === '/users/u2' ? profile(MARTA)() : others(url),
      )
      go('edit other')
      await loaded()
      http.patch.mockReturnValueOnce(new Promise(() => {}))
      type('user-dialog-name', 'Марта Лисенко')
      press('user-dialog-submit')
      await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
      press('user-dialog-cancel')
      await closed()

      go('edit')
      await waiting()
      await act(async () => page.fail(refused(403, 'FORBIDDEN')))
      press('user-dialog-open-fresh')
      await waitFor(() => expect(name()).toHaveValue(OLEH.displayName))
      press('user-dialog-cancel')
      await closed()
      go('edit other')
      await waitFor(() => expect(name()).toHaveValue('Марта Лисенко'))
    })

    // R4-M-3: beside the list its banner would say the same a second time.
    it('open it is the only one to say so; closing it settles nothing', async () => {
      await gone()
      await waiting()
      expect(writes()).toMatchObject([{ state: 'pending', open: true }])
      press('user-dialog-cancel')
      await closed()
      expect(writes()).toMatchObject([{ state: 'pending', open: false }])
    })
  })

  describe('an edit without a form of this page', () => {
    const lost = (of = OLEH.id) =>
      void sendRequest(of, () => Promise.reject(NO_ANSWER)).catch(() => {})
    const put = (over: Partial<Write>) =>
      act(() =>
        putWrite({
          id: 'gone',
          kind: 'edit',
          state: 'unknown',
          userId: OLEH.id,
          name: '',
          open: false,
          holdsValues: false,
          ...over,
        }),
      )

    it('after a reload only the time is waited for, then a fresh form', async () => {
      openPage()
      lost()
      put({ reloaded: true })
      go('edit')
      const alert = await screen.findByTestId('user-edit-waiting')
      expect(alert).toHaveTextContent('Невідомо, чи зміни збережено: Олег Ткач')
      press('user-dialog-open-fresh')
      expect(alert).toHaveTextContent(HELD)
      expect(alert).not.toHaveTextContent('Перевірте')
      expect(screen.getByTestId('user-dialog-open-fresh')).toHaveTextContent('Відкрити')
      expect(screen.queryByTestId('user-dialog-name')).toBeNull()
      later()
      press('user-dialog-open-fresh')
      await loaded()
      expect(writes()).toEqual([])
    })

    it('at 1440 it stands beside the list and does not guard it', async () => {
      setDeviceClass('large')
      put({})
      open({ mode: 'edit', user: OLEH, open: undefined, docked: true } as Partial<UserDialogProps>)
      const alert = await screen.findByTestId('user-edit-waiting')
      expect(alert).toHaveAttribute('role', 'alert')
      expect(screen.getByText('Редагувати')).toBeInTheDocument()
      expect(screen.getByTestId('user-dialog-cancel')).toHaveTextContent('Закрити')
      expect(screen.queryByTestId('user-dialog-guard')).toBeNull()
    })

    it('a form that waits in another container comes back itself', async () => {
      openPage()
      const onOpen = vi.fn()
      put({ onOpen })
      go('edit')
      await waitFor(() => expect(onOpen).toHaveBeenCalledOnce())
      await closed()
      expect(writes()).toHaveLength(1)
    })

    it('of another person it holds nobody else', async () => {
      openPage()
      lost('u2')
      put({ userId: 'u2' })
      go('edit')
      await loaded()
      expect(screen.queryByTestId('user-edit-waiting')).toBeNull()
    })
  })

  it('off the page the outcome is still told, without the form', async () => {
    const { leavePage, fail } = await closeEdit()
    leavePage()
    await act(async () => fail(NO_ANSWER))
    expect(writes()).toMatchObject([{ state: 'unknown', holdsValues: false, onOpen: undefined }])
    profileAnswer = profile({ displayName: 'Олег Ткаченко' })
    await check()
    expect(writes()).toEqual([])
    expect(snack()).toMatchObject({ values: { displayName: 'Олег Ткаченко' } })
  })

  it('payout details changed meanwhile, found after the form was closed: the page offers to compare', async () => {
    openPage()
    go('edit')
    await loaded()
    type('user-dialog-bank-recipient', 'Ткач О. П.')
    let answer: ((value: unknown) => void) | undefined
    profileAnswer = () => new Promise((resolve) => (answer = resolve))
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    await waitFor(() => expect(answer).toBeDefined())
    press('user-dialog-cancel')
    await closed()
    const user = { ...OLEH_FULL, bankUahIban: `UA${'3'.repeat(27)}` }
    await act(async () => answer!({ data: { user } }))
    expect(writes()).toMatchObject([{ kind: 'edit', state: 'conflict' }])
    reopen()
    expect(await screen.findByTestId('payout-moved')).toBeInTheDocument()
    expect(http.patch).not.toHaveBeenCalled()
  })

  it('a conflict with a save that can no longer land: the own values alone hold the form', async () => {
    const { fail } = await closeEdit()
    await act(async () => fail(NO_ANSWER))
    later()
    profileAnswer = profile({ displayName: 'Олег Новий' })
    await check()
    reopen()
    expect(await screen.findByTestId('field-note-displayName')).toHaveTextContent(
      'Ваше: Олег Ткаченко',
    )
    press('user-dialog-cancel')
    expect(await screen.findByTestId('user-dialog-leave')).toBeInTheDocument()
  })

  it('a conflict: «Порівняти» shows the server’s values and the own ones under them', async () => {
    const { fail } = await closeEdit()
    await act(async () => fail(NO_ANSWER))
    profileAnswer = profile({ displayName: 'Олег Новий', phone: '+380671234567' })
    await check()
    expect(writes()).toMatchObject([{ state: 'conflict', open: false }])
    reopen()
    expect(await screen.findByTestId('user-edit-conflict')).toHaveTextContent(
      'Профіль змінили, поки зберігалися ваші зміни',
    )
    expect(name()).toHaveValue('Олег Новий')
    expect(screen.getByTestId('field-note-displayName')).toHaveTextContent('Ваше: Олег Ткаченко')
    // Nobody typed a phone here: the newer one of the server stands without a note (P-H-2).
    expect(screen.queryByTestId('field-note-phone')).toBeNull()
    expect(screen.queryByTestId('field-note-email')).toBeNull()
    expect(screen.queryByTestId('user-edit-unknown')).toBeNull()
    expect(writes()).toEqual([])
    expect(http.patch).toHaveBeenCalledTimes(1)
    // The own values live only here, so leaving asks.
    press('user-dialog-cancel')
    fireEvent.click(await screen.findByTestId('user-dialog-leave-safe'))

    // R4-H-6: the first PATCH may still land, over whatever is saved before it.
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    expect(await screen.findByTestId('user-edit-held')).toHaveTextContent(HELD)
    expect(screen.getByTestId('user-edit-conflict')).toBeInTheDocument()
    await settle()
    expect(http.patch).toHaveBeenCalledTimes(1)
    later()
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
    expect(http.patch.mock.calls[1]?.[1]).toEqual({ displayName: 'Олег Ткаченко' })
    await closed()
  })

  it('a conflict not compared yet: the same person opens in that form', async () => {
    const { fail } = await closeEdit()
    await act(async () => fail(NO_ANSWER))
    profileAnswer = profile({ displayName: 'Олег Новий' })
    await check()
    go('edit')
    expect(await screen.findByTestId('user-edit-conflict')).toBeInTheDocument()
    expect(name()).toHaveValue('Олег Новий')
  })

  // The late PATCH may have put its money over what the conflict showed.
  it('after a conflict the money the lost save sent goes with the next one', async () => {
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    openPage()
    go('edit')
    await loaded()
    type('user-dialog-bank-recipient', 'Ткаченко Олег')
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    await screen.findByTestId('user-edit-unknown')
    profileAnswer = profile({ bankUahRecipient: 'Хтось Інший' })
    press('user-dialog-check')
    await screen.findByTestId('user-edit-conflict')
    await settle()
    later()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    // The set goes out again, so the question shows the account it carries.
    expect(await screen.findByTestId('money-change-bankUahIban')).toHaveTextContent('Не змінюється')
    press('user-dialog-money-confirm-act')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
    expect(http.patch.mock.calls[1]?.[1]).toMatchObject({ bankUahRecipient: 'Хтось Інший' })
  })

  it('a conflict found once the lost save can no longer land sends none of its money', async () => {
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    openPage()
    go('edit')
    await loaded()
    type('user-dialog-bank-recipient', 'Ткаченко Олег')
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    await screen.findByTestId('user-edit-unknown')
    profileAnswer = profile({ bankUahRecipient: 'Хтось Інший' })
    later()
    press('user-dialog-check')
    await screen.findByTestId('user-edit-conflict')
    await settle()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
    expect(http.patch.mock.calls[1]?.[1]).toMatchObject({ displayName: 'Олег Ткаченко' })
    expect(http.patch.mock.calls[1]?.[1]).not.toHaveProperty('bankUahRecipient')
  })

  // Only what the lost request carried may still land, so nothing else goes with the next save.
  it('after a conflict the money someone else changed is not sent back', async () => {
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    openPage()
    go('edit')
    await loaded()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    await screen.findByTestId('user-edit-unknown')
    profileAnswer = profile({ displayName: 'Олег Новий', bankUahRecipient: 'Хтось Інший' })
    press('user-dialog-check')
    await screen.findByTestId('user-edit-conflict')
    await settle()
    later()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
    expect(http.patch.mock.calls[1]).toEqual(['/users/u1', { displayName: 'Олег Ткаченко' }])
  })

  it('a role that was only picked is not kept over the one the server has', async () => {
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    const user = userEvent.setup()
    openPage()
    go('edit')
    await loaded()
    type('user-dialog-name', 'Олег Ткаченко')
    await user.click(screen.getByTestId('user-dialog-role-trigger'))
    await user.click(await screen.findByRole('option', { name: 'HR' }))
    press('user-dialog-submit')
    await screen.findByTestId('user-edit-unknown')
    profileAnswer = profile({ displayName: 'Олег Новий' })
    press('user-dialog-check')
    await screen.findByTestId('user-edit-conflict')
    expect(screen.getByTestId('user-dialog-role-trigger')).toHaveTextContent('Джуніор')
  })

  it('a conflict found in the open form is shown there at once', async () => {
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    openPage()
    go('edit')
    await loaded()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    await screen.findByTestId('user-edit-unknown')
    let answer!: (value: unknown) => void
    profileAnswer = () => new Promise((resolve) => (answer = resolve))
    press('user-dialog-check')
    const button = screen.getByTestId('user-dialog-check')
    expect(button).toHaveTextContent('Перевірити')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    await act(async () => answer({ data: { user: { ...OLEH_FULL, displayName: 'Олег Новий' } } }))
    expect(await screen.findByTestId('user-edit-conflict')).toBeInTheDocument()
    expect(name()).toBeEnabled()
  })

  it('a check without an answer keeps the question', async () => {
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    openPage()
    go('edit')
    await loaded()
    type('user-dialog-name', 'Олег Ткаченко')
    press('user-dialog-submit')
    await screen.findByTestId('user-edit-unknown')
    profileAnswer = () => Promise.reject(NO_ANSWER)
    press('user-dialog-check')
    await waitFor(() =>
      expect(screen.getByTestId('user-edit-unknown')).toHaveTextContent(
        'Перевірка не вдалася. Спробуйте ще раз.',
      ),
    )
    expect(screen.getByTestId('user-dialog-check')).toHaveTextContent('Перевірити')
  })

  it('a create closed while it runs and not found later starts again with every value', async () => {
    let fail!: (reason: unknown) => void
    http.post.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    openPage()
    go('create')
    await createJunior()
    await waitFor(() => expect(http.post).toHaveBeenCalledTimes(1))
    press('user-dialog-cancel')
    await closed()
    await act(async () => fail(NO_ANSWER))
    expect(writes()).toMatchObject([
      { kind: 'create', state: 'unknown', email: 'daryna@example.com' },
    ])
    await check()
    expect(writes()).toMatchObject([{ state: 'unchanged' }])
    reopen()
    await waitFor(() => expect(stepShown()).toBe('1'))
    expect(name()).toHaveValue('Дарина Ярошенко')
    expect(screen.queryByTestId('user-create-unknown')).toBeNull()
    expect(writes()).toEqual([])
    press('wizard-next-btn')
    press('wizard-next-btn')
    press('user-dialog-submit')
    await waitFor(() => expect(http.post).toHaveBeenCalledTimes(2))
    expect(http.post.mock.calls[1]).toEqual(http.post.mock.calls[0])
  })
})

// The API names the fields of a 400 (`ZodExceptionFilter`).
describe('a refusal by field', () => {
  const fields = (...errors: object[]) => ({
    isAxiosError: true,
    response: { status: 400, data: { statusCode: 400, message: 'Validation failed', errors } },
  })

  it('on create: the first broken step, its field with the message and the focus', async () => {
    http.post.mockRejectedValueOnce(
      fields({ path: 'bankUahIban' }, { path: 'displayName', code: 'DISPLAY_NAME_MIN' }),
    )
    open()
    await createJunior()
    await waitFor(() => expect(stepShown()).toBe('1'))
    const name = screen.getByTestId('user-dialog-name')
    await waitFor(() => expect(name).toHaveFocus())
    expect(name).toHaveAccessibleDescription('Ім’я: мінімум 2 символи')
    expect(screen.queryByTestId('user-create-failed')).toBeNull()
    type('user-dialog-name', 'Дарина Нова')
    expect(name).not.toHaveAttribute('aria-invalid')
  })

  it('on edit: at the field, without a general alert', async () => {
    http.patch.mockRejectedValueOnce(fields({ path: 'displayName', code: 'DISPLAY_NAME_MIN' }))
    open({ mode: 'edit', user: OLEH } as Partial<UserDialogProps>)
    const name = screen.getByTestId('user-dialog-name')
    await waitFor(() => expect(name).toBeEnabled())
    type('user-dialog-name', 'Олег Т')
    press('user-dialog-submit')
    await waitFor(() => expect(name).toHaveFocus())
    expect(name).toHaveAccessibleDescription('Ім’я: мінімум 2 символи')
    expect(screen.queryByTestId('user-edit-failed')).toBeNull()
  })

  it('on edit there are no steps to go back to', async () => {
    http.patch.mockRejectedValueOnce(fields({ path: 'legalFullName' }))
    open({ mode: 'edit', user: OLEH } as Partial<UserDialogProps>)
    const legal = await screen.findByTestId('user-dialog-legal-full-name')
    type('user-dialog-legal-full-name', 'Ткач Олег')
    press('user-dialog-submit')
    await waitFor(() => expect(legal).toHaveFocus())
    expect(screen.queryByTestId('wizard-back-btn')).toBeNull()
  })

  it('a field that is not in the form keeps the general alert too', async () => {
    http.patch.mockRejectedValueOnce(fields({ path: 'displayName' }, { path: 'secret' }))
    open({ mode: 'edit', user: OLEH } as Partial<UserDialogProps>)
    const name = screen.getByTestId('user-dialog-name')
    await waitFor(() => expect(name).toBeEnabled())
    type('user-dialog-name', 'Олег Т')
    press('user-dialog-submit')
    expect(await screen.findByTestId('user-edit-failed')).toBeInTheDocument()
    expect(name).toHaveAttribute('aria-invalid', 'true')
  })
})
