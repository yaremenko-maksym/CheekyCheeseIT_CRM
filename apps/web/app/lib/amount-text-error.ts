import { i18n, type MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { decimalPlacesOf, transactionAmountError } from '@crm/shared'
import { translateZodMessage } from './axios-utils'
import { AMBIGUOUS_AMOUNT, amountFieldText, parseStrictAmount } from './utils'

/** A thousands group still being typed (`1 0` on the way to `1 000`): not an error until the user leaves the field. */
export const UNFINISHED_GROUP = /^[1-9]\d{0,2}([\s.,]\d{3})*[\s.,]\d{0,2}$/

/**
 * Why the entered text is not a readable amount; `undefined` for an empty field and for a clear number.
 * `maxDecimals` and `maxAmount` are the limits of the field: an amount above either is not offered.
 */
export function amountTextError(
  value: string,
  maxDecimals = Infinity,
  maxAmount = Infinity,
): MessageDescriptor | undefined {
  const text = value.trim()
  if (text === '' || !Number.isNaN(parseStrictAmount(text))) return undefined
  if (AMBIGUOUS_AMOUNT.test(text)) {
    const whole = Number(text.replace(/[.,]/, ''))
    const point = amountFieldText(text.replace(',', '.'))
    const limit = Math.floor(maxAmount)
    if (decimalPlacesOf(Number(point)) > maxDecimals) {
      if (whole > limit) {
        return msg`Суму «${text}» можна прочитати по-різному. Напишіть суму до ${limit}, де не більше ${maxDecimals} знаків після крапки.`
      }
      return msg`Суму «${text}» можна прочитати по-різному. Напишіть ${whole} або число, де не більше ${maxDecimals} знаків після крапки.`
    }
    const decimal = text.includes(',') ? point.replace('.', ',') : point
    if (whole > limit) {
      return msg`Суму «${text}» можна прочитати по-різному. Напишіть ${decimal} або суму до ${limit}.`
    }
    return msg`Суму «${text}» можна прочитати по-різному. Напишіть ${whole} або ${decimal}.`
  }
  return msg`Напишіть лише число, наприклад 1000,50 або 1 000,50 — без мінуса й валюти. Тисячі відділяйте пробілом.`
}

/** Why the API would refuse this transaction amount, with the limit it breaks; `null` when it is fine. */
export function transactionAmountTextError(value: string): string | null {
  const amount = parseStrictAmount(value)
  if (!(amount > 0)) return i18n._(msg`Вкажіть коректну суму`)
  return translateZodMessage(transactionAmountError(amount)) ?? null
}
