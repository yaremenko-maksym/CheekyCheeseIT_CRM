/**
 * Characterization tests for `FinanceSection` (SENIOR share | DROP share | salary)
 * after it moved out of `UserDialog.tsx` verbatim. SECURITY-SENSITIVE (finance):
 * pins the role gating (which fields each role sees), the share defaults (40 / 5),
 * the 1-100 / 0-100 onBlur validators and the pending-share notice wiring through a
 * real TanStack form.
 */
import { render as rtlRender, screen, fireEvent, waitFor } from '@testing-library/react'
import { useForm } from '@tanstack/react-form'
import type { ReactElement } from 'react'
import type { UserProfileDto } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { FinanceSection } from '../FinanceSection'

function render(ui: ReactElement) {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

// The notice owns a react-query mutation; only the props the section feeds it matter here.
vi.mock('@/components/pending-share/cancel-pending-share', () => ({
  PendingShareEditNotice: (props: {
    scope: string
    id: string
    pendingPercent: number
    approverName: string
  }) => (
    <div
      data-testid="pending-notice"
      data-scope={props.scope}
      data-id={props.id}
      data-percent={props.pendingPercent}
      data-approver={props.approverName}
    />
  ),
}))

// The real input fetches the NBU rate via react-query; the section only wires props.
vi.mock('@/components/ui/amount-currency-input', () => ({
  AmountCurrencyInput: (props: {
    amount: string
    currency: string
    label: string
    currencyLabel: string
    placeholder: string
    onAmountChange: (v: string) => void
    onCurrencyChange: (v: string) => void
    error?: string
    errorTestId?: string
  }) => (
    <div data-testid="amount-currency">
      <span data-testid="amount-label">{props.label}</span>
      <span data-testid="currency-label">{props.currencyLabel}</span>
      <span data-testid="amount-placeholder">{props.placeholder}</span>
      <span data-testid="amount-value">{props.amount}</span>
      <span data-testid="currency-value">{props.currency}</span>
      <button data-testid="set-amount" onClick={() => props.onAmountChange('1234')} />
      <button data-testid="set-currency" onClick={() => props.onCurrencyChange('EUR')} />
      {props.error && <p data-testid={props.errorTestId}>{props.error}</p>}
    </div>
  ),
}))

type Pending = NonNullable<UserProfileDto['pendingSeniorShare']>
type EditingUser = Pick<UserProfileDto, 'id' | 'pendingSeniorShare'> &
  Partial<Pick<UserProfileDto, 'role' | 'monthlySalary'>>

interface Defaults {
  role?: string
  seniorSharePercent?: number | undefined
  dropSharePercent?: number | undefined
  monthlySalary?: string | undefined
  salaryCurrency?: string
}

function Harness({
  defaults = {},
  isCreate = false,
  editingUser = null,
  onSubmit,
}: {
  defaults?: Defaults
  isCreate?: boolean
  editingUser?: EditingUser | null
  onSubmit?: () => void
}) {
  const form = useForm({
    defaultValues: {
      role: 'SENIOR',
      seniorSharePercent: undefined as number | undefined,
      dropSharePercent: undefined as number | undefined,
      monthlySalary: '',
      salaryCurrency: 'USD',
      ...defaults,
    },
    onSubmit: () => onSubmit?.(),
  })
  return (
    <>
      <FinanceSection
        form={form}
        isCreate={isCreate}
        editingUser={editingUser}
        exchangeRates={undefined}
      />
      <button data-testid="to-drop" onClick={() => form.setFieldValue('role', 'DROP')} />
      <button data-testid="to-junior" onClick={() => form.setFieldValue('role', 'JUNIOR')} />
      <button
        data-testid="senior-out"
        onClick={() => form.setFieldValue('seniorSharePercent', 0)}
      />
      <button data-testid="drop-out" onClick={() => form.setFieldValue('dropSharePercent', 101)} />
      <button data-testid="submit" onClick={() => void form.handleSubmit()} />
      <form.Subscribe selector={(s) => s.values}>
        {(v) => <output data-testid="values">{JSON.stringify(v)}</output>}
      </form.Subscribe>
    </>
  )
}

function values() {
  return JSON.parse(screen.getByTestId('values').textContent ?? '{}') as Record<string, unknown>
}

const pending = (over: Partial<Pending> = {}): Pending =>
  ({
    percent: 30,
    effectivePercentAfterApproval: 30,
    approverName: 'Олексій',
    ...over,
  }) as Pending

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('FinanceSection — SENIOR', () => {
  it('shows the section title, the senior share slider and nothing salary/drop related', () => {
    render(<Harness />)
    expect(screen.getByRole('heading', { name: 'Фінанси' })).toBeInTheDocument()
    expect(screen.getByText('Частка сеньйора (%)')).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: 'Частка сеньйора у відсотках' })).toBeInTheDocument()
    expect(
      screen.getByText(
        'Те, що сеньйор залишає собі. Нове значення набуде чинності після підтвердження сеньйора.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('amount-currency')).not.toBeInTheDocument()
    expect(screen.queryByText('Частка дропа (%)')).not.toBeInTheDocument()
  })

  it('defaults the slider to 40 when the form value is unset, and shows a set value otherwise', () => {
    const { unmount } = render(<Harness />)
    expect(screen.getByRole('spinbutton')).toHaveValue(40)
    expect(screen.getByRole('slider')).toHaveValue('40')
    unmount()
    render(<Harness defaults={{ seniorSharePercent: 33 }} />)
    expect(screen.getByRole('spinbutton')).toHaveValue(33)
  })

  it('defaults the slider to 40 for a NEW senior (create mode) when the form value is unset', () => {
    render(<Harness isCreate />)
    expect(screen.getByRole('spinbutton')).toHaveValue(40)
    expect(screen.getByRole('slider')).toHaveValue('40')
  })

  it('keeps an existing senior share in create mode too (a set value is never replaced)', () => {
    render(<Harness isCreate defaults={{ seniorSharePercent: 26 }} />)
    expect(screen.getByRole('spinbutton')).toHaveValue(26)
  })

  it('keeps the slider at the form value 0 (nullish-only default)', () => {
    render(<Harness defaults={{ seniorSharePercent: 0 }} />)
    expect(screen.getByRole('spinbutton')).toHaveValue(0)
  })

  it('writes slider changes into the form value', () => {
    render(<Harness />)
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '55' } })
    expect(values().seniorSharePercent).toBe(55)
  })

  it('marks the label required only in create mode', () => {
    const { unmount } = render(<Harness isCreate />)
    expect(screen.getByText('*')).toBeInTheDocument()
    unmount()
    render(<Harness />)
    expect(screen.queryByText('*')).not.toBeInTheDocument()
  })

  it('shows the 1-100 range error after blur on an out-of-range value, none for a valid one', async () => {
    render(<Harness defaults={{ seniorSharePercent: 40 }} />)
    fireEvent.blur(screen.getByRole('spinbutton'))
    await Promise.resolve()
    expect(screen.queryByText('Вкажіть від 1 до 100')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('senior-out'))
    fireEvent.blur(screen.getByRole('spinbutton'))
    expect(await screen.findByText('Вкажіть від 1 до 100')).toBeInTheDocument()
    expect(screen.getByRole('spinbutton')).toHaveClass('border-destructive')
  })

  it('does not surface the range error before the field is touched', async () => {
    render(<Harness defaults={{ seniorSharePercent: 40 }} />)
    fireEvent.click(screen.getByTestId('senior-out'))
    await Promise.resolve()
    expect(screen.queryByText('Вкажіть від 1 до 100')).not.toBeInTheDocument()
  })

  describe('pending share notice', () => {
    it('is absent without an editing user (create mode) or without a pending proposal', () => {
      const { unmount } = render(<Harness isCreate editingUser={null} />)
      expect(screen.queryByTestId('pending-notice')).not.toBeInTheDocument()
      unmount()
      render(<Harness editingUser={{ id: 'u1', pendingSeniorShare: null }} />)
      expect(screen.queryByTestId('pending-notice')).not.toBeInTheDocument()
    })

    it('renders with the proposed percent, approver and user scope/id', () => {
      render(
        <Harness editingUser={{ id: 'user-7', pendingSeniorShare: pending({ percent: 35 }) }} />,
      )
      const n = screen.getByTestId('pending-notice')
      expect(n).toHaveAttribute('data-scope', 'user')
      expect(n).toHaveAttribute('data-id', 'user-7')
      expect(n).toHaveAttribute('data-percent', '35')
      expect(n).toHaveAttribute('data-approver', 'Олексій')
    })

    it('uses effectivePercentAfterApproval (never 0) when the proposal clears the override', () => {
      render(
        <Harness
          editingUser={{
            id: 'u1',
            pendingSeniorShare: pending({ percent: null, effectivePercentAfterApproval: 20 }),
          }}
        />,
      )
      expect(screen.getByTestId('pending-notice')).toHaveAttribute('data-percent', '20')
    })

    it('keeps a literal 0% proposal as 0 (only null falls back)', () => {
      render(
        <Harness
          editingUser={{
            id: 'u1',
            pendingSeniorShare: pending({ percent: 0, effectivePercentAfterApproval: 20 }),
          }}
        />,
      )
      expect(screen.getByTestId('pending-notice')).toHaveAttribute('data-percent', '0')
    })

    it.each(['JUNIOR', 'MANAGER'])('is not rendered for %s even when a proposal exists', (role) => {
      render(
        <Harness defaults={{ role }} editingUser={{ id: 'u1', pendingSeniorShare: pending() }} />,
      )
      expect(screen.queryByTestId('pending-notice')).not.toBeInTheDocument()
    })
  })
})

describe('FinanceSection — DROP', () => {
  it('shows only the drop share slider with its hint and the 5% default note', () => {
    render(<Harness defaults={{ role: 'DROP' }} />)
    expect(screen.getByText('Частка дропа (%)')).toBeInTheDocument()
    expect(screen.getByText('Скільки дроп залишає собі з кожної виплати')).toBeInTheDocument()
    expect(screen.getByText('За замовчуванням 5%')).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: 'Частка дропа у відсотках' })).toBeInTheDocument()
    expect(screen.queryByText('Частка сеньйора (%)')).not.toBeInTheDocument()
    expect(screen.queryByTestId('amount-currency')).not.toBeInTheDocument()
  })

  it('defaults to 5, allows 0 as the minimum, and writes changes into the form', () => {
    render(<Harness defaults={{ role: 'DROP' }} />)
    expect(screen.getByRole('spinbutton')).toHaveValue(5)
    expect(screen.getByRole('slider')).toHaveAttribute('min', '0')
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '0' } })
    expect(values().dropSharePercent).toBe(0)
  })

  it('shows a set value instead of the default', () => {
    render(<Harness defaults={{ role: 'DROP', dropSharePercent: 12 }} />)
    expect(screen.getByRole('spinbutton')).toHaveValue(12)
  })

  it('marks the label required only in create mode', () => {
    const { unmount } = render(<Harness defaults={{ role: 'DROP' }} isCreate />)
    expect(screen.getByText('*')).toBeInTheDocument()
    unmount()
    render(<Harness defaults={{ role: 'DROP' }} />)
    expect(screen.queryByText('*')).not.toBeInTheDocument()
  })

  it('replaces the hint with the 0-100 range error after blur on an invalid value', async () => {
    render(<Harness defaults={{ role: 'DROP', dropSharePercent: 5 }} />)
    fireEvent.blur(screen.getByRole('spinbutton'))
    await Promise.resolve()
    expect(screen.queryByText('Вкажіть від 0 до 100')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('drop-out'))
    fireEvent.blur(screen.getByRole('spinbutton'))
    expect(await screen.findByText('Вкажіть від 0 до 100')).toBeInTheDocument()
    expect(screen.queryByText('Скільки дроп залишає собі з кожної виплати')).not.toBeInTheDocument()
    expect(screen.getByRole('spinbutton')).toHaveClass('border-destructive')
  })
})

describe('FinanceSection — salary (every other role)', () => {
  it('shows salary + currency input and neither share slider', () => {
    render(<Harness defaults={{ role: 'JUNIOR', monthlySalary: '900', salaryCurrency: 'UAH' }} />)
    expect(screen.getByText('Місячна зарплата')).toBeInTheDocument()
    expect(screen.getByTestId('amount-label')).toHaveTextContent('Сума')
    expect(screen.getByTestId('currency-label')).toHaveTextContent('Валюта')
    expect(screen.getByTestId('amount-placeholder')).toHaveTextContent('0')
    expect(screen.getByTestId('amount-value')).toHaveTextContent('900')
    expect(screen.getByTestId('currency-value')).toHaveTextContent('UAH')
    expect(screen.queryByRole('slider')).not.toBeInTheDocument()
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument()
  })

  it('renders an empty amount (not "undefined") when the form value is unset', () => {
    render(<Harness defaults={{ role: 'JUNIOR', monthlySalary: undefined }} />)
    expect(screen.getByTestId('amount-value')).toBeEmptyDOMElement()
  })

  // task-manager-share-slider: a MANAGER has no salary (FinanceSection.manager.test.tsx).
  it.each(['ADMIN', 'HR'])('%s sees the salary field, not a share slider', (role) => {
    render(<Harness defaults={{ role }} />)
    expect(screen.getByTestId('amount-currency')).toBeInTheDocument()
    expect(screen.queryByRole('slider')).not.toBeInTheDocument()
  })

  it('writes amount and currency changes into the form', () => {
    render(<Harness defaults={{ role: 'JUNIOR' }} />)
    fireEvent.click(screen.getByTestId('set-amount'))
    fireEvent.click(screen.getByTestId('set-currency'))
    expect(values().monthlySalary).toBe('1234')
    expect(values().salaryCurrency).toBe('EUR')
  })
})

// Owner decision: every JUNIOR / HR has a monthly salary (shared `isMonthlySalaryMissing`).
describe('FinanceSection — salary required for JUNIOR / HR', () => {
  const REQUIRED_UK = 'Вкажіть місячну зарплату більше нуля для джуніора та HR'
  const salaryLabel = () => screen.getByText('Місячна зарплата')

  it.each(['JUNIOR', 'HR'])(
    '%s: the salary is marked required and an empty one is refused on submit',
    async (role) => {
      render(<Harness isCreate defaults={{ role }} />)
      expect(salaryLabel()).toHaveTextContent('Місячна зарплата*')
      expect(screen.queryByText(REQUIRED_UK)).not.toBeInTheDocument()
      fireEvent.click(screen.getByTestId('submit'))
      expect(await screen.findByTestId('user-monthly-salary-error')).toHaveTextContent(REQUIRED_UK)
      // the message follows the value once shown
      fireEvent.click(screen.getByTestId('set-amount'))
      await waitFor(() => expect(screen.queryByText(REQUIRED_UK)).not.toBeInTheDocument())
    },
  )

  it('a refused JUNIOR submits once a salary is entered, or once the role leaves the rule', async () => {
    const paid = vi.fn()
    const { unmount } = render(<Harness isCreate defaults={{ role: 'JUNIOR' }} onSubmit={paid} />)
    fireEvent.click(screen.getByTestId('submit'))
    await screen.findByTestId('user-monthly-salary-error')
    expect(paid).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('set-amount'))
    fireEvent.click(screen.getByTestId('submit'))
    await waitFor(() => expect(paid).toHaveBeenCalledTimes(1))
    unmount()

    const switched = vi.fn()
    render(<Harness isCreate defaults={{ role: 'JUNIOR' }} onSubmit={switched} />)
    fireEvent.click(screen.getByTestId('submit'))
    await screen.findByTestId('user-monthly-salary-error')
    expect(switched).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('to-drop'))
    fireEvent.click(screen.getByTestId('submit'))
    await waitFor(() => expect(switched).toHaveBeenCalledTimes(1))
  })

  it.each(['ACCOUNTANT'])('%s: the salary stays optional', async (role) => {
    const saved = vi.fn()
    render(<Harness isCreate defaults={{ role }} onSubmit={saved} />)
    expect(salaryLabel()).toHaveTextContent(/^Місячна зарплата$/)
    fireEvent.click(screen.getByTestId('submit'))
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
    expect(screen.queryByText(REQUIRED_UK)).not.toBeInTheDocument()
  })

  it('edit: a legacy JUNIOR saved without a salary is not refused', async () => {
    const editingUser = {
      id: 'u1',
      pendingSeniorShare: null,
      role: 'JUNIOR',
      monthlySalary: null,
    } as const
    const saved = vi.fn()
    render(<Harness defaults={{ role: 'JUNIOR' }} editingUser={editingUser} onSubmit={saved} />)
    fireEvent.click(screen.getByTestId('submit'))
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
    expect(screen.queryByText(REQUIRED_UK)).not.toBeInTheDocument()
  })

  it('edit: clearing the salary of a paid HR is refused', async () => {
    const editingUser = {
      id: 'u1',
      pendingSeniorShare: null,
      role: 'HR',
      monthlySalary: '900.00',
    } as const
    const saved = vi.fn()
    render(
      <Harness
        defaults={{ role: 'HR', monthlySalary: '' }}
        editingUser={editingUser}
        onSubmit={saved}
      />,
    )
    fireEvent.click(screen.getByTestId('submit'))
    expect(await screen.findByTestId('user-monthly-salary-error')).toHaveTextContent(REQUIRED_UK)
    expect(saved).not.toHaveBeenCalled()
  })

  // SO1 SO-1: an update PATCH sends no `role`, so the API judges the STORED role. The form does too.
  it('edit: a stored JUNIOR picked as ACCOUNTANT with a cleared salary is refused, no save', async () => {
    const editingUser = {
      id: 'u1',
      pendingSeniorShare: null,
      role: 'JUNIOR' as const,
      monthlySalary: '900',
    }
    const saved = vi.fn()
    render(
      <Harness
        defaults={{ role: 'ACCOUNTANT', monthlySalary: '' }}
        editingUser={editingUser}
        onSubmit={saved}
      />,
    )
    expect(salaryLabel()).toHaveTextContent('Місячна зарплата*')
    fireEvent.click(screen.getByTestId('submit'))
    expect(await screen.findByTestId('user-monthly-salary-error')).toHaveTextContent(REQUIRED_UK)
    expect(saved).not.toHaveBeenCalled()
  })

  it('edit: a stored SENIOR picked as HR without a salary is not asked for one', async () => {
    const editingUser = {
      id: 'u1',
      pendingSeniorShare: null,
      role: 'SENIOR' as const,
      monthlySalary: null,
    }
    const saved = vi.fn()
    render(<Harness defaults={{ role: 'HR' }} editingUser={editingUser} onSubmit={saved} />)
    expect(salaryLabel()).toHaveTextContent(/^Місячна зарплата$/)
    fireEvent.click(screen.getByTestId('submit'))
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
    expect(screen.queryByText(REQUIRED_UK)).not.toBeInTheDocument()
  })
})

describe('FinanceSection — role switching', () => {
  it('swaps the visible fields reactively when the role changes', async () => {
    render(<Harness />)
    expect(screen.getByText('Частка сеньйора (%)')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('to-drop'))
    await waitFor(() => expect(screen.getByText('Частка дропа (%)')).toBeInTheDocument())
    expect(screen.queryByText('Частка сеньйора (%)')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('to-junior'))
    await waitFor(() => expect(screen.getByTestId('amount-currency')).toBeInTheDocument())
    expect(screen.queryByText('Частка дропа (%)')).not.toBeInTheDocument()
  })
})
