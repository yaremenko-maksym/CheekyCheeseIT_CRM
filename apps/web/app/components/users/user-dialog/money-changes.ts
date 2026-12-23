import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import type { PaymentMethod, UserProfileDto } from '@crm/shared'
import { formatAmount } from '@/lib/format-amount'
import { parseStrictAmount } from '@/lib/utils'
import type { EditRequest, UserFormValue } from './requests'

export interface MoneyChange {
  field: string
  label: MessageDescriptor
  /** `null`: nothing is stored. */
  was: string | MessageDescriptor | null
  now: string | MessageDescriptor | null
}

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, MessageDescriptor> = {
  USDT_ERC20: msg`USDT ERC-20`,
  BANK_UAH_FOP: msg`ФОП (UAH)`,
}

const percent = (value: number | null | undefined) => (value == null ? null : `${value}%`)

function salary(amount: unknown, currency: string | null | undefined): string | null {
  // Stryker disable next-line StringLiteral: equivalent, no text that is not a number is an amount
  const value = parseStrictAmount(String(amount ?? ''))
  return Number.isNaN(value) ? null : formatAmount(value, currency ?? 'USD')
}

/** The salary as typed and, for another currency, the USD amount that the request carries. */
export function salaryText(
  amount: unknown,
  currency: string,
  usd: number | null | undefined,
): string | null {
  const typed = salary(amount, currency)
  return typed === null || usd == null || currency === 'USD'
    ? typed
    : `${typed} (${formatAmount(usd, 'USD')})`
}

/**
 * The money of an edit that this save writes over: what a person is paid and where to. Read from the
 * request, so a value that is not sent is not listed.
 */
export function moneyChanges(
  request: EditRequest,
  value: UserFormValue,
  user: UserProfileDto,
): MoneyChange[] {
  const rows: MoneyChange[] = []
  const add = (
    field: string,
    label: MessageDescriptor,
    was: MoneyChange['was'],
    now: MoneyChange['now'],
  ) => {
    if (was !== now) rows.push({ field, label, was, now })
  }

  if (request.monthlySalary !== undefined) {
    add(
      'monthlySalary',
      msg`Місячна зарплата`,
      salary(user.monthlySalary, user.salaryCurrency),
      salaryText(value.monthlySalary, value.salaryCurrency, request.monthlySalary),
    )
  }
  if (request.seniorSharePercent !== undefined) {
    add(
      'seniorSharePercent',
      msg`Частка сеньйора`,
      percent(user.seniorSharePercent),
      percent(request.seniorSharePercent),
    )
  }
  if (request.dropSharePercent !== undefined) {
    add(
      'dropSharePercent',
      msg`Частка дропа`,
      percent(user.dropSharePercent),
      percent(request.dropSharePercent),
    )
  }
  if (request.managerSharePercent !== undefined) {
    add(
      'managerSharePercent',
      msg`Частка менеджера`,
      percent(user.managerSharePercent),
      percent(request.managerSharePercent),
    )
  }
  if (request.paymentMethod) {
    add(
      'paymentMethod',
      msg`Спосіб виплати`,
      user.paymentMethod ? PAYMENT_METHOD_LABELS[user.paymentMethod] : null,
      PAYMENT_METHOD_LABELS[request.paymentMethod],
    )
  }
  if (request.paymentMethod === 'USDT_ERC20') {
    add(
      'walletUsdtErc20',
      msg`Гаманець USDT (ERC-20)`,
      user.walletUsdtErc20 || null,
      request.walletUsdtErc20 || null,
    )
  }
  if (request.paymentMethod === 'BANK_UAH_FOP') {
    add(
      'bankUahRecipient',
      msg`ПІБ отримувача (ФОП)`,
      user.bankUahRecipient || null,
      request.bankUahRecipient || null,
    )
    add('bankUahIban', msg`IBAN`, user.bankUahIban || null, request.bankUahIban || null)
    add('bankUahRnokpp', msg`РНОКПП`, user.bankUahRnokpp || null, request.bankUahRnokpp || null)
  }
  return rows
}
