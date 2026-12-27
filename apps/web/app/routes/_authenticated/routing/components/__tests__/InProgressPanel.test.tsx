/** A row of work under way: its state, and why its payment is held. */
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'me', role: 'SENIOR' } }) }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => vi.fn(),
  useRouterState: () => '/',
}))
vi.mock('@/lib/axios', () => ({ api: { get: () => Promise.resolve({ data: [] }) } }))

import { addRowFailure, resetRowFailures } from '../../../finance/row-failures'
import { resetRowWrites, trackRowWrite } from '../../../finance/row-writes'
import { InProgressPanel } from '../InProgressPanel'

const income = (over: Partial<TransactionDto> = {}) =>
  ({
    id: 'tx-1',
    type: 'SENIOR_INCOME',
    status: 'VALIDATED',
    amount: '100',
    currency: 'USD',
    projectName: 'Alpha',
    payoutRequestId: null,
    createdAt: '2026-06-01T10:00:00.000Z',
    ...over,
  }) as TransactionDto

const never = () => new Promise<never>(() => undefined)
const lost = () => Promise.reject({ response: { status: 504 } })

function show(...rows: TransactionDto[]) {
  const onOpenPayout = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InProgressPanel
        incomeTxs={rows}
        payoutTxs={[]}
        validatedIncomes={[]}
        onRefresh={vi.fn()}
        testIdPrefix="senior"
        onOpenPayout={onOpenPayout}
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return onOpenPayout
}
const button = () => screen.getByTestId('senior-in-progress-payout-tx-1')

beforeEach(async () => {
  await loadCatalog('uk')
  resetRowWrites()
  resetRowFailures()
})

describe('the state of a row', () => {
  it('nothing goes on: the badge of its status', () => {
    show(income())
    expect(screen.getByTestId('senior-in-progress-status-tx-1')).toHaveTextContent('Валідовано')
  })

  it('a refused write is marked on its row only', () => {
    const refused = income()
    addRowFailure({ action: 'payoutRequest', rows: [refused], sentAt: 1, userId: 'me', error: 0 })
    show(refused, income({ id: 'tx-2' }))
    expect(screen.getByTestId('tx-row-write-failed-tx-1')).toHaveTextContent('Не збережено')
    expect(screen.queryByTestId('senior-in-progress-status-tx-1')).not.toBeInTheDocument()
    expect(screen.getByTestId('senior-in-progress-status-tx-2')).toBeInTheDocument()
  })
})

describe('the payment of a row with a write', () => {
  it('runs: held, says that it is being saved, and there is nothing to confirm', () => {
    void trackRowWrite(income(), never)
    show(income())
    expect(button()).toHaveAttribute('aria-disabled', 'true')
    expect(button()).toHaveAccessibleDescription('Зберігається')
    expect(screen.queryByRole('button', { name: 'Зрозуміло' })).not.toBeInTheDocument()
  })

  it('its answer was lost: held until the person has seen it', async () => {
    await trackRowWrite(income(), lost).catch(() => undefined)
    const onOpenPayout = show(income())
    await userEvent.click(button())
    expect(onOpenPayout).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Зрозуміло' }))
    await userEvent.click(button())
    expect(onOpenPayout).toHaveBeenCalledExactlyOnceWith(['tx-1'])
  })

  it('a lost edit is not the person’s to end', async () => {
    await trackRowWrite(income(), lost, { isEdit: true }).catch(() => undefined)
    show(income())
    expect(button()).toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByRole('button', { name: 'Зрозуміло' })).not.toBeInTheDocument()
  })

  it('a row without a payment has nothing to explain', async () => {
    const row = income({ status: 'PENDING' })
    await trackRowWrite(row, lost).catch(() => undefined)
    show(row)
    expect(screen.queryByRole('button', { name: 'Зрозуміло' })).not.toBeInTheDocument()
  })
})
