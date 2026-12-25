/**
 * `UserDialog` opened by an ADMIN for a MANAGER target (task-manager-share-slider AC 1, 4, 8): a
 * MANAGER has no salary and no contract, so his create is one step with a share-of-net-profit
 * slider that starts at 0 and must be above 0. Switching to another role restores the wizard.
 */
import {
  render as rtlRender,
  fireEvent,
  screen,
  waitFor,
  within,
  type RenderOptions,
} from '@testing-library/react'
import type { ReactElement } from 'react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { i18n } from '@lingui/core'

function render(ui: ReactElement, options?: RenderOptions) {
  return rtlRender(ui, { wrapper: I18nTestProvider, ...options })
}

beforeAll(() => {
  i18n.load('uk', {})
  i18n.activate('uk')
})

beforeEach(async () => {
  session.user = ADMIN_SESSION
  await loadCatalog('uk')
})

const ADMIN_SESSION = { id: 'admin-1', role: 'ADMIN', displayName: 'Admin' }
const session = vi.hoisted(() => ({ user: null as object | null }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: session.user }) }))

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
  useEmployeeContract: vi.fn().mockReturnValue({ data: undefined, isLoading: false, error: null }),
  useSaveContractBody: vi.fn().mockReturnValue({ mutate: vi.fn(), isPending: false }),
  useMarkContractReady: vi.fn().mockReturnValue({ mutate: vi.fn(), isPending: false }),
  useResetContractToTemplate: vi.fn().mockReturnValue({ mutate: vi.fn(), isPending: false }),
  useRevertContract: vi.fn().mockReturnValue({ mutate: vi.fn(), isPending: false }),
  contractActionState: vi.fn().mockReturnValue({
    editable: true,
    showSave: true,
    showMarkReady: true,
    showReset: true,
    showRevert: false,
    revertDestructive: false,
  }),
  contractKeys: { detail: (id: string) => ['employee-contract', id] },
}))
vi.mock('@/components/user-profile/contract/ContractEditor', () => ({
  ContractEditor: () => <div data-testid="contract-editor-mock" />,
}))
vi.mock('@/components/user-profile/contract/ContractActionBar', () => ({
  ContractActionBar: () => <div data-testid="contract-action-bar-mock" />,
}))

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { success: toastSuccess, error: toastError } }))

// Exactly one HR exists -> create mode pre-selects it (see
// `useTeamSelection`), so the SENIOR flow needs no picker clicks.
// `createUserSchema` requires UUIDs for `hrIds`.
const HR_ID = '11111111-1111-4111-8111-111111111111'
const USERS_ADMIN = [
  { id: HR_ID, role: 'HR', archivedAt: null, displayName: 'Hr One', email: 'hr@x.io' },
]
const RATES = { usdUah: '41', usdtUah: '41', eurUah: '44.5', date: '2026-10-06' }

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return {
    ...actual,
    useQuery: vi.fn().mockImplementation((opts: { queryKey: readonly unknown[] }) => {
      const key = opts.queryKey[0]
      if (key === 'users-admin') return { data: USERS_ADMIN, isLoading: false, error: null }
      if (key === 'exchange-rate') return { data: RATES, isLoading: false, error: null }
      return { data: undefined, isLoading: false, error: null }
    }),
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
              const res = await mutationFn(data)
              await onSuccess?.(res, data)
            } catch (e) {
              await onError?.(e, data)
            }
          })
          return { mutate, mutateAsync: mutate, isPending: false }
        },
      ),
  }
})

import { UserDialog } from '../UserDialog'

import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'

const createdUser = { data: { id: 'new-user-id-1', email: 'new@example.com', role: 'JUNIOR' } }

beforeEach(() => {
  vi.clearAllMocks()
  mockGet.mockResolvedValue({ data: [] })
  mockPost.mockResolvedValue(createdUser)
})

const label = (role: keyof typeof ROLE_LABEL_MESSAGES) => i18n._(ROLE_LABEL_MESSAGES[role])

async function selectRole(user: ReturnType<typeof userEvent.setup>, optionName: string) {
  await user.click(screen.getByTestId('user-dialog-role-trigger'))
  const listbox = await screen.findByRole('listbox')
  await user.click(within(listbox).getByRole('option', { name: optionName }))
}

async function fillBasics(user: ReturnType<typeof userEvent.setup>, email: string) {
  await user.type(screen.getByTestId('user-dialog-email'), email)
  await user.type(screen.getByTestId('user-dialog-name'), 'New Person')
  await user.type(screen.getByTestId('user-dialog-legal-full-name'), 'New Legal Person')

  // An ADMIN create carries the payout requisites (BANK_UAH by default).
  await user.type(screen.getByTestId('user-dialog-bank-recipient'), 'Тестов Тест')
  await user.type(screen.getByTestId('user-dialog-bank-iban'), 'UA123456789012345678901234567')
  await user.type(screen.getByTestId('user-dialog-bank-rnokpp'), '1234567890')
}

const slider = () => screen.getByRole('slider', { name: 'Частка менеджера у відсотках' })
const shareError = 'Вкажіть частку менеджера від чистого прибутку: від 1 до 100%'
const contractCalls = () =>
  [...mockGet.mock.calls, ...mockPost.mock.calls, ...mockPatch.mock.calls].filter((c) =>
    String(c[0]).includes('contract'),
  )

describe('UserDialog — ADMIN creates a MANAGER', () => {
  it('one step: no wizard stepper, a share slider at 0 and no salary', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)
    expect(screen.getByTestId('wizard-step-1')).toBeTruthy()
    await selectRole(user, label('MANAGER'))

    expect(screen.queryByTestId('wizard-step-1')).toBeNull()
    expect(screen.queryByTestId('wizard-next-btn')).toBeNull()
    expect(screen.getByTestId('user-dialog-submit')).toBeTruthy()
    expect(slider()).toHaveValue('0')
    expect(screen.queryByTestId('amount-currency-amount-input')).toBeNull()
  })

  it('a share of 0 shows the field error and sends nothing', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)
    await fillBasics(user, 'manager@example.com')
    await selectRole(user, label('MANAGER'))
    await user.click(screen.getByTestId('user-dialog-submit'))

    expect(await screen.findByText(shareError)).toBeTruthy()
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('40 %: one POST /users with the share and no salary, then close; no contract request', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    mockPost.mockResolvedValue({
      data: { id: 'm1', email: 'manager@example.com', role: 'MANAGER' },
    })
    render(<UserDialog mode="create" open={true} onClose={onClose} />)
    await fillBasics(user, 'manager@example.com')
    await selectRole(user, label('MANAGER'))
    fireEvent.change(slider(), { target: { value: '40' } })
    await user.click(screen.getByTestId('user-dialog-submit'))

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(mockPost).toHaveBeenCalledTimes(1)
    const [url, body] = mockPost.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('/users')
    expect(body).toMatchObject({ role: 'MANAGER', managerSharePercent: 40 })
    expect('monthlySalary' in body).toBe(false)
    expect(contractCalls()).toEqual([])
    expect(screen.queryByTestId('contract-editor-mock')).toBeNull()
  })

  it('switching away from MANAGER restores the wizard and drops the share', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)
    await fillBasics(user, 'junior@example.com')
    await selectRole(user, label('MANAGER'))
    fireEvent.change(slider(), { target: { value: '40' } })
    await selectRole(user, label('JUNIOR'))

    expect(screen.getByTestId('wizard-step-1')).toBeTruthy()
    await user.type(screen.getByTestId('amount-currency-amount-input'), '1000')
    await user.click(screen.getByTestId('wizard-next-btn'))

    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1))
    const body = mockPost.mock.calls[0]?.[1] as Record<string, unknown>
    expect(body).toMatchObject({ role: 'JUNIOR', monthlySalary: 1000 })
    expect('managerSharePercent' in body).toBe(false)
  })

  it('a JUNIOR the wizard already created cannot become a MANAGER after Back', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)
    await fillBasics(user, 'junior@example.com')
    await user.type(screen.getByTestId('amount-currency-amount-input'), '1000')
    await user.click(screen.getByTestId('wizard-next-btn'))
    await waitFor(() =>
      expect(screen.getByTestId('wizard-step-2')).toHaveAttribute('data-state', 'active'),
    )

    await user.click(screen.getByTestId('wizard-back-btn'))
    await waitFor(() =>
      expect(screen.getByTestId('wizard-step-1')).toHaveAttribute('data-state', 'active'),
    )
    await user.click(screen.getByTestId('user-dialog-role-trigger'))

    // the wizard PATCH sends no role, so the picker is closed and the wizard and the salary stay
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.getByTestId('user-dialog-role-trigger')).toHaveTextContent(label('JUNIOR'))
    expect(screen.getByTestId('wizard-step-1')).toBeTruthy()
    expect(screen.queryByRole('slider', { name: 'Частка менеджера у відсотках' })).toBeNull()
    expect(screen.getByTestId('amount-currency-amount-input')).toBeTruthy()
  })
})
