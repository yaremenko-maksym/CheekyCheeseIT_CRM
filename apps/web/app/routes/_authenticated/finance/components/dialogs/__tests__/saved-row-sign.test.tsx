/** SP-H-2: a saved record has the sign of its list row in the sheets, the confirm, the pill and the messages. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import type { MessageDescriptor } from '@lingui/core'
import type { ReactNode } from 'react'
import type { TransactionDto } from '@crm/shared'
import { beforeEach, expect, it, vi } from 'vitest'
import { i18n } from '@/lib/i18n'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { auth, snackbar, warning } = vi.hoisted(() => ({
  auth: { user: { id: 'me', role: 'ADMIN' }, isLoading: false },
  snackbar: vi.fn(),
  warning: vi.fn(),
}))
vi.mock('@/context/auth', () => ({ useAuth: () => auth }))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn().mockResolvedValue({ data: [] }) } }))
vi.mock('@/lib/undo-toast', () => ({ snackbar, undoToast: vi.fn() }))
vi.mock('@/hooks/use-leave-guard', () => ({
  useLeaveGuard: () => ({ status: 'idle', reset: vi.fn() }),
}))
vi.mock('sonner', () => ({ toast: { warning } }))

import type { EditWrite } from '../../../edit-writes'
import { amountFigure } from '../../../list-view'
import { tx } from '../../../__tests__/draft-fixtures'
import { useEditedRowName } from '../../EditPill'
import { AttachReceiptSheet } from '../AttachReceiptSheet'
import { CheckedRows } from '../create-transaction/CheckedRows'
import { tellGone, tellSaved } from '../edit/edit-saved'
import { MoneyEditConfirm } from '../edit/MoneyEditConfirm'

const plain = (text: string | null | undefined) => (text ?? '').replace(/\s/g, ' ')
const show = (ui: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>, {
    wrapper: I18nTestProvider,
  })
const Pill = ({ row }: { row: TransactionDto }) => (
  <output>{useEditedRowName({ tx: row, request: { amount: 150 } } as unknown as EditWrite)}</output>
)

const payout = tx({ type: 'PAYOUT', senderId: 'senior', receiverId: null, amount: '100.00' })
const settled = tx({
  type: 'SENIOR_INCOME',
  senderId: 'partner',
  receiverId: 'senior',
  amount: '100.00',
})
const transfer = tx({
  type: 'ADMIN_TRANSFER',
  senderId: 'me',
  receiverId: 'partner',
  amount: '100.00',
})

beforeEach(async () => {
  await loadCatalog('uk')
  snackbar.mockClear()
  warning.mockClear()
})

it.each([
  ['PAYOUT', 'ADMIN', payout, '+'],
  ['a settled SENIOR_INCOME', 'ADMIN', settled, '−'],
  ['ADMIN_TRANSFER', 'ADMIN', transfer, '+'],
  ['PAYOUT', 'MANAGER', payout, ''],
])('%s, viewer %s: one sign everywhere', (_, role, row, sign) => {
  auth.user = { id: 'me', role }
  const money = `${sign}100,00 USD`
  expect(plain(amountFigure(row, role, 'me', undefined).text).startsWith(sign || '1')).toBe(true)

  const sheet = show(<AttachReceiptSheet tx={row} onClose={() => {}} />)
  expect(
    screen.getByText((text, el) => el?.tagName === 'SPAN' && plain(text) === money),
  ).toBeInTheDocument()
  sheet.unmount()

  const checked = { list: {}, isError: false, isFetching: false, updatedAt: 0, refetch: vi.fn() }
  const found = show(
    <CheckedRows
      since={0}
      rows={[{ tx: row, tag: 'new' }]}
      note={null}
      checked={checked as unknown as Parameters<typeof CheckedRows>[0]['checked']}
    />,
  )
  // The number stands right after the name of the row, with its sign or none.
  expect(plain(screen.getByTestId('check-list-row').textContent)).toMatch(
    new RegExp(`^[^+−\\d]+${sign && `\\${sign}`}100,00 USD`),
  )
  found.unmount()

  const pill = show(<Pill row={row} />)
  expect(plain(screen.getByRole('status').textContent).endsWith(` ${sign}150,00 USD`)).toBe(true)
  pill.unmount()

  tellGone(row, true, auth.user, 'uk')
  expect(plain(warning.mock.calls[0]?.[0] as string).endsWith(` ${money}`)).toBe(true)
  tellSaved({
    kind: 'receipt',
    before: row,
    request: {},
    now: row,
    viewer: auth.user,
    refresh: () => {},
    locale: 'uk',
  })
  const { message } = snackbar.mock.calls[0]?.[0] as { message: MessageDescriptor }
  expect(plain(i18n._(message)).endsWith(` ${money}`)).toBe(true)
})

it.each([
  ['a settled SENIOR_INCOME', settled, ['−100,00 USD', '−150,00 USD', '−50,00 USD']],
  ['ADMIN_TRANSFER', transfer, ['+100,00 USD', '+150,00 USD', '+50,00 USD']],
])('the confirm of %s: before, after and the difference agree', (_, row, want) => {
  auth.user = { id: 'me', role: 'ADMIN' }
  show(
    <MoneyEditConfirm
      open
      tx={row}
      name="Запис"
      amount={150}
      currency="USD"
      onBack={() => {}}
      onSave={() => {}}
    />,
  )
  expect(screen.getAllByRole('definition').map((el) => plain(el.textContent))).toEqual(want)
})
