/**
 * What `CascadeImpactPanel` says for each answer of the preview. When it is asked for, and what it
 * does to the save, is in `cascade-impact-panel.test.tsx`.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CascadeDerivativePlan, CascadeEditPreviewResponse, TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { CascadeImpactPanel } from '../CascadeImpactPanel'

const TX = { id: 's1', amount: '20000', currency: 'USDT' } as TransactionDto

const derivative = (over: Partial<CascadeDerivativePlan> = {}): CascadeDerivativePlan => ({
  id: 'd1',
  type: 'SENIOR_PENDING_PAYOUT',
  receiverName: 'Олег',
  oldAmount: 8000,
  newAmount: 10000,
  recomputedShare: 10000,
  sharePercent: 40,
  currency: 'USDT',
  settledAmount: 0,
  settledCurrency: null,
  remainingToPay: 10000,
  needsReconfirm: false,
  closesObligation: false,
  warnings: [],
  ...over,
})

type Plan = NonNullable<CascadeEditPreviewResponse['plan']>
const preview = (
  derivatives: CascadeDerivativePlan[],
  over: Partial<Plan> = {},
): CascadeEditPreviewResponse => ({
  editable: true,
  blockedReason: null,
  plan: {
    sourceId: 's1',
    sourceAmountChanged: true,
    oldSourceAmount: 20000,
    newSourceAmount: 25000,
    sourceCurrency: 'USDT',
    derivatives,
    sourceWarnings: [],
    ...over,
  },
  version: 'v1',
})
const refusal = (
  blockedReason: CascadeEditPreviewResponse['blockedReason'],
): CascadeEditPreviewResponse => ({ editable: false, blockedReason, plan: null, version: null })

function renderPanel(props: Partial<Parameters<typeof CascadeImpactPanel>[0]> = {}) {
  const onRetry = vi.fn()
  const onRestore = vi.fn()
  render(
    <CascadeImpactPanel
      tx={TX}
      preview={preview([derivative()])}
      isLoading={false}
      errorMessage={null}
      onRetry={onRetry}
      staleMessage={null}
      isSaveBlocked={false}
      onRestore={onRestore}
      {...props}
    />,
    { wrapper: I18nTestProvider },
  )
  return { onRetry, onRestore }
}
const row = (id = 'd1') => screen.getByTestId(`cascade-derivative-${id}`)
const renderRow = (over: Partial<CascadeDerivativePlan>) =>
  renderPanel({ preview: preview([derivative(over)]) })
const status = () => screen.getByTestId('cascade-preview-status')

beforeEach(() => loadCatalog('uk'))

describe('the plan', () => {
  it('starts with the row itself, before and after', () => {
    renderPanel()
    expect(screen.getByRole('heading', { name: 'Що зміниться' })).toBeInTheDocument()
    expect(screen.getByTestId('cascade-source-amount')).toHaveTextContent(
      /^Ця транзакція20\s000,00\sUSDT25\s000,00\sUSDT$/,
    )
    expect(status()).toHaveTextContent('Перегляд оновлено')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a warning about the row itself stands in its line', () => {
    renderPanel({
      preview: preview([], { sourceWarnings: [{ code: 'SOURCE_SIGNED_INVOICE', params: {} }] }),
    })
    expect(screen.getByTestId('cascade-source-warning-SOURCE_SIGNED_INVOICE')).toHaveTextContent(
      'За цим рядком уже є рахунок, підписаний контрагентом. Правка суми не відобразиться в підписаному документі',
    )
  })

  it('each row made from it is listed once, with both figures', () => {
    renderPanel({
      preview: preview([derivative(), derivative({ id: 'd2', receiverName: 'Ірина' })]),
    })
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(row()).toHaveTextContent(/8\s000,00\sUSDT10\s000,00\sUSDT/)
    expect(row()).toHaveTextContent('Олег')
    expect(row('d2')).toHaveTextContent('Ірина')
  })

  it.each([
    ['SENIOR_PENDING_PAYOUT', 'Сеньйор: Олег'],
    ['SENIOR_INCOME', 'Сеньйор: Олег'],
    ['DROP_PENDING_PAYOUT', 'Дроп: Олег'],
    ['PAYOUT_DROP', 'Дроп: Олег'],
  ] as const)('%s names its receiver', (type, label) => {
    renderRow({ type })
    expect(row()).toHaveTextContent(label)
  })

  it.each(['SENIOR_INCOME', 'PAYOUT_DROP'] as const)('%s without a name invents none', (type) => {
    renderRow({ type, receiverName: null })
    expect(row()).not.toHaveTextContent(/Сеньйор:|Дроп:|null|undefined/)
  })

  it('another kind of row has no receiver line', () => {
    renderRow({ type: 'EXPENSE' })
    expect(row()).not.toHaveTextContent('Олег')
  })

  it('a figure that cannot be computed is said to stay', () => {
    renderRow({ newAmount: null, remainingToPay: null })
    expect(row()).toHaveTextContent(/8\s000,00\sUSDT, залишиться без змін/)
    expect(row()).not.toHaveTextContent('До доплати')
  })

  it('what was paid and what is left are named only when there is something', () => {
    renderRow({ settledAmount: 3000, settledCurrency: 'USD', remainingToPay: 7000 })
    expect(row()).toHaveTextContent(/Виплачено 3\s000,00\sUSD(?!T)/)
    expect(row()).toHaveTextContent(/До доплати 7\s000,00\sUSDT/)
  })
  it('a payment without a currency of its own is in that of the row', () => {
    renderRow({ settledAmount: 3000, remainingToPay: 0 })
    expect(row()).toHaveTextContent(/Виплачено 3\s000,00\sUSDT/)
    expect(row()).not.toHaveTextContent('До доплати')
  })
  it('nothing paid is not named', () => {
    renderPanel()
    expect(row()).not.toHaveTextContent('Виплачено')
  })

  it('a row that goes back to waiting says so', () => {
    renderRow({ needsReconfirm: true })
    expect(screen.getByTestId('cascade-derivative-reconfirm-d1')).toHaveTextContent(
      'Повернеться в очікування розрахунку',
    )
  })
  it('and only that row', () => {
    renderPanel()
    expect(screen.queryByTestId('cascade-derivative-reconfirm-d1')).toBeNull()
  })

  it.each([
    ['NO_SHARE_SNAPSHOT', true],
    ['OBLIGATION_CURRENCY_MISMATCH', true],
    ['SIGNED_INVOICE', false],
  ] as const)('%s: a warning that stops the save looks different', (code, isBlocking) => {
    renderRow({ warnings: [{ code, params: {} }] })
    const line = screen.getByTestId(`cascade-derivative-warning-d1-${code}`)
    expect(line.classList.contains('text-destructive')).toBe(isBlocking)
    expect(line.textContent).toMatch(/\S/)
  })

  it('no rows: it says there is nothing to recompute', () => {
    renderPanel({ preview: preview([]) })
    expect(screen.getByTestId('cascade-preview-empty')).toHaveTextContent(
      'Ця сума не пов’язана з виплатами, перераховувати нема чого.',
    )
  })
  it('rows: it does not', () => {
    renderPanel()
    expect(screen.queryByTestId('cascade-preview-empty')).toBeNull()
  })
})

describe('no plan to show', () => {
  it('neither loading nor a failure repeats the last refusal', () => {
    renderPanel({ isLoading: true, preview: refusal('PAYOUT_FAMILY') })
    expect(screen.queryByTestId('cascade-blocked-banner')).toBeNull()
    cleanup()
    renderPanel({ errorMessage: 'Збій', preview: refusal('PAYOUT_FAMILY') })
    expect(screen.getByTestId('cascade-preview-error')).toHaveTextContent('Збій')
    expect(screen.queryByTestId('cascade-blocked-banner')).toBeNull()
  })

  it('loading wins over the last answer', () => {
    renderPanel({ isLoading: true, preview: refusal('PAYOUT_FAMILY'), errorMessage: 'Збій' })
    expect(screen.getByTestId('cascade-preview-loading')).toBeInTheDocument()
    expect(status()).toHaveTextContent('Перераховуємо пов’язані виплати')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByTestId('cascade-plan-body')).toBeNull()
  })

  it('an expense keeps the place of the one line it will say, unseen; an income of its rows', () => {
    const line = 'Ця сума не пов’язана з виплатами, перераховувати нема чого.'
    renderPanel({ isLoading: true, tx: { ...TX, type: 'EXPENSE' } })
    expect(screen.getByText(line)).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByText(line)).toHaveClass('invisible')
    cleanup()
    renderPanel({ isLoading: true, tx: { ...TX, type: 'SENIOR_INCOME' } })
    expect(screen.queryByText(line)).toBeNull()
  })

  it('a failure can be tried again', () => {
    const { onRetry } = renderPanel({ errorMessage: 'Збій' })
    expect(screen.getByTestId('cascade-preview-error')).toHaveTextContent('Збій')
    expect(status()).toHaveTextContent('Збій')
    expect(screen.queryByTestId('cascade-plan-body')).toBeNull()
    fireEvent.click(screen.getByTestId('cascade-preview-retry'))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['PAYOUT_FAMILY', 'Суму виплати підтверджено виконаним переказом.'],
    ['LINKED_TO_PAYOUT_REQUEST', 'Входить у заявку на виплату, суму не можна змінити.'],
    [null, 'Правка суми для цього рядка недоступна'],
  ] as const)('refused (%s): the reason, and the way back', (reason, text) => {
    const { onRestore } = renderPanel({ preview: refusal(reason), isSaveBlocked: true })
    const banner = screen.getByTestId('cascade-blocked-banner')
    expect(banner).toHaveTextContent('Зберегти не можна')
    expect(banner).toHaveTextContent(text)
    expect(status()).toHaveTextContent('Зберегти не можна')
    expect(screen.queryByTestId('cascade-save-blocked-note')).toBeNull()
    expect(screen.getByTestId('cascade-restore-amount')).toHaveTextContent(
      /^Повернути 20\s000,00\sUSDT$/,
    )
    fireEvent.click(screen.getByTestId('cascade-restore-amount'))
    expect(onRestore).toHaveBeenCalledTimes(1)
  })

  it('a refusal is red, a plan that is only out of date is amber (RF-L-3)', () => {
    renderPanel({ preview: refusal(null), isSaveBlocked: true })
    expect(screen.getByTestId('cascade-blocked-banner')).toHaveClass('border-destructive/50')
    cleanup()
    renderPanel({ staleMessage: 'Застаріло' })
    expect(screen.getByTestId('cascade-stale-banner')).toHaveClass('border-amber-300/40')
  })

  it('before anything was asked it is silent', () => {
    renderPanel({ preview: undefined, isSaveBlocked: true })
    expect(status()).toBeEmptyDOMElement()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

it('a plan that cannot be saved stays on screen under the reason', () => {
  renderPanel({ isSaveBlocked: true })
  expect(screen.getByTestId('cascade-save-blocked-note')).toHaveTextContent(
    'Суму в позначених рядках не можна перерахувати. Потрібне ручне рішення.',
  )
  expect(status()).toHaveTextContent('Зберегти не можна')
  expect(row()).toBeInTheDocument()
})

it('a plan that was overtaken stays readable and offers a fresh one', () => {
  const { onRetry } = renderPanel({ staleMessage: 'Дані змінилися' })
  expect(screen.getByTestId('cascade-stale-banner')).toHaveTextContent('Дані змінилися')
  expect(status()).toHaveTextContent('Дані змінилися')
  expect(row()).toBeInTheDocument()
  fireEvent.click(screen.getByTestId('cascade-refresh-preview'))
  expect(onRetry).toHaveBeenCalledTimes(1)
})

it('only a plan that was overtaken is dimmed', () => {
  renderPanel()
  expect(screen.getByTestId('cascade-plan-body')).not.toHaveClass('opacity-60')
  cleanup()
  renderPanel({ staleMessage: 'Дані змінилися' })
  expect(screen.getByTestId('cascade-plan-body')).toHaveClass('opacity-60')
})

it('the title of a refusal and the receiver of a row are lines of their own', () => {
  renderPanel()
  expect(screen.getByText('Сеньйор: Олег').tagName).toBe('P')
  cleanup()
  renderPanel({ preview: refusal('PAYOUT_FAMILY') })
  const banner = screen.getByTestId('cascade-blocked-banner')
  expect(within(banner).getByText('Зберегти не можна').tagName).toBe('P')
})

it('amounts that differ after the second decimal are told apart', () => {
  renderPanel({
    preview: preview(
      [
        derivative({ oldAmount: 40.0004, newAmount: 40.0016 }),
        derivative({ id: 'd2', oldAmount: 8000, newAmount: 10000 }),
      ],
      { oldSourceAmount: 100.001, newSourceAmount: 100.004 },
    ),
  })
  const text = (el: HTMLElement) => el.textContent!.replace(/\s/g, ' ')
  expect(text(screen.getByTestId('cascade-source-amount'))).toContain('100,001 USDT100,004 USDT')
  expect(text(row())).toContain('40,000 USDT40,002 USDT')
  expect(text(row('d2'))).toContain('8 000,00 USDT10 000,00 USDT')
})
