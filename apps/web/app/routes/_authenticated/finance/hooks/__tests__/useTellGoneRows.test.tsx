/** RC-L-4: a payment from `/` whose answer was lost leaves the list of open work with a word. */
import { act, renderHook } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import { beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'adm', role: 'ADMIN' } }) }))
const { snackbar } = vi.hoisted(() => ({ snackbar: vi.fn() }))
vi.mock('@/lib/undo-toast', () => ({ snackbar }))

import { i18n } from '@/lib/i18n'
import { formatAmount } from '@/lib/format-amount'
import { resetRowWrites, trackRowWrite } from '../../row-writes'
import { useTellGoneRows } from '../useTellGoneRows'

const row = (id: string) =>
  ({ id, type: 'SALARY', status: 'PENDING', amount: '100', currency: 'USD', receiverName: 'Олег' }) as TransactionDto
const [A, B] = [row('a'), row('b')]
const lost = Object.assign(new Error('x'), { response: { status: 504 } })
const said = () => snackbar.mock.calls.map(([{ message }]) => i18n._(message))
const GONE = `Транзакції вже немає серед активних: ${formatAmount('100', 'USD')}, Олег`

/** A payment of the first row that waits for its answer. */
function pay() {
  let fail = (_: unknown) => {}
  let done = () => {}
  const write = trackRowWrite(
    A,
    () =>
      new Promise<void>((resolve, reject) => {
        done = resolve
        fail = reject
      }),
  ).catch(() => undefined)
  const end = (how: () => void) =>
    act(async () => {
      how()
      await write
    })
  return { lose: () => end(() => fail(lost)), land: () => end(() => done()) }
}
const show = () =>
  renderHook(({ rows }: { rows: TransactionDto[] | undefined }) => useTellGoneRows(rows), {
    initialProps: { rows: [A, B] as TransactionDto[] | undefined },
    wrapper: I18nTestProvider,
  })

beforeEach(async () => {
  await loadCatalog('uk')
  resetRowWrites()
  snackbar.mockClear()
})

it('the answer is lost and the row leaves the list: said once', async () => {
  const { rerender } = show()
  const payment = pay()
  rerender({ rows: [A, B] })
  await payment.lose()
  expect(said()).toEqual([])
  rerender({ rows: [B] })
  expect(said()).toEqual([GONE])
  rerender({ rows: [] })
  expect(said()).toEqual([GONE])
})

it('the list is read without the row before the answer is given up: said then', async () => {
  const { rerender } = show()
  const payment = pay()
  rerender({ rows: [A, B] })
  rerender({ rows: [B] })
  expect(said()).toEqual([])
  await payment.lose()
  expect(said()).toEqual([GONE])
})

it('a payment that landed has its own message; a row that stays says nothing', async () => {
  const { rerender } = show()
  const payment = pay()
  rerender({ rows: [A, B] })
  await payment.land()
  rerender({ rows: [B] })
  rerender({ rows: undefined })
  expect(said()).toEqual([])
})
