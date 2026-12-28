/**
 * Direct tests for the form sections extracted verbatim from `CreateTransactionDialog`
 * (`create-transaction/*`): each is rendered on its own with props, so a field's
 * wiring (which setter / error-clearer it calls with what) and its observable state
 * (error styling, fallbacks, gate hints) is pinned without driving the whole dialog.
 * Expected values are literals; class assertions pin the error / active / inactive
 * state the user actually sees.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { ReceiptState } from '../../ReceiptInput'
import type { ProjectOption, UserOption } from '../create-transaction/shared'

// ReceiptInput owns upload mutations — replace it with a button that emits a change.
vi.mock('../../ReceiptInput', () => ({
  ReceiptInput: (props: {
    onChange: (s: ReceiptState) => void
    explorerOnly: boolean
    label: string
    error?: string
    errorTestId?: string
  }) => (
    <button
      data-testid="fake-receipt-input"
      data-explorer-only={String(props.explorerOnly)}
      data-label={props.label}
      data-error={props.error ?? ''}
      data-error-testid={props.errorTestId}
      onClick={() =>
        props.onChange({
          mode: 'url',
          documentId: null,
          externalUrl: 'https://x.test/r',
          fileName: '',
          previewUrl: null,
          mimeType: '',
        })
      }
    />
  ),
  emptyReceiptState: () => ({}),
}))

import { AdminIncomeReceiverField } from '../create-transaction/AdminIncomeReceiverField'
import { ExpenseCategoryField } from '../create-transaction/ExpenseCategoryField'
import { ProjectSelectSection } from '../create-transaction/ProjectSelectSection'
import { ReceiptField } from '../create-transaction/ReceiptField'
import { SalaryFields } from '../create-transaction/SalaryFields'
import { TypeSelector } from '../create-transaction/TypeSelector'

const ADMINS: UserOption[] = [
  { id: 'adm-1', displayName: 'Alice Admin', role: 'ADMIN' },
  { id: 'adm-2', displayName: 'Bob Admin', role: 'ADMIN' },
]

function ui(node: React.ReactNode) {
  return render(<I18nTestProvider>{node}</I18nTestProvider>)
}

async function pick(triggerTestId: string, optionName: string) {
  fireEvent.click(screen.getByTestId(triggerTestId))
  fireEvent.click(await screen.findByRole('option', { name: optionName }))
}

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('AdminIncomeReceiverField', () => {
  function renderField(over: Partial<Parameters<typeof AdminIncomeReceiverField>[0]> = {}) {
    const props = {
      receiverId: '',
      setReceiverId: vi.fn(),
      clearFieldError: vi.fn(),
      fieldErrors: {} as Record<string, string>,
      adminUsers: ADMINS,
      projectManager: undefined,
      isSelectedProjectUsdt: false,
      ...over,
    }
    ui(<AdminIncomeReceiverField {...props} />)
    return props
  }

  it('picking an admin stores it and clears the receiver error', async () => {
    const props = renderField()
    await pick('admin-income-receiver-trigger', 'Bob Admin')
    expect(props.setReceiverId).toHaveBeenCalledWith('adm-2')
    expect(props.clearFieldError).toHaveBeenCalledWith('receiver')
  })

  it('error state: red border + the message', () => {
    renderField({ fieldErrors: { receiver: 'Виберіть отримувача' } })
    expect(screen.getByTestId('admin-income-receiver-trigger')).toHaveClass(
      'min-h-[44px]',
      'sm:min-h-0',
      'h-9',
      'text-sm',
      'border-destructive',
    )
    expect(screen.getByTestId('admin-income-error-receiver')).toHaveTextContent(
      'Виберіть отримувача',
    )
  })

  it('no error: plain border and no message', () => {
    renderField()
    const trigger = screen.getByTestId('admin-income-receiver-trigger')
    expect(trigger).toHaveClass('h-9', 'text-sm')
    expect(trigger).not.toHaveClass('border-destructive')
    expect(screen.queryByTestId('admin-income-error-receiver')).not.toBeInTheDocument()
  })

  // The company account is gone: the Select lists the admins only, with no balance hint.
  it('offers only the admins, never a company account', async () => {
    renderField()
    fireEvent.click(screen.getByTestId('admin-income-receiver-trigger'))
    const names = (await screen.findAllByRole('option')).map((o) => o.textContent)
    expect(names).toEqual(['Alice Admin', 'Bob Admin'])
    expect(screen.queryByTestId('create-transaction-company-balance-hint')).not.toBeInTheDocument()
  })
})

describe('SalaryFields', () => {
  const EMPLOYEES: UserOption[] = [
    { id: 'emp-1', displayName: 'Eve Employee', role: 'JUNIOR' },
    { id: 'emp-2', displayName: 'Sam Senior', role: 'SENIOR' },
  ]

  function renderField(over: Partial<Parameters<typeof SalaryFields>[0]> = {}) {
    const props = {
      receiverId: '',
      setReceiverId: vi.fn(),
      clearFieldError: vi.fn(),
      fieldErrors: {} as Record<string, string>,
      salaryTargets: EMPLOYEES,
      salaryTargetsLoadFailed: false,
      salaryTargetsRetrying: false,
      onRetrySalaryTargets: vi.fn(),
      salaryMonth: '2025-03',
      setSalaryMonth: vi.fn(),
      minMonth: undefined,
      ...over,
    }
    ui(<SalaryFields {...props} />)
    return props
  }

  it('picking an employee stores it and clears the receiver error', async () => {
    const props = renderField()
    fireEvent.click(screen.getByTestId('create-transaction-receiver-trigger'))
    expect(await screen.findByRole('option', { name: /Eve Employee/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Sam Senior/ })).toHaveTextContent('(SENIOR)')
    fireEvent.click(screen.getByRole('option', { name: /Eve Employee/ }))
    expect(props.setReceiverId).toHaveBeenCalledWith('emp-1')
    expect(props.clearFieldError).toHaveBeenCalledWith('receiver')
  })

  it('the month and the year are 44 px high on a phone', () => {
    renderField()
    for (const part of ['month', 'year']) {
      expect(screen.getByTestId(`create-transaction-salary-${part}-select`)).toHaveClass(
        'max-sm:min-h-11',
      )
    }
  })

  it('receiver error: red border + message; otherwise neither', () => {
    renderField({ fieldErrors: { receiver: 'Виберіть співробітника' } })
    expect(screen.getByTestId('create-transaction-receiver-trigger')).toHaveClass(
      'min-h-[44px]',
      'sm:min-h-0',
      'h-9',
      'text-sm',
      'border-destructive',
    )
    expect(screen.getByTestId('create-transaction-error-receiver')).toHaveTextContent(
      'Виберіть співробітника',
    )
  })

  it('no receiver error: plain border, no message', () => {
    renderField()
    expect(screen.getByTestId('create-transaction-receiver-trigger')).not.toHaveClass(
      'border-destructive',
    )
    expect(screen.queryByTestId('create-transaction-error-receiver')).not.toBeInTheDocument()
  })

  it('the month field shows the Ukrainian month name + year of the value', () => {
    renderField()
    expect(screen.getByTestId('create-transaction-salary-month-select')).toHaveTextContent(
      'Березень',
    )
    expect(screen.getByTestId('create-transaction-salary-year-select')).toHaveTextContent('2025')
  })

  it('choosing a month reports a complete YYYY-MM', async () => {
    const props = renderField()
    fireEvent.click(screen.getByTestId('create-transaction-salary-month-select'))
    fireEvent.click(await screen.findByTestId('salary-month-option-04'))
    expect(props.setSalaryMonth).toHaveBeenCalledWith('2025-04')
  })

  it('choosing a year keeps the month and reports YYYY-MM', async () => {
    const props = renderField()
    const year = new Date().getFullYear() // the list moves with the calendar, a fixed year leaves it
    fireEvent.click(screen.getByTestId('create-transaction-salary-year-select'))
    fireEvent.click(await screen.findByTestId(`salary-year-option-${year}`))
    expect(props.setSalaryMonth).toHaveBeenCalledWith(`${year}-03`)
  })

  it('renders no native month input (nothing carries the YYYY-MM display value)', () => {
    renderField()
    expect(screen.queryByDisplayValue('2025-03')).not.toBeInTheDocument()
  })

  it('the month group is named by the visible "Місяць" label', () => {
    renderField()
    expect(screen.getByRole('group', { name: 'Місяць' })).toHaveAttribute(
      'data-testid',
      'create-transaction-salary-month',
    )
  })

  it('stacks the receiver and month fields in one column below sm, two from sm', () => {
    renderField()
    expect(screen.getByTestId('create-transaction-salary-grid')).toHaveClass(
      'grid-cols-1',
      'sm:grid-cols-2',
    )
  })
})

describe('TypeSelector', () => {
  it('marks the active type and reports a click on another one', () => {
    const onSelectType = vi.fn()
    ui(
      <TypeSelector
        availableTypes={['ADMIN_INCOME', 'EXPENSE']}
        type="ADMIN_INCOME"
        onSelectType={onSelectType}
        isAdmin
      />,
    )
    const active = screen.getByTestId('create-transaction-type-admin_income')
    const inactive = screen.getByTestId('create-transaction-type-expense')
    expect(active).toHaveClass(
      'flex',
      'items-center',
      'gap-3',
      'rounded-lg',
      'border',
      'px-3',
      'py-2',
      'text-left',
      'transition-all',
      'border-primary',
      'bg-primary/8',
      'text-foreground',
    )
    expect(inactive).toHaveClass(
      'flex',
      'items-center',
      'gap-3',
      'rounded-lg',
      'border',
      'border-border',
      'bg-muted/20',
      'text-muted-foreground',
      'hover:border-border/80',
      'hover:bg-muted/40',
    )
    expect(inactive).not.toHaveClass('border-primary')
    fireEvent.click(inactive)
    expect(onSelectType).toHaveBeenCalledWith('EXPENSE')
  })
})

describe('ExpenseCategoryField', () => {
  it('suggestion chips: the typed category is highlighted, the others are muted, click fills the input', () => {
    const setCategory = vi.fn()
    ui(<ExpenseCategoryField category="" setCategory={setCategory} />)
    const chip = screen.getByTestId('create-transaction-expense-category-suggestion-0')
    expect(chip).toHaveClass(
      'border-border',
      'text-muted-foreground',
      'hover:border-border/80',
      'hover:bg-muted/50',
    )
    expect(chip).not.toHaveClass('border-primary')
    fireEvent.click(chip)
    expect(setCategory).toHaveBeenCalledWith(chip.textContent)
  })

  it('the chip equal to the typed category is highlighted', () => {
    const { unmount } = ui(<ExpenseCategoryField category="" setCategory={vi.fn()} />)
    const label = screen.getByTestId(
      'create-transaction-expense-category-suggestion-0',
    ).textContent!
    unmount()
    ui(<ExpenseCategoryField category={label} setCategory={vi.fn()} />)
    expect(screen.getByTestId('create-transaction-expense-category-suggestion-0')).toHaveClass(
      'border-primary',
      'bg-primary/10',
      'text-primary',
    )
  })
})

describe('ReceiptField', () => {
  function renderField(fieldErrors: Record<string, string> = {}) {
    const props = {
      receipt: {} as ReceiptState,
      setReceipt: vi.fn(),
      clearFieldError: vi.fn(),
      fieldErrors,
      isExplorerOnly: true,
    }
    ui(<ReceiptField {...props} />)
    return props
  }

  it('forwards the explorer-only mode and the mandatory label', () => {
    renderField()
    const input = screen.getByTestId('fake-receipt-input')
    expect(input).toHaveAttribute('data-explorer-only', 'true')
    expect(input).toHaveAttribute('data-label', 'Чек / підтвердження *')
  })

  it('a change is stored and clears the receipt error', () => {
    const props = renderField()
    fireEvent.click(screen.getByTestId('fake-receipt-input'))
    expect(props.setReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'url', externalUrl: 'https://x.test/r' }),
    )
    expect(props.clearFieldError).toHaveBeenCalledWith('receipt')
  })

  it('hands the receipt error to the input, which shows it under the field', () => {
    renderField({ receipt: 'Додайте чек' })
    const input = screen.getByTestId('fake-receipt-input')
    expect(input).toHaveAttribute('data-error', 'Додайте чек')
    expect(input).toHaveAttribute('data-error-testid', 'create-transaction-error-receipt')
    expect(screen.queryByText('Додайте чек')).not.toBeInTheDocument()
  })

  it('hands over no error when there is none', () => {
    renderField()
    expect(screen.getByTestId('fake-receipt-input')).toHaveAttribute('data-error', '')
  })
})

describe('ProjectSelectSection', () => {
  const OWN: ProjectOption = { id: 'p-own', name: 'Own Project', seniorId: 'u-1' }
  const ADMIN_POOL: ProjectOption = { id: 'p-admin', name: 'Admin Pool Project', seniorId: 'u-1' }
  const DROP_POOL: ProjectOption = {
    id: 'p-drop',
    name: 'Drop Pool Project',
    seniorId: 'u-9',
    dropId: 'u-1',
  }

  function renderSection(over: Partial<Parameters<typeof ProjectSelectSection>[0]> = {}) {
    const props = {
      type: 'ADMIN_INCOME' as const,
      projectId: '',
      fieldErrors: {} as Record<string, string>,
      adminProjects: [ADMIN_POOL],
      dropProjects: [DROP_POOL],
      myProjects: [OWN],
      projects: [OWN, ADMIN_POOL, DROP_POOL],
      userId: 'u-1',
      onProjectChange: vi.fn(),
      projectsLoaded: true,
      projectsLoadFailed: false,
      projectsRetrying: false,
      onRetryProjects: vi.fn(),
      archivedLoadFailed: false,
      archivedRetrying: false,
      onRetryArchived: vi.fn(),
      ...over,
    }
    ui(<ProjectSelectSection {...props} />)
    return props
  }

  async function optionNames(): Promise<string[]> {
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    const listbox = await screen.findByRole('listbox')
    return within(listbox)
      .getAllByRole('option')
      .map((o) => o.textContent ?? '')
  }

  it('ADMIN_INCOME offers the admin pool', async () => {
    renderSection({ type: 'ADMIN_INCOME' })
    expect(await optionNames()).toEqual(['Admin Pool Project'])
  })

  it('DROP_INCOME offers the drop pool', async () => {
    renderSection({ type: 'DROP_INCOME' })
    expect(await optionNames()).toEqual(['Drop Pool Project'])
  })

  it('SENIOR_INCOME offers the senior pool', async () => {
    renderSection({ type: 'SENIOR_INCOME' })
    expect(await optionNames()).toEqual(['Own Project'])
  })

  it('a PROJECT expense offers the ACTIVE projects of the shared list, never the ADMIN income pool', async () => {
    renderSection({
      type: 'EXPENSE',
      expenseScope: 'PROJECT',
      adminProjects: [{ ...ADMIN_POOL, status: 'ACTIVE', archivedAt: '2026-11-01T00:00:00.000Z' }],
      projects: [
        { ...OWN, status: 'ACTIVE' },
        { ...DROP_POOL, status: 'DRAFT' },
      ],
    })
    expect(await optionNames()).toEqual(['Own Project'])
  })

  it('an archived project carries its mark in the text, right after the name', async () => {
    const archived = { ...ADMIN_POOL, archivedAt: '2026-11-01T00:00:00.000Z' }
    renderSection({ type: 'ADMIN_INCOME', adminProjects: [archived, OWN] })
    expect(await optionNames()).toEqual(['Admin Pool Project (в архіві)', 'Own Project'])
    const name = screen.getByText('Admin Pool Project')
    const mark = screen.getByText('(в архіві)')
    // The innermost element that holds both.
    const line = screen
      .getAllByText((_, el) => el?.textContent === 'Admin Pool Project (в архіві)')
      .at(-1)
    expect(line).toContainElement(name)
    expect(line).toContainElement(mark)
    expect(line).toHaveClass('items-baseline', 'gap-1', 'wrap-anywhere', '[[role=combobox]_&]:flex')
    expect(name).toHaveClass('min-w-0', '[[role=combobox]_&]:truncate')
    expect(mark).toHaveClass('shrink-0', 'whitespace-nowrap', 'text-xs', 'text-muted-foreground')
  })

  it('a long name leaves the arrow of the closed select its size and a gap', () => {
    renderSection()
    expect(screen.getByTestId('create-transaction-project-trigger')).toHaveClass(
      'gap-2',
      '[&>svg]:shrink-0',
    )
  })

  it('picking a project reports its id', async () => {
    const props = renderSection({ type: 'SENIOR_INCOME' })
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Own Project' }))
    expect(props.onProjectChange).toHaveBeenCalledWith('p-own')
  })

  it('project error: red border + message; otherwise neither', () => {
    renderSection({ fieldErrors: { project: 'Виберіть проєкт' } })
    expect(screen.getByTestId('create-transaction-project-trigger')).toHaveClass(
      'min-h-[44px]',
      'sm:min-h-0',
      'h-9',
      'text-sm',
      'border-destructive',
    )
    expect(screen.getByTestId('create-transaction-error-project')).toHaveTextContent(
      'Виберіть проєкт',
    )
  })

  it('a long name never squeezes the chevron of the project select, nor touches it', () => {
    renderSection()
    expect(screen.getByTestId('create-transaction-project-trigger')).toHaveClass(
      'gap-2',
      '[&>svg]:shrink-0',
    )
  })

  it('no project error: plain border, no message', () => {
    renderSection()
    expect(screen.getByTestId('create-transaction-project-trigger')).not.toHaveClass(
      'border-destructive',
    )
    expect(screen.queryByTestId('create-transaction-error-project')).not.toBeInTheDocument()
  })

  it('a failed archived load shows under ADMIN_INCOME, the only type that offers archived projects', () => {
    const failed = { archivedLoadFailed: true }
    renderSection({ ...failed, type: 'ADMIN_INCOME' })
    const alert = screen.getByTestId('create-transaction-archived-projects-error')
    // 44 px for a finger below 1024 px.
    expect(within(alert).getByRole('button')).toHaveClass('max-lg:min-h-11')
    cleanup()
    renderSection({ ...failed, type: 'EXPENSE', expenseScope: 'PROJECT' })
    expect(screen.getByTestId('create-transaction-project-trigger')).toBeInTheDocument()
    expect(
      screen.queryByTestId('create-transaction-archived-projects-error'),
    ).not.toBeInTheDocument()
  })

  it('types without a project render no selector at all', () => {
    renderSection({ type: 'EXPENSE' })
    expect(screen.queryByTestId('create-transaction-project-trigger')).not.toBeInTheDocument()
  })

  describe('USDT gate hints', () => {
    it('SENIOR with projects, all of them USDT (empty pool) sees the senior hint only', () => {
      renderSection({
        type: 'SENIOR_INCOME',
        myProjects: [],
        projects: [{ ...OWN, paymentType: 'USDT' }],
        userId: 'u-1',
      })
      expect(screen.getByTestId('senior-income-usdt-gate-hint')).toBeInTheDocument()
      expect(screen.queryByTestId('drop-income-usdt-gate-hint')).not.toBeInTheDocument()
    })

    it('SENIOR with a usable project sees no hint', () => {
      renderSection({ type: 'SENIOR_INCOME', myProjects: [OWN], projects: [OWN], userId: 'u-1' })
      expect(screen.queryByTestId('senior-income-usdt-gate-hint')).not.toBeInTheDocument()
    })

    it('SENIOR owning nothing sees no hint', () => {
      renderSection({
        type: 'SENIOR_INCOME',
        myProjects: [],
        projects: [OWN],
        userId: 'someone-else',
      })
      expect(screen.queryByTestId('senior-income-usdt-gate-hint')).not.toBeInTheDocument()
    })

    it('the senior hint is for SENIOR_INCOME only', () => {
      renderSection({ type: 'EXPENSE', myProjects: [], projects: [OWN], userId: 'u-1' })
      expect(screen.queryByTestId('senior-income-usdt-gate-hint')).not.toBeInTheDocument()
    })

    it('DROP with projects, all of them USDT (empty pool) sees the drop hint only', () => {
      renderSection({
        type: 'DROP_INCOME',
        dropProjects: [],
        projects: [{ ...DROP_POOL, paymentType: 'USDT' }],
        userId: 'u-1',
      })
      expect(screen.getByTestId('drop-income-usdt-gate-hint')).toBeInTheDocument()
      expect(screen.queryByTestId('senior-income-usdt-gate-hint')).not.toBeInTheDocument()
    })

    it('DROP with a usable project sees no hint', () => {
      renderSection({
        type: 'DROP_INCOME',
        dropProjects: [DROP_POOL],
        projects: [DROP_POOL],
        userId: 'u-1',
      })
      expect(screen.queryByTestId('drop-income-usdt-gate-hint')).not.toBeInTheDocument()
    })

    it('DROP owning nothing sees no hint', () => {
      renderSection({
        type: 'DROP_INCOME',
        dropProjects: [],
        projects: [DROP_POOL],
        userId: 'someone-else',
      })
      expect(screen.queryByTestId('drop-income-usdt-gate-hint')).not.toBeInTheDocument()
    })

    it('the drop hint is for DROP_INCOME only', () => {
      renderSection({ type: 'EXPENSE', dropProjects: [], projects: [DROP_POOL], userId: 'u-1' })
      expect(screen.queryByTestId('drop-income-usdt-gate-hint')).not.toBeInTheDocument()
    })
  })
})
