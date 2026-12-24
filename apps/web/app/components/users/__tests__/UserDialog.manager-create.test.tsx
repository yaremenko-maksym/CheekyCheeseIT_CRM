/**
 * `UserDialog` opened by a MANAGER (manager-role plan PR 3, part 2b): he creates SENIOR / JUNIOR /
 * HR / DROP only, through the MANAGER create API (`managerCreateUserSchema` /
 * `managerCreateDropSchema`). No payout requisites or personal email (§5: not his to set), and no
 * contract wizard (the contract endpoints are ADMIN-only): the dialog closes on create.
 */
import {
  render as rtlRender,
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
  session.user = MANAGER_SESSION
  await loadCatalog('uk')
})

const MANAGER_SESSION = { id: 'manager-1', role: 'MANAGER', displayName: 'Manager' }
const session = vi.hoisted(() => ({ user: null as object | null }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: session.user }),
  isStillSignedInAs: async () => true,
}))

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    Link: ({ children, to }: { children?: React.ReactNode; to?: string }) => (
      <a href={to ?? '#'}>{children}</a>
    ),
    useBlocker: () => ({ status: 'idle' }),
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

const { toastSuccess } = vi.hoisted(() => ({ toastSuccess: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: toastSuccess, error: vi.fn() } }))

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
}

const PRIVATE_KEYS = [
  'personalEmail',
  'paymentMethod',
  'walletUsdtErc20',
  'walletUsdtLabel',
  'bankUahRecipient',
  'bankUahIban',
  'bankUahRnokpp',
  'bankUahBankName',
  'accountantId',
]

describe('UserDialog — MANAGER create', () => {
  it('offers SENIOR, JUNIOR, HR and DROP only', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)
    await user.click(screen.getByTestId('user-dialog-role-trigger'))
    const listbox = await screen.findByRole('listbox')
    const names = within(listbox)
      .getAllByRole('option')
      .map((o) => o.textContent)
    expect(names).toEqual([label('SENIOR'), label('JUNIOR'), label('HR'), label('DROP')])
  })

  it('no session user yet: the regular create wizard, not the MANAGER form', () => {
    session.user = null
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)
    expect(screen.getByTestId('wizard-step-1')).toBeTruthy()
  })

  it('shows no personal email, no payout requisites and no wizard stepper', () => {
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)
    expect(screen.getByTestId('user-dialog-email')).toBeTruthy()
    expect(screen.queryByTestId('user-dialog-personal-email')).toBeNull()
    expect(screen.queryByTestId('user-dialog-wallet')).toBeNull()
    expect(screen.queryByTestId('user-dialog-bank-recipient')).toBeNull()
    expect(screen.queryByTestId('wizard-step-1')).toBeNull()
    expect(screen.queryByTestId('wizard-next-btn')).toBeNull()
  })

  it('JUNIOR: one POST /users with no private keys, then a toast and close (no contract step)', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<UserDialog mode="create" open={true} onClose={onClose} />)
    await fillBasics(user, 'junior@example.com')
    await user.type(screen.getByTestId('amount-currency-amount-input'), '1000')
    await user.click(screen.getByTestId('user-dialog-submit'))

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    const posts = mockPost.mock.calls.filter((c) => String(c[0]) === '/users')
    expect(posts).toHaveLength(1)
    const body = posts[0]?.[1] as Record<string, unknown>
    expect(body).toMatchObject({
      email: 'junior@example.com',
      role: 'JUNIOR',
      legalFullName: 'New Legal Person',
      monthlySalary: 1000,
    })
    for (const key of PRIVATE_KEYS) expect(key in body, key).toBe(false)
    expect(toastSuccess).toHaveBeenCalledWith('Користувача створено', { duration: 4500 })
    expect(screen.queryByTestId('contract-editor-mock')).toBeNull()
    expect(mockPatch).not.toHaveBeenCalled()
  })

  it('SENIOR: POST /users carries the pre-selected HR and no private keys', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)
    await fillBasics(user, 'senior@example.com')
    await selectRole(user, label('SENIOR'))
    await user.click(screen.getByTestId('roles-section-add-trigger'))
    await user.click(screen.getByTestId('roles-section-option-BACKEND_ENGINEER'))
    await user.keyboard('{Escape}')
    await user.click(screen.getByTestId('user-dialog-submit'))

    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1))
    const [url, body] = mockPost.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('/users')
    expect(body).toMatchObject({ role: 'SENIOR', hrIds: [HR_ID] })
    for (const key of PRIVATE_KEYS) expect(key in body, key).toBe(false)
  })

  it('DROP: POST /users/drops with the chosen language and no private keys', async () => {
    const user = userEvent.setup()
    mockPost.mockResolvedValue({ data: { user: { id: 'd1' }, team: { id: 't1' } } })
    const onClose = vi.fn()
    render(<UserDialog mode="create" open={true} onClose={onClose} />)
    await fillBasics(user, 'drop@example.com')
    await selectRole(user, label('DROP'))
    await user.click(screen.getByTestId('user-locale-select-en'))
    await user.click(screen.getByTestId('user-dialog-submit'))

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    const [url, body] = mockPost.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('/users/drops')
    expect(body).toMatchObject({ email: 'drop@example.com', hrIds: [HR_ID], locale: 'en' })
    for (const key of PRIVATE_KEYS) expect(key in body, key).toBe(false)
  })
})
