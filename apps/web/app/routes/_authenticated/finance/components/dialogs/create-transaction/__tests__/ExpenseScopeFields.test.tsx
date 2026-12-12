/**
 * `ExpenseScopeFields` + `useExpenseScopeState`: the ADMIN EXPENSE scope picker (owner
 * 2026-12-12). An ADMIN picks the company or "shared with a manager" (never a project); changing
 * the scope clears the manager, the kind and the manager error; the shared scope has its own
 * labelled kind picker; a MANAGER sees a hint instead of a choice.
 */
import { act, render, renderHook, screen, fireEvent } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExpenseCategory, ExpenseScope } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { ExpenseScopeFields, useExpenseScopeState } from '../ExpenseScopeFields'

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('useExpenseScopeState', () => {
  it('starts at the given scope with the OTHER category', () => {
    const { result } = renderHook(() => useExpenseScopeState('PROJECT'))
    expect(result.current.expenseScope).toBe('PROJECT')
    expect(result.current.expenseCategory).toBe('OTHER')
  })

  it('resetExpenseScope restores the initial scope and the OTHER category', () => {
    const { result } = renderHook(() => useExpenseScopeState('PROJECT'))
    act(() => {
      result.current.setExpenseScope('GENERAL')
      result.current.setExpenseCategory('TAX')
    })
    expect(result.current.expenseScope).toBe('GENERAL')
    expect(result.current.expenseCategory).toBe('TAX')
    act(() => result.current.resetExpenseScope())
    expect(result.current.expenseScope).toBe('PROJECT')
    expect(result.current.expenseCategory).toBe('OTHER')
  })
})

function renderFields(
  over: {
    expenseScope?: ExpenseScope
    expenseCategory?: ExpenseCategory
    isManager?: boolean
  } = {},
) {
  const props = {
    setExpenseScope: vi.fn(),
    setExpenseCategory: vi.fn(),
    setReceiverId: vi.fn(),
    clearFieldError: vi.fn(),
  }
  render(
    <ExpenseScopeFields
      expenseScope={over.expenseScope ?? 'GENERAL'}
      expenseCategory={over.expenseCategory ?? 'OTHER'}
      receiverId=""
      fieldErrors={{}}
      managers={[{ id: 'mgr-1', displayName: 'Kostya', role: 'MANAGER' }]}
      {...props}
      {...(over.isManager === undefined ? {} : { isManager: over.isManager })}
    />,
    { wrapper: I18nTestProvider },
  )
  return props
}

describe('ExpenseScopeFields', () => {
  it('without the isManager prop renders the scope picker, not the manager hint', () => {
    renderFields()
    expect(screen.getByTestId('create-transaction-expense-scope-trigger')).toBeInTheDocument()
    expect(
      screen.queryByText('Витрата за вашим проєктом ділиться з CheekyCheeseIT за вашою часткою.'),
    ).not.toBeInTheDocument()
  })

  it('a MANAGER sees the hint and no scope picker', () => {
    renderFields({ isManager: true })
    expect(screen.queryByTestId('create-transaction-expense-scope-trigger')).not.toBeInTheDocument()
    expect(
      screen.getByText('Витрата за вашим проєктом ділиться з CheekyCheeseIT за вашою часткою.'),
    ).toBeInTheDocument()
  })

  it('the scope trigger is named "Хто несе витрату"', () => {
    renderFields()
    expect(screen.getByRole('combobox', { name: 'Хто несе витрату' })).toHaveAttribute(
      'data-testid',
      'create-transaction-expense-scope-trigger',
    )
  })

  // Owner 2026-12-12 addendum: "pick a manager here, not a project".
  it('an ADMIN is offered exactly the company and the shared-with-a-manager scopes', async () => {
    renderFields()
    fireEvent.click(screen.getByTestId('create-transaction-expense-scope-trigger'))
    await screen.findByRole('option', { name: 'Спільно з менеджером' })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Компанія (лише власник)',
      'Спільно з менеджером',
    ])
  })

  it('the shared scope explains the split with the selected manager', () => {
    renderFields({ expenseScope: 'MANAGER_SETTLEMENT' })
    expect(screen.getByTestId('create-transaction-expense-scope-hint')).toHaveTextContent(
      'Витрата ділиться з обраним менеджером за його часткою.',
    )
  })

  it('changing the scope clears the manager, the kind and the manager error', async () => {
    const props = renderFields()
    fireEvent.click(screen.getByTestId('create-transaction-expense-scope-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Спільно з менеджером' }))
    expect(props.setExpenseScope).toHaveBeenCalledWith('MANAGER_SETTLEMENT')
    expect(props.setExpenseCategory).toHaveBeenCalledWith('OTHER')
    expect(props.setReceiverId).toHaveBeenCalledWith('')
    expect(props.clearFieldError).toHaveBeenCalledWith('receiver')
    expect(props.clearFieldError).toHaveBeenCalledTimes(1)
  })

  it('the shared scope names the kind trigger "Вид витрати"', () => {
    renderFields({ expenseScope: 'MANAGER_SETTLEMENT' })
    expect(screen.getByRole('combobox', { name: 'Вид витрати' })).toHaveAttribute(
      'data-testid',
      'create-transaction-expense-kind-trigger',
    )
    expect(screen.queryByRole('combobox', { name: 'Категорія' })).toBeNull()
  })

  it('the selected CURRENCY_CONVERSION kind reads "Конвертація валюти"', () => {
    renderFields({ expenseScope: 'MANAGER_SETTLEMENT', expenseCategory: 'CURRENCY_CONVERSION' })
    expect(screen.getByTestId('create-transaction-expense-kind-trigger')).toHaveTextContent(
      'Конвертація валюти',
    )
  })

  it('the kind picker lists every settlement kind by label', async () => {
    renderFields({ expenseScope: 'MANAGER_SETTLEMENT' })
    fireEvent.click(screen.getByTestId('create-transaction-expense-kind-trigger'))
    for (const name of ['Конвертація валюти', 'Збір за переказ', 'Податок', 'Інше']) {
      expect(await screen.findByRole('option', { name })).toBeInTheDocument()
    }
  })
})
