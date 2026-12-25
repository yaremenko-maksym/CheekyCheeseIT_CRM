/**
 * PR #1604 round 1 — the monthly-salary rule at the dialog level.
 *
 * QA-M-1: a save blocked by the salary rule takes the user to the salary input.
 * SO1 SO-1: after the wizard's first POST, «Далее» sends a PATCH without `role`, so the API judges the
 * role the user was created with; the dialog must judge that role too, not the one picked since.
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
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '@lingui/core'
import { ENTERED_AMOUNTS, enterAmount, expectAmountSent } from '@/test/enter-amount'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { loadedProfile } from '@/test/loaded-profile'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'

function render(ui: ReactElement, options?: RenderOptions) {
  return rtlRender(ui, { wrapper: I18nTestProvider, ...options })
}

beforeEach(async () => {
  await loadCatalog('uk')
})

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

const mockPost = vi.fn()
const mockPatch = vi.fn()
const mockGet = vi.fn()
vi.mock('@/lib/axios', () => ({
  api: {
    post: (...args: unknown[]) => mockPost(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
    get: (...args: unknown[]) => mockGet(...args),
  },
}))

vi.mock('@/components/user-profile/contract/useEmployeeContract', () => ({
  useEmployeeContract: vi.fn().mockReturnValue({ data: null, isLoading: false, error: null }),
  useSaveContractBody: vi.fn().mockReturnValue({ mutate: vi.fn(), isPending: false }),
  useMarkContractReady: vi.fn().mockReturnValue({ mutate: vi.fn(), isPending: false }),
  useResetContractToTemplate: vi.fn().mockReturnValue({ mutate: vi.fn(), isPending: false }),
  useRevertContract: vi.fn().mockReturnValue({ mutate: vi.fn(), isPending: false }),
  contractActionState: vi.fn().mockReturnValue({}),
  contractKeys: { detail: (id: string) => ['employee-contract', id] },
}))
vi.mock('@/components/user-profile/contract/ContractEditor', () => ({
  ContractEditor: () => <div data-testid="contract-editor-mock" />,
}))
vi.mock('@/components/user-profile/contract/ContractActionBar', () => ({
  ContractActionBar: () => <div data-testid="contract-action-bar-mock" />,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

vi.mock('@/hooks/use-user-profile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-user-profile')>()),
  useUser: loadedProfile,
}))

// Real mutation lifecycle (onSuccess sets the wizard's created user id); aux queries return nothing.
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return {
    ...actual,
    useQuery: vi.fn().mockReturnValue({ data: undefined, isLoading: false, error: null }),
    useQueryClient: vi
      .fn()
      .mockReturnValue({ invalidateQueries: vi.fn().mockResolvedValue(undefined) }),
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
              await onSuccess?.(await mutationFn(data), data)
            } catch (e) {
              await onError?.(e, data)
            }
          })
          return { mutate, mutateAsync: mutate, isPending: false }
        },
      ),
  }
})

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { UserDialog } from '../UserDialog'

const loaded = (data?: unknown) => ({ data, isLoading: false, error: null }) as never

const storedJunior = {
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
  bankUahBankName: null,
  seniorSharePercent: 0,
  dropSharePercent: null,
  legalFullName: 'Іваненко Іван Іванович',
  monthlySalary: '1000.00',
  salaryCurrency: 'USD',
  archivedAt: null,
  adminNote: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
}

const salaryInput = () => screen.getByTestId('amount-currency-amount-input')

beforeEach(() => {
  vi.clearAllMocks()
  mockGet.mockResolvedValue({ data: [] })
  mockPost.mockResolvedValue({ data: { ...storedJunior, id: 'new-user-1' } })
  mockPatch.mockResolvedValue({ data: storedJunior })
})

it.each(ENTERED_AMOUNTS)('the salary %s, %s: saves %s', async (text, how, sent) => {
  render(<UserDialog mode="edit" user={storedJunior as never} onClose={vi.fn()} />)
  await enterAmount(salaryInput(), text, how)
  await userEvent.setup().click(screen.getByTestId('user-dialog-submit'))
  await expectAmountSent(mockPatch, 'monthlySalary', sent)
})

// 1 USD = 40 UAH, 1 EUR = 44 UAH.
const RATES = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '20260805' }

const RATE_CAME =
  'Курс валют завантажено, але дані ще не збережено. Перевірте суму та спробуйте ще раз.'

describe('UserDialog — a salary in EUR or UAH is never saved unconverted', () => {
  it('a rate that comes with no refused save before it is not announced', () => {
    const dialog = (user: unknown) => (
      <UserDialog mode="edit" user={user as never} onClose={vi.fn()} />
    )
    const { rerender } = render(dialog(storedJunior))
    vi.mocked(useQuery).mockImplementation(({ queryKey }) =>
      queryKey[0] === 'exchange-rate' ? loaded(RATES) : loaded(),
    )
    rerender(dialog(storedJunior))
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('a dialog closed after a refused save does not announce the rate later', async () => {
    const user = userEvent.setup()
    const stored = { ...storedJunior, salaryCurrency: 'UAH' }
    const dialog = (shown: unknown) => (
      <UserDialog mode="edit" user={shown as never} onClose={vi.fn()} />
    )
    const { rerender } = render(dialog(stored))
    await user.click(screen.getByTestId('user-dialog-submit'))
    await screen.findByTestId('user-monthly-salary-error')
    rerender(dialog(null))
    vi.mocked(useQuery).mockImplementation(({ queryKey }) =>
      queryKey[0] === 'exchange-rate' ? loaded(RATES) : loaded(),
    )
    rerender(dialog(null))
    rerender(dialog(stored))
    expect(toast.info).not.toHaveBeenCalled()
  })

  afterEach(() => {
    vi.mocked(useQuery).mockReturnValue(loaded())
  })

  it.each([
    ['UAH', 1000],
    ['EUR', 44000],
  ])(
    '%s without a rate: refused, kept, explained; saved once the rate is there',
    async (currency, usd) => {
      const user = userEvent.setup()
      const dialog = () => (
        <UserDialog
          mode="edit"
          user={{ ...storedJunior, salaryCurrency: currency } as never}
          onClose={vi.fn()}
        />
      )
      const { rerender } = render(dialog())
      await user.clear(salaryInput())
      await user.type(salaryInput(), '40000')
      await user.click(screen.getByTestId('user-dialog-submit'))

      expect(await screen.findByTestId('user-monthly-salary-error')).toHaveTextContent(
        `Зараз немає курсу ${currency}, тому нічого не збережено. Спробуйте ще раз або введіть суму в USD.`,
      )
      expect(salaryInput()).toHaveValue('40000')
      expect(mockPatch).not.toHaveBeenCalled()
      expect(useQueryClient().invalidateQueries).toHaveBeenCalledWith({
        queryKey: ['exchange-rate'],
      })
      expect(toast.info).not.toHaveBeenCalled()

      vi.mocked(useQuery).mockImplementation(({ queryKey }) =>
        queryKey[0] === 'exchange-rate' ? loaded(RATES) : loaded(),
      )
      rerender(dialog())
      expect(toast.info).toHaveBeenCalledExactlyOnceWith(RATE_CAME)
      expect(mockPatch).not.toHaveBeenCalled()
      await user.click(screen.getByTestId('user-dialog-submit'))
      await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
      expect(toast.info).toHaveBeenCalledTimes(1)
      expect(mockPatch.mock.calls[0]?.[1]).toMatchObject({
        monthlySalary: usd,
        salaryCurrency: 'USD',
      })
    },
  )

  it('the hint for a two-way amount offers only what the salary takes', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="edit" user={storedJunior as never} onClose={vi.fn()} />)
    await user.clear(salaryInput())
    await user.type(salaryInput(), '20.125')
    expect(await screen.findByTestId('user-monthly-salary-error')).toHaveTextContent(
      'Напишіть 20125 або число, де не більше 2 знаків після крапки.',
    )
  })

  // The limit is 500000 USD a month, so in UAH every two-way amount is below it.
  it.each([
    ['USD', '600 або суму до 500000.'],
    ['EUR', '600 або суму до 454545.'],
    ['UAH', '600000 або 600.'],
  ])('the hint for 600,000 %s keeps to the salary limit', async (currency, offered) => {
    vi.mocked(useQuery).mockImplementation(({ queryKey }) =>
      queryKey[0] === 'exchange-rate' ? loaded(RATES) : loaded(),
    )
    const user = userEvent.setup()
    render(
      <UserDialog
        mode="edit"
        user={{ ...storedJunior, salaryCurrency: currency } as never}
        onClose={vi.fn()}
      />,
    )
    await user.clear(salaryInput())
    await user.type(salaryInput(), '600,000')
    expect(await screen.findByTestId('user-monthly-salary-error')).toHaveTextContent(
      `Напишіть ${offered}`,
    )
  })

  it('the hint for 600,000 USD keeps to the salary limit without a rate too', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="edit" user={storedJunior as never} onClose={vi.fn()} />)
    await user.clear(salaryInput())
    await user.type(salaryInput(), '600,000')
    expect(await screen.findByTestId('user-monthly-salary-error')).toHaveTextContent(
      'Напишіть 600 або суму до 500000.',
    )
  })

  // The highest whole amount passes, one more is refused at the field, in the shown currency.
  it.each([
    ['USD', '500000', '500001', '500 000'],
    ['EUR', '454545', '454546', '454 545'],
  ])('a %s salary above the limit is refused at the field', async (currency, max, over, shown) => {
    vi.mocked(useQuery).mockImplementation(({ queryKey }) =>
      queryKey[0] === 'exchange-rate' ? loaded(RATES) : loaded(),
    )
    const user = userEvent.setup()
    render(
      <UserDialog
        mode="edit"
        user={{ ...storedJunior, salaryCurrency: currency } as never}
        onClose={vi.fn()}
      />,
    )
    await user.clear(salaryInput())
    await user.type(salaryInput(), over)
    await user.click(screen.getByTestId('user-dialog-submit'))
    expect(await screen.findByTestId('user-monthly-salary-error')).toHaveTextContent(
      `Сума не може перевищувати ${shown}`,
    )
    expect(mockPatch).not.toHaveBeenCalled()
    await waitFor(() => expect(salaryInput()).toHaveFocus())

    await user.clear(salaryInput())
    await user.type(salaryInput(), max)
    expect(screen.queryByTestId('user-monthly-salary-error')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('user-dialog-submit'))
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
  })

  it('a loaded rate that is not usable is asked for again', async () => {
    vi.mocked(useQuery).mockImplementation(({ queryKey }) =>
      queryKey[0] === 'exchange-rate' ? loaded({ ...RATES, usdUah: '0' }) : loaded(),
    )
    const user = userEvent.setup()
    render(
      <UserDialog
        mode="edit"
        user={{ ...storedJunior, salaryCurrency: 'UAH' } as never}
        onClose={vi.fn()}
      />,
    )
    await user.click(screen.getByTestId('user-dialog-submit'))
    expect(await screen.findByTestId('user-monthly-salary-error')).toHaveTextContent(
      'Зараз немає курсу UAH',
    )
    expect(mockPatch).not.toHaveBeenCalled()
    expect(useQueryClient().invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['exchange-rate'],
    })
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('a new person without a rate: refused; created in USD, a late rate is not announced', async () => {
    const user = userEvent.setup()
    const dialog = () => <UserDialog mode="create" open={true} onClose={vi.fn()} />
    const { rerender } = render(dialog())
    await user.type(screen.getByTestId('user-dialog-email'), 'test@example.com')
    await user.type(screen.getByTestId('user-dialog-name'), 'Тест Тестов')
    await user.type(screen.getByTestId('user-dialog-legal-full-name'), 'Тестов Тест Тестович')
    await user.type(screen.getByTestId('user-dialog-bank-recipient'), 'Тестов Тест')
    await user.type(screen.getByTestId('user-dialog-bank-iban'), 'UA123456789012345678901234567')
    await user.type(screen.getByTestId('user-dialog-bank-rnokpp'), '1234567890')
    await user.type(salaryInput(), '40000')
    await user.click(screen.getByRole('combobox', { name: 'Валюта' }))
    await user.click(await screen.findByRole('option', { name: 'UAH' }))
    await user.click(screen.getByTestId('wizard-next-btn'))
    expect(await screen.findByTestId('user-monthly-salary-error')).toHaveTextContent(
      'Зараз немає курсу UAH, тому нічого не збережено.',
    )
    expect(salaryInput()).toHaveValue('40000')
    expect(mockPost).not.toHaveBeenCalled()

    await user.click(screen.getByRole('combobox', { name: 'Валюта' }))
    await user.click(await screen.findByRole('option', { name: 'USD' }))
    await user.click(screen.getByTestId('wizard-next-btn'))
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1))
    vi.mocked(useQuery).mockImplementation(({ queryKey }) =>
      queryKey[0] === 'exchange-rate' ? loaded(RATES) : loaded(),
    )
    rerender(dialog())
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('a rate that comes unusable is not announced; the usable one after it is, once', async () => {
    const user = userEvent.setup()
    const dialog = () => (
      <UserDialog
        mode="edit"
        user={{ ...storedJunior, salaryCurrency: 'UAH' } as never}
        onClose={vi.fn()}
      />
    )
    const { rerender } = render(dialog())
    await user.click(screen.getByTestId('user-dialog-submit'))
    await screen.findByTestId('user-monthly-salary-error')
    const rateComes = (rate: typeof RATES) => {
      const answer = loaded(rate)
      vi.mocked(useQuery).mockImplementation(({ queryKey }) =>
        queryKey[0] === 'exchange-rate' ? answer : loaded(),
      )
      rerender(dialog())
    }
    rateComes({ ...RATES, usdUah: '0' })
    expect(toast.info).not.toHaveBeenCalled()
    rateComes(RATES)
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(RATE_CAME)
    rateComes({ ...RATES, usdUah: '41' })
    expect(toast.info).toHaveBeenCalledTimes(1)
  })

  it('a refused save in USD asks for no rate, even with none loaded', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="edit" user={storedJunior as never} onClose={vi.fn()} />)
    await user.clear(salaryInput())
    await user.click(screen.getByTestId('user-dialog-submit'))
    expect(await screen.findByTestId('user-monthly-salary-error')).toBeInTheDocument()
    expect(useQueryClient().invalidateQueries).not.toHaveBeenCalled()
  })

  it('with a rate loaded, a refused save does not ask for it again', async () => {
    vi.mocked(useQuery).mockImplementation(({ queryKey }) =>
      queryKey[0] === 'exchange-rate' ? loaded(RATES) : loaded(),
    )
    const user = userEvent.setup()
    render(<UserDialog mode="edit" user={storedJunior as never} onClose={vi.fn()} />)
    await user.clear(salaryInput())
    await user.click(screen.getByTestId('user-dialog-submit'))
    expect(await screen.findByTestId('user-monthly-salary-error')).toBeInTheDocument()
    expect(useQueryClient().invalidateQueries).not.toHaveBeenCalled()
  })
})

describe('UserDialog — monthly salary required (PR #1604 r1)', () => {
  it('QA-M-1: a save blocked by a cleared salary focuses the salary input and sends nothing', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="edit" user={storedJunior as never} onClose={vi.fn()} />)

    await user.clear(salaryInput())
    await user.click(screen.getByTestId('user-dialog-submit'))

    await waitFor(() => expect(salaryInput()).toHaveFocus())
    expect(salaryInput()).toHaveAttribute('aria-invalid', 'true')
    expect(mockPatch).not.toHaveBeenCalled()
  })

  it('SO-1: back in the wizard, a created JUNIOR picked as MANAGER with a cleared salary is refused, no PATCH', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    await user.type(screen.getByTestId('user-dialog-email'), 'test@example.com')
    await user.type(screen.getByTestId('user-dialog-name'), 'Тест Тестов')
    await user.type(screen.getByTestId('user-dialog-legal-full-name'), 'Тестов Тест Тестович')
    await user.type(screen.getByTestId('user-dialog-bank-recipient'), 'Тестов Тест')
    await user.type(screen.getByTestId('user-dialog-bank-iban'), 'UA123456789012345678901234567')
    await user.type(screen.getByTestId('user-dialog-bank-rnokpp'), '1234567890')
    await user.type(salaryInput(), '1000')
    await user.click(screen.getByTestId('wizard-next-btn'))
    await waitFor(
      () => expect(screen.getByTestId('wizard-step-2')).toHaveAttribute('data-state', 'active'),
      { timeout: 3000 },
    )

    await user.click(screen.getByTestId('wizard-back-btn'))
    await waitFor(() =>
      expect(screen.getByTestId('wizard-step-1')).toHaveAttribute('data-state', 'active'),
    )
    await user.click(screen.getByTestId('user-dialog-role-trigger'))
    const listbox = await screen.findByRole('listbox')
    await user.click(
      within(listbox).getByRole('option', { name: i18n._(ROLE_LABEL_MESSAGES.MANAGER) }),
    )
    await user.clear(salaryInput())
    await user.click(screen.getByTestId('wizard-next-btn'))

    expect(await screen.findByTestId('user-monthly-salary-error')).toBeInTheDocument()
    expect(mockPatch).not.toHaveBeenCalled()
  })

  it('SO-1: after a refused first POST nothing was created, so the next save is judged as a create', async () => {
    mockPost.mockRejectedValueOnce({ response: { status: 409, data: { code: 'EMAIL_TAKEN' } } })
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    await user.type(screen.getByTestId('user-dialog-email'), 'test@example.com')
    await user.type(screen.getByTestId('user-dialog-name'), 'Тест Тестов')
    await user.type(screen.getByTestId('user-dialog-legal-full-name'), 'Тестов Тест Тестович')
    await user.type(screen.getByTestId('user-dialog-bank-recipient'), 'Тестов Тест')
    await user.type(screen.getByTestId('user-dialog-bank-iban'), 'UA123456789012345678901234567')
    await user.type(screen.getByTestId('user-dialog-bank-rnokpp'), '1234567890')
    await user.type(salaryInput(), '1000')
    await user.click(screen.getByTestId('wizard-next-btn'))
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1))

    await user.click(screen.getByTestId('user-dialog-role-trigger'))
    const listbox = await screen.findByRole('listbox')
    await user.click(
      within(listbox).getByRole('option', { name: i18n._(ROLE_LABEL_MESSAGES.MANAGER) }),
    )
    // nothing was created, so the form is judged as a MANAGER create: no salary, the share instead
    expect(screen.queryByTestId('amount-currency-amount-input')).toBeNull()
    fireEvent.change(screen.getByRole('slider', { name: 'Частка менеджера у відсотках' }), {
      target: { value: '40' },
    })
    await user.click(screen.getByTestId('user-dialog-submit'))

    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2))
    expect(mockPost.mock.calls[1]?.[1]).toMatchObject({ role: 'MANAGER', managerSharePercent: 40 })
    expect(screen.queryByTestId('user-monthly-salary-error')).not.toBeInTheDocument()
  })
})
