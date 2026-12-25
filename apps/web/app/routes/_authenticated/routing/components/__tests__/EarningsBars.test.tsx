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
      b.classList.contains('bg-primary'),
    )
    expect(full).toEqual([false, false, true])
    // 3.57:1 on the card (WCAG 1.4.11 asks 3:1)
    expect(container.querySelector('[data-slot="earnings-bar"]')).toHaveClass('bg-primary/50')
    expect(screen.getByText('черв')).toHaveClass('text-foreground')
    expect(screen.getByText('трав')).toHaveClass('text-muted-foreground')
  })

  it.each([
    [
      'uk',
      'Заробіток за місяцями: квітень 2026 р. 500,00 USD, травень 2026 р. 1 000,00 USD, червень 2026 р. 700,00 USD',
    ],
    ['en', 'Earnings by month: April 2026 500.00 USD, May 2026 1,000.00 USD, June 2026 700.00 USD'],
  ] as const)(
    'is one picture; its name lists every month with its amount, %s',
    async (locale, name) => {
      await loadCatalog(locale)
      draw([500, 1000, 700])
      expect(screen.getByRole('img').getAttribute('aria-label')!.replace(/\s/g, ' ')).toBe(name)
    },
  )

  // The API sends every month, so a new senior gets eight of them without income.
  it.each([[[]], [[0]], [Array.from({ length: 8 }, () => 0)]])(
    'no income (%j): a sentence',
    (amounts) => {
      draw(amounts)
      expect(screen.queryByRole('img')).not.toBeInTheDocument()
      expect(screen.getByText('Заробітку за останні місяці ще немає')).toBeInTheDocument()
    },
  )
})
