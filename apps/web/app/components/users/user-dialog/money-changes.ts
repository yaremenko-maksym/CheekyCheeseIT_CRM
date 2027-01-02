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
  /** Signed, for an amount and a share; a payout destination has none. */
  diff?: string
  /** Not changed, but it goes out with the rest: the account that the money comes to. */
  kept?: true
}

/** «+150,00 USD», «-5%»; nothing to compare with, or no difference: none. */
function signed(
  was: number | null | undefined,
  now: number | null | undefined,
  format: (value: number) => string,
): string | undefined {
  if (was == null || now == null || Number.isNaN(was) || was === now) return undefined
  // Stryker disable next-line EqualityOperator: equivalent, equal values have returned above
  return `${now > was ? '+' : ''}${format(now - was)}`
}

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, MessageDescriptor> = {
  USDT_ERC20: msg`USDT ERC-20`,
  BANK_UAH_FOP: msg`ФОП (UAH)`,
}

const percent = (value: number | null | undefined) => (value == null ? null : `${value}%`)

function salary(amount: unknown, currency: string | null | undefined): string | null {
  // Nothing stored is no amount either: its text is not a number.
  const value = parseStrictAmount(String(amount))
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
    diff?: string,
  ) => {
    if (was !== now) rows.push({ field, label, was, now, ...(diff && { diff }) })
  }
  const account = (
    field: string,
    label: MessageDescriptor,
    was: string | null,
    now: string | null,
  ) =>
    was === now
      ? void rows.push({ field, label, was, now, kept: true })
      : add(field, label, was, now)
  const share = (was: number | null | undefined, now: number | null) =>
    [percent(was), percent(now), signed(was, now, (value) => `${value}%`)] as const

  if (request.monthlySalary !== undefined) {
    add(
      'monthlySalary',
      msg`Місячна зарплата`,
      salary(user.monthlySalary, user.salaryCurrency),
      salaryText(value.monthlySalary, value.salaryCurrency, request.monthlySalary),
      // The request is in USD; an amount stored in another currency has nothing to compare with.
      user.salaryCurrency === 'USD'
        ? signed(parseStrictAmount(String(user.monthlySalary)), request.monthlySalary, (value) =>
            formatAmount(value, 'USD'),
          )
        : undefined,
    )
  }
  if (request.seniorSharePercent !== undefined) {
    add(
      'seniorSharePercent',
      msg`Частка сеньйора`,
      ...share(user.seniorSharePercent, request.seniorSharePercent),
    )
  }
  if (request.dropSharePercent !== undefined) {
    add(
      'dropSharePercent',
      msg`Частка дропа`,
      ...share(user.dropSharePercent, request.dropSharePercent),
    )
  }
  if (request.managerSharePercent !== undefined) {
    add(
      'managerSharePercent',
      msg`Частка менеджера`,
      ...share(user.managerSharePercent, request.managerSharePercent),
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
    account(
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
    account('bankUahIban', msg`IBAN`, user.bankUahIban || null, request.bankUahIban || null)
    add('bankUahRnokpp', msg`РНОКПП`, user.bankUahRnokpp || null, request.bankUahRnokpp || null)
  }
  // The label and the bank can change alone: they say where the money goes too.
  if (request.walletUsdtLabel !== undefined) {
    add(
      'walletUsdtLabel',
      msg`Мітка гаманця`,
      user.walletUsdtLabel || null,
      request.walletUsdtLabel || null,
    )
  }
  if (request.bankUahBankName !== undefined) {
    add('bankUahBankName', msg`Банк`, user.bankUahBankName || null, request.bankUahBankName || null)
  }
  return rows
}
