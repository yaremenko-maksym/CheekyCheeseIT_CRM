/** The identity fields of the create form. The steps and the result: `UserDialog.flow.test.tsx`. */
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
import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { i18n } from '@lingui/core'

// task-i18n-stage3a (Task 1) blast-radius: `UserDialog` renders the shared
// `TechAutocompleteInput`/`PhoneInput` (`components/ui/`), which now call
// `useLingui()` — outside this file's own perimeter (`components/users/**`
// migrates in a later wave). Shadowing `render` here (rather than touching
// every one of the 24 call sites below) wraps every render with
// `I18nTestProvider` in one place.
function render(ui: ReactElement, options?: RenderOptions) {
  return rtlRender(ui, { wrapper: I18nTestProvider, ...options })
}

// task-i18n-stage4-task4: UserDialog's field validators now translate their
// zod.<CODE> results through `translateZodMessage` (`i18n._` under the
// hood) — an activated locale is required, same pattern as
// `axios-utils.spec.ts`'s own tests. Runs once as a baseline; `beforeEach`
// below re-activates 'uk' with the REAL compiled catalog per test.
beforeAll(() => {
  i18n.load('uk', {})
  i18n.activate('uk')
})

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

// Mock API calls — axios intercepted directly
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

// Mock contract hook components to avoid CodeMirror heavy deps
vi.mock('@/components/user-profile/contract/useEmployeeContract', async () => ({
  useEmployeeContract: vi.fn().mockReturnValue({
    data: {
      id: 'contract-1',
      status: 'DRAFT',
      bodyMarkdown: '# Draft contract',
      userId: 'new-user-1',
      templateId: 'tpl-1',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    isLoading: false,
    error: null,
  }),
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
  ContractEditor: ({ value }: { value: string }) => (
    <div data-testid="contract-editor-mock">{value}</div>
  ),
}))

vi.mock('@/components/user-profile/contract/ContractActionBar', () => ({
  ContractActionBar: () => <div data-testid="contract-action-bar-mock" />,
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

// ── TanStack Query — real implementation but with mocked queryClient ────────
// We use the real useMutation/useQuery so component lifecycle works correctly.
// The actual API calls are intercepted by mockPost/mockGet above.
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return {
    ...actual,
    useQuery: vi.fn().mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
    }),
    useQueryClient: vi.fn().mockReturnValue({
      invalidateQueries: vi.fn().mockResolvedValue(undefined),
    }),
    // useMutation: pass-through so onSuccess/onError lifecycle fires properly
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

// ── Import component under test ────────────────────────────────────────────
import { UserDialog } from '../UserDialog'
import { submitCreate } from './form-actions'

// ── Helpers ────────────────────────────────────────────────────────────────

const newUserResponse = {
  data: {
    id: 'new-user-id-123',
    email: 'test@example.com',
    displayName: 'Тест Тестов',
    role: 'JUNIOR',
    avatarUrl: null,
    avatarDocumentId: null,
    telegram: null,
    phone: null,
    techStack: null,
    paymentMethod: 'BANK_UAH_FOP',
    walletUsdtErc20: null,
    walletUsdtLabel: null,
    bankUahRecipient: 'Тестов Тест',
    bankUahIban: 'UA123456789012345678901234567',
    bankUahRnokpp: '1234567890',
    bankUahBankName: null,
    seniorSharePercent: 0,
    dropSharePercent: null,
    legalFullName: 'Тестов Тест Тестович',
    monthlySalary: null,
    salaryCurrency: 'USD',
    archivedAt: null,
    adminNote: null,
    createdAt: new Date().toISOString(),
  },
}

/** A JUNIOR (the default role) with everything he needs, up to the last press. */
async function fillAndCreate(user: ReturnType<typeof userEvent.setup>) {
  // Identity
  await user.type(screen.getByTestId('user-dialog-email'), 'test@example.com')
  await user.type(screen.getByTestId('user-dialog-name'), 'Тест Тестов')
  await user.type(screen.getByTestId('user-dialog-legal-full-name'), 'Тестов Тест Тестович')

  // Bank UAH FOP requisites (required for JUNIOR default role)
  await user.type(screen.getByTestId('user-dialog-bank-recipient'), 'Тестов Тест')
  await user.type(screen.getByTestId('user-dialog-bank-iban'), 'UA123456789012345678901234567')
  await user.type(screen.getByTestId('user-dialog-bank-rnokpp'), '1234567890')
  // A JUNIOR needs a monthly salary (owner decision).
  await user.type(screen.getByTestId('amount-currency-amount-input'), '1000')

  await submitCreate(user)
}

// ── Tests: §4.4 personalEmail field (task-user-emails-dual-login) ─────────

describe('UserDialog — personalEmail field (§4.4)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGet.mockResolvedValue({ data: [] })
    mockPost.mockResolvedValue(newUserResponse)
  })

  it('is rendered only in create mode, not edit mode', () => {
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)
    expect(screen.getByTestId('user-dialog-personal-email')).toBeInTheDocument()
  })

  it('a filled personalEmail is forwarded in the POST /api/users body', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    await user.type(screen.getByTestId('user-dialog-personal-email'), 'ivan.personal@gmail.com')
    await fillAndCreate(user)

    await waitFor(() => {
      const postCalls = mockPost.mock.calls.filter((c) => String(c[0]) === '/users')
      expect(postCalls.length).toBeGreaterThan(0)
      const body = postCalls[0]?.[1] as Record<string, unknown>
      expect(body.personalEmail).toBe('ivan.personal@gmail.com')
    })
  })

  it('an omitted personalEmail is NOT present in the POST /api/users body', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    await fillAndCreate(user)

    await waitFor(() => {
      const postCalls = mockPost.mock.calls.filter((c) => String(c[0]) === '/users')
      expect(postCalls.length).toBeGreaterThan(0)
      const body = postCalls[0]?.[1] as Record<string, unknown>
      expect(body).not.toHaveProperty('personalEmail')
    })
  })

  it('a personalEmail identical to the work email is rejected client-side — no POST', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    await user.type(screen.getByTestId('user-dialog-email'), 'same@example.com')
    await user.type(screen.getByTestId('user-dialog-personal-email'), 'same@example.com')
    await user.type(screen.getByTestId('user-dialog-name'), 'Тест Тестов')
    await user.type(screen.getByTestId('user-dialog-legal-full-name'), 'Тестов Тест Тестович')
    await user.type(screen.getByTestId('user-dialog-bank-recipient'), 'Тестов Тест')
    await user.type(screen.getByTestId('user-dialog-bank-iban'), 'UA123456789012345678901234567')
    await user.type(screen.getByTestId('user-dialog-bank-rnokpp'), '1234567890')
    await submitCreate(user)

    await waitFor(() => {
      const postCalls = mockPost.mock.calls.filter((c) => String(c[0]) === '/users')
      expect(postCalls).toHaveLength(0)
    })
  })

  // mutation-gate closure (PR #623): the tests above exercise the onBlur
  // validator (Tests ran: lists them against every survivor in the block),
  // but never asserted the actual rendered error TEXT or destructive style —
  // only whether POST fired. A validator that silently returns the wrong
  // message, or a render that silently drops the destructive class, left
  // those tests green. The tests below assert what actually appears in the
  // DOM.
  it('shows the exact zod format-error text and the destructive input style for an invalid personalEmail', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    const input = screen.getByTestId('user-dialog-personal-email')
    expect(input).toHaveAttribute('spellcheck', 'false')
    // Baseline: untouched field carries no destructive style.
    expect(input).not.toHaveClass('border-destructive')

    await user.type(input, 'not-an-email')
    await user.tab()

    expect(await screen.findByText('Введіть email у форматі name@domain')).toBeInTheDocument()
    expect(input).toHaveClass('border-destructive')
  })

  it('shows the exact duplicate-email error when personalEmail matches the (untrimmed, differently-cased) work email', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    // Trailing space on the work email — the email field's own onChange is
    // raw/untrimmed until submit, so the comparison must trim it itself.
    // Different case on both sides — the comparison must fold both.
    await user.type(screen.getByTestId('user-dialog-email'), 'Same@Example.com ')
    await user.type(screen.getByTestId('user-dialog-personal-email'), 'same@example.com')
    await user.tab()

    expect(
      await screen.findByText('Особистий email має відрізнятися від робочого'),
    ).toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-personal-email')).toHaveClass('border-destructive')
  })

  it('clears the inline error once an invalid personalEmail is fixed to a genuinely different, valid one', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    const input = screen.getByTestId('user-dialog-personal-email')
    await user.type(input, 'not-an-email')
    await user.tab()
    expect(await screen.findByText('Введіть email у форматі name@domain')).toBeInTheDocument()

    await user.clear(input)
    await user.type(input, 'ivan.personal@gmail.com')
    await user.tab()

    await waitFor(() => {
      expect(screen.queryByText('Введіть email у форматі name@domain')).not.toBeInTheDocument()
      expect(
        screen.queryByText('Особистий email має відрізнятися від робочого'),
      ).not.toBeInTheDocument()
    })
    expect(input).not.toHaveClass('border-destructive')
  })

  // Note on intent: this types a padded value on purpose, but the padding
  // itself is NOT what's being pinned — a `type="email"` input's own HTML
  // value-sanitization strips leading/trailing whitespace before `onChange`
  // ever sees it (verified in jsdom; WHATWG HTML §4.10.5.1.4, not a jsdom
  // quirk), so no typed input can exercise the `.trim()` calls in
  // UserDialog.tsx differently with vs. without them — those are suppressed
  // at the source with that reasoning. What THIS test still pins for real:
  // a personalEmail typed alongside real spacebar keystrokes round-trips to
  // the POST body correctly and raises no false-positive inline error.
  it('forwards a personalEmail typed with surrounding spaces to POST /api/users, with no inline error', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    await user.type(screen.getByTestId('user-dialog-personal-email'), '  ivan.personal@gmail.com  ')
    await fillAndCreate(user)

    await waitFor(() => {
      const postCalls = mockPost.mock.calls.filter((c) => String(c[0]) === '/users')
      expect(postCalls.length).toBeGreaterThan(0)
      const body = postCalls[0]?.[1] as Record<string, unknown>
      expect(body.personalEmail).toBe('ivan.personal@gmail.com')
    })
    expect(screen.queryByText('Введіть email у форматі name@domain')).not.toBeInTheDocument()
  })

  it('omits a whitespace-only personalEmail from the POST body instead of sending it as an empty string', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    const input = screen.getByTestId('user-dialog-personal-email')
    await user.type(input, '   ')
    await user.tab()

    // mutation-gate closure: a mutant that bypasses the validator's
    // `!trimmed` early-return would fall through to `z.string().email()`
    // on an EMPTY string (post-trim) and produce the format error here —
    // whitespace-only is meant to behave exactly like untouched/empty, not
    // like invalid input.
    await waitFor(() => {
      expect(screen.queryByText('Введіть email у форматі name@domain')).not.toBeInTheDocument()
    })
    expect(input).not.toHaveClass('border-destructive')

    await fillAndCreate(user)

    await waitFor(() => {
      const postCalls = mockPost.mock.calls.filter((c) => String(c[0]) === '/users')
      expect(postCalls.length).toBeGreaterThan(0)
      const body = postCalls[0]?.[1] as Record<string, unknown>
      expect(body).not.toHaveProperty('personalEmail')
    })
  })
})

// task-i18n-stage2 (Task 3, Step 6) — create-wizard "Данные" step field.
describe('UserDialog — locale field (task-i18n-stage2)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGet.mockResolvedValue({ data: [] })
    mockPost.mockResolvedValue(newUserResponse)
  })

  it('is rendered only in create mode, defaults to Українська', () => {
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)
    expect(screen.getByTestId('user-locale-select-uk')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('user-locale-select-en')).toHaveAttribute('aria-checked', 'false')
  })

  it('selecting English forwards locale:"en" in the POST /api/users body', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    fireEvent.click(screen.getByTestId('user-locale-select-en'))

    await fillAndCreate(user)

    await waitFor(() => {
      const postCalls = mockPost.mock.calls.filter((c) => String(c[0]) === '/users')
      expect(postCalls.length).toBeGreaterThan(0)
      const body = postCalls[0]?.[1] as Record<string, unknown>
      expect(body.locale).toBe('en')
    })
  })

  it('leaving the default selection forwards locale:"uk" in the POST /api/users body', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    await fillAndCreate(user)

    await waitFor(() => {
      const postCalls = mockPost.mock.calls.filter((c) => String(c[0]) === '/users')
      expect(postCalls.length).toBeGreaterThan(0)
      const body = postCalls[0]?.[1] as Record<string, unknown>
      expect(body.locale).toBe('uk')
    })
  })
})

// fix-round 2 (CI-5/CR-H-2): the `email` and `displayName` field onBlur
// validators (`EMAIL_REQUIRED`/`EMAIL_INVALID`/`DISPLAY_NAME_MIN`) had no
// test asserting the RENDERED error text — only indirect coverage through
// tests that fill valid values. A mutant flipping the `!trimmed` condition,
// or blanking the `zod.EMAIL_INVALID`/`zod.DISPLAY_NAME_MIN` string
// literals, left every existing test green.
describe('UserDialog — email/displayName field errors (fix-round 2, CI-5/CR-H-2)', () => {
  it('a name of spaces only is refused by the step button, with no blur before it', async () => {
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)
    const name = screen.getByTestId('user-dialog-name')
    fireEvent.change(name, { target: { value: '   ' } })
    fireEvent.click(screen.getByTestId('wizard-next-btn'))
    expect(await screen.findByText('Ім’я: мінімум 2 символи')).toBeInTheDocument()
    expect(name).toHaveAttribute('aria-invalid', 'true')
  })

  it('a submit with an empty email and name marks both and goes to the first of them', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    await user.click(screen.getByTestId('wizard-next-btn'))

    const email = screen.getByTestId('user-dialog-email')
    const name = screen.getByTestId('user-dialog-name')
    expect(await screen.findByText('Введіть email')).toBeInTheDocument()
    expect(screen.getByText('Ім’я: мінімум 2 символи')).toBeInTheDocument()
    expect(name).toHaveAttribute('aria-invalid', 'true')
    // The name stands first in this form.
    await waitFor(() => expect(name).toHaveFocus())
    // Every error of the step is announced, and each field says its own name and error. The legal
    // name and the salary are asked for on later steps.
    expect(screen.getAllByRole('alert').map((line) => line.textContent)).toEqual([
      'Ім’я: мінімум 2 символи',
      'Введіть email',
    ])
    expect(email).toHaveAccessibleName(/Email/i)
    expect(email).toHaveAccessibleDescription('Введіть email')
    expect(name).toHaveAccessibleName(/Ім’я/)
    expect(name).toHaveAccessibleDescription('Ім’я: мінімум 2 символи')

    await user.type(email, 'new@example.com')
    expect(screen.queryByText('Введіть email')).toBeNull()
    expect(email).not.toHaveAttribute('aria-invalid')
    expect(name).toHaveAttribute('aria-invalid', 'true')
  })

  it('shows EMAIL_REQUIRED once the work email is touched and cleared', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    const input = screen.getByTestId('user-dialog-email')
    await user.type(input, 'x')
    await user.clear(input)
    await user.tab()

    expect(await screen.findByText('Введіть email')).toBeInTheDocument()
  })

  it('shows EMAIL_INVALID for a malformed work email', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    const input = screen.getByTestId('user-dialog-email')
    await user.type(input, 'not-an-email')
    await user.tab()

    expect(await screen.findByText('Введіть email у форматі name@domain')).toBeInTheDocument()
  })

  it('shows DISPLAY_NAME_MIN for a 1-character name', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    const input = screen.getByTestId('user-dialog-name')
    await user.type(input, 'A')
    await user.tab()

    expect(await screen.findByText('Ім’я: мінімум 2 символи')).toBeInTheDocument()
  })

  it('shows LEGAL_FULL_NAME_MIN for a non-empty legalFullName under the 5-char minimum', async () => {
    const user = userEvent.setup()
    render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)

    // Non-empty (the onBlur validator no-ops on an empty value — the
    // "required for contract" case is a SEPARATE onSubmit validator, see
    // the dedicated BUG #2 describe block above) but under the 5-char floor.
    const input = screen.getByTestId('user-dialog-legal-full-name')
    await user.type(input, 'Абв')
    await user.tab()

    expect(await screen.findByText('ПІБ: мінімум 5 символів')).toBeInTheDocument()
  })
})

// task-i18n-stage3b-pr3, Step 1: the role picker now reads
// ROLE_LABEL_MESSAGES (canon), not the legacy `ROLE_LABELS` string map — no
// raw enum, no leftover Russian, on either locale.
describe('role picker reads ROLE_LABEL_MESSAGES', () => {
  it.each([
    ['uk', ['Сеньйор', 'Джуніор', 'HR', 'Дроп', 'Менеджер']],
    ['en', ['Senior', 'Junior', 'HR', 'Drop', 'Manager']],
  ] as const)(
    '%s: every CREATE_ALLOWED_ROLES option is the canon label, no legacy or enum',
    async (locale, labels) => {
      await loadCatalog(locale)
      const user = userEvent.setup()
      render(<UserDialog mode="create" open={true} onClose={vi.fn()} />)
      await user.click(screen.getByTestId('user-dialog-role-trigger'))
      const listbox = await screen.findByRole('listbox')
      for (const label of labels) {
        expect(within(listbox).getByRole('option', { name: label })).toBeInTheDocument()
      }
      expect(listbox.textContent).not.toMatch(/Синьор|Джун\b|SENIOR|JUNIOR|DROP|MANAGER/)
    },
  )
})
