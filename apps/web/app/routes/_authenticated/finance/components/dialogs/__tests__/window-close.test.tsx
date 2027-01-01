/**
 * A finance window of one record is gone with the record: it does not stay, empty, for its exit
 * animation. `finance-window-close.spec.ts` measures the same in a browser.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactElement } from 'react'
import type { TransactionDto } from '@crm/shared'
import { holdExitAnimation } from '@/test/hold-exit-animation'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'u-1', role: 'ADMIN', displayName: 'Admin' } }),
}))
vi.mock('@/lib/axios', () => ({ api: { get: () => new Promise(() => undefined) } }))

import { DeleteTransactionDialog } from '../DeleteTransactionDialog'
import { PayoutDetailDialog } from '../PayoutDetailDialog'
import { RestoreTransactionDialog } from '../RestoreTransactionDialog'

const TX = {
  id: 'tx-1',
  type: 'EXPENSE',
  status: 'PAID',
  amount: '100.00',
  currency: 'USDT',
  deletionReason: 'Дублікат',
} as TransactionDto
const noop = () => undefined

beforeEach(async () => {
  await loadCatalog('uk')
  holdExitAnimation()
})
afterEach(() => vi.restoreAllMocks())

it.each<[string, ReactElement, ReactElement]>([
  [
    'delete',
    <DeleteTransactionDialog tx={TX} onClose={noop} />,
    <DeleteTransactionDialog tx={null} onClose={noop} />,
  ],
  [
    'restore',
    <RestoreTransactionDialog tx={TX} onClose={noop} />,
    <RestoreTransactionDialog tx={null} onClose={noop} />,
  ],
  [
    'payout',
    <PayoutDetailDialog open payoutId="p-1" onClose={noop} />,
    <PayoutDetailDialog open={false} payoutId={null} onClose={noop} />,
  ],
])('the %s window is gone as soon as it is closed', (_name, open, closed) => {
  const client = new QueryClient()
  const page = (ui: ReactElement) => (
    <QueryClientProvider client={client}>
      <I18nTestProvider>{ui}</I18nTestProvider>
    </QueryClientProvider>
  )
  const { rerender } = render(page(open))
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  rerender(page(closed))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})
