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
 * The network (financeApi, the exchange rate) is mocked; react-query is real.
 */
import { describe, expect, it, vi, beforeEach, beforeAll } from 'vitest'
import {
  act,
  render as rtlRender,
  screen,
  fireEvent,
  waitFor,
  type RenderResult,
} from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import type { ReactElement } from 'react'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { createQueryClient } from '@/lib/query-client'

beforeAll(async () => {
  await loadCatalog('uk')
})

// `ValidateDialog` calls `useLingui()` now — wrap every render with the
// catalog provider (same pattern as `ActiveTransactionsTable.test.tsx`).
function render(ui: ReactElement): RenderResult {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

// ─── mocks ───────────────────────────────────────────────────────────────────

const { validateTransaction } = vi.hoisted(() => ({ validateTransaction: vi.fn() }))

vi.mock('@/routes/_authenticated/finance/api', () => ({ financeApi: { validateTransaction } }))

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn().mockResolvedValue({ data: {} }) },
}))

// receipt-panel adds async fetch for S3 — stub it out
vi.mock('@/routes/_authenticated/finance/components/dialogs/receipt-panel', () => ({
  ReceiptPanel: () => null,
}))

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
  const client = createQueryClient()
  return {
    ...render(
      <QueryClientProvider client={client}>
        <ValidateDialog tx={props.tx} queue={props.queue} onClose={onClose} onAdvance={onAdvance} />
      </QueryClientProvider>,
    ),
    onClose,
    onAdvance,
    invalidate: vi.spyOn(client, 'invalidateQueries'),
  }
}

function confirm() {
  fireEvent.click(screen.getByTestId('validate-transaction-confirm'))
  fireEvent.click(screen.getByTestId('validate-confirm-ok'))
}

function reject(reason: string) {
  fireEvent.change(screen.getByPlaceholderText('Вкажіть причину у разі відмови…'), {
    target: { value: reason },
  })
  fireEvent.click(screen.getByTestId('validate-transaction-reject'))
}

beforeEach(() => {
  validateTransaction.mockReset().mockResolvedValue({})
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

  it('sends action=validate when AlertDialog «Подтвердить» clicked', async () => {
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })
    confirm()
    await waitFor(() =>
      expect(validateTransaction).toHaveBeenCalledWith('tx-1', {
        action: 'validate',
        rejectionReason: null,
      }),
    )
  })

  it('two presses before the next render send one request', async () => {
    const tx = makeTx('tx-1')
    const { onClose } = renderDialog({ tx, queue: [tx] })
    fireEvent.click(screen.getByTestId('validate-transaction-confirm'))
    const ok = screen.getByTestId('validate-confirm-ok')
    act(() => {
      ok.click()
      ok.click()
    })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(validateTransaction).toHaveBeenCalledTimes(1)
  })

  it('calls onAdvance with next tx after successful validate (not last in queue)', async () => {
    const tx1 = makeTx('tx-1')
    const tx2 = makeTx('tx-2')
    const { onAdvance, onClose } = renderDialog({ tx: tx1, queue: [tx1, tx2] })

    confirm()

    await waitFor(() => expect(onAdvance).toHaveBeenCalledWith(tx2))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('calls onClose after successful validate when last in queue', async () => {
    const tx = makeTx('tx-1')
    const { onAdvance, onClose } = renderDialog({ tx, queue: [tx] })

    confirm()

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(onAdvance).not.toHaveBeenCalled()
  })

  it('«Отклонить» button is disabled when reason is empty', () => {
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })
    expect(screen.getByTestId('validate-transaction-reject')).toBeDisabled()
  })

  it('the reason field has its label, and a refusal of the server is announced', async () => {
    validateTransaction.mockRejectedValue(new Error('Refused'))
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })
    expect(screen.getByLabelText('Причина відмови (у разі відмови)')).toBe(
      screen.getByPlaceholderText('Вкажіть причину у разі відмови…'),
    )
    reject('Невірна сума')
    expect(await screen.findByRole('alert')).toHaveTextContent('Refused')
  })

  it('enables «Отклонить» when reason is entered', () => {
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })
    const textarea = screen.getByPlaceholderText('Вкажіть причину у разі відмови…')
    fireEvent.change(textarea, { target: { value: 'Неверная сумма' } })
    expect(screen.getByTestId('validate-transaction-reject')).not.toBeDisabled()
  })

  it('sends action=reject and the reason on «Отклонить» click', async () => {
    const tx = makeTx('tx-1')
    renderDialog({ tx, queue: [tx] })
    reject('Неверная сумма')
    await waitFor(() =>
      expect(validateTransaction).toHaveBeenCalledWith('tx-1', {
        action: 'reject',
        rejectionReason: 'Неверная сумма',
      }),
    )
  })

  it('calls onAdvance after reject when next tx exists', async () => {
    const tx1 = makeTx('tx-1')
    const tx2 = makeTx('tx-2')
    const { onAdvance } = renderDialog({ tx: tx1, queue: [tx1, tx2] })

    reject('Причина')

    await waitFor(() => expect(onAdvance).toHaveBeenCalledWith(tx2))
  })

  it('calls onClose after reject when last in queue', async () => {
    const tx = makeTx('tx-1')
    const { onAdvance, onClose } = renderDialog({ tx, queue: [tx] })

    reject('Причина')

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(onAdvance).not.toHaveBeenCalled()
  })

  it('invalidates queries on success', async () => {
    const tx = makeTx('tx-1')
    const { invalidate, onClose } = renderDialog({ tx, queue: [tx] })

    confirm()

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['transactions'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['finance-summary'] })
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ['accountant', 'summary'] })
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
      screen.getByText(/Транзакцію буде підтверджено і переведено у статус «Підтверджено»\./),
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
    expect(screen.getByPlaceholderText('Вкажіть причину у разі відмови…')).toBeInTheDocument()
    expect(screen.getByTestId('validate-transaction-cancel')).toHaveTextContent('Скасувати')
  })
})
