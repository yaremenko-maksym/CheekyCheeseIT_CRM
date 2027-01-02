/** Enter on a touch keyboard: the next field down the form that still needs a value. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { focusNextMissing } from '../focus-next-missing'

const FORM = `
  <input inputmode="decimal" id="amount" />
  <button data-receipt-picker id="receipt"></button>
  <button data-testid="create-transaction-project-trigger" id="project"></button>
  <input data-testid="create-transaction-backdate-reason" id="reason" />
  <input id="notes" />
  <button data-testid="admin-income-receiver-trigger" id="receiver"></button>
  <input data-testid="create-transaction-expense-category-input" id="category" />`
const el = (id: string) => document.getElementById(id)!
const enter = (from: string, missing: string[]) => {
  el(from).focus()
  focusNextMissing(el(from), document.body, missing)
  return document.activeElement?.id
}

beforeEach(() => {
  document.body.innerHTML = FORM
})
afterEach(() => document.body.replaceChildren())

it.each([
  ['amount', ['receipt', 'project'], 'receipt'],
  // The validator names the fields in its own order, the focus follows the form.
  ['amount', ['category', 'receiver', 'project'], 'project'],
  ['amount', ['project', 'category'], 'project'],
  ['amount', ['receiver', 'backdateReason'], 'reason'],
  ['notes', ['amount', 'receiver'], 'receiver'],
  ['notes', ['category'], 'category'],
])('from %s with %j missing: %s', (from, missing, next) => {
  expect(enter(from, missing)).toBe(next)
})

it.each([
  ['nothing is missing', 'amount', []],
  ['only fields above are', 'category', ['amount', 'project']],
  ['only the field itself is', 'amount', ['amount']],
  ['a field has no control here', 'amount', ['something']],
])('%s: the keyboard closes', (_what, from, missing) => {
  expect(enter(from, missing)).toBe('')
})

it('the link field stands for the receipt when the form takes a link', () => {
  el('receipt').outerHTML = '<input data-testid="receipt-input-url-field" id="url" />'
  expect(enter('amount', ['receipt'])).toBe('url')
})

it.each(['manager-payout-receiver-trigger', 'create-transaction-receiver-trigger'])(
  '%s is a receiver too',
  (testId) => {
    el('receiver').dataset.testid = testId
    expect(enter('amount', ['receiver'])).toBe('receiver')
  },
)

it('without a mounted form the keyboard closes', () => {
  el('amount').focus()
  focusNextMissing(el('amount'), null, ['project'])
  expect(document.activeElement).toBe(document.body)
})
