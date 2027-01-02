/** §4 and A-11: the empty state names what narrows the list, and its one button undoes exactly that. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { FinanceSearch } from '../../finance-search'
import { NoMatches } from '../NoMatches'

const MONTH = {
  title: 'За березень 2026 р. транзакцій немає',
  hint: 'Виберіть інший місяць або покажіть усі транзакції.',
  button: 'Показати всі місяці',
}
const FILTERS = {
  title: 'Нічого не знайдено',
  hint: 'Змініть пошук або скиньте фільтри.',
  button: 'Скинути фільтри',
}
const SEARCH = {
  title: 'Нічого не знайдено',
  hint: 'Змініть або очистіть пошук.',
  button: 'Очистити пошук',
}

describe('NoMatches', () => {
  beforeEach(() => loadCatalog('uk'))

  it.each<[string, FinanceSearch, typeof MONTH, FinanceSearch]>([
    [
      'the month alone goes, the sort stays',
      { month: '2026-03', sort: 'amount' },
      MONTH,
      { sort: 'amount' },
    ],
    ['a month with a type is a set of filters', { month: '2026-03', type: 'SALARY' }, FILTERS, {}],
    ['a month with a search is one too', { month: '2026-03', q: 'x' }, FILTERS, {}],
    ['filters and the search go together', { status: 'PAID', q: 'x' }, FILTERS, {}],
    [
      'the search alone goes, the sort stays',
      { q: 'x', sort: 'amount' },
      SEARCH,
      { sort: 'amount' },
    ],
  ])('%s', async (_name, search, text, next) => {
    const onSearchChange = vi.fn()
    render(<NoMatches search={search} onSearchChange={onSearchChange} />, {
      wrapper: I18nTestProvider,
    })
    expect(screen.getByText(text.title)).toBeInTheDocument()
    expect(screen.getByText(text.hint)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: text.button }))
    expect(onSearchChange).toHaveBeenCalledExactlyOnceWith(next)
  })
})
