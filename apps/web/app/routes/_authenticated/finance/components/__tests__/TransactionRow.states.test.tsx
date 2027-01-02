/** What the row says about its amount and its state, and what its buttons do. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { ExchangeRates } from '../../constants'
import { addRowFailure, forgetRowFailures } from '../../row-failures'
import { resetRowWrites, trackRowWrite } from '../../row-writes'
import { TransactionRow } from '../TransactionRow'

vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'me', role: 'ADMIN' } }) }))

beforeAll(async () => {
  await loadCatalog('uk')
})

const RATES: ExchangeRates = {
  usdUah: '40',
  usdtUah: '40',
  eurUah: '50',
  date: '2026-06-01',
} as ExchangeRates

function makeTx(over: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: 'tx-1',
    type: 'EXPENSE',
    status: 'PAID',
    amount: '100',
    currency: 'USD',
    senderId: null,
    senderName: null,
    senderLabel: null,
    receiverId: null,
    receiverName: null,
    receiverLabel: null,
    projectId: null,
    projectName: null,
    payoutRequestId: null,
    seniorSharePercent: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    rejectionReason: null,
    deletedAt: null,
    salaryMonth: null,
    txDate: '2026-06-01',
    createdBy: 'other',
    createdAt: '2026-06-01T10:00:00.000Z',
    ...over,
  } as TransactionDto
}

function renderRow(
  over: Partial<TransactionDto> = {},
  props: Partial<ComponentProps<typeof TransactionRow>> = {},
) {
  const tx = makeTx(over)
  render(
    <table>
      <tbody>
        <TransactionRow tx={tx} role="ADMIN" rates={RATES} currentUserId="me" {...props} />
      </tbody>
    </table>,
    { wrapper: I18nTestProvider },
  )
  return tx
}

/** The text of a cell with plain spaces: amounts use the non-breaking ones. */
const cell = (index: number) =>
  (screen.getAllByRole('cell')[index]?.textContent ?? '').replace(/\s/g, ' ')
const amountCell = () => cell(2)
const statusCell = () => cell(4)

describe('the amount', () => {
  it('another currency: about how much in USD, and the amount as it was entered', () => {
    renderRow({ amount: '100', currency: 'EUR' })
    expect(amountCell()).toMatch(/^≈ .*125/)
    expect(amountCell()).toMatch(/100/)
  })

  it.each(['USD', 'USDT'] as const)('%s: once, as it was entered', (currency) => {
    renderRow({ amount: '100', currency })
    expect(amountCell()).not.toContain('≈')
    expect(amountCell().match(/100/g)).toHaveLength(1)
  })
})

describe('the status', () => {
  afterEach(() => forgetRowFailures(['tx-1']))

  it('a paid row says so, and nothing about a write, a deletion or a rejection', () => {
    renderRow()
    expect(statusCell()).toBe('Оплачено')
    // No empty line that makes the row higher.
    expect(screen.queryByRole('paragraph')).not.toBeInTheDocument()
  })

  it('a refused write is marked beside the status', () => {
    const tx = makeTx({ status: 'PENDING' })
    addRowFailure({ action: 'validate', rows: [tx], sentAt: 1, userId: 'me', error: new Error() })
    renderRow({ status: 'PENDING' })
    expect(statusCell()).toContain('Не збережено')
  })

  it('a deleted row says so', () => {
    renderRow({ deletedAt: '2026-06-02T10:00:00.000Z' })
    expect(statusCell()).toContain('Видалено')
  })

  it('a rejected row gives the reason', () => {
    renderRow({ status: 'REJECTED', rejectionReason: 'Немає чека' })
    expect(statusCell()).toContain('Немає чека')
  })
})

describe('the buttons', () => {
  it.each([
    [
      'Відновити',
      'onRestore',
      { deletedAt: '2026-06-02T10:00:00.000Z' },
      'ADMIN',
      (tx: TransactionDto) => tx,
    ],
    [
      'Перевірити',
      'onValidate',
      { type: 'SENIOR_INCOME', status: 'PENDING' },
      'ADMIN',
      (tx: TransactionDto) => tx,
    ],
    [
      'Сплатити компанії',
      'onInitiatePayout',
      { type: 'SENIOR_INCOME', status: 'VALIDATED', receiverId: 'me' },
      'SENIOR',
      (tx: TransactionDto) => tx.id,
    ],
    [
      'Оплатити',
      'onOpenPayoutDetail',
      { type: 'PAYOUT', status: 'PENDING_PAYMENT', senderId: 'me', payoutRequestId: 'pr-1' },
      'SENIOR',
      () => 'pr-1',
    ],
  ] as const)('«%s» calls its action with the row', async (name, handler, over, role, expected) => {
    const onAction = vi.fn()
    const tx = renderRow(over, { role, [handler]: onAction })
    await userEvent.click(screen.getByRole('button', { name }))
    expect(onAction).toHaveBeenCalledExactlyOnceWith(expected(tx))
  })
})

describe('while a write of the row runs', () => {
  beforeEach(() => resetRowWrites())
  afterEach(() => resetRowWrites())

  it('its buttons are held and say that it is being saved', () => {
    void trackRowWrite({ id: 'tx-1', status: 'PENDING' }, () => new Promise(() => undefined))
    renderRow({ type: 'SENIOR_INCOME', status: 'PENDING' }, { onValidate: vi.fn() })
    const button = within(screen.getByRole('row')).getByRole('button', { name: 'Перевірити' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAccessibleDescription('Зберігається')
  })
})
