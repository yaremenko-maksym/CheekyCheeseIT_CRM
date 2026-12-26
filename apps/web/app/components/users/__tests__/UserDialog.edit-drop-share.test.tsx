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
  isStillSignedInAs: () => Promise.resolve(true),
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN', displayName: 'Admin' } }),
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

vi.mock('../user-dialog/useEditingUser', () => ({
  // The user in the prop is the full profile, already loaded.
  useEditingUser: ({ listUser }: { listUser: UserProfileDto | null }) => ({
    editingUser: listUser,
    fullProfileLoadedId: listUser?.id ?? null,
    loadFailed: false,
    retryLoad: vi.fn(),
  }),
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
import { saveEdit } from './form-actions'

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

    await saveEdit(user)

    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalled()
    })

    const [, body] = mockPatch.mock.calls[0] as [string, Record<string, unknown>]
    expect(body).toHaveProperty('dropSharePercent', 10)
  })

  // Stored nothing, shown as 5: only the move says that 5 is meant.
  it('5 set on purpose over a share that is not stored is input, and is sent', async () => {
    const user = userEvent.setup()
    render(
      <UserDialog mode="edit" user={{ ...dropUser, dropSharePercent: null }} onClose={vi.fn()} />,
    )
    const shareInput = await screen.findByRole('spinbutton', { name: 'Частка дропа у відсотках' })
    fireEvent.change(shareInput, { target: { value: '6' } })
    fireEvent.change(shareInput, { target: { value: '5' } })
    expect(shareInput).toHaveValue(5)

    fireEvent.click(screen.getByTestId('user-dialog-cancel'))
    fireEvent.click(await screen.findByTestId('user-dialog-leave-safe'))
    await saveEdit(user)

    await waitFor(() => expect(mockPatch).toHaveBeenCalled())
    expect(mockPatch.mock.calls[0]?.[1]).toHaveProperty('dropSharePercent', 5)
  })

  it.each([
    ['only looked at', null, false],
    ['moved and put back to the stored one', 5, true],
  ])('a share %s is not sent', async (_name, stored, moved) => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(
      <UserDialog mode="edit" user={{ ...dropUser, dropSharePercent: stored }} onClose={onClose} />,
    )
    const shareInput = await screen.findByRole('spinbutton', { name: 'Частка дропа у відсотках' })
    if (moved) {
      fireEvent.change(shareInput, { target: { value: '6' } })
      fireEvent.change(shareInput, { target: { value: '5' } })
    }
    fireEvent.focus(shareInput)
    fireEvent.blur(shareInput)
    await saveEdit(user)
    await waitFor(() => expect(mockPatch).toHaveBeenCalled())
    expect(mockPatch.mock.calls[0]?.[1]).not.toHaveProperty('dropSharePercent')
  })

  it('a stored share moved and put back is no input: closing asks nothing', async () => {
    const onClose = vi.fn()
    render(<UserDialog mode="edit" user={dropUser} onClose={onClose} />)
    const shareInput = await screen.findByRole('spinbutton', { name: 'Частка дропа у відсотках' })
    fireEvent.change(shareInput, { target: { value: '6' } })
    fireEvent.change(shareInput, { target: { value: '5' } })
    fireEvent.click(screen.getByTestId('user-dialog-cancel'))
    expect(onClose).toHaveBeenCalledTimes(1)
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

    await saveEdit(user)

    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalled()
    })

    const [, body] = mockPatch.mock.calls[0] as [string, Record<string, unknown>]
    expect(body).toHaveProperty('seniorSharePercent', 30)
  })
})
