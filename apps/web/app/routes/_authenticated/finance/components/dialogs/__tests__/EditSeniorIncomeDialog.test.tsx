/**
 * EditSeniorIncomeDialog — MED-2 regression
 * (fix/external-receipt-rendering round 2, security-review PR #470).
 *
 * Same reasoning as AdminEditTransactionDialog: the form pre-fills the tx's
 * EXISTING receipt even when the senior is only resubmitting the amount on a
 * REJECTED row. Without this fix, resending an untouched legacy `http://`
 * receipt on every resubmit would 400 under the now-https-only write schema.
 *
 * Pins:
 * 1. Resubmitting with only the amount changed on a tx with a legacy
 *    http:// receipt succeeds — the payload omits receiptDocumentId/
 *    receiptExternalUrl entirely (undefined = "leave unchanged" server-side).
 * 2. Typing a NEW http:// value DOES include it in the payload.
 *
 * Strategy: real `@tanstack/react-query` hooks, mock `@/context/auth`
 * (mirrors CreateTransactionDialog.usdt-income.test.tsx), `@/lib/axios`
 * (projects fetch) and `../../../api` (the mutation).
 */
import { resetRowWrites } from '../../../row-writes'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { ENTERED_AMOUNTS, enterAmount, expectAmountSent } from '@/test/enter-amount'
import { spyOnScroll } from '@/test/scroll-spy'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: 'senior-1', role: 'SENIOR', displayName: 'Senior Dev' },
    isLoading: false,
    invalidate: vi.fn(),
  }),
}))

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockResolvedValue({ data: [] }),
    post: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

const updateSeniorIncomeMock = vi.fn().mockResolvedValue({})
vi.mock('../../../api', () => ({
  financeApi: {
    updateSeniorIncome: (...args: unknown[]) => updateSeniorIncomeMock(...args),
  },
}))

import { EditSeniorIncomeDialog } from '../EditSeniorIncomeDialog'

const LEGACY_HTTP_TX = {
  id: 'tx-legacy-http-senior',
  type: 'SENIOR_INCOME',
  status: 'REJECTED',
  amount: '500',
  currency: 'USD',
  receiptDocumentId: null,
  receiptExternalUrl: 'http://legacy-partner.example/receipt.jpg',
  notes: null,
  rejectionReason: 'Чек нечитаем',
  projectName: 'AI Platform v2',
} as unknown as TransactionDto

// task-i18n-stage3a (Task 1) blast-radius: `EditSeniorIncomeDialog` renders
// the shared `AmountCurrencyInput` (`components/ui/`), which now calls
// `useLocale()`/`useLingui()` — outside this file's own perimeter
// (`_authenticated/finance/**` migrates in a later wave).
beforeEach(async () => {
  await loadCatalog('uk')
})

function renderDialog(tx: TransactionDto | null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <EditSeniorIncomeDialog tx={tx} onClose={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

describe('EditSeniorIncomeDialog — MED-2: unchanged legacy http:// receipt does not block a resubmit', () => {
  beforeEach(() => {
    updateSeniorIncomeMock.mockClear()
  })

  it('resubmitting with only the amount changed succeeds — receipt fields are omitted from the payload', async () => {
    renderDialog(LEGACY_HTTP_TX)

    const amountInput = screen.getByPlaceholderText('0.00')
    fireEvent.change(amountInput, { target: { value: '600' } })
    fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))

    await waitFor(() => expect(updateSeniorIncomeMock).toHaveBeenCalledTimes(1))
    const [id, payload] = updateSeniorIncomeMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(id).toBe('tx-legacy-http-senior')
    expect(payload.amount).toBe(600)
    expect(payload).not.toHaveProperty('receiptDocumentId')
    expect(payload).not.toHaveProperty('receiptExternalUrl')
  })

  it('typing a NEW http:// receipt value includes it in the payload (server rejects it — schema coverage elsewhere)', async () => {
    renderDialog(LEGACY_HTTP_TX)

    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'http://still-not-https.example/new-receipt.jpg' },
    })
    fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))

    await waitFor(() => expect(updateSeniorIncomeMock).toHaveBeenCalledTimes(1))
    const [, payload] = updateSeniorIncomeMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload.receiptExternalUrl).toBe('http://still-not-https.example/new-receipt.jpg')
  })
})

// task-i18n-stage3d-pr2 (mutation gate, AC10). Title, rejection panel,
// project label, notes label/placeholder, and the cancel button were never
// asserted anywhere — this dialog's two existing tests only inspect the
// mutation payload, never the rendered copy.
describe('EditSeniorIncomeDialog — static labels (mutation-gate coverage)', () => {
  beforeEach(() => {
    updateSeniorIncomeMock.mockClear()
  })

  it('renders title, rejection panel, project name, notes field, and cancel button', () => {
    renderDialog(LEGACY_HTTP_TX)
    expect(screen.getByText('Виправити транзакцію')).toBeInTheDocument()
    expect(screen.getByText('Виправлення транзакції')).toBeInTheDocument()
    expect(screen.getByTestId('edit-senior-income-resubmit')).toHaveTextContent(
      'Надіслати повторно',
    )
    expect(screen.getByText('Причина відмови:')).toBeInTheDocument()
    expect(screen.getByTestId('edit-senior-income-rejection-reason')).toHaveTextContent(
      'Чек нечитаем',
    )
    expect(screen.getByText('Проєкт')).toBeInTheDocument()
    expect(screen.getByText('AI Platform v2')).toBeInTheDocument()
    expect(screen.getByText('Примітки')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Додаткова інформація…')).toBeInTheDocument()
    expect(screen.getByTestId('edit-senior-income-cancel')).toHaveTextContent('Скасувати')
  })

  it('an invalid (zero) amount surfaces the localised error, not a raw exception', async () => {
    renderDialog(LEGACY_HTTP_TX)
    const amountInput = screen.getByPlaceholderText('0.00')
    fireEvent.change(amountInput, { target: { value: '0' } })
    fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
    expect(await screen.findByText('Вкажіть коректну суму')).toBeInTheDocument()
    expect(updateSeniorIncomeMock).not.toHaveBeenCalled()
  })
})

describe('EditSeniorIncomeDialog — a malformed transaction link', () => {
  const MALFORMED = 'https://etherscan.io/tx/0xabc'
  const type = (value: string) =>
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), { target: { value } })

  beforeEach(() => {
    updateSeniorIncomeMock.mockClear()
  })

  // The field is still focused here: no blur has judged the value yet.
  it('is refused on a click: the error is announced under the field and nothing is sent', async () => {
    renderDialog(LEGACY_HTTP_TX)
    const field = screen.getByTestId('receipt-input-url-field')
    type(MALFORMED)
    expect(screen.queryByTestId('receipt-input-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('edit-senior-income-resubmit')).toBeEnabled()

    fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
    expect(screen.getByRole('alert')).toHaveTextContent(/Вкажіть повне посилання на транзакцію/)
    expect(field).toHaveAccessibleDescription(/Вкажіть повне посилання на транзакцію/)
    expect(field).toBeInvalid()
    // A request would leave on a later tick.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(updateSeniorIncomeMock).not.toHaveBeenCalled()
    expect(screen.getByTestId('edit-senior-income-resubmit')).toBeEnabled()

    const fixed = `https://etherscan.io/tx/0x${'ab'.repeat(32)}`
    type(fixed)
    expect(screen.queryByTestId('receipt-input-error')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
    await waitFor(() => expect(updateSeniorIncomeMock).toHaveBeenCalledTimes(1))
    expect(updateSeniorIncomeMock.mock.calls[0]?.[1]).toMatchObject({ receiptExternalUrl: fixed })
  })

  it('every press on the button brings the error into view, leaving the field does not', async () => {
    const scrolled = spyOnScroll()
    renderDialog(LEGACY_HTTP_TX)
    type(MALFORMED)
    fireEvent.blur(screen.getByTestId('receipt-input-url-field'))
    expect(await scrolled()).toEqual([])

    for (const _press of [1, 2]) {
      fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
      expect(await scrolled()).toEqual([[screen.getByRole('alert'), { block: 'nearest' }]])
    }

    type(`https://etherscan.io/tx/0x${'ab'.repeat(32)}`)
    fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
    await waitFor(() => expect(updateSeniorIncomeMock).toHaveBeenCalledTimes(1))
    expect(await scrolled()).toEqual([])
  })

  it.each(['0', ''])(
    'does not scroll past an amount of "%s", which is reported first',
    async (amount) => {
      const scrolled = spyOnScroll()
      renderDialog(LEGACY_HTTP_TX)
      fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: amount } })
      type(MALFORMED)
      fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
      expect(await screen.findByText('Вкажіть коректну суму')).toBeInTheDocument()
      expect(await scrolled()).toEqual([[screen.getByPlaceholderText('0.00'), { block: 'center' }]])
      expect(screen.queryByTestId('receipt-input-error')).not.toBeInTheDocument()
      expect(updateSeniorIncomeMock).not.toHaveBeenCalled()
    },
  )

  it('does not break the dialog when it closes with the error on screen', () => {
    const { rerender } = renderDialog(LEGACY_HTTP_TX)
    type(MALFORMED)
    fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
    expect(screen.getByRole('alert')).toBeInTheDocument()

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <EditSeniorIncomeDialog tx={null} onClose={() => {}} />
      </QueryClientProvider>,
    )
    expect(screen.queryByTestId('edit-senior-income-resubmit')).not.toBeInTheDocument()
  })

  it('that is stored and untouched does not stop an edit of another field', async () => {
    renderDialog({ ...LEGACY_HTTP_TX, receiptExternalUrl: MALFORMED })
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '600' } })
    fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
    await waitFor(() => expect(updateSeniorIncomeMock).toHaveBeenCalledTimes(1))
    expect(updateSeniorIncomeMock.mock.calls[0]?.[1]).not.toHaveProperty('receiptExternalUrl')
  })
})

it.each(ENTERED_AMOUNTS)('the amount %s, %s: sends %s', async (text, how, sent) => {
  updateSeniorIncomeMock.mockClear()
  renderDialog(LEGACY_HTTP_TX)
  await enterAmount(screen.getByPlaceholderText('0.00'), text, how)
  fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
  await expectAmountSent(updateSeniorIncomeMock, 'amount', sent)
})

describe('EditSeniorIncomeDialog — a refused amount', () => {
  beforeEach(() => {
    updateSeniorIncomeMock.mockClear()
  })

  it.each([
    ['', 'Вкажіть коректну суму'],
    ['600000', 'Сума не може перевищувати 500 000'],
    ['1.1234567', 'Не більше 6 знаків після крапки. Інакше суму буде округлено'],
  ])(
    '"%s" is refused on its field, and the error goes with the first edit',
    async (text, message) => {
      renderDialog(LEGACY_HTTP_TX)
      const amount = screen.getByPlaceholderText('0.00')
      fireEvent.change(amount, { target: { value: text } })
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()

      fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
      expect(screen.getByRole('alert')).toHaveTextContent(message)
      expect(amount).toHaveAccessibleDescription(message)
      await waitFor(() => expect(amount).toHaveFocus())
      expect(updateSeniorIncomeMock).not.toHaveBeenCalled()

      fireEvent.change(amount, { target: { value: '500000' } })
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
      await waitFor(() => expect(updateSeniorIncomeMock).toHaveBeenCalledTimes(1))
      expect(updateSeniorIncomeMock.mock.calls[0]?.[1]).toMatchObject({ amount: 500000 })
    },
  )
})

describe('EditSeniorIncomeDialog — notes and outcomes (mutation round 4)', () => {
  function renderWith(tx: TransactionDto, onClose = vi.fn()) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <EditSeniorIncomeDialog tx={tx} onClose={onClose} />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    return onClose
  }
  const resubmit = () => {
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '600' } })
    fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
  }
  beforeEach(() => {
    updateSeniorIncomeMock.mockReset()
    resetRowWrites()
  })

  it('sends the stored notes, and null for none', async () => {
    updateSeniorIncomeMock.mockResolvedValue({})
    renderWith({ ...LEGACY_HTTP_TX, notes: 'примітка' } as unknown as TransactionDto)
    resubmit()
    await waitFor(() => expect(updateSeniorIncomeMock).toHaveBeenCalledTimes(1))
    expect(
      (updateSeniorIncomeMock.mock.calls[0] as [string, Record<string, unknown>])[1].notes,
    ).toBe('примітка')
  })

  it('no notes go as null', async () => {
    updateSeniorIncomeMock.mockResolvedValue({})
    renderWith({ ...LEGACY_HTTP_TX, notes: null } as unknown as TransactionDto)
    resubmit()
    await waitFor(() => expect(updateSeniorIncomeMock).toHaveBeenCalledTimes(1))
    expect(
      (updateSeniorIncomeMock.mock.calls[0] as [string, Record<string, unknown>])[1].notes,
    ).toBeNull()
  })

  it('an unknown outcome closes the dialog', async () => {
    updateSeniorIncomeMock.mockRejectedValue(
      Object.assign(new Error('x'), { response: { status: 504 } }),
    )
    const onClose = renderWith(LEGACY_HTTP_TX as unknown as TransactionDto)
    resubmit()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('no error before a failure; a definite failure shows the resolved message', async () => {
    const err = Object.assign(new Error('Сервер відмовив'), {
      response: {
        status: 400,
        data: { statusCode: 400, code: 'GENERIC', message: 'Сервер відмовив' },
      },
    })
    updateSeniorIncomeMock.mockRejectedValue(err)
    const onClose = renderWith(LEGACY_HTTP_TX as unknown as TransactionDto)
    expect(screen.queryByText(getApiErrorMessage(null))).toBeNull()
    resubmit()
    expect(await screen.findByText(getApiErrorMessage(err))).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('an uploaded receipt is sent only when it changed', () => {
  const WITH_DOC = { ...LEGACY_HTTP_TX, receiptDocumentId: 'doc-1', receiptExternalUrl: null }
  beforeEach(() => {
    updateSeniorIncomeMock.mockClear()
  })
  async function save() {
    fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
    await waitFor(() => expect(updateSeniorIncomeMock).toHaveBeenCalledTimes(1))
    return updateSeniorIncomeMock.mock.calls[0]?.[1] as Record<string, unknown>
  }
  it('untouched: both fields are omitted', async () => {
    renderDialog(WITH_DOC)
    const payload = await save()
    expect(payload).not.toHaveProperty('receiptDocumentId')
    expect(payload).not.toHaveProperty('receiptExternalUrl')
  })
  it('taken away by the switch to «link»: both fields are cleared', async () => {
    renderDialog(WITH_DOC)
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    expect(await save()).toMatchObject({ receiptDocumentId: null, receiptExternalUrl: null })
  })
})
