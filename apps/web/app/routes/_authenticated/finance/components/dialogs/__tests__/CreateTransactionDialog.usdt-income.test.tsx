/**
 * task-admin-income-unified (2026-08-12, supersedes task-drop-share-override-
 * and-receiver Surface B / task-admin-income-payment-type-guard) — interaction
 * tests for the UNIFIED admin-income form in `CreateTransactionDialog`.
 *
 * WHAT CHANGED AND WHY (see the task file / PR body for the full incident):
 * a prod ADMIN_INCOME row on a USDT-payment project (GamingTec, 4708.69 USDT)
 * was missing its drop share because a human could open the WRONG of two
 * forms — "Приход Admin" (`createAdminIncome`, never books an obligation) vs
 * "Приход USDT" (`declareUsdtProjectIncome`, always does). The fix removes
 * the choice: there is now ONE "Приход Admin" type; the SELECTED PROJECT's
 * `paymentType` decides which endpoint the submit actually calls.
 *
 * Pins:
 * 1. AC1 — the separate "USDT-приход" type-card no longer exists, for ANY
 *    role (ADMIN included).
 * 2. AC11 — the ADMIN project pool is the UNION of the two former lists (own
 *    projects + ANY USDT-payment project system-wide, ADR D3) — not narrowed.
 * 3. AC9 — the receiver Select ("Счёт получателя") is a FLAT list of ACTIVE
 *    admins + «Счёт компании», no group headers, no drop, no default
 *    pre-selection.
 * 4. AC4/routing — selecting a USDT project calls `declareUsdtProjectIncome`;
 *    selecting a non-USDT project calls `createAdminIncome` with an explicit
 *    `receiverId` (ADMIN) matching what was picked in the Select.
 * 5. AC5/AC7/AC8 — the obligation-preview banner: appears the instant a
 *    project with a drop-share consequence is selected (before any amount is
 *    typed), recomputes live as the amount field changes, shows regardless of
 *    which receiver is picked (including «Счёт компании» — AC8), disappears
 *    on switching to a project with no such consequence, and a senior-only
 *    USDT project (senior IS an admin, e.g. the caller's own) shows NO banner
 *    at all when there is no drop.
 * 6. AC6 (this task's PRIMARY test) — the banner's predicted amount is
 *    computed with the SAME `roundShareAmount` (`@crm/shared`) the server
 *    books obligations with; the backend counterpart of this claim (predicted
 *    amount == the row actually created on a real DB) lives in
 *    `admin-income-unified.integration.spec.ts`.
 *
 * Strategy: keep the REAL `@tanstack/react-query` hooks (wrapped in a fresh
 * `QueryClientProvider` per render) so `mutation.mutate()` genuinely invokes
 * the component's own `mutationFn` — mocking `useMutation` globally is unsafe
 * here because `ReceiptInput` also calls `useMutation` internally
 * (`useUploadDocument`), and a single captured-fn stub cannot distinguish the
 * two instances. Only the API boundary (`@/lib/axios` + `../../../api`) is
 * mocked, discriminated by URL.
 */
import { act, render, screen, within, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { kyivToday, roundShareAmount } from '@crm/shared'
import { ENTERED_AMOUNTS, enterAmount, expectAmountSent } from '@/test/enter-amount'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

// ── Mutable auth persona ─────────────────────────────────────────────────────
let currentRole = 'ADMIN'
let currentUserId = 'admin-1'
vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: currentUserId, role: currentRole, displayName: 'Tester' },
  }),
}))

// Fixture:
//  - proj-usdt-own: ADMIN (admin-1) is the senior → NO senior IOU ever (the
//    server never books one for an admin-senior); HAS a drop → drop IOU only.
//  - proj-usdt-third-party: a THIRD-PARTY senior (not admin-1, not even an
//    admin) → BOTH senior and drop IOUs are possible (reachable ONLY because
//    the unified pool includes ANY USDT project, ADR D3 — AC11).
//  - proj-usdt-no-drop: USDT, admin-owned, no drop bound → no obligation at
//    all → the banner must show NOTHING.
//  - proj-fop-own: admin-owned, NON-USDT, but STILL has a drop bound — the
//    banner must NOT show here (AC3: createAdminIncome never books a share;
//    that is the drop's own DROP_INCOME's job).
//  - proj-fop-1 / proj-fop-drop: SENIOR/DROP fixtures, unaffected by this task.
const PROJECTS = [
  {
    id: 'proj-usdt-own',
    name: 'USDT Own Project',
    seniorId: 'admin-1',
    seniorName: 'Admin One',
    dropId: 'drop-1',
    dropName: 'Dropper One',
    paymentType: 'USDT',
    status: 'ACTIVE',
    effectiveDropSharePercent: 5,
    effectiveDropShareSource: 'USER_DEFAULT',
  },
  {
    id: 'proj-usdt-third-party',
    name: 'USDT Third Party Project',
    seniorId: 'senior-1',
    seniorName: 'Senior Person',
    dropId: 'drop-1',
    dropName: 'Dropper One',
    paymentType: 'USDT',
    status: 'ACTIVE',
    managerId: 'manager-2',
    effectiveSeniorSharePercent: 26,
    effectiveSeniorShareSource: 'PROJECT',
    effectiveDropSharePercent: 12,
    effectiveDropShareSource: 'PROJECT',
  },
  {
    id: 'proj-usdt-no-drop',
    name: 'USDT No Drop Project',
    seniorId: 'admin-1',
    seniorName: 'Admin One',
    dropId: null,
    paymentType: 'USDT',
    status: 'ACTIVE',
  },
  {
    // A DIFFERENT drop (drop-3, not drop-1) — drop-1's portfolio must stay
    // ALL-USDT for the "DROP sees the gate-hint" case below; this project
    // only needs SOME drop bound to prove the banner stays silent on a
    // non-USDT project regardless.
    id: 'proj-fop-own',
    name: 'FOP Own Project',
    seniorId: 'admin-1',
    seniorName: 'Admin One',
    dropId: 'drop-3',
    dropName: 'Dropper Three',
    paymentType: 'FOP',
    status: 'ACTIVE',
    managerId: 'manager-1',
    effectiveDropSharePercent: 5,
    effectiveDropShareSource: 'USER_DEFAULT',
  },
  {
    id: 'proj-fop-1',
    name: 'FOP Project',
    seniorId: 'senior-1',
    paymentType: 'FOP',
    status: 'ACTIVE',
  },
  {
    id: 'proj-fop-drop',
    name: 'FOP Drop Project',
    seniorId: 'senior-3',
    dropId: 'drop-2',
    paymentType: 'FOP',
    status: 'ACTIVE',
  },
]

// `/users` returns EVERY role — `adminUsers = allUsers.filter(u => u.role
// === 'ADMIN')` is the component's OWN filter (mutation-gate coverage: a
// mutant that deletes this filter must be observable, so a non-admin has to
// be present in the fixture for the receiver-Select-exclusion test below).
const ALL_USERS = [
  { id: 'admin-1', displayName: 'Admin One', role: 'ADMIN' },
  { id: 'admin-2', displayName: 'Admin Two', role: 'ADMIN' },
  { id: 'senior-1', displayName: 'Senior Person', role: 'SENIOR' },
  { id: 'manager-1', displayName: 'Manager One', role: 'MANAGER' },
  { id: 'manager-2', displayName: 'Manager Two', role: 'MANAGER' },
]

// Mutable per-test override (mirrors the `currentRole`/`currentUserId`
// pattern below) — some tests need a DIFFERENT `/projects` response (a
// portfolio that is ALL USDT) without a second mocked
// module or a fragile `mockImplementationOnce` chain across 3 different
// query keys hitting the same `api.get`.
let currentProjects: typeof PROJECTS = PROJECTS

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockImplementation((url: string) => {
      if (url.startsWith('/projects')) return Promise.resolve({ data: currentProjects })
      if (url.startsWith('/users')) return Promise.resolve({ data: ALL_USERS })
      return Promise.resolve({ data: [] })
    }),
    post: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

// Real `trackFeatureClick` is a safe no-op in test env (VITE_TELEMETRY !== 'on'),
// but a no-op can't be spied on — mock it so the project-switch handler's
// telemetry call is directly observable (mutation-gate coverage for that branch).
vi.mock('@/lib/telemetry', () => ({
  trackFeatureClick: vi.fn(),
}))

const declareUsdtProjectIncomeMock = vi.fn().mockResolvedValue({})
const createDropIncomeMock = vi.fn().mockResolvedValue({})
const createAdminIncomeMock = vi.fn().mockResolvedValue({})
const createExpenseMock = vi.fn().mockResolvedValue({})
vi.mock('../../../api', () => ({
  financeApi: {
    declareUsdtProjectIncome: (...args: unknown[]) => declareUsdtProjectIncomeMock(...args),
    createDropIncome: (...args: unknown[]) => createDropIncomeMock(...args),
    createSeniorIncome: vi.fn().mockResolvedValue({}),
    createAdminIncome: (...args: unknown[]) => createAdminIncomeMock(...args),
    createExpense: (...args: unknown[]) => createExpenseMock(...args),
    createSalary: vi.fn().mockResolvedValue({}),
  },
}))

// ── Component (imported AFTER mocks) ────────────────────────────────────────
import { toast } from 'sonner'
import { CreateTransactionDialog } from '../CreateTransactionDialog'

function renderDialog(onClose = () => {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <CreateTransactionDialog open onClose={onClose} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

async function selectProject(name: string) {
  fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
  fireEvent.click(await screen.findByText(name))
}

async function selectReceiver(name: string) {
  fireEvent.click(screen.getByTestId('admin-income-receiver-trigger'))
  const listbox = screen.getByRole('listbox')
  fireEvent.click(await within(listbox).findByText(name))
}

beforeEach(async () => {
  await loadCatalog('uk')
  currentRole = 'ADMIN'
  currentUserId = 'admin-1'
  currentProjects = PROJECTS
  declareUsdtProjectIncomeMock.mockClear()
  createDropIncomeMock.mockClear()
  createAdminIncomeMock.mockClear()
  createExpenseMock.mockClear()
})

describe('CreateTransactionDialog — AC1: no separate USDT type-card', () => {
  it('ADMIN never sees a "USDT-приход" type-card — only ADMIN_INCOME', async () => {
    renderDialog()
    expect(await screen.findByTestId('create-transaction-type-admin_income')).toBeInTheDocument()
    expect(screen.queryByTestId('create-transaction-type-usdt_income')).not.toBeInTheDocument()
  })
})

describe('CreateTransactionDialog — AC11: ADMIN_INCOME project pool is the union, not narrowed', () => {
  it('ADMIN sees their own FOP project AND every USDT project system-wide (not just their own)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    const listbox = screen.getByRole('listbox')
    expect(await within(listbox).findByText('FOP Own Project')).toBeInTheDocument()
    expect(within(listbox).getByText('USDT Own Project')).toBeInTheDocument()
    // Third-party USDT project — senior is NOT admin-1, still listed (ADR D3).
    expect(within(listbox).getByText('USDT Third Party Project')).toBeInTheDocument()
    // Projects belonging to OTHER seniors/drops (not USDT, not admin-1's own) stay excluded.
    expect(within(listbox).queryByText('FOP Project')).not.toBeInTheDocument()
  })
})

describe('CreateTransactionDialog — a project that changes the currency', () => {
  it('removes the error of the old receipt rule', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('USDT Own Project')
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: 'https://drive.google.com/file/1' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-receipt')).toHaveTextContent(
      /etherscan\.io/,
    )
    await selectProject('FOP Own Project')
    expect(screen.queryByTestId('create-transaction-error-receipt')).not.toBeInTheDocument()
  })
})

describe('CreateTransactionDialog — AC9: receiver Select is a flat active-admin list, no drop', () => {
  it('ADMIN: flat list of admins, no company account (no group headers, no drop)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    fireEvent.click(screen.getByTestId('admin-income-receiver-trigger'))
    const listbox = screen.getByRole('listbox')
    expect(within(listbox).queryByText('Админы')).not.toBeInTheDocument()
    expect(await within(listbox).findByText('Admin One')).toBeInTheDocument()
    expect(within(listbox).getByText('Admin Two')).toBeInTheDocument()
    // The company account is gone: no company receiver is ever offered.
    expect(
      within(listbox).queryByRole('option', { name: 'Рахунок компанії' }),
    ).not.toBeInTheDocument()
    // `/users` never returns a DROP-role user here — structurally impossible
    // for one to appear, which IS the enforcement (see file header AC9).
    expect(within(listbox).queryByText('Dropper One')).not.toBeInTheDocument()
    // `/users` returns every role — `adminUsers = allUsers.filter(role===ADMIN)`
    // is what keeps a non-admin OUT of the list a mutant could delete silently.
    expect(within(listbox).queryByText('Senior Person')).not.toBeInTheDocument()
  })

  it('does NOT pre-select a receiver by default', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    expect(screen.getByTestId('admin-income-receiver-trigger')).toHaveTextContent(
      'Виберіть отримувача',
    )
  })

  it('selecting a different admin commits the value', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectReceiver('Admin Two')
    expect(screen.getByTestId('admin-income-receiver-trigger')).toHaveTextContent('Admin Two')
  })
})

// Owner 2026-12-10: the selected project's own manager joins the receiver list.
describe("CreateTransactionDialog — the project's manager as an ADMIN_INCOME receiver", () => {
  async function openReceivers() {
    fireEvent.click(screen.getByTestId('admin-income-receiver-trigger'))
    return screen.getByRole('listbox')
  }

  it('offers no manager before a project is chosen', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    const listbox = await openReceivers()
    expect(await within(listbox).findByText('Admin One')).toBeInTheDocument()
    expect(within(listbox).queryByText('Manager One')).not.toBeInTheDocument()
    expect(within(listbox).queryByText('Manager Two')).not.toBeInTheDocument()
  })

  it("offers only the selected project's manager, with the hint, and sends his id", async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('FOP Own Project')
    const listbox = await openReceivers()
    const option = await within(listbox).findByTestId('admin-income-receiver-project-manager')
    expect(option).toHaveTextContent('Manager One')
    expect(option).toHaveTextContent('менеджер проєкту')
    expect(within(listbox).queryByText('Manager Two')).not.toBeInTheDocument()
    fireEvent.click(option)
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '500' } })
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/receipt.png' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createAdminIncomeMock).toHaveBeenCalledTimes(1))
    const [payload] = createAdminIncomeMock.mock.calls[0] as [Record<string, unknown>]
    expect(payload).toMatchObject({ projectId: 'proj-fop-own', receiverId: 'manager-1' })
  })

  it("switching project clears the chosen manager and offers the new project's manager", async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('FOP Own Project')
    fireEvent.click(
      await within(await openReceivers()).findByTestId('admin-income-receiver-project-manager'),
    )
    expect(screen.getByTestId('admin-income-receiver-trigger')).toHaveTextContent('Manager One')
    await selectProject('USDT Third Party Project')
    expect(screen.getByTestId('admin-income-receiver-trigger')).toHaveTextContent(
      'Виберіть отримувача',
    )
    const listbox = await openReceivers()
    expect(
      await within(listbox).findByTestId('admin-income-receiver-project-manager'),
    ).toHaveTextContent('Manager Two')
    expect(within(listbox).queryByText('Manager One')).not.toBeInTheDocument()
  })

  it('offers no manager when the project has none, or he is not an active user', async () => {
    currentProjects = PROJECTS.map((p) =>
      p.id === 'proj-fop-own' ? { ...p, managerId: 'archived-manager' } : p,
    ) as typeof PROJECTS
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('FOP Own Project')
    let listbox = await openReceivers()
    expect(await within(listbox).findByText('Admin One')).toBeInTheDocument()
    expect(
      within(listbox).queryByTestId('admin-income-receiver-project-manager'),
    ).not.toBeInTheDocument()
    fireEvent.keyDown(listbox, { key: 'Escape' })
    await selectProject('USDT Own Project')
    listbox = await openReceivers()
    expect(
      within(listbox).queryByTestId('admin-income-receiver-project-manager'),
    ).not.toBeInTheDocument()
  })
})

describe('CreateTransactionDialog — routing: selected project decides the endpoint', () => {
  it('non-USDT project → createAdminIncome, receiverId sent explicitly, never a fundingSource (ADMIN)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('FOP Own Project')
    await selectReceiver('Admin Two')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '500' } })
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/receipt.png' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createAdminIncomeMock).toHaveBeenCalledTimes(1))
    expect(declareUsdtProjectIncomeMock).not.toHaveBeenCalled()
    const [payload] = createAdminIncomeMock.mock.calls[0] as [Record<string, unknown>]
    // Full body: the income schema has `fundingSource: z.never()`, so the key must be absent.
    expect(payload).toEqual({
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
      projectId: 'proj-fop-own',
      amount: 500,
      receiverId: 'admin-2',
      // A plain FOP project is not a USDT project — `isUsdtLocked` must stay FALSE
      // here, or every ADMIN_INCOME would silently be forced to USDT.
      currency: 'USD',
      receiptDocumentId: null,
      receiptExternalUrl: 'https://example.com/receipt.png',
      notes: null,
      txDate: kyivToday(),
    })
  })

  it.each(ENTERED_AMOUNTS)('the amount %s, %s: sends %s', async (text, how, sent) => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('FOP Own Project')
    await selectReceiver('Admin Two')
    await enterAmount(screen.getByPlaceholderText('0.00'), text, how)
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/receipt.png' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await expectAmountSent(createAdminIncomeMock, 'amount', sent)
  })

  it('USDT project → declareUsdtProjectIncome, createAdminIncome NEVER called (AC4 invariant)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('USDT Own Project')
    await selectReceiver('Admin Two')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '500' } })
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'51'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(declareUsdtProjectIncomeMock).toHaveBeenCalledTimes(1))
    expect(createAdminIncomeMock).not.toHaveBeenCalled()
    const [payload] = declareUsdtProjectIncomeMock.mock.calls[0] as [Record<string, unknown>]
    expect(payload).toMatchObject({
      projectId: 'proj-usdt-own',
      amount: 500,
      currency: 'USDT',
      receiverId: 'admin-2',
      receiptExternalUrl: `https://etherscan.io/tx/0x${'51'.padEnd(64, '0')}`,
    })
    // Notes left blank must reach the server as `null`, not `''`/`undefined` —
    // `notes || null` is the exact contract `receiptMandatoryError` /
    // `createUsdtIncomeSchema` on the other end expect.
    expect(payload.notes).toBeNull()
  })

  it('the late answer of a USDT project income names it in USDT', async () => {
    let declared = (_row: object) => {}
    declareUsdtProjectIncomeMock.mockReturnValueOnce(new Promise((resolve) => (declared = resolve)))
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('USDT Own Project')
    await selectReceiver('Admin Two')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '500' } })
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'51'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(declareUsdtProjectIncomeMock).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    await act(async () => declared({}))
    expect(toast.success).toHaveBeenLastCalledWith(expect.any(String), {
      description: expect.stringMatching(/ · 500,00\u00a0USDT$/),
    })
  })

  it('sends notes and txDate through EXACTLY as typed, not silently nulled (USDT payload)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('USDT Own Project')
    await selectReceiver('Admin Two')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '500' } })
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'52'.padEnd(64, '0')}` },
    })
    fireEvent.change(screen.getByPlaceholderText('Додаткова інформація…'), {
      target: { value: 'Quarterly settlement' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(declareUsdtProjectIncomeMock).toHaveBeenCalledTimes(1))
    const [payload] = declareUsdtProjectIncomeMock.mock.calls[0] as [Record<string, unknown>]
    expect(payload.notes).toBe('Quarterly settlement')
    expect(typeof payload.txDate).toBe('string')
    expect(payload.txDate).not.toBeNull()
  })

  it('blocks submit and shows the receiver error when no receiver is chosen (non-USDT project)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('FOP Own Project')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '500' } })
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/receipt.png' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('admin-income-error-receiver')).toBeInTheDocument()
    expect(createAdminIncomeMock).not.toHaveBeenCalled()
  })

  it('blocks submit when no project is chosen', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectReceiver('Admin Two')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '500' } })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-project')).toBeInTheDocument()
    expect(createAdminIncomeMock).not.toHaveBeenCalled()
    expect(declareUsdtProjectIncomeMock).not.toHaveBeenCalled()
  })

  it('currency is locked to USDT once a USDT project is selected (currency Select disabled)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('USDT Own Project')
    // Exact match, not `.includes` — the project trigger's OWN text now
    // contains "USDT" too ("USDT Own Project"), which `.includes` would
    // match first (DOM order) and false-pass this assertion on the wrong
    // element. The currency trigger's accessible text is the bare code.
    const currencyTrigger = screen.getAllByRole('combobox').find((el) => el.textContent === 'USDT')
    expect(currencyTrigger).toBeDisabled()
  })

  it('switching FROM a USDT project TO a non-USDT one clears the stale receiver and un-locks currency', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('USDT Own Project')
    await selectReceiver('Admin Two')
    expect(screen.getByTestId('admin-income-receiver-trigger')).toHaveTextContent('Admin Two')
    // Switch to a non-USDT project — the two routes have disjoint
    // receiver/funding semantics; a stale pick from the OTHER route must not
    // silently carry over into `createAdminIncome`'s payload.
    await selectProject('FOP Own Project')
    expect(screen.getByTestId('admin-income-receiver-trigger')).toHaveTextContent(
      'Виберіть отримувача',
    )
    const currencyTrigger = screen.getAllByRole('combobox').find((el) => el.textContent === 'USD')
    expect(currencyTrigger).not.toBeDisabled()
  })

  it('project selector is absent for types that never carry a project (EXPENSE)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    expect(screen.queryByTestId('create-transaction-project-trigger')).not.toBeInTheDocument()
    // The flat receiver Select is ADMIN_INCOME-only — must not leak into EXPENSE.
    expect(screen.queryByTestId('admin-income-receiver-trigger')).not.toBeInTheDocument()
  })

  it('the "весь приход" USDT-route note is absent when the selected project is NOT USDT (FOP)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('FOP Own Project')
    expect(
      screen.queryByText(/Весь дохід \(gross\) піде обраному отримувачу/),
    ).not.toBeInTheDocument()
  })

  it('the "весь приход" USDT-route note SHOWS when the selected project IS USDT (positive case)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('USDT Own Project')
    expect(
      await screen.findByText(/Весь дохід \(gross\) піде обраному отримувачу/),
    ).toBeInTheDocument()
  })

  it('the obligation-preview banner disappears when the TYPE is switched away from ADMIN_INCOME, not just the project', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('USDT Own Project')
    await selectReceiver('Admin Two')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '500' } })
    expect(await screen.findByTestId('admin-income-obligation-preview')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    expect(screen.queryByTestId('admin-income-obligation-preview')).not.toBeInTheDocument()
  })
})

describe('CreateTransactionDialog — project-switch handler (task-admin-income-unified)', () => {
  it('fires the usdt-income-declare telemetry event when switching TO a USDT project, not otherwise', async () => {
    const { trackFeatureClick } = await import('@/lib/telemetry')
    const spy = vi.mocked(trackFeatureClick)
    spy.mockClear()
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('FOP Own Project')
    expect(spy).not.toHaveBeenCalledWith('usdt-income-declare')
    await selectProject('USDT Own Project')
    expect(spy).toHaveBeenCalledWith('usdt-income-declare')
  })

  it('clears a pre-existing receiver validation error when the project is switched', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('FOP Own Project')
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('admin-income-error-receiver')).toBeInTheDocument()
    await selectProject('USDT Own Project')
    expect(screen.queryByTestId('admin-income-error-receiver')).not.toBeInTheDocument()
  })

  it('the ADMIN_INCOME-only reset (receiverId/currency) never fires for a SENIOR picking their own project', async () => {
    currentRole = 'SENIOR'
    currentUserId = 'senior-1'
    renderDialog()
    await screen.findByTestId('create-transaction-project-trigger')
    // Pick a non-default currency BEFORE selecting the project — the
    // ADMIN_INCOME-only reset (`setCurrency('USD')`) is
    // nested inside `if (type === 'ADMIN_INCOME')`; a SENIOR's own project
    // pick must never reach it, so the manually-chosen currency must survive.
    fireEvent.click(screen.getAllByRole('combobox').find((el) => el.textContent === 'USD')!)
    fireEvent.click(await screen.findByRole('option', { name: 'EUR' }))
    expect(
      screen.getAllByRole('combobox').find((el) => el.textContent === 'EUR'),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    fireEvent.click(await screen.findByText('FOP Project'))
    expect(
      screen.getAllByRole('combobox').find((el) => el.textContent === 'EUR'),
    ).toBeInTheDocument()
  })
})

describe("CreateTransactionDialog — EXPENSE is always paid from an admin's own funds", () => {
  it('renders no funding-source toggle', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    expect(screen.queryByTestId('create-transaction-funding-company')).not.toBeInTheDocument()
    expect(screen.queryByTestId('create-transaction-funding-legacy')).not.toBeInTheDocument()
  })

  it('does NOT lock currency — the picked currency is sent', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    const currencyTrigger = screen.getAllByRole('combobox').find((el) => el.textContent === 'USD')
    expect(currencyTrigger).not.toBeDisabled()
    fireEvent.click(currencyTrigger!)
    fireEvent.click(await screen.findByRole('option', { name: 'EUR' }))
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '80' } })
    fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
      target: { value: 'Хостинг' },
    })
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/receipt.png' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createExpenseMock).toHaveBeenCalledTimes(1))
    expect(createExpenseMock.mock.calls[0]![0]).toEqual({
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
      amount: 80,
      currency: 'EUR',
      category: 'Хостинг',
      notes: null,
      receiptDocumentId: null,
      receiptExternalUrl: 'https://example.com/receipt.png',
      txDate: kyivToday(),
      fundingSource: 'ADMIN_PERSONAL',
      expenseScope: 'GENERAL',
    })
  })
})

describe('CreateTransactionDialog — AC5/AC7/AC8: obligation-preview banner', () => {
  it('invalidates the `projects` query on open — security-review (PR #522, LOW): the global 60s staleTime would otherwise let a stale share% (edited in another tab) leak into the obligation-preview percent', async () => {
    const invalidateSpy = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['projects'] })
    invalidateSpy.mockRestore()
  })

  it('does NOT invalidate `projects` while closed — the effect is gated on `open`, not fired unconditionally on mount', () => {
    const invalidateSpy = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <CreateTransactionDialog open={false} onClose={() => {}} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['projects'] })
    invalidateSpy.mockRestore()
  })

  it('DOES invalidate `projects` when `open` flips false→true on an already-mounted dialog — the effect must re-run on that transition, not only once at mount (empty deps array would miss this)', () => {
    const invalidateSpy = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { rerender } = render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <CreateTransactionDialog open={false} onClose={() => {}} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['projects'] })
    rerender(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <CreateTransactionDialog open onClose={() => {}} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['projects'] })
    invalidateSpy.mockRestore()
  })

  it('appears the instant a drop-bearing USDT project is selected — BEFORE any amount is typed', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    expect(screen.queryByTestId('admin-income-obligation-preview')).not.toBeInTheDocument()
    await selectProject('USDT Own Project')
    expect(await screen.findByTestId('admin-income-obligation-preview')).toBeInTheDocument()
    expect(screen.getByTestId('admin-income-obligation-preview-drop')).toBeInTheDocument()
    // Admin IS the senior on this project → no senior IOU line.
    expect(screen.queryByTestId('admin-income-obligation-preview-senior')).not.toBeInTheDocument()
    // security-review (PR #522, LOW): AC7 says an empty amount must make the
    // BANNER stay silent about the number ("плашка про сумму молчит") — a
    // literal "0.00 USDT" claims a zero share, the opposite of the truth (a
    // share WILL be booked once an amount is entered). The amount span is
    // therefore absent (not zeroed) at this point; the qualitative fact stays
    // visible via the row's own text.
    expect(screen.queryByTestId('admin-income-obligation-amount-drop')).not.toBeInTheDocument()
    expect(screen.getByTestId('admin-income-obligation-preview-drop')).toHaveTextContent(
      'буде створена частка',
    )
  })

  it('a LITERAL "0" typed in the amount field ALSO hides the amount span — 0 is a valid number (unlike the empty/NaN case above) but not a POSITIVE one, and `hasPositiveAmount` must reject it too, not just "is this parseable"', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('USDT Own Project')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '0' } })
    const row = await screen.findByTestId('admin-income-obligation-preview-drop')
    expect(screen.queryByTestId('admin-income-obligation-amount-drop')).not.toBeInTheDocument()
    expect(row).toHaveTextContent('буде створена частка')
  })

  it('recomputes live as the amount field changes, matching roundShareAmount exactly (AC6)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('USDT Own Project')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '4708.69' } })
    const expected = roundShareAmount(4708.69, 5) // 5% default drop share — matches the fixture
    await waitFor(() =>
      expect(screen.getByTestId('admin-income-obligation-amount-drop')).toHaveTextContent(
        expected.toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      ),
    )
    expect(screen.getByTestId('admin-income-obligation-preview-drop')).toHaveTextContent('Дропу')
    expect(screen.getByTestId('admin-income-obligation-preview-drop')).toHaveTextContent(
      'Dropper One',
    )
    expect(screen.getByTestId('admin-income-obligation-source-drop')).toHaveTextContent(
      'за замовчуванням',
    )

    // Change the amount again — the banner tracks the field live, no stale value.
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '1000' } })
    const expected2 = roundShareAmount(1000, 5)
    await waitFor(() =>
      expect(screen.getByTestId('admin-income-obligation-amount-drop')).toHaveTextContent(
        expected2.toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      ),
    )
  })

  it('preserves the literal space between inline text and the amount/source spans (exact whitespace, not collapsed)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('USDT Own Project')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '100' } })
    const row = await screen.findByTestId('admin-income-obligation-preview-drop')
    // `normalizeWhitespace: false` — a plain `toHaveTextContent` call collapses
    // whitespace, which would make a JSX `{' '}` and an empty string `{''}`
    // indistinguishable. The full sentence must read as ONE space-separated
    // phrase, not text glued together at the span boundaries.
    expect(row).toHaveTextContent(
      /Дропу Dropper One буде нараховано 5,00 USDT \(частка 5%, джерело: за замовчуванням\)/,
      { normalizeWhitespace: false },
    )
  })

  it('shows BOTH senior and drop lines for a third-party USDT project (senior is not the caller)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('USDT Third Party Project')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '1000' } })
    await waitFor(() =>
      expect(screen.getByTestId('admin-income-obligation-preview-senior')).toBeInTheDocument(),
    )
    expect(screen.getByTestId('admin-income-obligation-preview-senior')).toHaveTextContent(
      'Senior Person',
    )
    expect(screen.getByTestId('admin-income-obligation-amount-senior')).toHaveTextContent(
      roundShareAmount(1000, 26).toLocaleString('uk-UA', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
    )
    expect(screen.getByTestId('admin-income-obligation-preview-drop')).toHaveTextContent(
      'Dropper One',
    )
    expect(screen.getByTestId('admin-income-obligation-amount-drop')).toHaveTextContent(
      roundShareAmount(1000, 12).toLocaleString('uk-UA', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
    )
  })

  it('shows NOTHING for a USDT project with no drop bound (no obligation will be created)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('USDT No Drop Project')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '1000' } })
    expect(screen.queryByTestId('admin-income-obligation-preview')).not.toBeInTheDocument()
  })

  it('disappears when the project is switched to a non-USDT one', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('USDT Own Project')
    expect(await screen.findByTestId('admin-income-obligation-preview')).toBeInTheDocument()
    await selectProject('FOP Own Project')
    expect(screen.queryByTestId('admin-income-obligation-preview')).not.toBeInTheDocument()
  })

  it('AC8: still shows when the receiver is another admin, not only the caller', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await selectProject('USDT Own Project')
    await selectReceiver('Admin Two')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '1000' } })
    await waitFor(() =>
      expect(screen.getByTestId('admin-income-obligation-preview-drop')).toBeInTheDocument(),
    )
  })
})

describe('CreateTransactionDialog — SENIOR/DROP gate-hint on USDT-only projects (unaffected by this task)', () => {
  it('SENIOR with a mixed FOP/USDT portfolio sees NO hint; the FOP project stays in the pool', async () => {
    currentRole = 'SENIOR'
    currentUserId = 'senior-1'
    renderDialog()
    await screen.findByTestId('create-transaction-project-trigger')
    expect(screen.queryByTestId('senior-income-usdt-gate-hint')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    const listbox = screen.getByRole('listbox')
    expect(await within(listbox).findByText('FOP Project')).toBeInTheDocument()
    expect(within(listbox).queryByText('USDT Third Party Project')).not.toBeInTheDocument()
    // `myProjects` filters by `p.seniorId === user?.id` — a non-USDT project
    // belonging to a DIFFERENT senior/admin (FOP Own Project → admin-1, FOP
    // Drop Project → senior-3) must never leak into senior-1's own list.
    expect(within(listbox).queryByText('FOP Own Project')).not.toBeInTheDocument()
    expect(within(listbox).queryByText('FOP Drop Project')).not.toBeInTheDocument()
  })

  it('DROP sees the gate-hint when ALL their projects are USDT', async () => {
    currentRole = 'DROP'
    currentUserId = 'drop-1'
    renderDialog()
    expect(await screen.findByTestId('drop-income-usdt-gate-hint')).toBeInTheDocument()
  })

  it('DROP with a FOP project sees NO hint (eligible portfolio)', async () => {
    currentRole = 'DROP'
    currentUserId = 'drop-2'
    renderDialog()
    await screen.findByTestId('create-transaction-project-trigger')
    expect(screen.queryByTestId('drop-income-usdt-gate-hint')).not.toBeInTheDocument()
  })

  it('SENIOR_INCOME requires a project — submit without one is blocked', async () => {
    currentRole = 'SENIOR'
    currentUserId = 'senior-1'
    renderDialog()
    await screen.findByTestId('create-transaction-project-trigger')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '200' } })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-project')).toBeInTheDocument()
  })

  it('DROP_INCOME requires a project — submit without one is blocked', async () => {
    currentRole = 'DROP'
    currentUserId = 'drop-2'
    renderDialog()
    await screen.findByTestId('create-transaction-project-trigger')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '200' } })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-project')).toBeInTheDocument()
  })
})

describe('CreateTransactionDialog — DROP_INCOME never carries a receiver (unaffected by this task)', () => {
  it('createDropIncome payload has no receiverId key', async () => {
    currentRole = 'DROP'
    currentUserId = 'drop-2'
    renderDialog()
    fireEvent.click(await screen.findByTestId('create-transaction-project-trigger'))
    fireEvent.click(await screen.findByText('FOP Drop Project'))
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '300' } })
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/receipt.png' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createDropIncomeMock).toHaveBeenCalledTimes(1))
    const [payload] = createDropIncomeMock.mock.calls[0] as [Record<string, unknown>]
    expect(payload).not.toHaveProperty('receiverId')
  })
})

describe('CreateTransactionDialog — Escape closes the dialog (standard interaction)', () => {
  it('pressing Escape calls onClose', async () => {
    const onClose = vi.fn()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <CreateTransactionDialog open onClose={onClose} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    await screen.findByTestId('create-transaction-dialog')
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })
})

describe('CreateTransactionDialog — the create idempotency key (Task 1.1)', () => {
  const conflict = (reason: string) =>
    Object.assign(new Error('409'), {
      response: {
        status: 409,
        data: {
          statusCode: 409,
          code: 'FINANCE_CREATE_IDEMPOTENCY_CONFLICT',
          params: { reason },
          message: 'Not saved',
          reason,
          existingTransactionId: 'tx-1',
        },
      },
    })
  const keyOf = (call: number) =>
    (createExpenseMock.mock.calls[call] as [{ idempotencyKey: string }])[0].idempotencyKey

  async function submitExpense() {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await fillAndSubmitExpense(1)
  }

  function fillExpense() {
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
      target: { value: 'Хостинг' },
    })
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '80' } })
    // No USDT lock any more: the receipt starts in file mode.
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'53'.padEnd(64, '0')}` },
    })
  }

  async function fillAndSubmitExpense(calls: number) {
    fillExpense()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createExpenseMock).toHaveBeenCalledTimes(calls))
  }

  const http = (status: number) =>
    Object.assign(new Error(String(status)), { response: { status, data: {} } })

  /** The finance page keeps the dialog mounted and closes it, so the test's `open` stays true. */
  async function closeAndResubmit() {
    await waitFor(() => expect(screen.getByTestId('create-transaction-submit')).not.toBeDisabled())
    fireEvent.click(screen.getByTestId('create-transaction-cancel'))
    await fillAndSubmitExpense(2)
  }

  it.each([
    ['no response', new Error('Network Error')],
    ['a 500', http(500)],
    ['a 503', http(503)],
  ])('%s, then close and the same data again: the OLD key is sent', async (_why, failure) => {
    createExpenseMock.mockRejectedValueOnce(failure)
    await submitExpense()
    await closeAndResubmit()
    expect(keyOf(1)).toBe(keyOf(0))
  })

  it.each([
    ['a 400', () => createExpenseMock.mockRejectedValueOnce(http(400))],
    ['a 499', () => createExpenseMock.mockRejectedValueOnce(http(499))],
    ['a success', () => createExpenseMock.mockResolvedValueOnce({})],
  ])('%s, then close: a NEW key', async (_why, arrange) => {
    arrange()
    await submitExpense()
    await closeAndResubmit()
    expect(keyOf(1)).not.toBe(keyOf(0))
  })

  it('a refusal after a lost answer does not settle the lost one: the OLD key stays', async () => {
    createExpenseMock.mockRejectedValueOnce(new Error('Network Error'))
    await submitExpense()
    createExpenseMock.mockRejectedValueOnce(http(401))
    await closeAndResubmit()
    await waitFor(() => expect(screen.getByTestId('create-transaction-submit')).not.toBeDisabled())
    fireEvent.click(screen.getByTestId('create-transaction-cancel'))
    await fillAndSubmitExpense(3)
    expect(keyOf(1)).toBe(keyOf(0))
    expect(keyOf(2)).toBe(keyOf(0))
  })

  const incomeKeyOf = (call: number) =>
    (createAdminIncomeMock.mock.calls[call] as [{ idempotencyKey: string }])[0].idempotencyKey

  /** The other type with a key of its own: an income of a non-USDT project to another ADMIN. */
  async function fillAndSubmitIncome(calls: number) {
    fireEvent.click(screen.getByTestId('create-transaction-type-admin_income'))
    await selectProject('FOP Own Project')
    await selectReceiver('Admin Two')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '300' } })
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/income.png' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createAdminIncomeMock).toHaveBeenCalledTimes(calls))
  }

  async function close() {
    await waitFor(() => expect(screen.getByTestId('create-transaction-submit')).not.toBeDisabled())
    fireEvent.click(screen.getByTestId('create-transaction-cancel'))
  }

  it.each([
    ['succeeds', () => createAdminIncomeMock.mockResolvedValueOnce({})],
    ['gets a 409', () => createAdminIncomeMock.mockRejectedValueOnce(conflict('DELETED'))],
  ])('an income that %s leaves the key of an unanswered expense alone', async (_what, arrange) => {
    createExpenseMock.mockRejectedValueOnce(new Error('Network Error'))
    await submitExpense()
    await close()
    arrange()
    await fillAndSubmitIncome(1)
    await close()
    await fillAndSubmitExpense(2)
    expect(keyOf(1)).toBe(keyOf(0))
    expect(incomeKeyOf(0)).not.toBe(keyOf(0))
  })

  it('an unanswered expense does not keep the income key over a close', async () => {
    createAdminIncomeMock.mockRejectedValueOnce(http(400))
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await fillAndSubmitIncome(1)
    await waitFor(() => expect(screen.getByTestId('create-transaction-submit')).not.toBeDisabled())
    createExpenseMock.mockRejectedValueOnce(new Error('Network Error'))
    await fillAndSubmitExpense(1)
    await close()
    await fillAndSubmitIncome(2)
    expect(incomeKeyOf(1)).not.toBe(incomeKeyOf(0))
  })

  it.each([
    ['is lost', new Error('Network Error'), true],
    ['is a 400', http(400), false],
  ])(
    'the answer %s after a type switch: it counts for the expense, not for the income',
    async (_what, failure, keepsKey) => {
      // An income key that a wrongly attributed answer would keep alive.
      createAdminIncomeMock.mockRejectedValueOnce(http(400))
      renderDialog()
      await screen.findByTestId('create-transaction-type-admin_income')
      await fillAndSubmitIncome(1)
      await waitFor(() =>
        expect(screen.getByTestId('create-transaction-submit')).not.toBeDisabled(),
      )

      let fail: (err: Error) => void = () => {}
      createExpenseMock.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
      await fillAndSubmitExpense(1)
      fireEvent.click(screen.getByTestId('create-transaction-type-admin_income'))
      await act(async () => fail(failure))
      await close()

      await fillAndSubmitIncome(2)
      expect(incomeKeyOf(1)).not.toBe(incomeKeyOf(0))
      await fillAndSubmitExpense(2)
      expect(keyOf(1) === keyOf(0)).toBe(keepsKey)
    },
  )

  it('a second submit from another type while the first is on its way sends nothing', async () => {
    createExpenseMock.mockReturnValueOnce(new Promise(() => {}))
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    await fillAndSubmitExpense(1)
    await waitFor(() => expect(screen.getByTestId('create-transaction-submit')).toBeDisabled())
    await fillAndSubmitIncome(0)

    expect(createAdminIncomeMock).not.toHaveBeenCalled()
    // Full body of the ADMIN expense: always paid from an admin's own funds.
    expect(createExpenseMock.mock.calls).toEqual([
      [
        {
          idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
          amount: 80,
          currency: 'USD',
          category: 'Хостинг',
          notes: null,
          receiptDocumentId: null,
          receiptExternalUrl: `https://etherscan.io/tx/0x${'53'.padEnd(64, '0')}`,
          txDate: kyivToday(),
          fundingSource: 'ADMIN_PERSONAL',
          expenseScope: 'GENERAL',
        },
      ],
    ])
  })

  it('a success after a type switch keeps the income form, which still shows the amount, and names the expense', async () => {
    let created = (_row: object) => {}
    createExpenseMock.mockReturnValueOnce(new Promise((resolve) => (created = resolve)))
    const onClose = vi.fn()
    renderDialog(onClose)
    await screen.findByTestId('create-transaction-type-admin_income')
    await fillAndSubmitExpense(1)
    fireEvent.click(screen.getByTestId('create-transaction-type-admin_income'))
    await act(async () => created({}))

    expect(toast.success).toHaveBeenLastCalledWith('Транзакцію створено', {
      description: 'Витрата · 80,00\u00a0USD',
    })
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByPlaceholderText('0.00')).toHaveValue('80')
  })

  it('a plain cancel with no attempt renews the key', async () => {
    const spy = vi.spyOn(crypto, 'randomUUID')
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    const madeBeforeCancel = spy.mock.results.length
    fireEvent.click(screen.getByTestId('create-transaction-cancel'))
    await fillAndSubmitExpense(1)
    const index = spy.mock.results.findIndex((r) => r.value === keyOf(0))
    spy.mockRestore()
    expect(index).toBeGreaterThanOrEqual(madeBeforeCancel)
  })

  it('a request in flight keeps the submit disabled over a type switch and a close', async () => {
    createExpenseMock.mockReturnValueOnce(new Promise(() => {}))
    await submitExpense()
    const submit = () => screen.getByTestId('create-transaction-submit')
    await waitFor(() => expect(submit()).toBeDisabled())
    fireEvent.click(screen.getByTestId('create-transaction-type-admin_income'))
    // The observer answers on the next tick; let it.
    await act(async () => {})
    expect(submit()).toBeDisabled()
    fireEvent.click(screen.getByTestId('create-transaction-cancel'))
    await act(async () => {})
    expect(submit()).toBeDisabled()
  })

  it('the failed type loses its banner on a type switch and on close', async () => {
    createExpenseMock.mockRejectedValue(conflict('INTENT_MISMATCH'))
    const banner = /Цю транзакцію вже записано/
    await submitExpense()
    await screen.findByText(banner)
    fireEvent.click(screen.getByTestId('create-transaction-type-admin_income'))
    await waitFor(() => expect(screen.queryByText(banner)).not.toBeInTheDocument())

    await fillAndSubmitExpense(2)
    await screen.findByText(banner)
    fireEvent.click(screen.getByTestId('create-transaction-cancel'))
    await waitFor(() => expect(screen.queryByText(banner)).not.toBeInTheDocument())
    createExpenseMock.mockReset().mockResolvedValue({})
  })

  it.each([
    ['INTENT_MISMATCH', /Цю транзакцію вже записано з іншими даними\. Новий запис не створено/],
    ['DELETED', /Попередній запис цієї транзакції видалено\. Новий запис не створено/],
  ])('%s: shows why, does not resend by itself, next submit has a fresh key', async (why, text) => {
    createExpenseMock.mockRejectedValueOnce(conflict(why))
    await submitExpense()
    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(createExpenseMock).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createExpenseMock).toHaveBeenCalledTimes(2))
    expect(keyOf(1)).not.toBe(keyOf(0))
  })

  it('a lost answer keeps the key, so the resubmit replays', async () => {
    createExpenseMock.mockRejectedValueOnce(new Error('Network Error'))
    await submitExpense()
    await waitFor(() => expect(screen.getByTestId('create-transaction-submit')).not.toBeDisabled())
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createExpenseMock).toHaveBeenCalledTimes(2))
    expect(keyOf(0)).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
    expect(keyOf(1)).toBe(keyOf(0))
  })
})
