import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { AMBIGUOUS_AMOUNT, amountFieldText, parseStrictAmount } from './utils'

/** Why the entered text is not a readable amount; `undefined` for an empty field and for a clear number. */
export function amountTextError(value: string): MessageDescriptor | undefined {
  const text = value.trim()
  if (text === '' || !Number.isNaN(parseStrictAmount(text))) return undefined
  if (AMBIGUOUS_AMOUNT.test(text)) {
    const whole = text.replace(/[.,]/, '')
    const point = amountFieldText(text.replace(',', '.'))
    const decimal = text.includes(',') ? point.replace('.', ',') : point
    return msg`Суму «${text}» можна прочитати по-різному. Напишіть ${whole} або ${decimal}.`
  }
  return msg`Напишіть лише число, наприклад 1000,50 — без розділювачів тисяч, мінуса й валюти.`
}
