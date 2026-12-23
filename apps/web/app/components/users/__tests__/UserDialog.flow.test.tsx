/**
 * The user form end to end (slice 4b): three create steps with one POST, its result and its
 * failures, the contract on demand, and an edit that confirms a new email and new money.
 * React Query is real; only the HTTP client, the router and the editor are replaced.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UserProfileDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { UserDialog, type UserDialogProps } from '../UserDialog'

const { session, navigate, toastSuccess, http, reloadGuard, blocker } = vi.hoisted(() => ({
  blocker: vi.fn(),
  session: { user: { id: 'admin-1', role: 'ADMIN' } as { id: string; role: string } | null },
  reloadGuard: vi.fn(),
  navigate: vi.fn(),
  toastSuccess: vi.fn(),
  http: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
}))
vi.mock('@/context/auth', () => ({ useAuth: () => session, isStillSignedInAs: async () => true }))
vi.mock('@/lib/axios', () => ({ api: http }))
vi.mock('@/hooks/use-reload-guard', () => ({ useReloadGuard: reloadGuard }))
vi.mock('sonner', () => ({ toast: { success: toastSuccess, error: vi.fn() } }))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children?: React.ReactNode }) => <a href="#projects">{children}</a>,
  useBlocker: blocker,
  useNavigate: () => navigate,
}))
vi.mock('@/components/user-profile/contract/ContractEditor', () => ({
  ContractEditor: (p: { value: string; onChange: (v: string) => void; readOnly: boolean }) => (
    <textarea
      data-testid="editor"
      value={p.value}
      readOnly={p.readOnly}
      onChange={(e) => p.onChange(e.target.value)}
    />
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

let teamsAnswer: unknown[]
let contractAnswer: () => Promise<unknown>
let profileAnswer: () => Promise<unknown>

beforeEach(async () => {
  vi.clearAllMocks()
  blocker.mockReturnValue({ status: 'idle' })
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
  press('user-dialog-submit')
}

/** Reachable, so not in a hidden step. */
const reachable = (testId: string) =>
  [...screen.queryAllByRole('textbox'), ...screen.queryAllByRole('combobox')].includes(
    screen.getByTestId(testId),
  )

describe('create steps', () => {
  it('«Далі» keeps the step until its fields are right, and focuses the first of them', async () => {
    open()
    expect(screen.queryByText('Email обов’язковий')).toBeNull()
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
    expect(screen.getByTestId('user-dialog-email')).toBeDisabled()
    expect(screen.getByTestId('user-dialog-cancel')).toHaveTextContent('Закрити')
    expect(within(screen.getByRole('dialog')).getByRole('status')).toHaveTextContent('Створюємо')
    press('user-dialog-submit')
    press('wizard-back-btn')
    press('dialog-close')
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
    http.post.mockResolvedValue({ data: { user: { id: 'd1' }, team: { id: 't1' } } })
    const user = userEvent.setup()
    const { onClose } = open()
    type('user-dialog-name', 'Тарас Савчук')
    type('user-dialog-email', 'taras@example.com')
    press('wizard-next-btn')
    await user.click(screen.getByTestId('user-dialog-role-trigger'))
    await user.click(await screen.findByRole('option', { name: /Дроп/ }))
    await screen.findByTestId(`user-dialog-hr-chip-${HR}`)
    expect(screen.getByTestId('user-dialog-drop-note')).toHaveTextContent(
      'Дропу не зберігаються особистий email і мова інтерфейсу з кроку «Особа». Якщо обрати іншу роль, вони повернуться.',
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
    expect(toastSuccess).toHaveBeenCalledWith('Дропа створено', { duration: 4500 })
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

describe('the contract of the created user', () => {
  async function onContract() {
    const view = open()
    await createJunior()
    await screen.findByTestId('user-create-result')
    http.post.mockClear()
    press('user-create-add-contract')
    return view
  }

  it('«Позначити готовим» saves a changed text first', async () => {
    const { onClose } = await onContract()
    fireEvent.change(await screen.findByTestId('editor'), { target: { value: 'Новий текст' } })
    press('wizard-mark-ready-btn')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    const path = `/users/${CONTRACT.userId}/contract`
    expect(http.patch).toHaveBeenCalledWith(path, { bodyMarkdown: 'Новий текст' })
    expect(http.post).toHaveBeenCalledWith(`${path}/ready`)
    expect(toastSuccess).toHaveBeenCalledWith(
      'Користувача створено, контракт готовий до підписання',
      { duration: 4500 },
    )
  })

  it('«Зберегти чернетку» with an untouched text sends nothing', async () => {
    const { onClose } = await onContract()
    await screen.findByTestId('editor')
    press('wizard-save-draft-btn')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(http.patch).not.toHaveBeenCalled()
    expect(http.post).not.toHaveBeenCalled()
    expect(toastSuccess).toHaveBeenCalledWith(
      'Користувача створено, контракт збережено як чернетку',
      { duration: 4500 },
    )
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
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  it.each([
    ['wizard-mark-ready-btn', 'wizard-save-draft-btn'],
    ['wizard-save-draft-btn', 'wizard-mark-ready-btn'],
  ])('%s is the one that waits, and the text is locked', async (pressed, other) => {
    await onContract()
    fireEvent.change(await screen.findByTestId('editor'), { target: { value: 'Новий текст' } })
    expect(guarded()).toEqual([true, 'dirty-form'])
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
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    press('wizard-mark-ready-btn')
    expect(await screen.findByTestId('user-contract-save-failed')).toBeInTheDocument()
    expect(http.post).not.toHaveBeenCalled()
    expect(screen.getByTestId('editor')).toHaveValue('Новий текст')
    http.post.mockRejectedValueOnce(NO_ANSWER)
    press('wizard-mark-ready-btn')
    expect(await screen.findByTestId('user-contract-ready-failed')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('no template for the role: back on the result, with «Готово» only', async () => {
    contractAnswer = () => Promise.reject(refused(404, 'CONTRACT_TEMPLATE_MISSING'))
    await onContract()
    expect(await screen.findByText(/немає активного шаблону/)).toBeInTheDocument()
    expect(screen.getByTestId('user-create-done')).toBeInTheDocument()
    expect(screen.queryByTestId('user-create-add-contract')).toBeNull()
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

describe('leaving', () => {
  it('an untouched form closes at once', () => {
    const { onClose } = open()
    press('user-dialog-cancel')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a typed form asks: «Залишитися» keeps it, «Вийти» loses it', async () => {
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
    expect(screen.getByTestId('user-dialog-name')).toBeDisabled()
    press('user-dialog-submit')
    expect(http.patch).not.toHaveBeenCalled()
    await act(async () => answer({ data: { user: OLEH_FULL, permissions: {}, data: {} } }))
    expect(await ready()).toHaveValue(IBAN)
    expect(screen.queryByTestId('user-edit-loading')).toBeNull()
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

  it('one page under its own name, with no message before «Зберегти»', async () => {
    openEdit()
    await ready()
    expect(screen.getByRole('dialog', { name: 'Редагувати користувача' })).toBeInTheDocument()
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
    await waitFor(() => expect(screen.getByTestId('user-dialog-name')).toBeEnabled())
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
    press('user-dialog-submit')
    await waitFor(() =>
      expect(screen.getByTestId('user-dialog-submit')).toHaveAttribute('aria-busy', 'true'),
    )
    expect(within(screen.getByRole('dialog')).getByRole('status')).toHaveTextContent('Зберігаємо')
    expect(screen.getByTestId('user-dialog-cancel')).toHaveTextContent('Закрити')
    expect(blocker.mock.lastCall?.[0]).toMatchObject({ disabled: false })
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

  // The first save may have landed, so the old value is news to the server too.
  it.each([
    ['put back to the old value', '1000', { monthlySalary: 1000 }],
    ['changed again', '1700', { monthlySalary: 1700 }],
  ])('after a save without an answer the salary is sent: %s', async (_, again, sent) => {
    http.patch.mockRejectedValueOnce(NO_ANSWER)
    openEdit()
    await ready()
    type('amount-currency-amount-input', '1500')
    press('user-dialog-submit')
    // The profile is read again after every save: by now it is the new one.
    const landed = { ...OLEH_FULL, monthlySalary: '1500.00' }
    profileAnswer = async () => ({ data: { user: landed, permissions: {}, data: {} } })
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    await screen.findByTestId('user-edit-unknown')
    type('amount-currency-amount-input', again)
    expect(guarded()).toEqual([true, 'dirty-form'])
    press('user-dialog-submit')
    const card = await screen.findByTestId('user-dialog-money-confirm')
    expect(card.textContent?.replace(/\s/g, ' ')).toMatch(/Було1 ?500/)
    press('user-dialog-money-confirm-act')
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
    expect(http.patch.mock.calls[1]?.[1]).toMatchObject(sent)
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

  it('a cleared salary is sent as cleared, after the question', async () => {
    // A role that must have none: a JUNIOR or HR is refused an empty one.
    const admin = { ...OLEH_FULL, role: 'ADMIN' }
    profileAnswer = async () => ({ data: { user: admin, permissions: {}, data: {} } })
    openEdit({ user: { ...OLEH, role: 'ADMIN' } } as Partial<UserDialogProps>)
    await waitFor(() => expect(screen.getByTestId('user-dialog-name')).toBeEnabled())
    type('amount-currency-amount-input', '')
    press('user-dialog-submit')
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
    expect(http.patch.mock.calls[0]?.[1]).toMatchObject({ monthlySalary: null })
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
    expect(toastSuccess).toHaveBeenCalledWith('Зміни збережено')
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
    expect(card).toHaveTextContent('для Олег Ткач.')
    press('email-change-warning-safe')
    await waitFor(() => expect(screen.queryByTestId('email-change-warning')).toBeNull())
    await settle()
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

  it.each(['USER_EMAIL_EXISTS', 'EMAIL_TAKEN_BY_ANOTHER_USER'])(
    'an email in use (%s): its field says so until it is changed',
    async (code) => {
      http.patch.mockRejectedValueOnce(refused(409, code))
      openEdit()
      await ready()
      type('user-dialog-email', 'taken@example.com')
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
    press('user-dialog-submit')
    expect(http.patch).not.toHaveBeenCalled()
    answer(async () => ({ data: RATES }))
    press('user-salary-rate-retry')
    await waitFor(() => expect(screen.queryByText(message)).toBeNull())
    expect(screen.queryByTestId('user-salary-rate-retry')).toBeNull()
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

// M-1, spec 2.5: the user exists, and the way back leads to the same steps.
describe('the way back after the create', () => {
  async function onResult() {
    const view = open()
    await createJunior()
    await screen.findByTestId('user-create-result')
    http.post.mockClear()
    return view
  }
  const patched = () => http.patch.mock.calls.map(([url, body]) => [url, body])

  it('«Назад» from the result; what only a create sets is read-only on both steps', async () => {
    await onResult()
    press('wizard-back-btn')
    expect(stepShown()).toBe('3')
    expect(screen.getByTestId('user-dialog-bank-iban')).toHaveValue(IBAN)
    expect(screen.queryByTestId('user-form-lock-note')).toBeNull()
    press('wizard-back-btn')
    expect(stepShown()).toBe('2')
    expect(screen.getByTestId('user-form-lock-note')).toHaveTextContent('Запит на створення')
    expect(screen.getByTestId('user-dialog-role-trigger')).toHaveAttribute('readonly')
    press('wizard-back-btn')
    expect(stepShown()).toBe('1')
    expect(screen.getByTestId('user-form-lock-note')).toBeInTheDocument()
    expect(screen.getByDisplayValue('daryna@example.com')).toHaveAttribute('readonly')
    expect(screen.getByTestId('user-dialog-name')).toBeEnabled()
    expect(screen.queryByTestId('wizard-back-btn')).toBeNull()
    expect(screen.getByTestId('user-dialog-cancel')).toHaveTextContent('Закрити')
  })

  it('«Далі» without a change sends nothing and ends on the result', async () => {
    await onResult()
    press('wizard-back-btn')
    press('wizard-next-btn')
    expect(await screen.findByTestId('user-create-result')).toBeInTheDocument()
    await settle()
    expect(http.patch).not.toHaveBeenCalled()
    expect(http.post).not.toHaveBeenCalled()
  })

  it('«Далі» with a change is one PATCH to the created user, then the next step', async () => {
    await onResult()
    press('wizard-back-btn')
    press('wizard-back-btn')
    press('wizard-back-btn')
    type('user-dialog-name', 'Дарина Яремчук')
    press('wizard-next-btn')
    await waitFor(() => expect(stepShown()).toBe('2'))
    expect(patched()).toEqual([
      [`/users/${CONTRACT.userId}`, expect.objectContaining({ displayName: 'Дарина Яремчук' })],
    ])
    expect(patched()[0]?.[1]).not.toHaveProperty('monthlySalary')
    expect(patched()[0]?.[1]).not.toHaveProperty('email')
    press('wizard-next-btn')
    press('wizard-next-btn')
    expect(await screen.findByTestId('user-create-result')).toHaveTextContent('Дарина Яремчук')
    expect(http.patch).toHaveBeenCalledTimes(1)
    expect(http.post).not.toHaveBeenCalled()
  })

  it('changed money is confirmed under the name of the created user', async () => {
    await onResult()
    press('wizard-back-btn')
    type('amount-currency-amount-input', '1500')
    press('wizard-next-btn')
    const card = await screen.findByTestId('user-dialog-money-confirm')
    expect(card).toHaveTextContent('Дарина Ярошенко:')
    expect(card.textContent?.replace(/\s/g, ' ')).toMatch(/Було.*1 ?000.*Стане.*1 ?500/)
    expect(http.patch).not.toHaveBeenCalled()
    press('user-dialog-money-confirm-act')
    const result = await screen.findByTestId('user-create-result')
    expect(result.textContent).toMatch(/1\s?500/)
    expect(patched()).toEqual([
      [`/users/${CONTRACT.userId}`, expect.objectContaining({ monthlySalary: 1500 })],
    ])
  })

  it('a PATCH that failed keeps the step and the values', async () => {
    http.patch.mockRejectedValueOnce(refused(403, 'FORBIDDEN'))
    await onResult()
    press('wizard-back-btn')
    type('user-dialog-bank-recipient', 'Яремчук Дарина')
    press('wizard-next-btn')
    // The payout details are money too.
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    expect(await screen.findByTestId('user-edit-failed')).toBeInTheDocument()
    expect(stepShown()).toBe('3')
    expect(screen.getByTestId('user-dialog-bank-recipient')).toHaveValue('Яремчук Дарина')
  })

  it('a step that is broken stays, and sends nothing', async () => {
    await onResult()
    press('wizard-back-btn')
    type('user-dialog-bank-iban', 'UA1')
    press('wizard-next-btn')
    expect(screen.getByTestId('user-dialog-bank-iban')).toHaveAttribute('aria-invalid', 'true')
    expect(http.patch).not.toHaveBeenCalled()
  })

  it('leaving with a change says that the user exists', async () => {
    const { onClose } = await onResult()
    press('wizard-back-btn')
    type('user-dialog-bank-recipient', 'Яремчук Дарина')
    press('dialog-close')
    expect(await screen.findByTestId('user-dialog-leave')).toHaveTextContent(
      'Користувача вже створено. Незбережені зміни на цьому кроці буде втрачено.',
    )
    expect(onClose).not.toHaveBeenCalled()
  })

  it('«Назад» from the contract keeps its text', async () => {
    await onResult()
    press('user-create-add-contract')
    fireEvent.change(await screen.findByTestId('editor'), { target: { value: 'Новий текст' } })
    press('wizard-back-btn')
    expect(screen.getByTestId('user-create-result')).toBeInTheDocument()
    expect(guarded()).toEqual([true, 'dirty-form'])
    press('user-create-add-contract')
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
    await waitFor(() => expect(alert).toHaveTextContent('Його має Тарас Савчук (архів)'))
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
    await screen.findByTestId('user-create-email-taken')
    await settle()
    expect(screen.queryByTestId('user-email-holder-open')).toBeNull()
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
