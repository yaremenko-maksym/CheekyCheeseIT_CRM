/**
 * `UserDialog` — wiring of the extracted payload builders (UserDialog L18).
 *
 * `user-dialog/__tests__/payloads.test.ts` pins `buildCreateUserPayload` /
 * `computeMonthlySalaryUsd` as pure functions. This file pins the one thing
 * those unit tests cannot: that `onSubmit` feeds them the right inputs — the
 * HR selection (resolved from refs by the caller) and the
 * salary — and sends the result to the API.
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

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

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

const createdUser = { data: { id: 'new-user-id-1', email: 'new@example.com', role: 'JUNIOR' } }

beforeEach(() => {
  vi.clearAllMocks()
  mockGet.mockResolvedValue({ data: [] })
  mockPost.mockResolvedValue(createdUser)
  mockPatch.mockResolvedValue(createdUser)
})

async function selectRole(user: ReturnType<typeof userEvent.setup>, optionName: string) {
  await user.click(screen.getByTestId('user-dialog-role-trigger'))
  const listbox = await screen.findByRole('listbox')
  await user.click(within(listbox).getByRole('option', { name: optionName }))
}

const techEl = () => screen.getByPlaceholderText('Почніть вводити: React, Node.js…')
async function addTech(user: ReturnType<typeof userEvent.setup>, ...techs: string[]) {
  for (const tech of techs) await user.type(techEl(), `${tech}{Enter}`)
}
const rolesTrigger = () => screen.getByTestId('roles-section-add-trigger')
async function addRoles(user: ReturnType<typeof userEvent.setup>, ...roles: string[]) {
  await user.click(rolesTrigger())
  for (const role of roles) await user.click(screen.getByTestId(`roles-section-option-${role}`))
  await user.keyboard('{Escape}')
}
const postBody = () =>
  mockPost.mock.calls.find((c) => String(c[0]) === '/users')?.[1] as Record<string, unknown>

describe('UserDialog — create payload wiring', () => {
  it('SENIOR create: POST /users carries the selected HR from the team pickers', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    await user.type(screen.getByTestId('user-dialog-email'), 'senior@example.com')
    await user.type(screen.getByTestId('user-dialog-name'), 'Senior Person')
    await selectRole(user, 'Сеньйор')
    await user.type(screen.getByTestId('user-dialog-legal-full-name'), 'Senior Legal Person')
    await addRoles(user, 'BACKEND_ENGINEER')
    await user.type(
      screen.getByTestId('user-dialog-wallet'),
      '0x1234567890abcdef1234567890abcdef12345678',
    )
    await user.click(screen.getByTestId('wizard-next-btn'))

    await waitFor(() => {
      expect(mockPost.mock.calls.filter((c) => String(c[0]) === '/users')).toHaveLength(1)
    })
    const body = mockPost.mock.calls.find((c) => String(c[0]) === '/users')?.[1]
    expect(body).toMatchObject({
      email: 'senior@example.com',
      role: 'SENIOR',
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: '0x1234567890abcdef1234567890abcdef12345678',
      hrIds: [HR_ID],
      technicalRoles: ['BACKEND_ENGINEER'],
    })
    expect('techStack' in (body as object)).toBe(false)
    expect('accountantId' in (body as object)).toBe(false)
  })

  it('switching the role JUNIOR -> SENIOR swaps the stack for the roles and sends no stale stack', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    // A JUNIOR (the default) gets the stack, not the roles.
    expect(screen.queryByTestId('roles-section')).toBeNull()
    await addTech(user, 'Rust')
    await user.type(screen.getByTestId('user-dialog-email'), 'senior@example.com')
    await user.type(screen.getByTestId('user-dialog-name'), 'Senior Person')
    await selectRole(user, 'Сеньйор')
    expect(screen.queryByPlaceholderText('Почніть вводити: React, Node.js…')).toBeNull()
    await user.type(screen.getByTestId('user-dialog-legal-full-name'), 'Senior Legal Person')
    await addRoles(user, 'QA_ENGINEER', 'BACKEND_ENGINEER')
    await user.type(
      screen.getByTestId('user-dialog-wallet'),
      '0x1234567890abcdef1234567890abcdef12345678',
    )
    await user.click(screen.getByTestId('wizard-next-btn'))

    await waitFor(() => expect(postBody()).toBeDefined())
    expect(postBody().technicalRoles).toStrictEqual(['BACKEND_ENGINEER', 'QA_ENGINEER'])
    expect('techStack' in postBody()).toBe(false)
  })

  it('non-SENIOR create: the salary is sent and the PATCH after going Back re-sends it via the same helper', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    await user.type(screen.getByTestId('user-dialog-email'), 'junior@example.com')
    await user.type(screen.getByTestId('user-dialog-name'), 'Junior Person')
    await user.type(screen.getByTestId('user-dialog-legal-full-name'), 'Junior Legal Person')
    await user.type(screen.getByTestId('user-dialog-bank-recipient'), 'Junior Person')
    await user.type(screen.getByTestId('user-dialog-bank-iban'), 'UA123456789012345678901234567')
    await user.type(screen.getByTestId('user-dialog-bank-rnokpp'), '1234567890')
    await user.type(screen.getByTestId('amount-currency-amount-input'), '1500.5')
    await user.click(screen.getByTestId('wizard-next-btn'))

    await waitFor(() =>
      expect(screen.getByTestId('wizard-step-2')).toHaveAttribute('data-state', 'active'),
    )
    const postBody = mockPost.mock.calls.find((c) => String(c[0]) === '/users')?.[1]
    expect(postBody).toMatchObject({ monthlySalary: 1500.5, salaryCurrency: 'USD' })

    await user.click(screen.getByTestId('wizard-back-btn'))
    await waitFor(() =>
      expect(screen.getByTestId('wizard-step-1')).toHaveAttribute('data-state', 'active'),
    )
    await user.click(screen.getByTestId('wizard-next-btn'))

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
    expect(mockPatch.mock.calls[0]?.[1]).toMatchObject({
      monthlySalary: 1500.5,
      salaryCurrency: 'USD',
    })
  })

  // manager-role plan PR 2: onSubmit takes neither the SENIOR nor the DROP branch for a MANAGER —
  // one POST /users with the share and the bank method, no salary, no HR, no team, no technical roles
  it('MANAGER create: POST /users carries the share and bank method, no salary, HR or team fields', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    await user.type(screen.getByTestId('user-dialog-email'), 'manager@example.com')
    await user.type(screen.getByTestId('user-dialog-name'), 'Manager Person')
    await selectRole(user, 'Менеджер')
    // A MANAGER signs no contract (owner 2026-12-09): the dialog asks no legal name of him.
    expect(screen.queryByTestId('user-dialog-legal-full-name')).toBeNull()
    await user.type(screen.getByTestId('user-dialog-bank-recipient'), 'Manager Person')
    await user.type(screen.getByTestId('user-dialog-bank-iban'), 'UA123456789012345678901234567')
    await user.type(screen.getByTestId('user-dialog-bank-rnokpp'), '1234567890')
    expect(screen.queryByTestId('amount-currency-amount-input')).toBeNull()
    fireEvent.change(screen.getByRole('slider', { name: 'Частка менеджера у відсотках' }), {
      target: { value: '40' },
    })
    await user.click(screen.getByTestId('user-dialog-submit'))

    await waitFor(() => expect(postBody()).toBeDefined())
    expect(mockPost.mock.calls.map((c) => String(c[0]))).not.toContain('/users/drops')
    expect(postBody()).toMatchObject({
      email: 'manager@example.com',
      role: 'MANAGER',
      paymentMethod: 'BANK_UAH_FOP',
      managerSharePercent: 40,
    })
    for (const key of [
      'monthlySalary',
      'hrIds',
      'teamMode',
      'technicalRoles',
      'seniorSharePercent',
    ]) {
      expect(key in postBody()).toBe(false)
    }
  })

  it('SENIOR create: the PATCH after going Back carries the selected HR and forced USDT', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    await user.type(screen.getByTestId('user-dialog-email'), 'senior@example.com')
    await user.type(screen.getByTestId('user-dialog-name'), 'Senior Person')
    await selectRole(user, 'Сеньйор')
    await user.type(screen.getByTestId('user-dialog-legal-full-name'), 'Senior Legal Person')
    await addRoles(user, 'BACKEND_ENGINEER')
    await user.type(
      screen.getByTestId('user-dialog-wallet'),
      '0x1234567890abcdef1234567890abcdef12345678',
    )
    await user.click(screen.getByTestId('wizard-next-btn'))

    await waitFor(() =>
      expect(screen.getByTestId('wizard-step-2')).toHaveAttribute('data-state', 'active'),
    )
    await user.click(screen.getByTestId('wizard-back-btn'))
    await waitFor(() =>
      expect(screen.getByTestId('wizard-step-1')).toHaveAttribute('data-state', 'active'),
    )
    await user.click(screen.getByTestId('wizard-next-btn'))

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
    expect(mockPatch.mock.calls[0]?.[1]).toMatchObject({
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: '0x1234567890abcdef1234567890abcdef12345678',
      hrIds: [HR_ID],
    })
  })
})

describe('UserDialog — SENIOR role floor (>= 1 technical role)', () => {
  it('SENIOR create with no role: no POST, the error is inline and tied to the add trigger', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    await user.type(screen.getByTestId('user-dialog-email'), 'senior@example.com')
    await user.type(screen.getByTestId('user-dialog-name'), 'Senior Person')
    await selectRole(user, 'Сеньйор')
    await user.type(screen.getByTestId('user-dialog-legal-full-name'), 'Senior Legal Person')
    await user.type(
      screen.getByTestId('user-dialog-wallet'),
      '0x1234567890abcdef1234567890abcdef12345678',
    )
    await user.click(screen.getByTestId('wizard-next-btn'))

    const error = await screen.findByText('Сеньйору потрібна щонайменше одна технічна роль')
    expect(rolesTrigger().getAttribute('aria-describedby')).toBe(error.id)
    expect(error.getAttribute('role')).toBe('alert')
    expect(mockPost.mock.calls.filter((c) => String(c[0]) === '/users')).toHaveLength(0)
    // UX-M-2: focus leaves «Далі» for the first invalid control (the roles trigger here).
    await waitFor(() => expect(rolesTrigger()).toHaveFocus())
  })

  it('a JUNIOR create with no technology and no role is not affected', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    await user.type(screen.getByTestId('user-dialog-email'), 'junior@example.com')
    await user.type(screen.getByTestId('user-dialog-name'), 'Junior Person')
    await user.type(screen.getByTestId('user-dialog-legal-full-name'), 'Junior Legal Person')
    await user.type(screen.getByTestId('user-dialog-bank-recipient'), 'Junior Person')
    await user.type(screen.getByTestId('user-dialog-bank-iban'), 'UA123456789012345678901234567')
    await user.type(screen.getByTestId('user-dialog-bank-rnokpp'), '1234567890')
    await user.type(screen.getByTestId('amount-currency-amount-input'), '1000')
    await user.click(screen.getByTestId('wizard-next-btn'))

    await waitFor(() => {
      expect(mockPost.mock.calls.filter((c) => String(c[0]) === '/users')).toHaveLength(1)
    })
    expect(screen.queryByText('Сеньйору потрібна щонайменше одна технічна роль')).toBeNull()
    expect('technicalRoles' in postBody()).toBe(false)
  })
})

describe('UserDialog — DROP create payload wiring', () => {
  it('DROP create: POST /users/drops carries the selected HR (the only HR is preselected) and the chosen language', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    await user.type(screen.getByTestId('user-dialog-email'), 'drop@example.com')
    await user.type(screen.getByTestId('user-dialog-name'), 'Drop Person')
    await selectRole(user, 'Дроп')
    await user.click(screen.getByTestId('user-locale-select'))
    await user.click(await screen.findByRole('option', { name: 'English' }))
    await user.type(screen.getByTestId('user-dialog-legal-full-name'), 'Drop Legal Person')
    await user.type(screen.getByTestId('user-dialog-bank-recipient'), 'Drop Person')
    await user.type(screen.getByTestId('user-dialog-bank-iban'), 'UA123456789012345678901234567')
    await user.type(screen.getByTestId('user-dialog-bank-rnokpp'), '1234567890')
    await user.click(screen.getByTestId('wizard-next-btn'))

    await waitFor(() =>
      expect(mockPost.mock.calls.filter((c) => String(c[0]) === '/users/drops')).toHaveLength(1),
    )
    const body = mockPost.mock.calls.find((c) => String(c[0]) === '/users/drops')?.[1]
    expect(body).toMatchObject({ email: 'drop@example.com', hrIds: [HR_ID], locale: 'en' })
    expect(mockPost.mock.calls.some((c) => String(c[0]) === '/users')).toBe(false)
  })
})
