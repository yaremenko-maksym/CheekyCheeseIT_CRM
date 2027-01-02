import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { snackbar } from '@/lib/undo-toast'
import { fmtAmount } from '../constants'
import { counterpartyTitle } from '../list-view'
import { openSavedRow } from '../open-saved-row'

type Written =
  | 'validated'
  | 'rejected'
  | 'salaryPaid'
  | 'payoutConfirmed'
  | 'settled'
  | 'closedUnpaid'
  | 'managerChanged'
  | 'deleted'
  | 'restored'
  | 'gone'

const SAID: Record<Written, (what: string) => MessageDescriptor> = {
  validated: (what) => msg`Дохід валідовано: ${what}`,
  rejected: (what) => msg`Дохід відхилено: ${what}`,
  salaryPaid: (what) => msg`Зарплату виплачено: ${what}`,
  payoutConfirmed: (what) => msg`Оплату підтверджено: ${what}`,
  settled: (what) => msg`Розрахунок проведено: ${what}`,
  closedUnpaid: (what) => msg`Зобов’язання закрито без розрахунку: ${what}`,
  managerChanged: (what) => msg`Менеджера транзакції змінено: ${what}`,
  deleted: (what) => msg`Транзакцію видалено: ${what}`,
  restored: (what) => msg`Транзакцію відновлено: ${what}`,
  // The answer was lost: the dashboard only knows that its list has the row no more.
  gone: (what) => msg`Транзакції вже немає серед активних: ${what}`,
}

type Money = { amount: string | number; currency: string }

/**
 * The one message of a row write that landed: what was done, the amount, the other side, and the way
 * to the row. `money` is what the write moved: another figure than the stored one, or `null` when
 * the screen does not know it.
 */
export function useTellWritten(): (
  written: Written,
  tx: TransactionDto,
  money?: Money | null,
) => void {
  const { t } = useLingui()
  const company = t`Рахунок компанії`
  const { user } = useAuth()
  return (written, tx, money = tx) => {
    if (!user) return
    const party = counterpartyTitle(tx, user.role, user.id, company)
    const what = [money && fmtAmount(money.amount, money.currency), party].filter(Boolean)
    snackbar({
      message: SAID[written](what.join(', ')),
      action: {
        label: msg`Відкрити`,
        run: () => openSavedRow(tx.id, user.id, { isDeleted: written === 'deleted' }),
      },
    })
  }
}
