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

  it('an invalid (zero) amount surfaces the localised "Некоректна сума" error, not a raw exception', async () => {
    renderDialog(LEGACY_HTTP_TX)
    const amountInput = screen.getByPlaceholderText('0.00')
    fireEvent.change(amountInput, { target: { value: '0' } })
    fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
    expect(await screen.findByText('Некоректна сума')).toBeInTheDocument()
    expect(updateSeniorIncomeMock).not.toHaveBeenCalled()
  })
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
