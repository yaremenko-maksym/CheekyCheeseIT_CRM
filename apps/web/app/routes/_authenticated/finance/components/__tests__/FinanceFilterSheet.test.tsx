/** Phone / tablet filter sheet (§3.6): every pick writes the URL; the footer resets or closes. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { formatMonthLabel } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { FinanceSearch } from '../../finance-search'
import { FinanceFilterSheet } from '../FinanceFilterSheet'

beforeAll(async () => {
  await loadCatalog('uk')
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})
afterEach(async () => {
  await loadCatalog('uk')
})

function setup(search: FinanceSearch = {}, role = 'ADMIN', matchCount = 3) {
  const onSearchChange = vi.fn<(next: FinanceSearch) => void>()
  const onOpenChange = vi.fn()
  const ui = (s: FinanceSearch) => (
    <I18nTestProvider>
      <FinanceFilterSheet
        open
        onOpenChange={onOpenChange}
        role={role}
        search={s}
        onSearchChange={onSearchChange}
        matchCount={matchCount}
      />
    </I18nTestProvider>
  )
  const view = render(ui(search))
  return {
    onSearchChange,
    onOpenChange,
    user: userEvent.setup(),
    rerender: () => view.rerender(ui(search)),
  }
}

describe('FinanceFilterSheet', () => {
  it('is titled «Фільтри»; the footer shows the match count and closes the sheet', async () => {
    const { onOpenChange, user } = setup()
    expect(screen.getByRole('dialog', { name: 'Фільтри' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Показати 3 транзакції' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('«Скинути» clears the filters and keeps the search', async () => {
    const { onSearchChange, user } = setup({ q: 'x', type: 'EXPENSE', month: '2026-11' })
    await user.click(screen.getByRole('button', { name: 'Скинути' }))
    expect(onSearchChange).toHaveBeenCalledWith({ q: 'x' })
  })

  it('the type picker shows «Усі типи», then sets the picked type', async () => {
    const { onSearchChange, user } = setup()
    const type = screen.getByRole('combobox', { name: 'Тип' })
    expect(type).toHaveTextContent('Усі типи')
    await user.click(type)
    await user.click(screen.getByRole('option', { name: 'Витрата' }))
    expect(onSearchChange).toHaveBeenCalledWith({ type: 'EXPENSE' })
  })

  it('the type picker shows the current type', () => {
    setup({ type: 'EXPENSE' })
    expect(screen.getByRole('combobox', { name: 'Тип' })).toHaveTextContent('Витрата')
  })

  it('the status picker shows «Усі статуси», then sets the picked status', async () => {
    const { onSearchChange, user } = setup()
    const status = screen.getByRole('combobox', { name: 'Статус' })
    expect(status).toHaveTextContent('Усі статуси')
    await user.click(status)
    await user.click(screen.getByRole('option', { name: 'Очікує валідації або оплати' }))
    expect(onSearchChange).toHaveBeenCalledWith({ status: 'PENDING' })
  })

  it('the status picker shows the current status', () => {
    setup({ status: 'PENDING' })
    expect(screen.getByRole('combobox', { name: 'Статус' })).toHaveTextContent(
      'Очікує валідації або оплати',
    )
  })

  it.each([
    ['SALARY', 'Очікує оплати'],
    ['SENIOR_INCOME', 'Очікує валідації'],
  ] as const)('with the type %s the pending status reads «%s» (OD-1)', async (type, label) => {
    const { user } = setup({ type })
    await user.click(screen.getByRole('combobox', { name: 'Статус' }))
    expect(screen.getByRole('option', { name: label })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Очікує валідації або оплати' })).toBeNull()
  })

  it('the picker labels follow a locale switch', async () => {
    const { user, rerender } = setup()
    await act(async () => {
      await loadCatalog('en')
    })
    rerender()
    await user.click(screen.getByRole('combobox', { name: 'Type' }))
    expect(screen.getByRole('option', { name: 'Expense' })).toBeInTheDocument()
  })

  it('the status labels follow a locale switch', async () => {
    const { user, rerender } = setup()
    await act(async () => {
      await loadCatalog('en')
    })
    rerender()
    await user.click(screen.getByRole('combobox', { name: 'Status' }))
    expect(screen.queryByRole('option', { name: 'Очікує валідації або оплати' })).toBeNull()
  })

  it('a month filter shows its row and removes it', async () => {
    const { onSearchChange, user } = setup({ month: '2026-11' })
    const label = formatMonthLabel('2026-11', 'uk')
    expect(screen.getByText('Місяць', { selector: 'label' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: `Прибрати фільтр: ${label}` }))
    expect(onSearchChange).toHaveBeenCalledWith({})
  })

  it('no month: the row is there to pick one, with nothing to remove', () => {
    setup()
    expect(screen.getByText('Місяць', { selector: 'label' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Прибрати фільтр/ })).toBeNull()
  })

  it('sorting: shows the order of the list and changes it', async () => {
    const { onSearchChange, user } = setup()
    const picker = screen.getByRole('combobox', { name: 'Сортування' })
    expect(picker).toHaveTextContent('Спочатку нові')
    await user.click(picker)
    await user.click(screen.getByRole('option', { name: 'Спочатку більші' }))
    expect(onSearchChange).toHaveBeenCalledWith({ sort: 'amount' })
  })

  it('sorting: the oldest first, by the same column', async () => {
    const { onSearchChange, user } = setup()
    await user.click(screen.getByRole('combobox', { name: 'Сортування' }))
    await user.click(screen.getByRole('option', { name: 'Спочатку старі' }))
    expect(onSearchChange).toHaveBeenCalledWith({ dir: 'asc' })
  })

  it('month: nothing is chosen at first; a month and its year are picked by name', async () => {
    const { onSearchChange, user } = setup()
    const month = screen.getByRole('combobox', { name: 'Місяць' })
    expect(month).toHaveTextContent(/^Місяць$/)
    expect(screen.getByRole('combobox', { name: 'Рік' })).toBeInTheDocument()
    await user.click(month)
    await user.click(screen.getByRole('option', { name: 'Березень' }))
    expect(onSearchChange).toHaveBeenCalledWith({ month: `${new Date().getFullYear()}-03` })
  })

  it('month: the chosen one is shown', () => {
    setup({ month: '2026-11' })
    expect(screen.getByRole('combobox', { name: 'Місяць' })).toHaveTextContent('Листопад')
    expect(screen.getByRole('combobox', { name: 'Рік' })).toHaveTextContent('2026')
  })

  it('sorting: an order this picker does not offer shows by its column', () => {
    setup({ sort: 'description', dir: 'asc' })
    expect(screen.getByRole('combobox', { name: 'Сортування' })).toHaveTextContent('Опис')
  })

  it('ADMIN: the deleted switch reflects and toggles `deleted`', async () => {
    const { onSearchChange, user } = setup()
    const sw = screen.getByRole('switch', { name: 'Показати видалені' })
    expect(sw).not.toBeChecked()
    await user.click(sw)
    expect(onSearchChange).toHaveBeenCalledWith({ deleted: '1' })
  })

  it('ADMIN with deleted on: checked, and turning it off removes it', async () => {
    const { onSearchChange, user } = setup({ deleted: '1' })
    const sw = screen.getByRole('switch', { name: 'Показати видалені' })
    expect(sw).toBeChecked()
    await user.click(sw)
    expect(onSearchChange).toHaveBeenCalledWith({})
  })

  it('another role has no deleted switch', () => {
    setup({}, 'SENIOR')
    expect(screen.queryByRole('switch')).toBeNull()
  })
})
