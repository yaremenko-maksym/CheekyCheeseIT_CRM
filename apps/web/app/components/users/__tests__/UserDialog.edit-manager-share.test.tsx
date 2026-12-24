/**
 * `UserDialog` edit of a MANAGER (task-manager-share-slider AC 3): an ADMIN sees the stored share of
 * net profit on the slider and saves a change through `PATCH /users/:id/manager-share`; a stored
 * NULL shows 0 and must be raised above 0; a non-ADMIN viewer never gets the slider.
 */
import {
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

const session = vi.hoisted(() => ({ role: 'ADMIN' }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'viewer-1', role: session.role, displayName: 'Viewer' } }),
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

vi.mock('@/hooks/use-user-profile', () => ({
  // useUser(id, enabled) — the dialog merges this over the slim list-item.
  // Return "no data yet" so the form falls back to the passed-in `user` prop
  // (which already carries every field for this test — no slim/full split).
  useUser: () => ({ data: undefined, isLoading: false, error: null }),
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
          return { mutate, mutateAsync: mutate, isPending: false }
        },
      ),
  }
})

import { UserDialog } from '../UserDialog'

const managerUser = {
  id: 'manager-1',
  email: 'manager@example.com',
  displayName: 'Менеджер Тест',
  role: 'MANAGER',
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
  dropSharePercent: null,
  managerSharePercent: 30,
  legalFullName: 'Менеджер Тест',
  registrationAddress: null,
  monthlySalary: null,
  salaryCurrency: 'USD',
  archivedAt: null,
  adminNote: null,
  createdAt: new Date(),
} as unknown as UserProfileDto

const shareInput = () => screen.queryByRole('spinbutton', { name: 'Частка менеджера у відсотках' })
const shareError = 'Вкажіть частку менеджера від чистого прибутку: від 1 до 100%'

beforeEach(() => {
  vi.clearAllMocks()
  session.role = 'ADMIN'
  mockGet.mockResolvedValue({ data: [] })
  mockPatch.mockResolvedValue({ data: managerUser })
})

describe("UserDialog — edit a MANAGER's share of net profit", () => {
  it('ADMIN: shows the stored share and saves a change through the manager-share endpoint', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="edit" user={managerUser} onClose={vi.fn()} />)
    expect(shareInput()).toHaveValue(30)

    fireEvent.change(shareInput()!, { target: { value: '45' } })
    fireEvent.blur(shareInput()!)
    await user.click(screen.getByTestId('user-dialog-submit'))

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(2))
    const [url, body] = mockPatch.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('/users/manager-1')
    expect('managerSharePercent' in body).toBe(false)
    expect('monthlySalary' in body).toBe(false)
    expect(mockPatch.mock.calls[1]).toEqual([
      '/users/manager-1/manager-share',
      { managerSharePercent: 45 },
    ])
  })

  it('ADMIN: an unchanged share sends only the user PATCH', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="edit" user={managerUser} onClose={vi.fn()} />)
    await user.click(screen.getByTestId('user-dialog-submit'))

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
    expect(mockPatch.mock.calls[0]?.[0]).toBe('/users/manager-1')
  })

  it('ADMIN: a stored NULL shows 0 and blocks the save until it is above 0', async () => {
    const user = userEvent.setup()
    const unset = { ...managerUser, managerSharePercent: null } as unknown as UserProfileDto
    render(<UserDialog mode="edit" user={unset} onClose={vi.fn()} />)
    expect(shareInput()).toHaveValue(0)

    await user.click(screen.getByTestId('user-dialog-submit'))
    expect(await screen.findByText(shareError)).toBeTruthy()
    expect(mockPatch).not.toHaveBeenCalled()
  })

  it('non-ADMIN viewer: no share slider, and the save never calls the manager-share endpoint', async () => {
    session.role = 'MANAGER'
    const user = userEvent.setup()
    const { managerSharePercent: _omit, ...withoutShare } = managerUser as unknown as Record<
      string,
      unknown
    >
    render(
      <UserDialog mode="edit" user={withoutShare as unknown as UserProfileDto} onClose={vi.fn()} />,
    )
    expect(shareInput()).toBeNull()

    await user.click(screen.getByTestId('user-dialog-submit'))
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
    expect(mockPatch.mock.calls[0]?.[0]).toBe('/users/manager-1')
  })
})
