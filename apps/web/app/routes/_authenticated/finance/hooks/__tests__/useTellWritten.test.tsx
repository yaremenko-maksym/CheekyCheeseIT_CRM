/** The one message of a money write: what was done, the amount, the other side, the way to the row. */
import { act, renderHook } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const auth = vi.hoisted(() => ({ user: null as { id: string; role: string } | null }))
vi.mock('@/context/auth', () => ({ useAuth: () => auth }))
const { snackbar } = vi.hoisted(() => ({ snackbar: vi.fn() }))
vi.mock('@/lib/undo-toast', () => ({ snackbar }))

import { i18n } from '@/lib/i18n'
import { formatAmount } from '@/lib/format-amount'
import { clearSavedRow, isSavedRowDeleted, useSavedRowRequest } from '../../open-saved-row'
import { useTellWritten } from '../useTellWritten'

const ROW = {
  id: 'tx-9',
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '4800',
  currency: 'USD',
  senderName: 'Клієнт Північ',
} as TransactionDto

type Args = Parameters<ReturnType<typeof useTellWritten>>
/** The message of one write, as the person reads it, and its action. */
function told(...args: Args) {
  const { result } = renderHook(() => useTellWritten(), { wrapper: I18nTestProvider })
  result.current(...args)
  expect(snackbar).toHaveBeenCalledTimes(1)
  const { message, action } = snackbar.mock.calls[0]![0]
  snackbar.mockClear()
  return { text: i18n._(message), label: i18n._(action.label), run: action.run as () => void }
}

beforeEach(() => {
  auth.user = { id: 'adm', role: 'ADMIN' }
  clearSavedRow()
  snackbar.mockClear()
})

const usd = formatAmount('4800', 'USD')
describe('in Ukrainian', () => {
  beforeAll(async () => {
    await loadCatalog('uk')
  })

  it.each([
    ['validated', 'Дохід валідовано'],
    ['rejected', 'Дохід відхилено'],
    ['salaryPaid', 'Зарплату виплачено'],
    ['payoutConfirmed', 'Оплату підтверджено'],
    ['settled', 'Розрахунок проведено'],
    ['closedUnpaid', 'Зобов’язання закрито без розрахунку'],
    ['managerChanged', 'Менеджера транзакції змінено'],
    ['deleted', 'Транзакцію видалено'],
    ['restored', 'Транзакцію відновлено'],
    ['gone', 'Транзакції вже немає серед активних'],
  ] as const)('%s: names the amount and the other side', (written, said) => {
    const { text, label } = told(written, ROW)
    expect(text).toBe(`${said}: ${usd}, Клієнт Північ`)
    expect(label).toBe('Відкрити')
  })

  it('names what the write moved when that is another figure', () => {
    expect(told('settled', ROW, { amount: 70.5, currency: 'EUR' }).text).toBe(
      `Розрахунок проведено: ${formatAmount(70.5, 'EUR')}, Клієнт Північ`,
    )
  })

  it('leaves out an amount or a side it does not know', () => {
    expect(told('closedUnpaid', ROW, null).text).toBe(
      'Зобов’язання закрито без розрахунку: Клієнт Північ',
    )
    expect(told('deleted', { ...ROW, senderName: null }).text).toBe(`Транзакцію видалено: ${usd}`)
  })

  it('names the company account by its name', () => {
    const paid = { ...ROW, type: 'SALARY', senderName: null, receiverLabel: 'COMPANY' }
    auth.user = { id: 'me', role: 'JUNIOR' }
    expect(told('restored', { ...paid, senderId: 'me' } as TransactionDto).text).toBe(
      `Транзакцію відновлено: ${usd}, Рахунок компанії`,
    )
  })

  it.each([
    ['restored', false],
    ['deleted', true],
  ] as const)('«Відкрити» asks for the row (%s)', (written, isDeleted) => {
    const { run } = told(written, ROW)
    const { result } = renderHook(() => useSavedRowRequest())
    expect(result.current).toBeNull()
    act(run)
    expect(result.current).toBe('tx-9')
    expect(isSavedRowDeleted()).toBe(isDeleted)
  })

  it('says nothing once the person has signed out', () => {
    auth.user = null
    const { result } = renderHook(() => useTellWritten(), { wrapper: I18nTestProvider })
    result.current('deleted', ROW)
    expect(snackbar).not.toHaveBeenCalled()
  })
})

it('reads as English in English', async () => {
  await loadCatalog('en')
  expect(told('salaryPaid', ROW).text).toBe(`Salary paid: ${formatAmount('4800', 'USD')}, Клієнт Північ`)
})
