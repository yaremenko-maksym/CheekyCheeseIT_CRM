/**
 * Prod bug repro — ADMIN edits a DROP user's «Частка дропа (%)» (dropSharePercent)
 * via the profile edit dialog, submits, sees «Пользователь обновлён», but the
 * value is unchanged after reload.
 *
 * Root cause: `UserDialog.tsx`'s edit-mode `onSubmit` payload builder computes
 * `isDrop` but only ever spreads a Finance slice into the PATCH payload for
 * `isSenior` (`seniorSharePercent`) — there is no matching `isDrop` branch that
 * adds `dropSharePercent`. The field renders and is editable (Finance section
 * switches on `role === 'DROP'`), but the edited value is silently dropped
 * from the request body. The backend's `adminUpdateUser` only writes fields
 * present in `data` (`if (data.dropSharePercent !== undefined) ...`), so a
 * PATCH without the key is a no-op for that column — 200 OK, unchanged row.
 *
 * This test drives the real edit form (mode="edit", DROP user), changes the
 * share input, submits, and asserts the PATCH body actually carries the new
 * `dropSharePercent`. Before the fix this assertion fails (key absent).
 *
 * A companion assertion covers `seniorSharePercent` (SENIOR edit) to prove the
 * sibling field was never broken — only the DROP branch was missing.
 */
import {
  act,
  render as rtlRender,
  screen,
  waitFor,
  fireEvent,
  type RenderOptions,
} from '@testing-library/react'
import type { ReactElement } from 'react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { UserProfileDto } from '@crm/shared'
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

const mockPatch = vi.fn()
const mockGet = vi.fn()

vi.mock('@/lib/axios', () => ({
  api: {
    post: vi.fn(),
    patch: (...args: unknown[]) => mockPatch(...args),
    get: (...args: unknown[]) => mockGet(...args),
  },
}))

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

// useUser(id, enabled) — the dialog merges this over the slim list-item.
// "No data yet" by default, so the form falls back to the passed-in `user` prop
// (which already carries every field — no slim/full split).
let fullProfile: { user: UserProfileDto } | undefined
vi.mock('@/hooks/use-user-profile', () => ({
  useUser: () => ({ data: fullProfile, isLoading: false, error: null }),
}))

// Real useMutation pass-through (mirrors UserDialog.create-wizard.test.tsx) so
// mutationFn → api.patch → onSuccess lifecycle fires exactly as in prod.
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return {
    ...actual,
    useQuery: vi.fn().mockReturnValue({ data: undefined, isLoading: false, error: null }),
    useQueryClient: vi.fn().mockReturnValue({
      invalidateQueries: vi.fn().mockResolvedValue(undefined),
    }),
    useMutation: vi
      .fn()
      .mockImplementation(
        ({
          mutationFn,
          onSuccess,
          onError,
        }: {
          mutationFn: (data: unknown) => Promise<unknown>
          onSuccess?: (res: unknown, vars: unknown) => void
          onError?: (err: unknown, vars: unknown) => void
        }) => {
          const mutate = vi.fn(async (data: unknown) => {
            try {
              const res = await mutationFn(data)
              await onSuccess?.(res, data)
            } catch (e) {
              await onError?.(e, data)
            }
          })
          return { mutate, isPending: false }
        },
      ),
  }
})

import { UserDialog } from '../UserDialog'

const dropUser: UserProfileDto = {
  id: 'drop-1',
  email: 'drop@example.com',
  displayName: 'Сергій Сергеєв',
  role: 'DROP',
  avatarUrl: null,
  avatarDocumentId: null,
  telegram: null,
  phone: null,
  techStack: [],
  paymentMethod: 'USDT_ERC20',
  walletUsdtErc20: '0x1234567890123456789012345678901234567890',
  walletUsdtLabel: null,
  bankUahRecipient: null,
  bankUahIban: null,
  bankUahRnokpp: null,
  bankUahBankName: null,
  seniorSharePercent: 0,
  dropSharePercent: 5,
  legalFullName: null,
  registrationAddress: null,
  monthlySalary: null,
  salaryCurrency: 'USD',
  archivedAt: null,
  adminNote: null,
  createdAt: new Date(),
} as unknown as UserProfileDto

const seniorUser: UserProfileDto = {
  ...dropUser,
  id: 'senior-1',
  email: 'senior@example.com',
  displayName: 'Синьйор Тест',
  role: 'SENIOR',
  seniorSharePercent: 26,
  dropSharePercent: null,
} as unknown as UserProfileDto

describe('UserDialog — edit-mode DROP share % persists on submit (prod bug repro)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGet.mockResolvedValue({ data: [] })
    mockPatch.mockResolvedValue({ data: { ...dropUser, dropSharePercent: 10 } })
  })

  it('includes the edited dropSharePercent in the PATCH body', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="edit" user={dropUser} onClose={vi.fn()} />)

    const shareInput = await screen.findByRole('spinbutton', { name: 'Частка дропа у відсотках' })
    expect(shareInput).toHaveValue(5)

    // Controlled numeric input — a single `fireEvent.change` mirrors what the
    // browser delivers on a real edit (avoids RTL's `.clear()`/`.type()`
    // keystroke replay racing the React-controlled `value` prop).
    fireEvent.change(shareInput, { target: { value: '10' } })
    fireEvent.blur(shareInput)
    expect(shareInput).toHaveValue(10)

    await user.click(screen.getByTestId('user-dialog-submit'))

    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalled()
    })

    const [, body] = mockPatch.mock.calls[0] as [string, Record<string, unknown>]
    expect(body).toHaveProperty('dropSharePercent', 10)
  })
})

describe('UserDialog — edit-mode SENIOR share % persists on submit (regression guard)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGet.mockResolvedValue({ data: [] })
    mockPatch.mockResolvedValue({ data: { ...seniorUser, seniorSharePercent: 30 } })
  })

  it('includes the edited seniorSharePercent in the PATCH body (was never broken)', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="edit" user={seniorUser} onClose={vi.fn()} />)

    const shareInput = await screen.findByRole('spinbutton', {
      name: 'Частка сеньйора у відсотках',
    })
    expect(shareInput).toHaveValue(26)

    fireEvent.change(shareInput, { target: { value: '30' } })
    fireEvent.blur(shareInput)
    expect(shareInput).toHaveValue(30)

    await user.click(screen.getByTestId('user-dialog-submit'))

    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalled()
    })

    const [, body] = mockPatch.mock.calls[0] as [string, Record<string, unknown>]
    expect(body).toHaveProperty('seniorSharePercent', 30)
  })
})

const juniorUser = {
  ...dropUser,
  id: 'junior-1',
  email: 'junior@example.com',
  displayName: 'Джуніор Тест',
  role: 'JUNIOR',
  dropSharePercent: null,
  monthlySalary: '1000.00',
} as unknown as UserProfileDto

const managerUser = {
  ...dropUser,
  id: 'manager-1',
  role: 'MANAGER',
  dropSharePercent: null,
  managerSharePercent: 40,
} as unknown as UserProfileDto

const bankUser = {
  ...juniorUser,
  paymentMethod: 'BANK_UAH_FOP',
  walletUsdtErc20: null,
  bankUahRecipient: 'Іваненко Іван',
  bankUahIban: 'UA903052992990004149123456789',
  bankUahRnokpp: '1234567890',
  bankUahBankName: 'ПриватБанк',
} as unknown as UserProfileDto

const OTHER_WALLET = '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd'

describe('UserDialog — an edit sends money, payout details and email only when changed', () => {
  const onClose = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    mockGet.mockResolvedValue({ data: [] })
    mockPatch.mockResolvedValue({ data: {} })
    return () => {
      fullProfile = undefined
    }
  })

  /** Opens the edit form on `user`; `refetch` is a newer profile arriving under the open form. */
  function openEdit(user: UserProfileDto, { listRow }: { listRow?: UserProfileDto } = {}) {
    const dialog = (shown: UserProfileDto | null = listRow ?? user) => (
      <UserDialog mode="edit" user={shown} onClose={onClose} />
    )
    // with a `listRow` the full profile is still loading; the first `refetch` brings it
    fullProfile = listRow ? undefined : { user }
    const { rerender, unmount } = render(dialog())
    const close = () => {
      fullProfile = undefined
      rerender(dialog(null))
    }
    return {
      refetch: (changes: object) => {
        fullProfile = { user: { ...user, ...changes } as UserProfileDto }
        rerender(dialog())
      },
      /** Closes the dialog and opens it on another user, as the users list does. */
      switchTo: (other: UserProfileDto) => {
        close()
        fullProfile = { user: other }
        rerender(dialog(other))
      },
      unmount,
    }
  }

  const salaryInput = () => screen.getByTestId('amount-currency-amount-input')
  const type = (input: HTMLElement, value: string) => {
    fireEvent.change(input, { target: { value } })
    fireEvent.blur(input)
  }
  const rename = () => type(screen.getByTestId('user-dialog-name'), 'Нове Імʼя')

  async function save(): Promise<Record<string, unknown>> {
    await userEvent.setup().click(screen.getByTestId('user-dialog-submit'))
    await waitFor(() => expect(mockPatch).toHaveBeenCalled())
    return (mockPatch.mock.calls[0] as [string, Record<string, unknown>])[1]
  }

  function expectNoMoney(body: Record<string, unknown>) {
    expect(body).toHaveProperty('displayName', 'Нове Імʼя')
    expect(body).not.toHaveProperty('monthlySalary')
    expect(body).not.toHaveProperty('salaryCurrency')
    expect(body).not.toHaveProperty('dropSharePercent')
  }

  it.each([
    ['JUNIOR', juniorUser],
    ['DROP', dropUser],
  ])('a name-only edit of a %s sends neither', async (_role, user) => {
    openEdit(user)
    rename()
    expectNoMoney(await save())
  })

  it.each([
    ['JUNIOR', juniorUser, { monthlySalary: '1200.00' }],
    ['DROP', dropUser, { dropSharePercent: 10 }],
  ])('%s: a profile refetched under the open form does not change that', async (_r, user, now) => {
    const { refetch } = openEdit(user)
    rename()
    refetch(now)
    expectNoMoney(await save())
  })

  it('the full profile that lands after the list row is the seed', async () => {
    const { monthlySalary: _notInTheList, ...listRow } = juniorUser
    const { refetch } = openEdit(juniorUser, { listRow: listRow as UserProfileDto })
    expect(salaryInput()).toHaveValue('')
    refetch({})
    await waitFor(() => expect(salaryInput()).toHaveValue('1000.00'))
    rename()
    expectNoMoney(await save())
  })

  it('an untouched form takes over a refetched salary, and that one is the seed then', async () => {
    // PhoneInput touches the form on mount when the phone is empty
    const { refetch } = openEdit({ ...juniorUser, phone: '+380501112233' })
    refetch({ monthlySalary: '1200.00' })
    await waitFor(() => expect(salaryInput()).toHaveValue('1200.00'))
    rename()
    refetch({ monthlySalary: '1300.00' })
    expectNoMoney(await save())
  })

  it('a changed salary is sent with its currency', async () => {
    openEdit(juniorUser)
    type(salaryInput(), '1500')
    expect(await save()).toMatchObject({ monthlySalary: 1500, salaryCurrency: 'USD' })
  })

  it('a salary typed back is no change', async () => {
    openEdit(juniorUser)
    rename()
    type(salaryInput(), '1500')
    type(salaryInput(), '1000')
    expectNoMoney(await save())
  })

  it('a cleared salary is sent as null', async () => {
    // JUNIOR and HR must have a salary, so the form lets only the other roles clear it
    openEdit({ ...juniorUser, role: 'ADMIN' })
    type(salaryInput(), '')
    expect(await save()).toMatchObject({ monthlySalary: null, salaryCurrency: 'USD' })
  })

  /** Everything an edit may send only when the person changed it. */
  const ONLY_WHEN_CHANGED = [
    'email',
    'seniorSharePercent',
    'paymentMethod',
    'walletUsdtErc20',
    'walletUsdtLabel',
    'bankUahRecipient',
    'bankUahIban',
    'bankUahRnokpp',
    'bankUahBankName',
  ]
  const emailInput = () => screen.getByTestId('user-dialog-email')

  it.each([
    ['senior share', seniorUser, { seniorSharePercent: 30 }],
    ['manager share', managerUser, { managerSharePercent: 45 }],
    ['wallet', juniorUser, { walletUsdtErc20: OTHER_WALLET }],
    ['wallet label', juniorUser, { walletUsdtLabel: 'new' }],
    ['payout method', juniorUser, { paymentMethod: 'BANK_UAH_FOP' }],
    ['bank recipient', bankUser, { bankUahRecipient: 'Петренко Петро' }],
    ['bank IBAN', bankUser, { bankUahIban: 'UA213223130000026007233566001' }],
    ['bank РНОКПП', bankUser, { bankUahRnokpp: '0987654321' }],
    ['bank name', bankUser, { bankUahBankName: 'Моно' }],
    ['email', juniorUser, { email: 'newer@example.com' }],
  ])(
    'a newer %s refetched under the open form is not undone by a rename',
    async (_n, user, now) => {
      const { refetch } = openEdit(user)
      rename()
      refetch(now)
      const body = await save()
      await waitFor(() => expect(onClose).toHaveBeenCalled())
      expectNoMoney(body)
      expect(Object.keys(body).filter((key) => ONLY_WHEN_CHANGED.includes(key))).toEqual([])
      // the manager share has a request of its own
      expect(mockPatch).toHaveBeenCalledTimes(1)
    },
  )

  it('a changed senior share is sent after a refetch', async () => {
    const { refetch } = openEdit(seniorUser)
    rename()
    refetch({ seniorSharePercent: 30 })
    type(screen.getByRole('spinbutton', { name: 'Частка сеньйора у відсотках' }), '35')
    expect(await save()).toHaveProperty('seniorSharePercent', 35)
  })

  it('a changed manager share is sent after a refetch', async () => {
    const { refetch } = openEdit(managerUser)
    rename()
    refetch({ managerSharePercent: 45 })
    type(screen.getByRole('spinbutton', { name: 'Частка менеджера у відсотках' }), '50')
    await save()
    await waitFor(() =>
      expect(mockPatch).toHaveBeenCalledWith('/users/manager-1/manager-share', {
        managerSharePercent: 50,
      }),
    )
  })

  it('a changed wallet is sent after a refetch', async () => {
    const { refetch } = openEdit(juniorUser)
    rename()
    refetch({ walletUsdtErc20: '0x1111111111111111111111111111111111111111' })
    type(screen.getByTestId('user-dialog-wallet'), OTHER_WALLET)
    expect(await save()).toMatchObject({
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: OTHER_WALLET,
    })
  })

  it('an untouched email does not ask for a confirmation after a refetch', () => {
    const { refetch } = openEdit(juniorUser)
    rename()
    refetch({ email: 'newer@example.com' })
    fireEvent.blur(emailInput())
    expect(screen.queryByTestId('email-change-warning')).not.toBeInTheDocument()
  })

  it('an untouched form that took over a refetched email does not ask either', async () => {
    const { refetch } = openEdit({ ...juniorUser, phone: '+380501112233' })
    refetch({ email: 'newer@example.com' })
    await waitFor(() => expect(emailInput()).toHaveValue('newer@example.com'))
    fireEvent.blur(emailInput())
    expect(screen.queryByTestId('email-change-warning')).not.toBeInTheDocument()
  })

  it('a changed email asks against the seeded one, and cancel puts that one back', async () => {
    const { refetch } = openEdit(juniorUser)
    rename()
    refetch({ email: 'newer@example.com' })
    type(emailInput(), 'typed@example.com')
    const warning = await screen.findByTestId('email-change-warning')
    expect(warning).toHaveTextContent('junior@example.com')
    expect(warning).toHaveTextContent('typed@example.com')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(emailInput()).toHaveValue('junior@example.com')
  })

  it('Esc on the email warning puts the seeded email back, so nothing unconfirmed is saved', async () => {
    openEdit(juniorUser)
    rename()
    type(emailInput(), 'typed@example.com')
    fireEvent.keyDown(await screen.findByTestId('email-change-warning'), { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByTestId('email-change-warning')).not.toBeInTheDocument(),
    )
    expect(emailInput()).toHaveValue('junior@example.com')
    expect(await save()).not.toHaveProperty('email')
  })

  it('a confirmed email is sent', async () => {
    openEdit(juniorUser)
    await changeEmail('typed@example.com')
    expect(emailInput()).toHaveValue('typed@example.com')
    expect(await save()).toHaveProperty('email', 'typed@example.com')
  })

  async function changeEmail(email: string) {
    type(emailInput(), email)
    fireEvent.click(await screen.findByTestId('email-change-confirm'))
    await waitFor(() =>
      expect(screen.queryByTestId('email-change-warning')).not.toBeInTheDocument(),
    )
  }

  describe('the profile is saved, the manager share after it is not', () => {
    const managerShare = () =>
      screen.getByRole('spinbutton', { name: 'Частка менеджера у відсотках', hidden: true })

    /** Saves with the share request failing once; `answer` is what the profile PATCH returns. */
    async function saveWithoutShare(answer: object = {}) {
      mockPatch
        .mockResolvedValueOnce({ data: { ...managerUser, ...answer } })
        .mockRejectedValueOnce(new Error('share'))
      await save()
      await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(2))
      expect(mockPatch.mock.calls[1]?.[0]).toBe('/users/manager-1/manager-share')
      mockPatch.mockClear()
    }

    const expectShareSent = () =>
      waitFor(() =>
        expect(mockPatch.mock.calls[1]).toEqual([
          '/users/manager-1/manager-share',
          { managerSharePercent: 45 },
        ]),
      )

    it('the old email typed back is a change of the saved one, and is sent', async () => {
      openEdit(managerUser)
      await changeEmail('b@example.com')
      type(managerShare(), '45')
      await saveWithoutShare({ email: 'b@example.com' })
      expect(managerShare()).toHaveValue(45)

      await changeEmail('drop@example.com')
      expect(await save()).toHaveProperty('email', 'drop@example.com')
      await expectShareSent()
    })

    it('an untouched retry sends the share, not what is saved nor what others changed', async () => {
      openEdit(managerUser)
      type(screen.getByTestId('user-dialog-wallet'), OTHER_WALLET)
      type(managerShare(), '45')
      // the answer also shows an email that someone else changed
      await saveWithoutShare({ walletUsdtErc20: OTHER_WALLET, email: 'newer@example.com' })

      const body = await save()
      expect(Object.keys(body).filter((key) => ONLY_WHEN_CHANGED.includes(key))).toEqual([])
      await expectShareSent()
    })
  })

  it('a save that ends after another user was opened does not become the base of that user', async () => {
    let answer: (v: { data: object }) => void = () => {}
    mockPatch
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockRejectedValueOnce(new Error('share'))
    const { switchTo } = openEdit(managerUser)
    type(screen.getByTestId('user-dialog-wallet'), OTHER_WALLET)
    type(screen.getByRole('spinbutton', { name: 'Частка менеджера у відсотках' }), '45')
    expect(await save()).toHaveProperty('walletUsdtErc20', OTHER_WALLET)
    switchTo(juniorUser)
    await waitFor(() => expect(emailInput()).toHaveValue('junior@example.com'))

    answer({ data: {} })
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(2))
    expect(mockPatch.mock.calls[1]?.[0]).toBe('/users/manager-1/manager-share')
    mockPatch.mockClear()

    rename()
    const body = await save()
    expect(mockPatch.mock.calls[0]?.[0]).toBe('/users/junior-1')
    expect(Object.keys(body).filter((key) => ONLY_WHEN_CHANGED.includes(key))).toEqual([])
  })

  describe('a save that is still running when its form is closed', () => {
    const phone = '+380501112233'
    const nameInput = () => screen.getByTestId('user-dialog-name')

    /** Saves the manager's new wallet and share; `answer` lets the profile PATCH succeed. */
    async function openAndSave() {
      let resolve: (v: { data: object }) => void = () => {}
      mockPatch.mockReturnValueOnce(new Promise((r) => (resolve = r)))
      const form = openEdit({ ...managerUser, phone })
      type(screen.getByTestId('user-dialog-wallet'), OTHER_WALLET)
      type(screen.getByRole('spinbutton', { name: 'Частка менеджера у відсотках' }), '45')
      expect(await save()).toHaveProperty('walletUsdtErc20', OTHER_WALLET)
      return { ...form, answer: () => act(async () => resolve({ data: {} })) }
    }

    it('closes its own form when nothing was closed meanwhile', async () => {
      const { answer } = await openAndSave()
      expect(onClose).not.toHaveBeenCalled()
      await answer()
      expect(onClose).toHaveBeenCalledOnce()
    })

    it('does not become the base of the same person opened again', async () => {
      const { switchTo, answer } = await openAndSave()
      switchTo({ ...managerUser, phone })
      await waitFor(() =>
        expect(screen.getByTestId('user-dialog-wallet')).not.toHaveValue(OTHER_WALLET),
      )
      rename()
      mockPatch.mockRejectedValueOnce(new Error('share'))
      await answer()
      expect(mockPatch).toHaveBeenCalledTimes(2)
      mockPatch.mockClear()

      const body = await save()
      expect(body).toHaveProperty('displayName', 'Нове Імʼя')
      expect(Object.keys(body).filter((key) => ONLY_WHEN_CHANGED.includes(key))).toEqual([])
    })

    it('leaves the same person opened again open, with the draft', async () => {
      const { switchTo, answer } = await openAndSave()
      switchTo({ ...managerUser, phone })
      rename()
      await answer()
      expect(mockPatch).toHaveBeenCalledTimes(2)
      expect(onClose).not.toHaveBeenCalled()
      expect(nameInput()).toHaveValue('Нове Імʼя')
    })

    it('does not call onClose after an unmount', async () => {
      const { unmount, answer } = await openAndSave()
      unmount()
      await answer()
      expect(mockPatch).toHaveBeenCalledTimes(2)
      expect(onClose).not.toHaveBeenCalled()
    })
  })

  describe('a DROP without a stored share, shown as 5', () => {
    const unset = { ...dropUser, dropSharePercent: null } as unknown as UserProfileDto
    const dropShare = () => screen.getByRole('spinbutton', { name: 'Частка дропа у відсотках' })

    it('5 chosen on purpose is sent', async () => {
      openEdit(unset)
      type(dropShare(), '6')
      type(dropShare(), '5')
      expect(await save()).toHaveProperty('dropSharePercent', 5)
    })

    it('a field that was only visited is not', async () => {
      openEdit(unset)
      rename()
      fireEvent.blur(dropShare())
      expectNoMoney(await save())
    })
  })
})
