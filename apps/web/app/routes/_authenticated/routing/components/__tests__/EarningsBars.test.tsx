/* eslint-disable testing-library/no-node-access, testing-library/no-container --
   the bars are bare boxes with no role or label to query by */
import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { EarningsBars } from '../EarningsBars'

const draw = (amounts: number[]) =>
  render(
    <EarningsBars data={amounts.map((amount, i) => ({ month: `2026-0${i + 4}`, amount }))} />,
    { wrapper: I18nTestProvider },
  )
const heights = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>('[data-slot="earnings-bar"]')].map((b) => b.style.height)

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('EarningsBars', () => {
  it('scales every month to the largest one and names the month', () => {
    const { container } = draw([500, 1000, 0])
    expect(heights(container)).toEqual(['50%', '100%', '0%'])
    for (const month of ['квіт', 'трав', 'черв'])
      expect(screen.getByText(month)).toBeInTheDocument()
  })

  it('only the newest month has the full colour', () => {
    const { container } = draw([500, 1000, 700])
    const full = [...container.querySelectorAll('[data-slot="earnings-bar"]')].map((b) =>
      b.classList.contains('bg-chart-1'),
    )
    expect(full).toEqual([false, false, true])
    expect(screen.getByText('черв')).toHaveClass('text-foreground')
    expect(screen.getByText('трав')).toHaveClass('text-muted-foreground')
  })

  it.each([
    ['uk', 'Заробіток за останні 3 місяці, від 500,00 USD до 700,00 USD'],
    ['en', 'Earnings over the last 3 months, from 500.00 USD to 700.00 USD'],
  ] as const)('is one picture with a name, %s', async (locale, name) => {
    await loadCatalog(locale)
    draw([500, 1000, 700])
    expect(screen.getByRole('img').getAttribute('aria-label')!.replace(/\s/g, ' ')).toBe(name)
  })

  it('no income yet: flat bars, no division by zero', () => {
    const { container } = draw([0, 0])
    expect(heights(container)).toEqual(['0px', '0px'])
  })

  it('no months: a sentence', () => {
    draw([])
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByText('Заробітку за останні місяці ще немає')).toBeInTheDocument()
  })
})
