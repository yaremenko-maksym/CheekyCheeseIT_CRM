/** The labels of the real recharts axis (`FinanceChart.test.tsx` mocks recharts). */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { FinanceChart } from './FinanceChart'

it('gives every tick its own label when all months are a loss of nearly the same size', async () => {
  await loadCatalog('uk')
  const user = userEvent.setup()
  const monthly = [1000000, 1005000, 1010000].map((expenses, i) => ({
    month: `2026-0${i + 1}`,
    income: 0,
    expenses,
    salaries: 0,
    profit: -expenses,
  }))
  render(<FinanceChart summary={{ monthly }} />, { wrapper: I18nTestProvider })
  await user.click(screen.getByRole('combobox'))
  await user.click(await screen.findByRole('option', { name: 'Прибуток' }))

  // `tspan` skips the hidden span recharts measures text with.
  const ticks = screen.getAllByText(/^−?\$/, { selector: 'tspan' })
  expect(ticks.map((tick) => tick.textContent)).toEqual([
    '−$1.01M',
    '−$711K',
    '−$411K',
    '−$111K',
    '$0',
  ])
})
