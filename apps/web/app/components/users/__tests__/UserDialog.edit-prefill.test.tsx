/**
 * task-slim-users-projection — UserDialog edit-mode prefill from full profile.
 *
 * WHY this exists (AC2 / AC «пикеры работают» + non-regression):
 *   GET /api/users (list) is now slim — it no longer carries PII / finance
 *   (bankUah*, wallet*, monthlySalary, registrationAddress, …). The
 *   admin user list (/users) passes a slim list-item into <UserDialog
 *   mode="edit">. For the edit form to still prefill requisites / salary / FOP
 *   PII, the dialog now fetches the full single-resource profile via
 *   GET /api/users/:id (buildProfileView, RBAC-unmasked for ADMIN) and merges
 *   it over the slim list-item.
 *
 * This test drives that contract: given a SLIM list-item (no bank fields) and a
 * full profile from useUser() that DOES carry them, the edit form's IBAN /
 * RNOKPP / recipient inputs must be prefilled from the full profile.
 */
import {
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  within,
  type RenderOptions,
} from '@testing-library/react'
import type { ReactElement } from 'react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

// task-i18n-stage3a (Task 1) blast-radius: `UserDialog` renders the shared
// `TechAutocompleteInput`/`PhoneInput` (`components/ui/`), which now call
// `useLingui()` — outside this file's own perimeter (`components/users/**`
// migrates in a later wave). Shadowing `render` wraps every call site with
// `I18nTestProvider` in one place.
function render(ui: ReactElement, options?: RenderOptions) {
  return rtlRender(ui, { wrapper: I18nTestProvider, ...options })
}

beforeEach(async () => {
  await loadCatalog('uk')
})

// ── Mocks ──────────────────────────────────────────────────────────────────

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN', displayName: 'Admin' } }),
}))

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    Link: ({ children, to }: { children?: React.ReactNode; to?: string }) => (
      <a href={to ?? '#'}>{children}</a>
    ),
    useNavigate: () => vi.fn(),
  }
})

const mockGet = vi.fn()
const send = vi.fn((_data: Record<string, unknown>) => Promise.resolve())
vi.mock('@/lib/axios', () => ({
  api: {
    post: vi.fn(),
    patch: vi.fn(),
    get: (...args: unknown[]) => mockGet(...args),
  },
}))

// The full single-resource profile the edit form prefills from. Returned by the
// mocked useUser() below. Carries the requisites / PII fields that are ABSENT
// from the slim list payload.
// JUNIOR with BANK_UAH_FOP — the bank requisite inputs only render for non-USDT
// roles (SENIOR/ADMIN are USDT-only), so a JUNIOR exercises the bank prefill.
const fullProfileResponse = {
  user: {
    id: 'junior-7',
    email: 'junior@example.com',
    displayName: 'Джуніор Тест',
    role: 'JUNIOR',
    avatarUrl: null,
    avatarDocumentId: null,
    googleId: null,
    telegram: null,
    phone: null,
    techStack: ['React'],
    paymentMethod: 'BANK_UAH_FOP',
    walletUsdtErc20: null,
    walletUsdtLabel: null,
    bankUahRecipient: 'Іваненко Іван',
    bankUahIban: 'UA903052992990004149123456789',
    bankUahRnokpp: '1234567890',
    bankUahBankName: 'ПриватБанк',
    seniorSharePercent: 0,
    dropSharePercent: null,
    legalFullName: 'Іваненко Іван Іванович',
    registrationAddress: 'м. Київ, вул. Хрещатик, 1',
    monthlySalary: null,
    salaryCurrency: 'USD',
    archivedAt: null,
    adminNote: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  permissions: { tabs: ['overview'], actions: [], fields: {} },
  data: {},
}

// useUser is the hook the dialog now uses for the full /:id fetch.
const mockUseUser = vi.fn()
vi.mock('@/hooks/use-user-profile', () => ({
  useUser: (...args: unknown[]) => mockUseUser(...args),
}))

// Other contract heavy deps — not exercised in edit-prefill, stub them.
vi.mock('@/components/user-profile/contract/useEmployeeContract', () => ({
  useEmployeeContract: vi.fn().mockReturnValue({ data: null, isLoading: false, error: null }),
  useSaveContractBody: vi.fn().mockReturnValue({ mutate: vi.fn(), isPending: false }),
  contractKeys: { detail: (id: string) => ['employee-contract', id] },
}))
vi.mock('@/components/user-profile/contract/ContractEditor', () => ({
  ContractEditor: () => <div data-testid="contract-editor-mock" />,
}))
vi.mock('@/components/user-profile/contract/ContractActionBar', () => ({
  ContractActionBar: () => <div data-testid="contract-action-bar-mock" />,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return {
    ...actual,
    // Aux queries inside the dialog (teams/projects/exchange-rate/users-admin).
    useQuery: vi.fn().mockReturnValue({ data: undefined, isLoading: false, error: null }),
    useQueryClient: vi
      .fn()
      .mockReturnValue({ invalidateQueries: vi.fn().mockResolvedValue(undefined) }),
    useMutation: vi.fn().mockReturnValue({
      mutate: vi.fn(),
      mutateAsync: (data: Record<string, unknown>) => send(data),
      isPending: false,
    }),
  }
})

import { UserDialog } from '../UserDialog'

// A SLIM list-item — exactly what GET /api/users now returns: identity + role +
// non-sensitive fields, NO bank / wallet / salary / FOP PII. Typed loosely so
// we can construct the realistic slim shape (the prop type is UserProfileDto,
// but at runtime the list-item is structurally a subset).
const slimListItem = {
  id: 'junior-7',
  email: 'junior@example.com',
  displayName: 'Джуніор Тест',
  role: 'JUNIOR',
  avatarUrl: null,
  avatarDocumentId: null,
  googleId: null,
  telegram: null,
  phone: null,
  techStack: ['React'],
  seniorSharePercent: 0,
  dropSharePercent: null,
  salaryCurrency: 'USD',
  archivedAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  // NOTE: NO bankUah* / wallet* / monthlySalary / registrationAddress
}

describe('UserDialog — edit-mode prefill from full /:id profile', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGet.mockResolvedValue({ data: [] })
  })

  it('prefills bank IBAN / RNOKPP / recipient from the full profile, not the slim list-item', async () => {
    mockUseUser.mockReturnValue({ data: fullProfileResponse, isLoading: false, error: null })

    render(<UserDialog mode="edit" user={slimListItem as never} onClose={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByTestId('user-dialog-bank-iban')).toHaveValue(
        'UA903052992990004149123456789',
      )
    })
    expect(screen.getByTestId('user-dialog-bank-rnokpp')).toHaveValue('1234567890')
    expect(screen.getByTestId('user-dialog-bank-recipient')).toHaveValue('Іваненко Іван')
  })

  const pressEscape = (field: HTMLElement) => fireEvent.keyDown(field, { key: 'Escape' })
  const pressCornerX = () => {
    const x = screen.getByTestId('dialog-close')
    expect(fireEvent.mouseDown(x)).toBe(false)
    fireEvent.click(x)
  }

  it.each([
    ['Escape', pressEscape],
    ['the corner X', pressCornerX],
  ])('%s in a changed email asks about it first and keeps the dialog', async (_what, press) => {
    mockUseUser.mockReturnValue({ data: fullProfileResponse, isLoading: false, error: null })
    const onClose = vi.fn()
    render(<UserDialog mode="edit" user={slimListItem as never} onClose={onClose} />)
    const email = screen.getByTestId('user-dialog-email')
    email.focus()
    fireEvent.change(email, { target: { value: 'new@example.com' } })
    expect(screen.queryByTestId('email-change-warning')).toBeNull()

    press(email)
    const warning = screen.getByTestId('email-change-warning')
    expect(warning).toHaveTextContent('new@example.com')
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(within(warning).getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.getByTestId('dialog-close')).toHaveFocus())
    expect(email).toHaveValue(fullProfileResponse.user.email)
  })

  it.each([
    ['goes away after the save', null],
    ['changes', { ...slimListItem, id: 'junior-8' }],
  ])('the open question about the email leaves with its user, when the user %s', (_what, next) => {
    mockUseUser.mockReturnValue({ data: fullProfileResponse, isLoading: false, error: null })
    const { rerender } = render(dialog(slimListItem))
    const email = screen.getByTestId('user-dialog-email')
    email.focus()
    fireEvent.change(email, { target: { value: 'new@example.com' } })
    pressEscape(email)
    expect(screen.getByTestId('email-change-warning')).toBeInTheDocument()

    rerender(dialog(next))
    expect(screen.queryByTestId('email-change-warning')).toBeNull()
  })

  it.each([
    ['the stored email', 'user-dialog-email', null],
    ['an emptied email', 'user-dialog-email', ''],
    ['a changed name', 'user-dialog-name', 'Інше імʼя'],
  ])('Escape and the corner X in %s close the dialog at once', (_what, testId, value) => {
    mockUseUser.mockReturnValue({ data: fullProfileResponse, isLoading: false, error: null })
    const onClose = vi.fn()
    render(<UserDialog mode="edit" user={slimListItem as never} onClose={onClose} />)
    const field = screen.getByTestId(testId)
    field.focus()
    if (value !== null) fireEvent.change(field, { target: { value } })
    pressEscape(field)
    expect(onClose).toHaveBeenCalledTimes(1)
    pressCornerX()
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(screen.queryByTestId('email-change-warning')).toBeNull()
  })

  it('Escape in the email of a new user, who has no stored one, closes the dialog at once', () => {
    const onClose = vi.fn()
    render(<UserDialog mode="create" open onClose={onClose} />)
    const email = screen.getByTestId('user-dialog-email')
    email.focus()
    fireEvent.change(email, { target: { value: 'new@example.com' } })
    pressEscape(email)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('fetches the single-resource profile for the edited user', () => {
    mockUseUser.mockReturnValue({ data: fullProfileResponse, isLoading: false, error: null })

    render(<UserDialog mode="edit" user={slimListItem as never} onClose={vi.fn()} />)

    // useUser(userId, enabled) — first arg is the edited user's id.
    expect(mockUseUser).toHaveBeenCalled()
    expect(mockUseUser.mock.calls[0]?.[0]).toBe('junior-7')
  })

  it('falls back to identity from the slim list-item while the full profile loads', () => {
    // Simulate the loading window: useUser returns no data yet.
    mockUseUser.mockReturnValue({ data: undefined, isLoading: true, error: null })

    render(<UserDialog mode="edit" user={slimListItem as never} onClose={vi.fn()} />)

    // Identity fields come from the slim list-item — render is instant.
    expect(screen.getByTestId('user-dialog-email')).toHaveValue('junior@example.com')
    expect(screen.getByTestId('user-dialog-name')).toHaveValue('Джуніор Тест')
  })

  // manager-role plan PR 2: isSelfAdminEdit is true only for the viewer's own ADMIN row. A
  // MANAGER edited by ADMIN is locked by the MANAGER rule instead, without the self hint
  it.each([
    ['a MANAGER edited by ADMIN', { ...slimListItem, id: 'manager-3', role: 'MANAGER' }, false],
    ['the ADMIN editing himself', { ...slimListItem, id: 'admin-1', role: 'ADMIN' }, true],
  ])('%s: role select locked, self hint %s', (_label, editing, selfHint) => {
    mockUseUser.mockReturnValue({ data: undefined, isLoading: true, error: null })

    render(<UserDialog mode="edit" user={editing as never} onClose={vi.fn()} />)

    expect(screen.getByTestId('user-dialog-role-trigger')).toBeDisabled()
    expect(screen.queryByText('Свою роль змінити не можна') !== null).toBe(selfHint)
  })

  const answer = { data: fullProfileResponse, isLoading: false, error: null }
  const pending = { data: undefined, isLoading: true, error: null }
  const dialog = (user: unknown) => (
    <UserDialog mode="edit" user={user as never} onClose={vi.fn()} />
  )
  const type = (testId: string, value: string) =>
    fireEvent.change(screen.getByTestId(testId), { target: { value } })

  it('keeps what was typed before the full profile came, and fills the rest', async () => {
    mockUseUser.mockReturnValue(pending)
    const { rerender } = render(dialog(slimListItem))
    type('user-dialog-name', 'Нове Імʼя')
    // Typed and taken back is no change: the stored value must show, not an empty field.
    type('user-dialog-legal-full-name', 'x')
    type('user-dialog-legal-full-name', '')

    mockUseUser.mockReturnValue(answer)
    rerender(dialog(slimListItem))
    await waitFor(() =>
      expect(screen.getByTestId('user-dialog-legal-full-name')).toHaveValue(
        'Іваненко Іван Іванович',
      ),
    )
    expect(screen.getByTestId('user-dialog-name')).toHaveValue('Нове Імʼя')
  })

  it('keeps a phone number typed before the full profile came', async () => {
    mockUseUser.mockReturnValue(pending)
    const { rerender } = render(dialog(slimListItem))
    const phone = screen.getByDisplayValue('+380')
    fireEvent.change(phone, { target: { value: '+380671234567' } })
    mockUseUser.mockReturnValue(answer)
    rerender(dialog(slimListItem))
    await screen.findByDisplayValue('Іваненко Іван Іванович')
    expect(phone).toHaveValue('+380 67 123 4567')
  })

  it('an untouched form still follows a later answer', async () => {
    mockUseUser.mockReturnValue(pending)
    const { rerender } = render(dialog(slimListItem))
    mockUseUser.mockReturnValue(answer)
    rerender(dialog(slimListItem))
    const user = { ...fullProfileResponse.user, displayName: 'Змінено іншим' }
    mockUseUser.mockReturnValue({ ...answer, data: { ...fullProfileResponse, user } })
    rerender(dialog(slimListItem))
    await waitFor(() => expect(screen.getByTestId('user-dialog-name')).toHaveValue('Змінено іншим'))
  })

  const save = () => screen.getByTestId('user-dialog-submit')
  const LOAD_FAILED = 'Не вдалося завантажити профіль'

  // GET /users has no address, name, salary or requisites: a save from the list row would clear them.
  it('saves nothing before the full profile came, and the stored values after it', async () => {
    const user = { ...fullProfileResponse.user, monthlySalary: '1500.00' }
    mockUseUser.mockReturnValue(pending)
    const { rerender } = render(dialog(slimListItem))
    expect(save()).toBeDisabled()
    expect(save()).toHaveTextContent('Завантаження…')
    expect(screen.queryByText(LOAD_FAILED)).toBeNull()

    mockUseUser.mockReturnValue({ ...answer, data: { ...fullProfileResponse, user } })
    rerender(dialog(slimListItem))
    expect(save()).toBeEnabled()
    expect(save()).toHaveTextContent('Зберегти')
    fireEvent.click(save())
    await waitFor(() => expect(send).toHaveBeenCalledOnce())
    const sent = send.mock.calls[0]?.[0] ?? {}
    expect(sent).toMatchObject({
      registrationAddress: 'м. Київ, вул. Хрещатик, 1',
      legalFullName: 'Іваненко Іван Іванович',
      monthlySalary: 1500,
    })
    expect(Object.keys(sent).filter((k) => /^(bank|wallet|payment)/.test(k))).toEqual([])
  })

  it('in English the waiting Save says that it loads, not that it uploads', async () => {
    await loadCatalog('en')
    mockUseUser.mockReturnValue(pending)
    render(dialog(slimListItem))
    expect(save()).toHaveTextContent('Loading…')
  })

  it('a failed load is said with a retry, and Save opens only after it succeeds', () => {
    const refetch = vi.fn()
    const failed = { ...pending, isLoading: false, isError: true, refetch }
    mockUseUser.mockReturnValue({ ...failed, isFetching: false })
    const { rerender } = render(dialog(slimListItem))
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Не вдалося завантажити профільПоказано лише дані зі списку. Зберегти можна після завантаження.',
    )
    expect(save()).toBeDisabled()
    expect(save()).toHaveTextContent('Зберегти')

    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(refetch).toHaveBeenCalledOnce()
    mockUseUser.mockReturnValue({ ...failed, isFetching: true })
    rerender(dialog(slimListItem))
    expect(screen.queryByText(LOAD_FAILED)).toBeNull()
    expect(save()).toBeDisabled()
    expect(save()).toHaveTextContent('Завантаження…')

    mockUseUser.mockReturnValue({ ...answer, isError: false, isFetching: false })
    rerender(dialog(slimListItem))
    expect(save()).toBeEnabled()
  })

  it('a failed refresh of a loaded profile takes nothing away', () => {
    mockUseUser.mockReturnValue({ ...answer, isError: true, isFetching: false })
    render(dialog(slimListItem))
    expect(save()).toBeEnabled()
    expect(screen.queryByText(LOAD_FAILED)).toBeNull()
  })

  it.each([
    ['of another person', { ...slimListItem, id: 'junior-8', displayName: 'Інший' }, 'Інший'],
    ['of the same person', slimListItem, 'Джуніор Тест'],
  ])(
    'a text typed and left goes away with the dialog: the next one, %s',
    async (_who, next, name) => {
      mockUseUser.mockReturnValue(pending)
      const { rerender } = render(dialog(slimListItem))
      type('user-dialog-name', 'Нове Імʼя')
      rerender(dialog(null))
      mockUseUser.mockReturnValue({
        ...answer,
        data: { ...fullProfileResponse, user: { ...fullProfileResponse.user, ...next } },
      })
      rerender(dialog(next))
      await waitFor(() => expect(screen.getByTestId('user-dialog-name')).toHaveValue(name))
    },
  )
})
