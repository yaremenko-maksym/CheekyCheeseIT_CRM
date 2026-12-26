/** §9.2 dialog side of a row write: definite failure keeps the dialog, unknown closes it. */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { getRowWrite, resetRowWrites, trackRowWrite } from '../../row-writes'

const { deleteTransaction, restoreTransaction } = vi.hoisted(() => ({
  deleteTransaction: vi.fn(),
  restoreTransaction: vi.fn(),
}))
vi.mock('@/routes/_authenticated/finance/api', () => ({
  financeApi: { deleteTransaction, restoreTransaction },
}))

import { DeleteTransactionDialog } from '../dialogs/DeleteTransactionDialog'
import { RestoreTransactionDialog } from '../dialogs/RestoreTransactionDialog'

beforeAll(async () => {
  await loadCatalog('uk')
})

const tx = {
  id: 'tx-9',
  type: 'EXPENSE',
  status: 'PAID',
  amount: '10',
  currency: 'USD',
  deletedAt: null,
  deletionReason: 'old',
} as unknown as TransactionDto

const LOCALIZED = 'Транзакція, з якої виникло зобов’язання, вже не очікує виплати'
// The person reads the localized text of the code, never the raw server text (#1731).
const httpErr = (
  status: number,
  data: unknown = {
    statusCode: 409,
    code: 'FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING',
    message: 'Raw server text',
  },
) => Object.assign(new Error('x'), { response: { status, data } })

function wrap(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: 0 } } })
  return render(
    <QueryClientProvider client={qc}>
      <I18nTestProvider>{ui}</I18nTestProvider>
    </QueryClientProvider>,
  )
}

function submitDelete() {
  fireEvent.change(screen.getByTestId('delete-tx-reason-input'), { target: { value: 'дубль' } })
  fireEvent.click(screen.getByTestId('delete-tx-confirm-button'))
}

beforeEach(() => {
  resetRowWrites()
  deleteTransaction.mockReset()
  restoreTransaction.mockReset()
})

describe('DeleteTransactionDialog row write', () => {
  it('a definite failure keeps the dialog and its reason, with an alert', async () => {
    deleteTransaction.mockRejectedValue(httpErr(403))
    const onClose = vi.fn()
    wrap(<DeleteTransactionDialog tx={tx} onClose={onClose} />)
    submitDelete()
    expect(await screen.findByRole('alert')).toHaveTextContent(LOCALIZED)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('delete-tx-reason-input')).toHaveValue('дубль')
    expect(getRowWrite('tx-9')).toBeUndefined()
  })

  it('an unknown outcome closes the dialog and marks the row', async () => {
    deleteTransaction.mockRejectedValue(httpErr(504))
    const onClose = vi.fn()
    wrap(<DeleteTransactionDialog tx={tx} onClose={onClose} />)
    submitDelete()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(getRowWrite('tx-9')?.phase).toBe('unknown')
  })

  it('offline: nothing is sent, the definite offline alert shows', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    wrap(<DeleteTransactionDialog tx={tx} onClose={vi.fn()} />)
    submitDelete()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Немає з’єднання. Нічого не змінено, дані у формі залишились.',
    )
    expect(deleteTransaction).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })
  it('SOL3-H-1: offline as TanStack sees it, the write is refused and never replayed on reconnect', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    onlineManager.setOnline(false)
    try {
      deleteTransaction.mockResolvedValue({})
      wrap(<DeleteTransactionDialog tx={tx} onClose={vi.fn()} />)
      submitDelete()
      expect(await screen.findByRole('alert')).toHaveTextContent('Немає з’єднання')
    } finally {
      vi.restoreAllMocks()
      onlineManager.setOnline(true)
    }
    await new Promise((r) => setTimeout(r, 20))
    expect(deleteTransaction).not.toHaveBeenCalled()
  })
})

describe('SOL3-M-1 / M-2: a dialog opened for a held row (dashboard, validate queue)', () => {
  it('refuses the submit with the hold reason and sends nothing', async () => {
    await trackRowWrite(tx, () => Promise.reject(httpErr(504))).catch(() => undefined)
    const onClose = vi.fn()
    wrap(<DeleteTransactionDialog tx={tx} onClose={onClose} />)
    submitDelete()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Недоступно: результат попередньої дії ще невідомий',
    )
    expect(deleteTransaction).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(getRowWrite('tx-9')?.phase).toBe('unknown')
  })
})

describe('RestoreTransactionDialog row write', () => {
  it('an unknown outcome closes the dialog and marks the row', async () => {
    restoreTransaction.mockRejectedValue(httpErr(502))
    const onClose = vi.fn()
    wrap(
      <RestoreTransactionDialog
        tx={{ ...tx, deletedAt: '2026-12-01' } as TransactionDto}
        onClose={onClose}
      />,
    )
    fireEvent.change(screen.getByTestId('restore-tx-reason-input'), {
      target: { value: 'помилка' },
    })
    fireEvent.click(screen.getByTestId('restore-tx-confirm-button'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(getRowWrite('tx-9')).toMatchObject({ phase: 'unknown', prevKey: 'PAID|d' })
  })

  it('a definite failure shows the alert', async () => {
    restoreTransaction.mockRejectedValue(httpErr(400))
    wrap(
      <RestoreTransactionDialog
        tx={{ ...tx, deletedAt: '2026-12-01' } as TransactionDto}
        onClose={vi.fn()}
      />,
    )
    fireEvent.change(screen.getByTestId('restore-tx-reason-input'), {
      target: { value: 'помилка' },
    })
    fireEvent.click(screen.getByTestId('restore-tx-confirm-button'))
    expect(await screen.findByRole('alert')).toHaveTextContent(LOCALIZED)
  })
})
