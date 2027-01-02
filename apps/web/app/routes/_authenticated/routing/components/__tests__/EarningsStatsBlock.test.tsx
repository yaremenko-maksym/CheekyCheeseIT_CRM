/** «Мій заробіток» of a SENIOR: the figures as they came, and what stays out when there is nothing to show. */
import type { ComponentProps } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'

import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { EarningsStatsBlock } from '../EarningsStatsBlock'

type Props = ComponentProps<typeof EarningsStatsBlock>

const show = (props: Partial<Props> = {}, [received, total]: readonly [number, number] = [1, 3]) =>
  render(
    <EarningsStatsBlock
      stats={{
        lastMonthIncome: 0,
        monthlyHistory: [{ month: '2026-05', amount: 100 }],
        companyIncomeProgress: { received, total },
      }}
      totalEarned={5500.5}
      thisMonthEarned={1200}
      activeProjects={[]}
      {...props}
    />,
    { wrapper: I18nTestProvider },
  )
const plain = (el: HTMLElement) => el.textContent.replace(/\s/g, ' ')

beforeEach(() => loadCatalog('uk'))

describe('EarningsStatsBlock', () => {
  it('the total, this month and the chart', () => {
    show()
    expect(plain(screen.getByTestId('earnings-total-value'))).toBe('5 500,50 USD')
    expect(plain(screen.getByTestId('earnings-total-month-badge'))).toBe(
      '+1 200,00 USD цього місяця',
    )
    expect(screen.getByTestId('earnings-chart')).toHaveTextContent('трав')
  })

  it('a month without income has no «+0»', () => {
    show({ thisMonthEarned: 0 })
    expect(screen.queryByTestId('earnings-total-month-badge')).not.toBeInTheDocument()
  })

  it.each([
    [[1, 3], '1 з 3', '33%'],
    [[2, 2], '2 з 2', '100%'],
    [[0, 0], '0 з 0', '0%'],
  ] as const)('companies that paid: %j', (progress, label, width) => {
    show({}, progress)
    expect(plain(screen.getByTestId('earnings-progress-fraction'))).toBe(label)
    const bar = screen.getByRole('progressbar', { name: 'Надходження від компаній за цей місяць' })
    expect(bar).toHaveAttribute('aria-valuenow', String(progress[0]))
    expect(bar).toHaveAttribute('aria-valuemin', '0')
    expect(bar).toHaveAttribute('aria-valuemax', String(progress[1]))
    expect(screen.getByTestId('earnings-progress-bar-fill')).toHaveStyle({ width })
  })

  it('every project with its company and share', () => {
    show({
      activeProjects: [
        { id: 'a', name: 'Альфа', companyName: 'Схід', sharePercent: 40 },
        { id: 'b', name: 'Бета', companyName: 'Захід', sharePercent: 26 },
      ],
    })
    expect(screen.getAllByRole('listitem').map(plain)).toEqual(['Альфа40 %Схід', 'Бета26 %Захід'])
    expect(screen.getByText('Ваша частка')).toBeInTheDocument()
    expect(screen.queryByTestId('senior-projects-empty')).not.toBeInTheDocument()
  })

  it('no projects: a sentence, and no heading for a column that is not there', () => {
    show()
    expect(screen.getByTestId('senior-projects-empty')).toHaveTextContent('Немає активних проєктів')
    expect(screen.queryByText('Ваша частка')).not.toBeInTheDocument()
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })
})
