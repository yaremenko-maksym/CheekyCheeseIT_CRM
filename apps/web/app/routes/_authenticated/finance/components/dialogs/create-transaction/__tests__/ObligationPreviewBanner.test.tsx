import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { ObligationPreviewBanner } from '../ObligationPreviewBanner'
import type { ObligationPreview } from '../shared'

const SENIOR: ObligationPreview = {
  role: 'SENIOR',
  name: 'Oleksiy K',
  percent: 26,
  source: 'TEAM',
  amount: 52,
}
const DROP: ObligationPreview = {
  role: 'DROP',
  name: 'Dropper One',
  percent: 5,
  source: 'USER_DEFAULT',
  amount: 10,
}

function renderBanner(previews: ObligationPreview[], hasPositiveAmount = true) {
  render(
    <ObligationPreviewBanner
      obligationPreviews={previews}
      hasPositiveAmount={hasPositiveAmount}
      fmtUsdt={(n) => n.toFixed(2)}
    />,
    { wrapper: I18nTestProvider },
  )
}

const textOf = (role: 'senior' | 'drop') =>
  screen.getByTestId(`admin-income-obligation-preview-${role}`).textContent

describe('ObligationPreviewBanner', () => {
  beforeAll(async () => {
    await loadCatalog('uk')
  })
  afterEach(async () => {
    await loadCatalog('uk')
  })

  it('uk: one whole sentence per role when the amount is known', () => {
    renderBanner([SENIOR, DROP])
    expect(textOf('senior')).toBe(
      'Сеньйор Oleksiy K: до виплати буде записано 52.00 USDT (частка 26%, джерело: команда)',
    )
    expect(textOf('drop')).toBe(
      'Дроп Dropper One: до виплати буде записано 10.00 USDT (частка 5%, джерело: за замовчуванням)',
    )
  })

  it('uk: without an amount each role still gets a whole sentence and no figure', () => {
    renderBanner([SENIOR, DROP], false)
    expect(textOf('senior')).toBe(
      'Сеньйор Oleksiy K: до виплати буде записано частку (частка 26%, джерело: команда)',
    )
    expect(textOf('drop')).toBe(
      'Дроп Dropper One: до виплати буде записано частку (частка 5%, джерело: за замовчуванням)',
    )
    expect(screen.queryByTestId('admin-income-obligation-amount-senior')).toBeNull()
    expect(screen.queryByTestId('admin-income-obligation-amount-drop')).toBeNull()
  })

  it('emphasises the name and the amount inside the sentence', () => {
    renderBanner([SENIOR])
    expect(screen.getByText('Oleksiy K')).toHaveClass('font-medium')
    const amount = screen.getByTestId('admin-income-obligation-amount-senior')
    expect(amount).toHaveTextContent('52.00 USDT')
    expect(amount).toHaveClass('font-bold', 'tabular-nums')
  })

  it.each([
    ['uk', 'PROJECT', 'проєкт'],
    ['uk', 'TEAM', 'команда'],
    ['uk', 'USER_DEFAULT', 'за замовчуванням'],
    ['en', 'PROJECT', 'project'],
    ['en', 'TEAM', 'team'],
    ['en', 'USER_DEFAULT', 'default'],
  ] as const)('%s: source %s reads "%s"', async (locale, source, label) => {
    await loadCatalog(locale)
    renderBanner([{ ...SENIOR, source }])
    expect(screen.getByTestId('admin-income-obligation-source-senior')).toHaveTextContent(
      new RegExp(`^${label}$`),
    )
  })
})
