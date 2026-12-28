/**
 * `ExpenseScopeFields` + `useExpenseScopeState`: the ADMIN EXPENSE scope picker (owner
 * 2026-12-12). An ADMIN picks the company or "shared with a manager" (never a project); changing
 * the scope clears the manager, the kind and the manager error; the shared scope has its own
 * labelled kind picker. Manager finance parity (D-EXP / D-WEB): a MANAGER picks PROJECT or a
 * settlement locked to himself, and names who paid (himself or an active ADMIN).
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

  it('the payer starts as himself ("") and resetExpenseScope clears a chosen payer', () => {
    const { result } = renderHook(() => useExpenseScopeState('PROJECT'))
    expect(result.current.payerId).toBe('')
    act(() => result.current.setPayerId('adm-1'))
    expect(result.current.payerId).toBe('adm-1')
    act(() => result.current.resetExpenseScope())
    expect(result.current.payerId).toBe('')
  })
})

const PARTIES = [
  { id: 'mgr-1', displayName: 'Я (Kostya)', isSelf: true },
  { id: 'adm-1', displayName: 'Максим', isSelf: false },
]

function renderFields(
  over: {
    expenseScope?: ExpenseScope
    expenseCategory?: ExpenseCategory
    isManager?: boolean
    payerId?: string
  } = {},
) {
  const props = {
    setPayerId: vi.fn(),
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
      {...(over.isManager === undefined
        ? {}
        : { isManager: over.isManager, managerParties: PARTIES })}
      {...(over.payerId === undefined ? {} : { payerId: over.payerId })}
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

  it('a MANAGER on PROJECT sees the scope picker and the CheekyCheeseIT project-split hint', () => {
    renderFields({ isManager: true, expenseScope: 'PROJECT' })
    expect(screen.getByTestId('create-transaction-expense-scope-trigger')).toHaveTextContent(
      'Мій проєкт',
    )
    expect(screen.getByTestId('create-transaction-expense-scope-hint')).toHaveTextContent(
      'Витрата за вашим проєктом ділиться з CheekyCheeseIT за вашою часткою.',
    )
  })

  it('a MANAGER is offered exactly PROJECT and the settlement, never the company scope', async () => {
    renderFields({ isManager: true, expenseScope: 'PROJECT' })
    fireEvent.click(screen.getByTestId('create-transaction-expense-scope-trigger'))
    await screen.findByRole('option', { name: 'Без проєкту' })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Мій проєкт',
      'Без проєкту',
    ])
  })

  it('a MANAGER choosing the settlement locks the manager to himself', async () => {
    const props = renderFields({ isManager: true, expenseScope: 'PROJECT' })
    fireEvent.click(screen.getByTestId('create-transaction-expense-scope-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Без проєкту' }))
    expect(props.setExpenseScope).toHaveBeenCalledWith('MANAGER_SETTLEMENT')
    expect(props.setReceiverId).toHaveBeenCalledWith('mgr-1')
  })

  it('a MANAGER switching back to PROJECT clears the locked manager', async () => {
    const props = renderFields({ isManager: true, expenseScope: 'MANAGER_SETTLEMENT' })
    fireEvent.click(screen.getByTestId('create-transaction-expense-scope-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Мій проєкт' }))
    expect(props.setExpenseScope).toHaveBeenCalledWith('PROJECT')
    expect(props.setReceiverId).toHaveBeenCalledWith('')
  })

  it('a MANAGER settlement shows no manager picker, its own hint and the kind picker', () => {
    renderFields({ isManager: true, expenseScope: 'MANAGER_SETTLEMENT' })
    expect(screen.queryByTestId('manager-payout-receiver-trigger')).not.toBeInTheDocument()
    expect(screen.getByTestId('create-transaction-expense-scope-hint')).toHaveTextContent(
      'Витрата без проєкту ділиться з CheekyCheeseIT за вашою часткою.',
    )
    expect(screen.getByTestId('create-transaction-expense-kind-trigger')).toBeInTheDocument()
  })

  it('a MANAGER payer picker defaults to himself and lists himself then the ADMINs', async () => {
    const props = renderFields({ isManager: true, expenseScope: 'PROJECT' })
    const payer = screen.getByRole('combobox', { name: 'Хто оплатив' })
    expect(payer).toHaveTextContent('Я (Kostya)')
    fireEvent.click(payer)
    await screen.findByRole('option', { name: 'Максим' })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Я (Kostya)',
      'Максим',
    ])
    fireEvent.click(screen.getByRole('option', { name: 'Максим' }))
    expect(props.setPayerId).toHaveBeenCalledWith('adm-1')
  })

  it('an ADMIN gets no payer picker', () => {
    renderFields()
    expect(screen.queryByTestId('create-transaction-expense-payer-trigger')).not.toBeInTheDocument()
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

// Fix round 1 (CR-H-1): the MANAGER payer picker without the parties prop, and without a self entry.
describe('ExpenseScopeFields — payer picker fallbacks', () => {
  function renderManager(managerParties?: { id: string; displayName: string; isSelf: boolean }[]) {
    render(
      <ExpenseScopeFields
        expenseScope="PROJECT"
        setExpenseScope={vi.fn()}
        expenseCategory="OTHER"
        setExpenseCategory={vi.fn()}
        receiverId=""
        setReceiverId={vi.fn()}
        clearFieldError={vi.fn()}
        fieldErrors={{}}
        managers={[]}
        isManager
        setPayerId={vi.fn()}
        {...(managerParties ? { managerParties } : {})}
      />,
      { wrapper: I18nTestProvider },
    )
    return screen.getByRole('combobox', { name: 'Хто оплатив' })
  }

  it('without managerParties the payer picker offers no option', async () => {
    fireEvent.click(renderManager())
    await screen.findByRole('listbox')
    expect(screen.queryAllByRole('option')).toHaveLength(0)
  })

  it('with no self entry and no chosen payer the picker shows its empty placeholder state', () => {
    const payer = renderManager([{ id: 'adm-1', displayName: 'Максим', isSelf: false }])
    expect(payer).toHaveAttribute('data-placeholder')
    expect(payer).not.toHaveTextContent('Максим')
  })

  it('with a self entry and no chosen payer the picker selects himself', () => {
    const payer = renderManager(PARTIES)
    expect(payer).not.toHaveAttribute('data-placeholder')
    expect(payer).toHaveTextContent('Я (Kostya)')
  })
})

it('every select is 44 px high on a phone', () => {
  renderFields({ isManager: true, expenseScope: 'MANAGER_SETTLEMENT', payerId: 'mgr-1' })
  for (const field of ['scope', 'payer', 'kind']) {
    expect(screen.getByTestId(`create-transaction-expense-${field}-trigger`)).toHaveClass(
      'min-h-[44px]',
      'sm:min-h-0',
      'h-9',
      'text-sm',
    )
  }
})
