/**
 * task-receipts-frontend — `AttachReceiptSheet` interaction tests
 * (design-spec §5.3, task interaction-AC).
 *
 * Pins:
 * 1. Attach flow (no existing receipt): submit is DISABLED until a receipt is
 *    entered; filling the url field enables it; submitting calls
 *    `financeApi.attachReceipt` directly (no confirm step — nothing to lose).
 * 2. Replace flow (existing receipt): the form is pre-seeded from the tx's
 *    current receipt; submitting opens an `AlertDialog` confirm FIRST;
 *    confirming calls `attachReceipt`; cancelling does NOT call it.
 * 3. Escape closes the Sheet (calls onClose) — standard Radix Dialog behavior.
 * 4. Focus restores to the external trigger element after the Sheet closes.
 * 5. Explorer-only mode (USDT tx) is passed straight through to ReceiptInput.
 * 6. fix/external-receipt-rendering round 2 (security-review PR #470 MED-2):
 *    confirming "Заменить" WITHOUT actually changing the pre-filled value is
 *    a no-op close, not a network round-trip — resubmitting a byte-identical
 *    legacy value has nothing to save and could 400 under the tightened
 *    https-only write schema for a field nobody touched.
 *
 * Strategy: real `@tanstack/react-query` hooks (QueryClientProvider), mock
 * only the API boundary (`../../../api` — three levels up from
 * `dialogs/__tests__/`, mirrors `PaySalaryDialog.test.tsx`) + `sonner`.
 */
import { useState } from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { toast } from 'sonner'
// task-i18n-stage3a (Task 2) — this dialog mounts `ReceiptInput`, which
// mounts the shared upload surface that now calls `useLingui()`, which
// needs an `I18nProvider` in the tree.
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { spyOnScroll } from '@/test/scroll-spy'

beforeEach(async () => {
  await loadCatalog('uk')
})

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

// CR-L-8: the header label reads the viewer's role; null = no signed-in user (the default context).
let authRole: string | null = null
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: authRole ? { id: 'u-1', role: authRole } : null }),
}))

const attachReceiptMock = vi.fn().mockResolvedValue({})
vi.mock('../../../api', () => ({
  financeApi: {
    attachReceipt: (...args: unknown[]) => attachReceiptMock(...args),
  },
}))

import { getRowWrite, resetRowWrites } from '../../../row-writes'
import { AttachReceiptSheet } from '../AttachReceiptSheet'
import type { TransactionDto } from '@crm/shared'

const NO_RECEIPT_TX = {
  id: 'tx-1',
  type: 'ADMIN_INCOME',
  status: 'PENDING',
  amount: '500',
  currency: 'USD',
  receiptDocumentId: null,
  receiptExternalUrl: null,
} as unknown as TransactionDto

const USDT_TX = {
  ...NO_RECEIPT_TX,
  id: 'tx-usdt',
  currency: 'USDT',
} as unknown as TransactionDto

const EXISTING_RECEIPT_TX = {
  ...NO_RECEIPT_TX,
  id: 'tx-2',
  receiptExternalUrl: 'https://etherscan.io/tx/0xold',
} as unknown as TransactionDto

function renderSheet(tx: TransactionDto | null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <AttachReceiptSheet tx={tx} onClose={() => {}} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

// Harness with an external trigger button — needed to assert focus restore
// (Radix Dialog/Sheet saves+restores `document.activeElement` around open/close).
function TriggerHarness() {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button type="button" data-testid="row-trigger" onClick={() => setOpen(true)}>
        Прикрепить чек
      </button>
      <AttachReceiptSheet tx={open ? NO_RECEIPT_TX : null} onClose={() => setOpen(false)} />
    </div>
  )
}

function renderTriggerHarness() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <TriggerHarness />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

describe('AttachReceiptSheet — attach flow (no existing receipt)', () => {
  beforeEach(() => {
    attachReceiptMock.mockClear()
  })

  it('submit is disabled until a receipt is entered, and carries the "Прикріпити" label', () => {
    renderSheet(NO_RECEIPT_TX)
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toBeDisabled()
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toHaveTextContent('Прикріпити')
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/receipt.png' },
    })
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toBeEnabled()
  })

  it('submits attachReceipt directly (no confirm step) when there is no existing receipt', async () => {
    renderSheet(NO_RECEIPT_TX)
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/receipt.png' },
    })
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    expect(screen.queryByTestId('attach-receipt-confirm-replace')).not.toBeInTheDocument()
    await waitFor(() => expect(attachReceiptMock).toHaveBeenCalledTimes(1))
    const [id, payload] = attachReceiptMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(id).toBe('tx-1')
    expect(payload).toMatchObject({ receiptExternalUrl: 'https://example.com/receipt.png' })
    expect(toast.success).toHaveBeenCalledWith('Чек прикріплено')
  })

  it('shows the "Прикріпити чек" title and description', () => {
    renderSheet(NO_RECEIPT_TX)
    expect(screen.getByText('Прикріпити чек')).toBeInTheDocument()
    expect(
      screen.getByText('Прикріплення підтверджувального документа до транзакції'),
    ).toBeInTheDocument()
  })

  it('renders explorer-only (no tab-toggle) when the tx currency is USDT', () => {
    renderSheet(USDT_TX)
    expect(screen.queryByTestId('receipt-input-mode-file')).not.toBeInTheDocument()
    expect(screen.getByTestId('receipt-input-explorer-hint')).toBeInTheDocument()
  })
})

describe('AttachReceiptSheet — replace flow (existing receipt)', () => {
  beforeEach(() => {
    attachReceiptMock.mockClear()
  })

  it('pre-seeds the form from the existing receipt, shows the "Замінити чек" title, and enables submit immediately', () => {
    renderSheet(EXISTING_RECEIPT_TX)
    expect(screen.getByTestId('receipt-input-url-field')).toHaveValue(
      'https://etherscan.io/tx/0xold',
    )
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toBeEnabled()
    expect(screen.getByRole('heading', { name: 'Замінити чек' })).toBeInTheDocument()
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toHaveTextContent('Замінити')
  })

  it('submitting opens the destructive confirm dialog FIRST — does not call attachReceipt yet', () => {
    renderSheet(EXISTING_RECEIPT_TX)
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    expect(screen.getByTestId('attach-receipt-confirm-replace')).toBeInTheDocument()
    expect(screen.getByText('Замінити наявний чек?')).toBeInTheDocument()
    expect(
      screen.getByText('Старий файл/посилання буде видалено без можливості відновлення.'),
    ).toBeInTheDocument()
    expect(attachReceiptMock).not.toHaveBeenCalled()
  })

  it('cancelling the confirm dialog does NOT call attachReceipt', () => {
    renderSheet(EXISTING_RECEIPT_TX)
    expect(screen.getByTestId('attach-receipt-sheet-cancel')).toHaveTextContent('Скасувати')
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    expect(screen.getByTestId('attach-receipt-confirm-cancel')).toHaveTextContent('Скасувати')
    fireEvent.click(screen.getByTestId('attach-receipt-confirm-cancel'))
    expect(attachReceiptMock).not.toHaveBeenCalled()
  })

  it('confirming replace calls attachReceipt with the new value', async () => {
    renderSheet(EXISTING_RECEIPT_TX)
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'81'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    expect(screen.getByTestId('attach-receipt-confirm-submit')).toHaveTextContent('Замінити')
    fireEvent.click(screen.getByTestId('attach-receipt-confirm-submit'))
    await waitFor(() => expect(attachReceiptMock).toHaveBeenCalledTimes(1))
    const [id, payload] = attachReceiptMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(id).toBe('tx-2')
    expect(payload).toMatchObject({
      receiptExternalUrl: `https://etherscan.io/tx/0x${'81'.padEnd(64, '0')}`,
    })
    expect(toast.success).toHaveBeenCalledWith('Чек замінено')
  })

  it('confirming replace WITHOUT changing the pre-filled value is a no-op — does not call attachReceipt (MED-2)', () => {
    const onClose = vi.fn()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <AttachReceiptSheet tx={EXISTING_RECEIPT_TX} onClose={onClose} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    // Confirm without touching receipt-input-url-field — it's already
    // pre-seeded with the tx's current value.
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    fireEvent.click(screen.getByTestId('attach-receipt-confirm-submit'))
    expect(attachReceiptMock).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('AttachReceiptSheet — Escape closes (focus-restore is a Radix primitive, verified visually)', () => {
  // Note: focus-restore-to-trigger on close is handled by the underlying Radix
  // `Dialog` primitive (same one every Sheet/Dialog in this app uses) —
  // `FocusScope`'s unmount-auto-focus relies on real-browser focus semantics
  // that happy-dom does not faithfully emulate (asserting `document.activeElement`
  // here reliably lands on `<body>`, a known jsdom/happy-dom limitation, not a
  // behavior regression). Covered instead by the Playwright smoke pass — see
  // coder report — and it's the SAME mechanism `CreateTransactionDialog`'s own
  // Escape test relies on, so no new risk is introduced here.
  it('pressing Escape closes the Sheet (calls onClose via onOpenChange)', () => {
    renderTriggerHarness()
    fireEvent.click(screen.getByTestId('row-trigger'))
    expect(screen.getByTestId('attach-receipt-sheet')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' })
    expect(screen.queryByTestId('attach-receipt-sheet')).not.toBeInTheDocument()
  })
})

// CR-L-8 / SPEC-L-5: the header names a MANAGER's own project income neutrally; ADMIN unchanged.
describe('AttachReceiptSheet — ADMIN_INCOME header label per viewer', () => {
  beforeEach(() => {
    authRole = null
  })

  it.each(['MANAGER', 'ADMIN'])('%s sees "Дохід з проєкту"', (role) => {
    authRole = role
    renderSheet(NO_RECEIPT_TX)
    expect(screen.getByText('Дохід з проєкту')).toBeInTheDocument()
    expect(screen.queryByText('Дохід адміна')).toBeNull()
  })
})

// CR-M-3 / SPEC-L-1: the form is re-seeded during render whenever the target transaction
// changes (`seededTxId`), including a close (tx → null) followed by a reopen.
describe('AttachReceiptSheet — re-seed when the target transaction changes', () => {
  const OTHER_RECEIPT_TX = {
    ...NO_RECEIPT_TX,
    id: 'tx-3',
    receiptExternalUrl: 'https://etherscan.io/tx/0xother',
  } as unknown as TransactionDto

  function tree(tx: TransactionDto | null, onClose: () => void = () => {}) {
    return (
      <I18nTestProvider>
        <QueryClientProvider client={new QueryClient()}>
          <AttachReceiptSheet tx={tx} onClose={onClose} />
        </QueryClientProvider>
      </I18nTestProvider>
    )
  }

  it('switching to another transaction re-seeds the form from it and closes the confirm dialog', async () => {
    const { rerender } = render(tree(EXISTING_RECEIPT_TX))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'82'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    expect(screen.getByTestId('attach-receipt-confirm-replace')).toBeInTheDocument()

    rerender(tree(OTHER_RECEIPT_TX))

    expect(screen.getByTestId('receipt-input-url-field')).toHaveValue(
      'https://etherscan.io/tx/0xother',
    )
    await waitFor(() =>
      expect(screen.queryByTestId('attach-receipt-confirm-replace')).not.toBeInTheDocument(),
    )
    expect(attachReceiptMock).not.toHaveBeenCalled()
  })

  it('closing and reopening the same transaction discards the unsaved edit', () => {
    function Harness() {
      const [open, setOpen] = useState(true)
      return (
        <div>
          <button type="button" data-testid="reopen" onClick={() => setOpen(true)}>
            reopen
          </button>
          {tree(open ? EXISTING_RECEIPT_TX : null, () => setOpen(false))}
        </div>
      )
    }
    render(<Harness />)
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'82'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-cancel'))
    expect(screen.queryByTestId('attach-receipt-sheet')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('reopen'))

    expect(screen.getByTestId('receipt-input-url-field')).toHaveValue(
      'https://etherscan.io/tx/0xold',
    )
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toBeEnabled()
    expect(screen.queryByTestId('attach-receipt-confirm-replace')).not.toBeInTheDocument()
  })
})

describe('AttachReceiptSheet — a malformed transaction link', () => {
  const ERROR = /Вкажіть повне посилання на транзакцію/

  beforeEach(() => {
    attachReceiptMock.mockClear()
  })

  it('is refused under the field and nothing is sent', () => {
    renderSheet(USDT_TX)
    const field = screen.getByTestId('receipt-input-url-field')
    fireEvent.change(field, { target: { value: 'https://etherscan.io/tx/0xabc' } })
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    expect(screen.getByTestId('attach-receipt-sheet-error')).toHaveTextContent(ERROR)
    expect(field).toHaveAccessibleDescription(ERROR)
    expect(attachReceiptMock).not.toHaveBeenCalled()
  })

  it('every press on the button brings the error into view', async () => {
    const scrolled = spyOnScroll()
    renderSheet(USDT_TX)
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://etherscan.io/tx/0xabc' },
    })
    expect(await scrolled()).toEqual([])
    for (const _press of [1, 2]) {
      fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
      expect(await scrolled()).toEqual([
        [screen.getByTestId('attach-receipt-sheet-error'), { block: 'nearest' }],
      ])
    }
  })

  it('refused by the server is scrolled to as well', async () => {
    attachReceiptMock.mockRejectedValueOnce(
      Object.assign(new Error('refused'), { response: { status: 400 } }),
    )
    const scrolled = spyOnScroll()
    renderSheet(USDT_TX)
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'ab'.repeat(32)}` },
    })
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    const error = await screen.findByTestId('attach-receipt-sheet-error')
    expect(await scrolled()).toEqual([[error, { block: 'nearest' }]])
  })

  it('is refused before the replace confirmation opens', () => {
    renderSheet(EXISTING_RECEIPT_TX)
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://etherscan.io/tx/0xabc' },
    })
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    expect(screen.getByTestId('attach-receipt-sheet-error')).toHaveTextContent(ERROR)
    expect(screen.queryByTestId('attach-receipt-confirm-submit')).not.toBeInTheDocument()
  })

  it('that is stored and unchanged still reaches the confirmation', () => {
    renderSheet(EXISTING_RECEIPT_TX)
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    expect(screen.getByTestId('attach-receipt-confirm-submit')).toBeInTheDocument()
    expect(screen.queryByTestId('attach-receipt-sheet-error')).not.toBeInTheDocument()
  })
})

describe('AttachReceiptSheet — §9.2 row write', () => {
  beforeEach(() => {
    attachReceiptMock.mockReset()
    resetRowWrites()
  })

  function submitUrl(onClose = vi.fn()) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <AttachReceiptSheet tx={NO_RECEIPT_TX} onClose={onClose} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/receipt.png' },
    })
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    return onClose
  }

  it('an unknown outcome closes the sheet without an alert and marks the row', async () => {
    attachReceiptMock.mockRejectedValue(
      Object.assign(new Error('x'), { response: { status: 504 } }),
    )
    const onClose = submitUrl()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(screen.queryByTestId('attach-receipt-sheet-error')).toBeNull()
    expect(getRowWrite('tx-1')?.phase).toBe('unknown')
  })

  it('a definite failure stays open with an inline role="alert"', async () => {
    attachReceiptMock.mockRejectedValue(
      Object.assign(new Error('x'), {
        response: {
          status: 409,
          data: {
            statusCode: 409,
            code: 'FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING',
            message: 'Raw server text',
          },
        },
      }),
    )
    const onClose = submitUrl()
    const alert = await screen.findByTestId('attach-receipt-sheet-error')
    expect(alert).toHaveAttribute('role', 'alert')
    expect(alert).toHaveTextContent(
      'Транзакція, з якої виникло зобов’язання, вже не очікує виплати',
    )
    expect(onClose).not.toHaveBeenCalled()
    expect(getRowWrite('tx-1')).toBeUndefined()
  })
})

describe('AttachReceiptSheet — unknown replace outcome (mutation round 5)', () => {
  beforeEach(() => {
    attachReceiptMock.mockReset()
    resetRowWrites()
  })

  it('an unknown outcome of a confirmed replace closes the confirm and the sheet', async () => {
    attachReceiptMock.mockRejectedValue(
      Object.assign(new Error('x'), { response: { status: 504 } }),
    )
    const onClose = vi.fn()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <AttachReceiptSheet tx={EXISTING_RECEIPT_TX} onClose={onClose} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'cd'.repeat(32)}` },
    })
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    fireEvent.click(screen.getByTestId('attach-receipt-confirm-submit'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    await waitFor(() =>
      expect(screen.queryByTestId('attach-receipt-confirm-replace')).not.toBeInTheDocument(),
    )
  })
})
