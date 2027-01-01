/**
 * PayoutDetailDialog.test.tsx — task-payout-company-ui WS2.
 *
 * Pins the Phase 8 v2 redesign ACs that are role-sensitive (and therefore
 * security-relevant) plus the instruction-card wiring:
 *
 *   - The admin wallet address (payout.contractAddress) + payable amount are
 *     rendered for the payer (SENIOR/DROP) — this is the "куда / сколько" they
 *     must see to perform the transfer.
 *   - The «Ручное подтверждение» section is visible ONLY to ADMIN
 *     and hidden for SENIOR / DROP / JUNIOR / HR. The backend re-checks RBAC,
 *     but the UI must not even render the escape hatch for unprivileged roles.
 *   - The manual methods are CASH and ADMIN_USDT only (default ADMIN_USDT);
 *     the company account is not offered.
 *
 * Strategy mirrors CreateTransactionDialog.accountant.test.tsx: mock
 * auth/router/sonner and the query/mutation hooks so the dialog renders without
 * a network. The payout query data is injected via the mocked useQuery.
 */
import {
  render as rtlRender,
  screen,
  fireEvent,
  within,
  type RenderResult,
} from '@testing-library/react'
import { describe, expect, it, vi, beforeEach, afterEach, beforeAll } from 'vitest'
import { useQuery } from '@tanstack/react-query'
import type { ReactElement } from 'react'
import type { PayoutRequestDto, TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeEach(() => {
  currentRole = 'SENIOR'
})

beforeAll(async () => {
  await loadCatalog('uk')
})

// `PayoutDetailDialog` calls `useLingui()` now — wrap every render (same
// pattern as `ActiveTransactionsTable.test.tsx`).
function render(ui: ReactElement): RenderResult {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

vi.mock('@/components/ui/date-picker', () => ({
  DatePickerField: ({
    value,
    onChange,
    minDate,
    id,
    'aria-describedby': ariaDescribedBy,
    'data-testid': dataTestId,
  }: {
    value: string
    onChange: (value: string) => void
    minDate?: string
    id?: string
    'aria-describedby'?: string
    'data-testid'?: string
  }) => (
    <input
      id={id}
      type="date"
      value={value}
      min={minDate}
      aria-describedby={ariaDescribedBy}
      data-testid={dataTestId}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}))

// `vi.hoisted` so the fixture is available inside the hoisted `vi.mock` factory
// below (top-level consts are NOT — they initialise after the hoisted mocks).
const { PAYOUT } = vi.hoisted(() => ({
  PAYOUT: {
    id: '00000000-0000-4000-a000-000000000010',
    seniorId: 'user-1',
    seniorName: 'Tester',
    incomeAmount: '5000',
    payableAmount: '1300',
    contractAddress: '0xAdminWallet00000000000000000000000000aaaa',
    txHash: null,
    txFromAddress: null,
    status: 'PENDING',
    // Explicit TransactionDto[] (not inferred never[] from `[]` under
    // `satisfies`) — the DROP re-audit describe block below reassigns this
    // per-test with real fixtures.
    transactions: [] as TransactionDto[],
    createdAt: '2026-06-20T00:00:00.000Z',
    updatedAt: '2026-06-20T00:00:00.000Z',
  } satisfies PayoutRequestDto,
}))

// Real hooks replaced with stubs: useQuery returns the payout; mutation/qc inert.
// ── Mutable auth role so each test can pick the persona ─────────────────────
// `null` = no session yet (the auth query has not resolved).
let currentRole: string | null = 'SENIOR'
vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: currentRole ? { id: 'user-1', role: currentRole, displayName: 'Tester' } : null,
  }),
}))

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return {
    ...actual,
    useQuery: vi.fn().mockReturnValue({ data: PAYOUT, isLoading: false, isError: false }),
    useQueryClient: vi
      .fn()
      .mockReturnValue({ invalidateQueries: vi.fn().mockResolvedValue(undefined) }),
    useMutation: vi
      .fn()
      .mockReturnValue({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null }),
  }
})

import { PayoutDetailDialog } from '../PayoutDetailDialog'

function renderDialog() {
  return render(<PayoutDetailDialog open onClose={() => {}} payoutId={PAYOUT.id} />)
}

beforeEach(() => {
  vi.mocked(useQuery).mockReturnValue({
    data: PAYOUT,
    isLoading: false,
    isError: false,
  } as ReturnType<typeof useQuery>)
  PAYOUT.transactions = []
})

const PRIVILEGED = ['ADMIN'] as const
const UNPRIVILEGED = ['SENIOR', 'DROP', 'JUNIOR', 'HR'] as const

it('PayoutDetailDialog: Escape closes it', () => {
  const onClose = vi.fn()
  render(<PayoutDetailDialog open onClose={onClose} payoutId={PAYOUT.id} />)
  fireEvent.keyDown(screen.getByTestId('payout-detail-dialog'), { key: 'Escape' })
  expect(onClose).toHaveBeenCalledTimes(1)
})

describe('PayoutDetailDialog — instruction card (payer surface)', () => {
  beforeEach(() => {
    currentRole = 'SENIOR'
  })

  it('renders the admin wallet address (copyable) and payable amount', () => {
    renderDialog()
    expect(screen.getByTestId('payout-detail-contract-address-label')).toHaveTextContent(
      'Адреса гаманця адміністратора (USDT ERC-20):',
    )
    expect(screen.getByTestId('payout-detail-contract-address')).toHaveTextContent(
      PAYOUT.contractAddress,
    )
    expect(screen.getByTestId('payout-detail-copy-address')).toBeInTheDocument()
    // Exact aria-label — a StringLiteral mutant on it would go unnoticed by
    // the testid-only assertion above.
    expect(screen.getByTestId('payout-detail-copy-address')).toHaveAttribute(
      'aria-label',
      'Копіювати адресу',
    )
    expect(screen.getByTestId('payout-detail-payable')).toBeInTheDocument()
    // Backlog 329: the block dates a verified transfer, so the payer is not asked for a day.
    expect(screen.queryByTestId('payout-detail-txdate')).not.toBeInTheDocument()
    expect(screen.getByTestId('payout-detail-tx-hash-input')).toHaveClass('max-lg:h-11')
    // Instruction line interpolates the payable amount into a fixed sentence.
    const instruction = screen.getByText(
      /на адресу гаманця адміністратора \(ERC-20\), потім вставте хеш транзакції/,
    )
    expect(instruction).toBeInTheDocument()
    // task-i18n-3d-pr4-fixround-cont (mutation gate): the sentence interpolates
    // `fmtAmount(payableAmount, 'USDT')` — a StringLiteral mutant dropping
    // 'USDT' (or the trailing `{' '}` before "на адресу") would silently
    // collapse to a currency-less amount / no gap before "на", and the regex
    // assertion above alone doesn't reach that part of the sentence. `\s+`
    // between USDT and "на" fails if the space mutant lands too.
    expect(instruction.textContent).toMatch(/USDT\s+на адресу/)
    // Default simulateMode is 'real' — the tx-hash label's "(після оплати)"
    // qualifier is the branch that actually renders by default, not the
    // dev-simulate one.
    expect(screen.getByText('(після оплати)')).toBeInTheDocument()
    // task-i18n-3d-pr4-fixround-cont (mutation gate): "(після оплати)" is its
    // own text node inside the label, sibling to a standalone `{' '}` — the
    // assertion above alone doesn't notice if that space mutant lands, since
    // RTL matches the "(після оплати)" text node regardless of what precedes
    // it. Check the whole label's textContent for the gap after "транзакції".
    // eslint-disable-next-line testing-library/no-node-access
    const txHashLabel = screen.getByText('Хеш транзакції').closest('label')
    expect(txHashLabel?.textContent).toMatch(/транзакції\s+\(після оплати\)/)
  })

  it('a payout that did not load says so and can be asked for again', () => {
    const refetch = vi.fn()
    vi.mocked(useQuery).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error('down'),
      refetch,
    } as unknown as ReturnType<typeof useQuery>)
    renderDialog()
    const notice = screen.getByRole('alert')
    expect(notice).toHaveTextContent(
      'Не вдалося завантажити дані виплати. Спробуйте ще раз трохи пізніше.',
    )
    fireEvent.click(within(notice).getByRole('button', { name: 'Повторити' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('the alert and its button stay while the payout is asked for again', () => {
    const answer = (over: object) =>
      vi.mocked(useQuery).mockReturnValue({
        data: undefined,
        refetch: vi.fn(),
        ...over,
      } as unknown as ReturnType<typeof useQuery>)
    answer({ isLoading: false, isError: true, isFetching: false, error: new Error('down') })
    const { rerender } = renderDialog()
    const retry = screen.getByRole('button', { name: 'Повторити' })
    // A query without data drops its error and is loading again.
    answer({ isLoading: true, isError: false, isFetching: true, error: null })
    rerender(<PayoutDetailDialog open onClose={() => undefined} payoutId={PAYOUT.id} />)
    expect(screen.getByRole('button', { name: 'Повторити' })).toBe(retry)
    expect(retry).toHaveAttribute('aria-busy', 'true')
  })

  it('tells the payer the admin has not set a wallet when contractAddress is null', () => {
    vi.mocked(useQuery).mockReturnValue({
      data: { ...PAYOUT, contractAddress: null },
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useQuery>)
    renderDialog()
    expect(screen.queryByTestId('payout-detail-contract-address')).not.toBeInTheDocument()
    expect(screen.getByText('Адміністратор ще не вказав гаманець')).toBeInTheDocument()
    expect(screen.getByText('Зверніться до адміністратора.')).toBeInTheDocument()
  })

  it('asks the payer for a day only when the payment is simulated', () => {
    renderDialog()
    fireEvent.click(screen.getByTestId('payout-detail-dev-simulate-success'))
    expect(screen.getByTestId('payout-detail-txdate')).toBeInTheDocument()
  })

  // Backlog 338: a NULL-txDate PAYOUT row's minimum is the KYIV day of
  // createdAt — the server floor — in every zone (21:30Z = next day in Kyiv).
  it('NULL txDate: the payout payment minimum is the Kyiv day of createdAt', () => {
    PAYOUT.transactions = [
      makePayoutLedgerTx({ txDate: null, createdAt: '2099-06-07T21:30:00.000Z' }),
    ]
    renderDialog()
    fireEvent.click(screen.getByTestId('payout-detail-dev-simulate-success'))
    expect(screen.getByTestId('payout-detail-txdate')).toHaveAttribute('min', '2099-06-08')
    expect(screen.getByText(/Найраніша доступна дата/).textContent).toBe(
      'Найраніша доступна дата: 08.06.2099.',
    )
  })

  // CR-M-2 (PR #1159): with no PAYOUT row the minimum falls back to the payout
  // request's own createdAt — on the KYIV day (21:30Z = next day in Kyiv), not
  // its UTC day. Runs under both tz:* projects.
  it('no PAYOUT row: the minimum is the Kyiv day of the request createdAt', () => {
    const original = PAYOUT.createdAt
    PAYOUT.createdAt = '2099-06-07T21:30:00.000Z'
    try {
      renderDialog()
      fireEvent.click(screen.getByTestId('payout-detail-dev-simulate-success'))
      expect(screen.getByTestId('payout-detail-txdate')).toHaveAttribute('min', '2099-06-08')
    } finally {
      PAYOUT.createdAt = original
    }
  })

  it('binds the payout payment date to the payout source date and helper', () => {
    PAYOUT.transactions = [
      makePayoutLedgerTx({
        txDate: '2099-06-07T00:00:00.000Z',
        createdAt: '2098-01-01T00:00:00.000Z',
      }),
    ]
    renderDialog()
    fireEvent.click(screen.getByTestId('payout-detail-dev-simulate-success'))
    const date = screen.getByTestId('payout-detail-txdate')
    expect(date).toHaveAttribute('min', '2099-06-07')
    expect(date).toHaveAttribute('aria-describedby', 'payout-payment-date-helper')
    expect(screen.getByText(/Найраніша доступна дата/).textContent).toBe(
      'Найраніша доступна дата: 07.06.2099.',
    )
  })

  // task-i18n-stage3d-pr2 (mutation gate, AC10). Title, sr-only description,
  // and the footer's cancel/submit buttons were never asserted — every
  // existing test in this file only checks testids inside `PayoutPaymentForm`
  // (a different component, out of this wave's scope), never
  // `PayoutDetailDialog`'s own chrome.
  it('renders the "Підтвердити виплату" title, description, and footer buttons (PENDING payout)', () => {
    renderDialog()
    expect(screen.getByTestId('payout-detail-title')).toHaveTextContent('Підтвердити виплату')
    expect(screen.getByText('Деталі виплати')).toBeInTheDocument()
    expect(screen.getByText('Скасувати')).toBeInTheDocument()
    expect(screen.getByTestId('payout-detail-submit')).toHaveTextContent('Підтвердити оплату')
  })

  it('a PAID payout swaps the title to "Виплата (оплачена)" and the footer button to "Закрити"', () => {
    vi.mocked(useQuery).mockReturnValue({
      data: { ...PAYOUT, status: 'PAID' },
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useQuery>)
    renderDialog()
    expect(screen.getByTestId('payout-detail-title')).toHaveTextContent('Виплата (оплачена)')
    expect(screen.getByText('Закрити')).toBeInTheDocument()
    expect(screen.queryByText('Скасувати')).not.toBeInTheDocument()
    // The submit button (guarded by `!state.isPaid`) must be gone entirely.
    expect(screen.queryByTestId('payout-detail-submit')).not.toBeInTheDocument()
  })

  it('the copy button puts the wallet address on the clipboard', () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    renderDialog()
    fireEvent.click(screen.getByTestId('payout-detail-copy-address'))
    expect(writeText).toHaveBeenCalledExactlyOnceWith(PAYOUT.contractAddress)
    writeText.mockRestore()
  })

  it('a PAID payout without a hash says so', () => {
    vi.mocked(useQuery).mockReturnValue({
      data: { ...PAYOUT, status: 'PAID' },
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useQuery>)
    renderDialog()
    expect(screen.getByText('Не вказано')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Відкрити в Etherscan' })).not.toBeInTheDocument()
  })

  it('the icon link beside the hash of a PAID payout is 44 px both ways on touch', () => {
    vi.mocked(useQuery).mockReturnValue({
      data: { ...PAYOUT, status: 'PAID', txHash: `0x${'ab'.repeat(32)}` },
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useQuery>)
    renderDialog()
    expect(screen.getByRole('link', { name: 'Відкрити в Etherscan' })).toHaveClass(
      'inline-flex',
      'items-center',
      'justify-center',
      'pointer-coarse:min-h-11',
      'pointer-coarse:min-w-11',
    )
  })
})

describe('PayoutDetailDialog — manual-confirm section RBAC (WS2)', () => {
  it.each(PRIVILEGED)('%s sees the manual-confirm section', (role) => {
    currentRole = role
    renderDialog()
    expect(screen.getByTestId('payout-detail-manual-section')).toBeInTheDocument()
    // Exactly two methods: cash and the ADMIN's USDT; no company account.
    expect(screen.getByTestId('payout-detail-manual-method-cash')).toBeInTheDocument()
    expect(screen.getByTestId('payout-detail-manual-method-admin_usdt')).toBeInTheDocument()
    expect(
      screen.queryByTestId('payout-detail-manual-method-company_account'),
    ).not.toBeInTheDocument()
    expect(screen.getByTestId('payout-detail-manual-submit')).toBeInTheDocument()
  })

  it.each(UNPRIVILEGED)('%s does NOT see the manual-confirm section', (role) => {
    currentRole = role
    renderDialog()
    expect(screen.queryByTestId('payout-detail-manual-section')).not.toBeInTheDocument()
    expect(screen.queryByTestId('payout-detail-manual-submit')).not.toBeInTheDocument()
  })

  it('no session yet: the dialog renders without the manual-confirm section', () => {
    currentRole = null
    renderDialog()
    expect(screen.queryByTestId('payout-detail-manual-section')).not.toBeInTheDocument()
  })

  it('is one radio group: an arrow key picks the other method and moves focus to it', () => {
    currentRole = 'ADMIN'
    renderDialog()
    const cash = screen.getByRole('radio', { name: 'Готівка' })
    const usdt = screen.getByRole('radio', { name: 'USDT' })
    expect(usdt).toBeChecked()
    expect(cash).toHaveAttribute('tabindex', '-1')
    usdt.focus()
    fireEvent.keyDown(usdt, { key: 'ArrowRight' })
    expect(cash).toBeChecked()
    expect(cash).toHaveFocus()
  })

  it('tells an ADMIN what is confirmed instead of how to pay', () => {
    currentRole = 'ADMIN'
    renderDialog()
    expect(screen.getByTestId('payout-detail-manual-hint')).toHaveTextContent(
      'Підтверджуйте лише виплату, яку ви вже отримали',
    )
    expect(screen.queryByTestId('payout-detail-contract-address-label')).not.toBeInTheDocument()
    expect(screen.queryByText(/потім вставте хеш транзакції/)).not.toBeInTheDocument()
    expect(screen.getByTestId('payout-detail-payable')).toBeInTheDocument()
  })

  it.each(UNPRIVILEGED)(
    'gives a %s the payment instruction and not the text for an ADMIN',
    (role) => {
      currentRole = role
      renderDialog()
      expect(screen.queryByTestId('payout-detail-manual-hint')).not.toBeInTheDocument()
      expect(screen.getByTestId('payout-detail-contract-address-label')).toBeInTheDocument()
    },
  )

  it('has targets of 44 px below 1024 px', () => {
    currentRole = 'ADMIN'
    renderDialog()
    for (const el of [
      screen.getByRole('radio', { name: 'Готівка' }),
      screen.getByTestId('payout-detail-manual-submit'),
      screen.getByRole('button', { name: 'Скасувати' }),
    ])
      expect(el).toHaveAttribute('class', expect.stringMatching(/(^| )(max-lg:)?min-h-11( |$)/))
    expect(screen.getByTestId('payout-detail-manual-tx-hash')).toHaveClass('max-lg:h-11')
  })

  it('the method radiogroup carries its aria-label; each button shows its own short label and toggles aria-checked on click', () => {
    currentRole = 'ADMIN'
    renderDialog()
    expect(
      screen.getByRole('radiogroup', { name: 'Метод ручного підтвердження' }),
    ).toBeInTheDocument()

    const cashBtn = screen.getByTestId('payout-detail-manual-method-cash')
    const usdtBtn = screen.getByTestId('payout-detail-manual-method-admin_usdt')
    expect(screen.getAllByRole('radio', { name: /^(Готівка|USDT)$/ })).toHaveLength(2)
    expect(cashBtn).toHaveTextContent('Готівка')
    expect(usdtBtn).toHaveTextContent(/^USDT$/)
    // task-i18n-3d-pr4-fixround-cont (mutation gate): `MANUAL_METHOD_ICONS`
    // is a separate object literal from the label map above — mutating it to
    // `{}` leaves every label assertion untouched (icons carry no text), so
    // each method button must be checked for its icon `<svg>` directly.
    // eslint-disable-next-line testing-library/no-node-access
    expect(cashBtn.querySelector('svg')).not.toBeNull()
    // eslint-disable-next-line testing-library/no-node-access
    expect(usdtBtn.querySelector('svg')).not.toBeNull()
    // Default selection is ADMIN_USDT (owner decision: the ADMIN's personal wallet).
    expect(usdtBtn).toHaveAttribute('aria-checked', 'true')
    expect(cashBtn).toHaveAttribute('aria-checked', 'false')
    // ADMIN_USDT shows the optional tx-hash input; CASH hides it.
    expect(screen.getByTestId('payout-detail-manual-tx-hash')).toBeInTheDocument()

    fireEvent.click(cashBtn)
    expect(cashBtn).toHaveAttribute('aria-checked', 'true')
    expect(usdtBtn).toHaveAttribute('aria-checked', 'false')
    expect(screen.queryByTestId('payout-detail-manual-tx-hash')).not.toBeInTheDocument()
  })

  it('the manual note textarea carries the exact placeholder', () => {
    currentRole = 'ADMIN'
    renderDialog()
    expect(screen.getByTestId('payout-detail-manual-note')).toHaveAttribute(
      'placeholder',
      'Вкажіть деталі ручного підтвердження',
    )
  })

  it('an ADMIN has no dev-simulate: it belongs to the payment of the payer', () => {
    currentRole = 'ADMIN'
    renderDialog()
    expect(screen.getByTestId('payout-detail-manual-section')).toBeInTheDocument()
    expect(screen.queryByTestId('payout-detail-dev-simulate')).not.toBeInTheDocument()
  })
})

describe('PayoutDetailDialog — the simulated payment', () => {
  beforeEach(() => {
    currentRole = 'SENIOR'
  })
  it('the dev-simulate radiogroup (vitest runs as a DEV build) carries its exact aria-label', () => {
    renderDialog()
    expect(screen.getByTestId('payout-detail-dev-simulate')).toHaveAttribute(
      'aria-label',
      'Dev-режим: результат валідації',
    )
  })
})

function makeDropIncomeTx(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: 'drop-income-1',
    type: 'DROP_INCOME',
    status: 'PENDING_PAYMENT',
    amount: '500',
    currency: 'USDT',
    senderId: null,
    senderName: null,
    senderLabel: 'Client Co',
    receiverId: 'drop-1-id',
    receiverName: 'Drop',
    receiverLabel: null,
    seniorSharePercent: null,
    seniorSharePercentSource: null,
    dropSharePercent: 5,
    dropSharePercentSource: 'USER_DEFAULT',
    projectId: '00000000-0000-4000-b000-000000000001',
    projectName: 'Drop Project',
    receiptDocumentId: null,
    receiptExternalUrl: null,
    notes: null,
    salaryMonth: null,
    txDate: null,
    txHash: null,
    txFromAddress: null,
    rejectionReason: null,
    payoutRequestId: PAYOUT.id,
    validatedBy: 'accountant-1',
    validatedAt: '2026-07-01T00:00:00.000Z',
    createdBy: 'drop-1-id',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
    ...overrides,
  }
}

function makePayoutLedgerTx(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    ...makeDropIncomeTx(),
    id: 'payout-ledger-row',
    type: 'PAYOUT',
    projectId: null,
    projectName: null,
    seniorSharePercent: null,
    dropSharePercent: null,
    senderId: 'drop-1-id',
    receiverId: null,
    receiverLabel: 'CheekyCheeseIT',
    ...overrides,
  }
}

describe('PayoutDetailDialog — «Транзакции в выплате» list, DROP payouts (fidelity-review re-audit)', () => {
  // PayoutPaymentForm's income-list filter was SENIOR_INCOME-only (PR #56
  // legacy) — silently empty for a DROP's own payout, same root cause as the
  // step-2 summary line's project-count bug (both derive from
  // `payout.transactions`, which is type-mixed). Fixed to the generic
  // `isIncomeTransaction` filter; this pins the DROP half with an exact
  // VALUE assertion, not just "the section exists".
  const originalTransactions = PAYOUT.transactions

  afterEach(() => {
    // vi.hoisted const object — restore the shared fixture's mutable field
    // so this describe block cannot leak state into other test files.
    PAYOUT.transactions = originalTransactions
  })

  it('shows the DROP_INCOME rows with the correct count — not empty, not the SENIOR_INCOME-only count', () => {
    PAYOUT.transactions = [
      makeDropIncomeTx({ id: 'drop-income-1' }),
      makeDropIncomeTx({ id: 'drop-income-2', amount: '300' }),
      // The PAYOUT ledger row itself — must NOT be counted as a 3rd row.
      makePayoutLedgerTx(),
    ]
    renderDialog()
    expect(screen.getByTestId('payout-detail-transactions-count')).toHaveTextContent(
      'Транзакції у виплаті (2)',
    )
    expect(screen.getByTestId('payout-detail-tx-drop-income-1')).toBeInTheDocument()
    expect(screen.getByTestId('payout-detail-tx-drop-income-2')).toBeInTheDocument()
    expect(screen.queryByTestId('payout-detail-tx-payout-ledger-row')).not.toBeInTheDocument()
  })

  it('names the project of an income, or says that there is none', () => {
    PAYOUT.transactions = [
      makeDropIncomeTx({ id: 'with', projectName: 'Альфа' }),
      makeDropIncomeTx({ id: 'without', projectName: null }),
    ]
    renderDialog()
    expect(screen.getByTestId('payout-detail-tx-with')).toHaveTextContent(/^Альфа/)
    expect(screen.getByTestId('payout-detail-tx-without')).toHaveTextContent(/^Без проєкту/)
  })

  it('renders the income row fields precisely — sliced id, txDate-over-createdAt, four-digit-year date style', () => {
    const incomeTx = makeDropIncomeTx({
      id: 'drop-income-long-id-1',
      // Both set — the row must prefer txDate, not createdAt (kills the
      // `txDate ?? createdAt` -> `txDate && createdAt` mutant).
      txDate: '2026-04-09T00:00:00.000Z',
      // Midday UTC so the createdAt day is the same in every zone.
      createdAt: '2026-05-20T12:00:00.000Z',
    })
    PAYOUT.transactions = [incomeTx]
    renderDialog()
    const row = screen.getByTestId('payout-detail-tx-drop-income-long-id-1')
    // `txDate` is a date-only business field stored at UTC midnight: it must
    // read 09.04.2026 in EVERY zone (literal, not recomputed with the code's own
    // formatter, and not the browser-local `shortYYYY`, which gives 08.04.2026 in LA).
    const expectedDate = '09.04.2026'
    // id.slice(0, 6) — first 6 chars of the id, not the full id.
    expect(row).toHaveTextContent(`#${incomeTx.id.slice(0, 6)} від ${expectedDate}`)
    expect(row).not.toHaveTextContent(incomeTx.id)
    expect(row).not.toHaveTextContent('20.05.2026')
  })
})

// task-split-payouts-and-obligations (backlog 174). `settleByAdmin` flips a
// cascade-booked SENIOR_PENDING_PAYOUT IN PLACE to SENIOR_INCOME (status=PAID)
// and RESETS its own `payoutRequestId` to null (task-settle-in-place ADR) —
// `findPayoutRequest` re-attaches it to this payout's `transactions` array via
// the SEPARATE `pending_obligations.payoutRequestId` column instead. The row
// therefore now matches `isIncomeTransaction` (SENIOR_INCOME) but carries the
// OPPOSITE money direction (COMPANY → recipient, not recipient → COMPANY) of
// a genuinely bundled income. `payoutRequestId !== payout.id` is what tells
// the two apart.
function makeObligationTx(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    ...makeDropIncomeTx(),
    id: 'obligation-1',
    type: 'SENIOR_INCOME',
    status: 'PAID',
    // The defining trait: settleByAdmin reset this to null — it is NOT
    // this payout's own bundled income, however it got attached here.
    payoutRequestId: null,
    receiverId: 'senior-owed-1',
    receiverName: 'Иван Синьоров',
    senderLabel: 'COMPANY',
    projectName: 'Drop Project',
    seniorSharePercent: null,
    dropSharePercent: null,
    ...overrides,
  }
}

describe('PayoutDetailDialog — obligations split (task-split-payouts-and-obligations, backlog 174)', () => {
  const originalTransactions = PAYOUT.transactions

  afterEach(() => {
    PAYOUT.transactions = originalTransactions
  })

  it('a recovered company obligation is excluded from the income counter and rendered in its own section, with the correct direction', () => {
    PAYOUT.transactions = [
      makeDropIncomeTx({ id: 'drop-income-1' }), // genuinely bundled — payoutRequestId === PAYOUT.id
      makeObligationTx({ id: 'obligation-1', receiverName: 'Иван Синьоров', amount: '130' }),
    ]
    renderDialog()

    // "Транзакции в выплате" counts ONLY the genuinely bundled row.
    expect(screen.getByTestId('payout-detail-transactions-count')).toHaveTextContent(
      'Транзакції у виплаті (1)',
    )
    expect(screen.getByTestId('payout-detail-tx-drop-income-1')).toBeInTheDocument()
    expect(screen.queryByTestId('payout-detail-tx-obligation-1')).not.toBeInTheDocument()

    // The obligation renders separately, with an explicit direction label —
    // said ONCE, in the section title + caption (design-audit PR #592 HIGH:
    // repeating "Компания должна" per row ate the mobile-width budget the
    // recipient's actual NAME needed — see the row assertion below).
    expect(screen.getByTestId('payout-detail-obligations-count')).toHaveTextContent(
      'Зобов’язання адміністратора (1)',
    )
    expect(screen.getByTestId('payout-detail-obligations-caption')).toHaveTextContent(
      'Адміністратор винен ці суми. Вони не входять до виплати вище',
    )
    const row = screen.getByTestId('payout-detail-obligation-obligation-1')
    expect(row).toHaveTextContent('Иван Синьоров')
    // Regression guard for the design-audit HIGH: the per-row prefix must
    // NOT come back — it is what caused the name to truncate to nothing on
    // 320px (measured: prefix alone consumed the column's ~118px budget).
    expect(row).not.toHaveTextContent('Компанія винна')
    expect(row).toHaveTextContent('130')
  })

  it('with only a recovered obligation (no genuine income) the income counter does not render at all', () => {
    PAYOUT.transactions = [makeObligationTx({ id: 'obligation-only' })]
    renderDialog()

    expect(screen.queryByTestId('payout-detail-transactions-count')).not.toBeInTheDocument()
    expect(screen.getByTestId('payout-detail-obligations-count')).toHaveTextContent(
      'Зобов’язання адміністратора (1)',
    )
    expect(screen.getByTestId('payout-detail-obligation-obligation-only')).toBeInTheDocument()
  })

  it('with only genuine incomes (no obligation) the obligations section does not render at all', () => {
    PAYOUT.transactions = [makeDropIncomeTx({ id: 'drop-income-only' })]
    renderDialog()

    expect(screen.getByTestId('payout-detail-transactions-count')).toHaveTextContent(
      'Транзакції у виплаті (1)',
    )
    expect(screen.queryByTestId('payout-detail-obligations-count')).not.toBeInTheDocument()
  })

  it('renders the recipient dash-fallback on its own — a null receiverName does not silently render empty', () => {
    // Deliberately NOT combined with a null projectName in the same fixture:
    // both fields fall back to the SAME '—' glyph, and `row.textContent`
    // concatenates sibling <p> elements with no separator — a null
    // projectName's correct dash would sit immediately after an EMPTY
    // (bugged) receiverName slot and accidentally satisfy a substring check
    // meant for the receiver. Keeping them in separate tests, each with the
    // OTHER field non-null, makes each assertion unambiguous.
    const obligationTx = makeObligationTx({
      id: 'obligation-recv-null',
      receiverName: null,
      projectName: 'Unambiguous Project',
    })
    PAYOUT.transactions = [obligationTx]
    renderDialog()

    const row = screen.getByTestId('payout-detail-obligation-obligation-recv-null')
    expect(row).toHaveTextContent('Не вказано')
    expect(row).toHaveTextContent('Unambiguous Project')
    // Regression guard (design-audit PR #592 HIGH) — see the note on the
    // previous test for why this string must never reappear per row.
    expect(row).not.toHaveTextContent('Компанія винна')
  })

  it('renders the obligation row fields precisely — project dash-fallback, sliced id, createdAt date-fallback, status badge', () => {
    const obligationTx = makeObligationTx({
      id: 'obligation-long-id-1',
      receiverName: 'Иван Синьоров',
      // null exercises the '—' fallback — distinguishes `?? '—'` from a
      // `&&` mutant, which would render nothing (falsy) instead.
      projectName: null,
      // null exercises the createdAt fallback — distinguishes `?? createdAt`
      // from a `&&` mutant, which would resolve to `null` (epoch date).
      txDate: null,
      createdAt: '2026-07-01T00:00:00.000Z',
      status: 'PAID',
    })
    PAYOUT.transactions = [obligationTx]
    renderDialog()

    const row = screen.getByTestId('payout-detail-obligation-obligation-long-id-1')
    // Backlog 338: a NULL-txDate row shows its business day, the KYIV day of
    // createdAt (00:00Z on 1 Jul = 03:00 Kyiv), as a literal in every zone.
    const expectedDate = '01.07.2026'
    // Dash fallback + a REAL space between "от" and the date + the date
    // itself computed from createdAt (txDate is null). receiverName is a
    // real (non-dash) name here, so this substring is unambiguous — see the
    // note on the previous test for why the two dash-fallbacks are split.
    expect(row).toHaveTextContent(`Без проєкту, #obliga від ${expectedDate}`)
    // Sliced id: exactly the first 6 chars — the full id must NOT appear
    // verbatim (kills the `.id` (unsliced) mutant).
    expect(row.textContent).not.toContain('obligation-long-id-1')

    const badge = screen.getByTestId('payout-detail-obligation-status-obligation-long-id-1')
    expect(badge).toHaveTextContent('Оплачено')
  })

  it('gracefully handles a payout with no transactions field (optional in the DTO) — no crash, neither section renders', () => {
    // `transactions` is optional on PayoutRequestDto — this exercises that
    // branch directly (kills the `payout.transactions?.filter` OptionalChaining
    // mutants: without `?.` this would throw instead of rendering nothing).
    ;(PAYOUT as { transactions?: TransactionDto[] | undefined }).transactions = undefined
    renderDialog()

    expect(screen.queryByTestId('payout-detail-transactions-count')).not.toBeInTheDocument()
    expect(screen.queryByTestId('payout-detail-obligations-count')).not.toBeInTheDocument()
    // Sanity: the rest of the dialog still renders — no crash.
    expect(screen.getByTestId('payout-detail-payable')).toBeInTheDocument()
  })

  it('a long recipient name is preserved in full and wraps rather than being cut off (design-audit PR #592 HIGH)', () => {
    // Real pixel-level proof (getBoundingClientRect on a live 320px DOM) is
    // what the design audit used — jsdom/happy-dom (this test's environment)
    // does not run a real layout engine, so it cannot reproduce that
    // measurement. What CAN be pinned deterministically here, and is exactly
    // the regression this finding warned about ("следующая правка вёрстки
    // сломает молча"), is the CODE-LEVEL contract the fix relies on:
    //   1. the full name is in the DOM verbatim — nothing truncates it at
    //      the string/JS level (a future `.slice()`/prefix reintroduction
    //      would fail this);
    //   2. the name element wraps (`line-clamp-2`) rather than clipping with
    //      an ellipsis (`truncate`) — swapping back to `truncate` is the
    //      exact regression the HIGH finding was about, and this assertion
    //      fails loudly if that happens.
    // A live 320/375px screenshot was additionally taken by hand against a
    // temporary dev harness (not committed, mirroring the auditor's own
    // methodology) to confirm the rendered result — see the PR thread.
    const longName = 'Олександр-Максиміліан Найдовшепрізвищенко-Компанійський'
    const obligationTx = makeObligationTx({ id: 'obligation-long-name', receiverName: longName })
    PAYOUT.transactions = [obligationTx]
    renderDialog()

    const row = screen.getByTestId('payout-detail-obligation-obligation-long-name')
    expect(row).toHaveTextContent(longName)
    const nameEl = screen.getByTestId('payout-detail-obligation-name-obligation-long-name')
    expect(nameEl).toHaveTextContent(longName)
    expect(nameEl).toHaveClass('line-clamp-2')
    expect(nameEl).not.toHaveClass('truncate')
  })
})

describe('PayoutDetailDialog — the reason for an old payout date', () => {
  const reason = () => screen.queryByTestId('payout-payment-backdate-reason')
  const typeDate = (day: string) => {
    fireEvent.change(screen.getByTestId('payout-detail-txdate'), { target: { value: day } })
  }

  it('the oldest day that needs no reason shows no field, the day before it does', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T10:00:00.000Z') })
    try {
      currentRole = 'ADMIN'
      renderDialog()
      typeDate('2026-11-19')
      expect(reason()).not.toBeInTheDocument()
      typeDate('2026-11-18')
      expect(reason()).toHaveValue('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a payer who simulates a payment on an old day is not asked: only the confirmation by hand sends it', () => {
    currentRole = 'SENIOR'
    renderDialog()
    fireEvent.click(screen.getByTestId('payout-detail-dev-simulate-success'))
    typeDate('2026-06-21')
    expect(screen.getByTestId('payout-detail-txdate')).toHaveValue('2026-06-21')
    expect(reason()).not.toBeInTheDocument()
  })

  it('the field goes away when the payout turns out to be paid', () => {
    currentRole = 'ADMIN'
    const { rerender } = renderDialog()
    typeDate('2026-06-21')
    expect(reason()).toBeInTheDocument()

    vi.mocked(useQuery).mockReturnValue({
      data: { ...PAYOUT, status: 'PAID' },
      isLoading: false,
      isError: false,
    } as unknown as ReturnType<typeof useQuery>)
    rerender(<PayoutDetailDialog open onClose={() => {}} payoutId={PAYOUT.id} />)
    expect(screen.queryByTestId('payout-detail-txdate')).not.toBeInTheDocument()
    expect(reason()).not.toBeInTheDocument()
  })
})
