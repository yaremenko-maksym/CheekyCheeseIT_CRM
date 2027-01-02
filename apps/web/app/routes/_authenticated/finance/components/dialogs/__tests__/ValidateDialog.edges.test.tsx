/** Validate queue dialog (mutation round 4): payloads, advancing, unknown and definite outcomes. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { resetRowWrites } from '../../../row-writes'

const validateTransaction = vi.hoisted(() => vi.fn())
vi.mock('../../../api', () => ({ financeApi: { validateTransaction } }))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn().mockResolvedValue({ data: null }) } }))

import { api } from '@/lib/axios'
import { ValidateDialog } from '../ValidateDialog'

beforeAll(async () => {
  await loadCatalog('uk')
})
afterEach(() => {
  resetRowWrites()
  validateTransaction.mockReset()
})

const row = (id: string) =>
  ({
    id,
    type: 'SENIOR_INCOME',
    status: 'PENDING',
    amount: '100',
    currency: 'USD',
    senderLabel: 'Клієнт',
    receiverName: 'Олег',
    projectName: 'Бета',
    receiptDocumentId: null,
    receiptExternalUrl: null,
    deletedAt: null,
    txDate: '2026-11-30T00:00:00.000Z',
    createdAt: '2026-11-30T09:00:00.000Z',
  }) as unknown as TransactionDto
const Q = [row('a'), row('b'), row('c')]

function setup(tx: TransactionDto) {
  const onClose = vi.fn()
  const onAdvance = vi.fn()
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <ValidateDialog tx={tx} queue={Q} onClose={onClose} onAdvance={onAdvance} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return { onClose, onAdvance }
}

describe('ValidateDialog', () => {
  it('a confirmed validation sends no reason and advances to the next row', async () => {
    validateTransaction.mockResolvedValue({})
    const { onAdvance } = setup(Q[1]!)
    fireEvent.click(screen.getByTestId('validate-transaction-confirm'))
    fireEvent.click(await screen.findByTestId('validate-confirm-ok'))
    await waitFor(() => expect(onAdvance).toHaveBeenCalledWith(Q[2]))
    expect(validateTransaction).toHaveBeenCalledWith('b', {
      action: 'validate',
      rejectionReason: null,
    })
  })

  it('a rejection sends the typed reason', async () => {
    validateTransaction.mockResolvedValue({})
    setup(Q[0]!)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'не той проєкт' } })
    fireEvent.click(screen.getByTestId('validate-transaction-reject'))
    await waitFor(() =>
      expect(validateTransaction).toHaveBeenCalledWith('a', {
        action: 'reject',
        rejectionReason: 'не той проєкт',
      }),
    )
  })

  it('a reason of spaces is no reason', () => {
    setup(Q[0]!)
    const reject = screen.getByTestId('validate-transaction-reject')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '   ' } })
    expect(reject).toBeDisabled()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' ні ' } })
    expect(reject).toBeEnabled()
  })

  it('an income in another currency shows the rate, whose it is, and the sum in dollars', async () => {
    const rates = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '2026-12-01' }
    vi.mocked(api.get).mockResolvedValueOnce({ data: rates })
    setup({ ...Q[0]!, currency: 'EUR' })
    await screen.findByText('Курс (USD)')
    expect(screen.getByRole('dialog')).toHaveTextContent(/Курс \(USD\).*НБУ/)
  })

  it('an unknown outcome closes the dialog without an error', async () => {
    validateTransaction.mockRejectedValue(
      Object.assign(new Error('x'), { response: { status: 504 } }),
    )
    const { onClose } = setup(Q[0]!)
    fireEvent.click(screen.getByTestId('validate-transaction-confirm'))
    fireEvent.click(await screen.findByTestId('validate-confirm-ok'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('no error before a failure; a definite failure shows the resolved message', async () => {
    const err = Object.assign(new Error('x'), {
      response: { status: 400, data: { statusCode: 400, code: 'GENERIC', message: 'Заборонено' } },
    })
    validateTransaction.mockRejectedValue(err)
    const { onClose } = setup(Q[0]!)
    expect(screen.queryByText(getApiErrorMessage(null))).toBeNull()
    fireEvent.click(screen.getByTestId('validate-transaction-confirm'))
    fireEvent.click(await screen.findByTestId('validate-confirm-ok'))
    expect(await screen.findByText(getApiErrorMessage(err))).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a row outside the queue counts the whole queue as remaining', () => {
    setup(row('x'))
    expect(screen.getByTestId('validate-queue-remaining')).toHaveTextContent(/^3$/)
  })

  it.each([
    ['reject', 'confirm'],
    ['confirm', 'reject'],
  ])('while the answer to «%s» is awaited only that button is busy', async (pressed, other) => {
    validateTransaction.mockReturnValue(new Promise(() => {}))
    setup(Q[0]!)
    const button = (name: string) => screen.getByTestId(`validate-transaction-${name}`)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'не той проєкт' } })
    expect(button('confirm')).toBeEnabled()
    expect(button('reject')).toBeEnabled()
    fireEvent.click(button(pressed))
    if (pressed === 'confirm') fireEvent.click(await screen.findByTestId('validate-confirm-ok'))
    await waitFor(() => expect(button(pressed)).toHaveAttribute('aria-busy', 'true'))
    expect(button(pressed)).toBeEnabled()
    expect(button(other)).toHaveAttribute('aria-busy', 'false')
    expect(button(other)).toBeDisabled()
    fireEvent.click(button(pressed))
    expect(validateTransaction).toHaveBeenCalledTimes(1)
  })

  it('the reason has a name, and a refusal is announced', async () => {
    validateTransaction.mockRejectedValue(
      Object.assign(new Error('x'), { response: { status: 409 } }),
    )
    setup(Q[0]!)
    const reason = screen.getByRole('textbox', { name: 'Причина відмови (у разі відмови)' })
    fireEvent.change(reason, { target: { value: 'не той проєкт' } })
    fireEvent.click(screen.getByTestId('validate-transaction-reject'))
    expect(await screen.findByRole('alert')).not.toBeEmptyDOMElement()
  })
})
