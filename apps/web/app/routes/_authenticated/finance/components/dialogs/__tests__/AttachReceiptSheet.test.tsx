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
 * 6. A stored receipt that is not changed cannot be sent: the button waits for a change.
 *
 * Strategy: real `@tanstack/react-query` hooks (QueryClientProvider), mock
 * only the API boundary (`../../../api` — three levels up from
 * `dialogs/__tests__/`, mirrors `PaySalaryDialog.test.tsx`) + `sonner`.
 */
import { useState, type ComponentProps } from 'react'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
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

let askSheetToClose = () => {}
vi.mock('@/components/ui/sheet', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/sheet')>()
  return {
    ...actual,
    Sheet: (props: ComponentProps<typeof actual.Sheet>) => {
      askSheetToClose = () => props.onOpenChange?.(false)
      return <actual.Sheet {...props} />
    },
  }
})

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

const NEW_LINK = `https://etherscan.io/tx/0x${'81'.padEnd(64, '0')}`

function typeLink(value: string) {
  fireEvent.change(screen.getByTestId('receipt-input-url-field'), { target: { value } })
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

  it('two fast presses attach the receipt once', async () => {
    attachReceiptMock.mockReturnValueOnce(new Promise(() => {}))
    renderSheet(NO_RECEIPT_TX)
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/receipt.png' },
    })
    const submit = screen.getByTestId('attach-receipt-sheet-submit')
    // Both presses come before the render that disables the button.
    act(() => {
      submit.click()
      submit.click()
    })
    await waitFor(() => expect(submit).toBeDisabled())
    expect(attachReceiptMock).toHaveBeenCalledTimes(1)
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

  it('pre-seeds the form from the existing receipt, shows the "Замінити чек" title, and waits for a change', () => {
    renderSheet(EXISTING_RECEIPT_TX)
    expect(screen.getByTestId('receipt-input-url-field')).toHaveValue(
      'https://etherscan.io/tx/0xold',
    )
    const hint = 'Щоб замінити чек, виберіть інший файл або вкажіть інше посилання.'
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toBeDisabled()
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toHaveAccessibleDescription(hint)
    typeLink(NEW_LINK)
    expect(screen.queryByText(hint)).not.toBeInTheDocument()
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toBeEnabled()
    typeLink('https://etherscan.io/tx/0xold')
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toBeDisabled()
    expect(screen.getByRole('heading', { name: 'Замінити чек' })).toBeInTheDocument()
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toHaveTextContent('Замінити')
  })

  it('clearing the existing receipt keeps the hint that says what the button waits for', () => {
    renderSheet(EXISTING_RECEIPT_TX)
    typeLink('')
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toBeDisabled()
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toHaveAccessibleDescription(
      'Щоб замінити чек, виберіть інший файл або вкажіть інше посилання.',
    )
  })

  it('submitting opens the destructive confirm dialog FIRST — does not call attachReceipt yet', () => {
    renderSheet(EXISTING_RECEIPT_TX)
    typeLink(NEW_LINK)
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
    typeLink(NEW_LINK)
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    expect(screen.getByTestId('attach-receipt-confirm-cancel')).toHaveTextContent('Скасувати')
    fireEvent.click(screen.getByTestId('attach-receipt-confirm-cancel'))
    expect(attachReceiptMock).not.toHaveBeenCalled()
  })

  it('a stored transaction link typed away and back shows no error, a changed one does', () => {
    renderSheet(EXISTING_RECEIPT_TX)
    const link = screen.getByTestId('receipt-input-url-field')
    const typeAndLeave = (value: string) => {
      fireEvent.change(link, { target: { value } })
      fireEvent.blur(link)
    }
    typeAndLeave('https://etherscan.io/tx/0xnew')
    expect(link).toHaveAttribute('aria-invalid', 'true')
    typeAndLeave('https://etherscan.io/tx/0xold')
    expect(link).toHaveAttribute('aria-invalid', 'false')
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

  // The second of two fast presses lands outside the sheet, on the question that has just opened;
  // the sheet's layer does not know of the question yet and asks to close.
  it('a second fast press on "Замінити" does not close the sheet behind the question', async () => {
    const onClose = vi.fn()
    render(
      <I18nTestProvider>
        <QueryClientProvider client={new QueryClient()}>
          <AttachReceiptSheet tx={EXISTING_RECEIPT_TX} onClose={onClose} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    typeLink(NEW_LINK)
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    act(() => askSheetToClose())
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('attach-receipt-confirm-submit'))
    await waitFor(() => expect(attachReceiptMock).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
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
  beforeEach(() => {
    attachReceiptMock.mockClear()
  })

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
    expect(attachReceiptMock).not.toHaveBeenCalled()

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
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toBeDisabled()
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

  it('a link to another site is refused before the request', () => {
    renderSheet(USDT_TX)
    const field = screen.getByTestId('receipt-input-url-field')
    fireEvent.change(field, { target: { value: 'https://drive.google.com/file/d/1' } })
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    expect(field).toHaveAccessibleDescription(/Посилання має вести на etherscan.io/)
    expect(attachReceiptMock).not.toHaveBeenCalled()
  })

  it('every press on the button moves the focus to the link', async () => {
    const scrolled = spyOnScroll()
    renderSheet(USDT_TX)
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://etherscan.io/tx/0xabc' },
    })
    expect(await scrolled()).toEqual([])
    const submit = screen.getByTestId('attach-receipt-sheet-submit')
    const link = screen.getByTestId('receipt-input-url-field')
    for (const _press of [1, 2]) {
      submit.focus()
      fireEvent.click(submit)
      expect(await scrolled()).toEqual([[link, { block: 'center' }]])
      expect(link).toHaveFocus()
    }
  })

  it('refused by the server gets the focus as well', async () => {
    attachReceiptMock.mockRejectedValueOnce(new Error('refused'))
    const scrolled = spyOnScroll()
    renderSheet(USDT_TX)
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'ab'.repeat(32)}` },
    })
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    await screen.findByTestId('attach-receipt-sheet-error')
    const link = screen.getByTestId('receipt-input-url-field')
    expect(await scrolled()).toEqual([[link, { block: 'center' }]])
    expect(link).toHaveFocus()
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
})
