/**
 * ValidateQueue.test.tsx — unit tests for the ValidateDialog queue behaviour
 * (finance-validation-ux AC2).
 *
 * Covers:
 *   - counter shows remaining count (N) on confirm button when queue.length > 1
 *   - queue progress indicator rendered when queue.length > 1
 *   - clicking «Подтвердить (N)» opens AlertDialog confirm popup
 *   - confirming in AlertDialog calls mutation and then calls onAdvance with next tx
 *   - after last tx in queue, onClose is called instead of onAdvance
 *   - clicking «Отклонить» (with reason) calls mutation and advances/closes
 *   - dialog renders null (unmounted) when tx is null
 *
 * Heavy deps (financeApi, useQuery exchange rate) are mocked.
 * useMutation is mocked to capture mutationFn and call it synchronously.
 */
import { describe, expect, it, vi, beforeEach, beforeAll } from 'vitest'
import { render as rtlRender, screen, fireEvent, type RenderResult } from '@testing-library/react'
import type { ReactElement } from 'react'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeAll(async () => {
  await loadCatalog('uk')
})

// `ValidateDialog` calls `useLingui()` now — wrap every render with the
// catalog provider (same pattern as `ActiveTransactionsTable.test.tsx`).
function render(ui: ReactElement): RenderResult {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

// ─── mocks ───────────────────────────────────────────────────────────────────

const mutateMock = vi.fn()
const resetMutation = vi.fn()
const invalidateQueriesMock = vi.fn()
let onSuccessCallback: (() => void) | undefined
/** The answer belongs to the form on screen; a late one is in form-session.test.tsx. */
const CURRENT = {
  tx: { id: 'tx-1', type: 'SENIOR_INCOME', amount: '1', currency: 'USD' },
  payload: { action: 'validate' },
  isCurrent: () => true,
}

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return {
    ...actual,
    useQuery: () => ({ data: undefined }),
    useQueryClient: () => ({ invalidateQueries: invalidateQueriesMock }),
    useMutation: ({ onSuccess }: { onSuccess?: (data: unknown, sent: unknown) => void }) => {
      onSuccessCallback = () => onSuccess?.(undefined, CURRENT)
      const mutateAsync = (sent: unknown) => Promise.resolve(mutateMock(sent))
      return { mutateAsync, isPending: false, error: null, reset: resetMutation }
    },
  }
})

vi.mock('@/routes/_authenticated/finance/api', () => ({
  financeApi: {
    validateTransaction: vi.fn().mockResolvedValue({}),
  },
}))

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn().mockResolvedValue({ data: {} }) },
}))

// receipt-panel adds async fetch for S3 — stub it out
vi.mock('@/routes/_authenticated/finance/components/dialogs/receipt-panel', () => ({
  ReceiptPanel: () => null,
}))

import { resetRowWrites, trackRowWrite } from '../row-writes'
import { ValidateDialog } from '../components/dialogs/ValidateDialog'

// ─── helpers ─────────────────────────────────────────────────────────────────

function makeTx(id: string, overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id,
    type: 'SENIOR_INCOME',
    status: 'PENDING',
    amount: 1000,
    currency: 'USD',
    createdAt: new Date().toISOString(),
    senderName: 'Client A',
    projectName: 'Project X',
    notes: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    recipientId: 'user-1',
    rejectionReason: null,
    ...overrides,
  } as unknown as TransactionDto
}

function renderDialog(props: {
  tx: TransactionDto | null
  queue: TransactionDto[]
  onClose?: () => void
  onAdvance?: (tx: TransactionDto) => void
}) {
  const onClose = props.onClose ?? vi.fn()
  const onAdvance = props.onAdvance ?? vi.fn()
  return {
    ...render(
      <ValidateDialog tx={props.tx} queue={props.queue} onClose={onClose} onAdvance={onAdvance} />,
    ),
    onClose,
    onAdvance,
  }
}

beforeEach(() => {
  mutateMock.mockReset()
  invalidateQueriesMock.mockReset()
  onSuccessCallback = undefined
})

// ─── tests ───────────────────────────────────────────────────────────────────

describe('ValidateDialog — queue behaviour (AC2)', () => {
  it('renders nothing when tx is null', () => {
    const { container } = renderDialog({ tx: null, queue: [] })
    expect(container).toBeEmptyDOMElement()
  })

  it('shows dialog when tx is provided', () => {
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })
    expect(screen.getByTestId('validate-transaction-dialog')).toBeInTheDocument()
  })

  it('warns before the decision when another income names the same transfer', () => {
    renderDialog({ tx: makeTx('1', { isTransferShared: true }), queue: [] })
    expect(screen.getByTestId('tx-shared-transfer-note')).toHaveTextContent(
      'Той самий переказ у блокчейні вказано ще в одному записі. Перевірте, чи це не одна операція, записана двічі',
    )
  })

  it('does not warn when the transfer is named once', () => {
    renderDialog({ tx: makeTx('1', { isTransferShared: false }), queue: [] })
    expect(screen.queryByTestId('tx-shared-transfer-note')).toBeNull()
  })

  it('shows «Подтвердить» (no count) when queue has 1 item', () => {
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })
    expect(screen.getByTestId('validate-transaction-confirm')).toHaveTextContent('Підтвердити')
    expect(screen.getByTestId('validate-transaction-confirm')).not.toHaveTextContent('(')
  })

  it('shows «Подтвердить (N)» when queue has multiple items', () => {
    const tx1 = makeTx('tx-1')
    const tx2 = makeTx('tx-2')
    const tx3 = makeTx('tx-3')
    renderDialog({ tx: tx1, queue: [tx1, tx2, tx3] })
    expect(screen.getByTestId('validate-transaction-confirm')).toHaveTextContent('Підтвердити (3)')
  })

  it('decrements counter when moved to next tx', () => {
    const tx1 = makeTx('tx-1')
    const tx2 = makeTx('tx-2')
    const tx3 = makeTx('tx-3')
    // Simulate parent moved to tx2 (index 1 of 3 → remaining = 2)
    renderDialog({ tx: tx2, queue: [tx1, tx2, tx3] })
    expect(screen.getByTestId('validate-transaction-confirm')).toHaveTextContent('Підтвердити (2)')
  })

  it('shows queue progress indicator when queue has > 1 item', () => {
    const tx1 = makeTx('tx-1')
    const tx2 = makeTx('tx-2')
    renderDialog({ tx: tx1, queue: [tx1, tx2] })
    expect(screen.getByTestId('validate-queue-indicator')).toBeInTheDocument()
    expect(screen.getByTestId('validate-queue-remaining')).toHaveTextContent('2')
  })

  it('hides queue indicator when queue has exactly 1 item', () => {
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })
    expect(screen.queryByTestId('validate-queue-indicator')).not.toBeInTheDocument()
  })

  it('opens AlertDialog confirm popup on «Подтвердить» click', () => {
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })
    expect(screen.queryByTestId('validate-confirm-alert')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('validate-transaction-confirm'))
    // AlertDialog is rendered in the DOM (open=true via Radix Portal)
    expect(screen.getByTestId('validate-confirm-alert')).toBeInTheDocument()
  })

  it('calls mutation with action=validate when AlertDialog «Подтвердить» clicked', () => {
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })
    fireEvent.click(screen.getByTestId('validate-transaction-confirm'))
    fireEvent.click(screen.getByTestId('validate-confirm-ok'))
    expect(mutateMock).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { action: 'validate', rejectionReason: null } }),
    )
  })

  it('calls onAdvance with next tx after successful validate (not last in queue)', () => {
    const tx1 = makeTx('tx-1')
    const tx2 = makeTx('tx-2')
    const onAdvance = vi.fn()
    const onClose = vi.fn()
    renderDialog({ tx: tx1, queue: [tx1, tx2], onAdvance, onClose })

    fireEvent.click(screen.getByTestId('validate-transaction-confirm'))
    fireEvent.click(screen.getByTestId('validate-confirm-ok'))

    // Simulate mutation success
    onSuccessCallback?.()

    expect(onAdvance).toHaveBeenCalledWith(tx2)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('SOL4-M-2: advancing skips a row whose write is pending or unknown', async () => {
    const [tx1, tx2, tx3] = [makeTx('tx-1'), makeTx('tx-2'), makeTx('tx-3')]
    resetRowWrites()
    await trackRowWrite(tx2, () =>
      Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
    ).catch(() => undefined)
    const onAdvance = vi.fn()
    const onClose = vi.fn()
    renderDialog({ tx: tx1, queue: [tx1, tx2, tx3], onAdvance, onClose })
    onSuccessCallback?.()
    expect(onAdvance).toHaveBeenCalledWith(tx3)
    resetRowWrites()
  })

  it('SOL5-L-1: the remaining count leaves out held rows', async () => {
    const [tx1, tx2, tx3] = [makeTx('tx-1'), makeTx('tx-2'), makeTx('tx-3')]
    resetRowWrites()
    await trackRowWrite(tx2, () =>
      Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
    ).catch(() => undefined)
    renderDialog({ tx: tx1, queue: [tx1, tx2, tx3] })
    expect(screen.getByTestId('validate-queue-remaining')).toHaveTextContent('2')
    resetRowWrites()
  })

  it('SOL5-L-1: with only held rows after this one, no queue is promised', async () => {
    const [tx1, tx2] = [makeTx('tx-1'), makeTx('tx-2')]
    resetRowWrites()
    await trackRowWrite(tx2, () =>
      Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
    ).catch(() => undefined)
    renderDialog({ tx: tx1, queue: [tx1, tx2] })
    expect(screen.queryByTestId('validate-queue-indicator')).toBeNull()
    resetRowWrites()
  })

  it('SOL4-M-2: when only held rows remain, the dialog closes', async () => {
    const [tx1, tx2] = [makeTx('tx-1'), makeTx('tx-2')]
    resetRowWrites()
    await trackRowWrite(tx2, () =>
      Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
    ).catch(() => undefined)
    const onAdvance = vi.fn()
    const onClose = vi.fn()
    renderDialog({ tx: tx1, queue: [tx1, tx2], onAdvance, onClose })
    onSuccessCallback?.()
    expect(onAdvance).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
    resetRowWrites()
  })

  it('calls onClose after successful validate when last in queue', () => {
    const tx = makeTx('tx-1')
    const onAdvance = vi.fn()
    const onClose = vi.fn()
    renderDialog({ tx, queue: [tx], onAdvance, onClose })

    fireEvent.click(screen.getByTestId('validate-transaction-confirm'))
    fireEvent.click(screen.getByTestId('validate-confirm-ok'))

    // Simulate mutation success
    onSuccessCallback?.()

    expect(onClose).toHaveBeenCalled()
    expect(onAdvance).not.toHaveBeenCalled()
  })

  it('«Отклонить» button is disabled when reason is empty', () => {
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })
    expect(screen.getByTestId('validate-transaction-reject')).toBeDisabled()
  })

  it('enables «Отклонить» when reason is entered', () => {
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })
    const textarea = screen.getByPlaceholderText('Вкажіть причину у разі відмови')
    fireEvent.change(textarea, { target: { value: 'Неверная сумма' } })
    expect(screen.getByTestId('validate-transaction-reject')).not.toBeDisabled()
  })

  it('calls mutation with action=reject and reason on «Отклонить» click', () => {
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })
    const textarea = screen.getByPlaceholderText('Вкажіть причину у разі відмови')
    fireEvent.change(textarea, { target: { value: 'Неверная сумма' } })
    fireEvent.click(screen.getByTestId('validate-transaction-reject'))
    expect(mutateMock).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { action: 'reject', rejectionReason: 'Неверная сумма' } }),
    )
  })

  it('calls onAdvance after reject when next tx exists', () => {
    const tx1 = makeTx('tx-1')
    const tx2 = makeTx('tx-2')
    const onAdvance = vi.fn()
    const onClose = vi.fn()
    renderDialog({ tx: tx1, queue: [tx1, tx2], onAdvance, onClose })

    const textarea = screen.getByPlaceholderText('Вкажіть причину у разі відмови')
    fireEvent.change(textarea, { target: { value: 'Причина' } })
    fireEvent.click(screen.getByTestId('validate-transaction-reject'))

    // Simulate success
    onSuccessCallback?.()

    expect(onAdvance).toHaveBeenCalledWith(tx2)
  })

  it('calls onClose after reject when last in queue', () => {
    const tx = makeTx('tx-1')
    const onAdvance = vi.fn()
    const onClose = vi.fn()
    renderDialog({ tx, queue: [tx], onAdvance, onClose })

    const textarea = screen.getByPlaceholderText('Вкажіть причину у разі відмови')
    fireEvent.change(textarea, { target: { value: 'Причина' } })
    fireEvent.click(screen.getByTestId('validate-transaction-reject'))

    // Simulate success
    onSuccessCallback?.()

    expect(onClose).toHaveBeenCalled()
    expect(onAdvance).not.toHaveBeenCalled()
  })

  it('invalidates queries on success', () => {
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })

    fireEvent.click(screen.getByTestId('validate-transaction-confirm'))
    fireEvent.click(screen.getByTestId('validate-confirm-ok'))

    onSuccessCallback?.()

    expect(invalidateQueriesMock).toHaveBeenCalledWith({ queryKey: ['transactions'] })
    expect(invalidateQueriesMock).toHaveBeenCalledWith({ queryKey: ['finance-summary'] })
    expect(invalidateQueriesMock).not.toHaveBeenCalledWith({ queryKey: ['accountant', 'summary'] })
  })
})

// task-i18n-stage3d-pr2 (mutation gate, AC10). The info-card row labels
// (Тип/Сума/Дата/Відправник/Проєкт/Примітки), the dialog title, and the
// AlertDialog's own title/body/action text were never asserted anywhere in
// this file — every existing test above targets a testid, never the label
// text next to it.
describe('ValidateDialog — info-card labels and dialog/alert text (mutation-gate coverage)', () => {
  it('renders the dialog title and every info-card row label for a fully-populated tx', () => {
    const tx = makeTx('tx-1', {
      senderName: 'Client A',
      projectName: 'Project X',
      notes: 'Важлива примітка',
      createdAt: '2026-04-09T12:00:00.000Z', // midday UTC: same calendar day in every zone from Kyiv to Los Angeles
    })
    renderDialog({ tx, queue: [tx] })
    expect(screen.getByRole('heading', { name: 'Валідація транзакції' })).toBeInTheDocument()
    expect(screen.getAllByText('Валідація транзакції')).toHaveLength(2) // heading + sr-only description
    expect(screen.getByText('Причина відмови (у разі відмови)')).toBeInTheDocument()
    expect(screen.getByText('Тип')).toBeInTheDocument()
    expect(screen.getByText('Сума')).toBeInTheDocument()
    expect(screen.getByText('Дата')).toBeInTheDocument()
    // formatDate(..., 'shortYYYY') — exact string so a mutation to the style
    // key (silently switching formats) fails.
    expect(screen.getByText('09.04.2026')).toBeInTheDocument()
    expect(screen.getByText('Відправник')).toBeInTheDocument()
    expect(screen.getByText('Client A')).toBeInTheDocument()
    expect(screen.getByText('Проєкт')).toBeInTheDocument()
    expect(screen.getByText('Project X')).toBeInTheDocument()
    expect(screen.getByText('Примітки')).toBeInTheDocument()
    expect(screen.getByText('Важлива примітка')).toBeInTheDocument()
  })

  // Backlog 338: the same business day as the table row, in every browser zone; this file also runs
  // under Europe/Kyiv and America/Los_Angeles (FINANCE_TZ_SPECS in vitest.config.ts).
  it.each([
    { txDate: '2026-03-31T00:00:00.000Z', createdAt: '2026-04-09T12:00:00.000Z', day: '31.03' },
    { txDate: null, createdAt: '2026-04-09T02:00:00.000Z', day: '09.04' },
    { txDate: null, createdAt: '2026-04-09T22:00:00.000Z', day: '10.04' },
  ])('txDate $txDate, created $createdAt: shows $day', ({ txDate, createdAt, day }) => {
    const tx = makeTx('tx-1', { txDate, createdAt })
    renderDialog({ tx, queue: [tx] })
    expect(screen.getByText(`${day}.2026`)).toBeInTheDocument()
  })

  it('opening the AlertDialog shows its title and single-tx body text', () => {
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })
    fireEvent.click(screen.getByTestId('validate-transaction-confirm'))
    expect(screen.getByText('Підтвердити валідацію?')).toBeInTheDocument()
    expect(
      screen.getByText(/Транзакцію буде валідовано і переведено у статус «Валідовано»\./),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Після підтвердження черга перейде/)).not.toBeInTheDocument()
    expect(screen.getByTestId('validate-confirm-cancel')).toHaveTextContent('Скасувати')
    expect(screen.getByTestId('validate-confirm-ok')).toHaveTextContent('Підтвердити')
  })

  it('with more than one tx in the queue, the AlertDialog body also mentions the queue continuing', () => {
    const tx1 = makeTx('tx-1')
    const tx2 = makeTx('tx-2')
    renderDialog({ tx: tx1, queue: [tx1, tx2] })
    fireEvent.click(screen.getByTestId('validate-transaction-confirm'))
    expect(screen.getByText(/Після підтвердження черга перейде/)).toBeInTheDocument()
  })

  it('the reject button and rejection textarea placeholder carry their localised text', () => {
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })
    expect(screen.getByTestId('validate-transaction-reject')).toHaveTextContent('Відхилити')
    expect(screen.getByPlaceholderText('Вкажіть причину у разі відмови')).toBeInTheDocument()
    expect(screen.getByTestId('validate-transaction-cancel')).toHaveTextContent('Скасувати')
  })
})
