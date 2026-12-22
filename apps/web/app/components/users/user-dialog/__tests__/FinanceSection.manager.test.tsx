/**
 * task-manager-share-slider (AC 1, 3, 4): a MANAGER has no salary. The finance section shows the
 * manager's share of net profit as a ShareSlider (0-100, starting at 0), refuses 0 on submit, and
 * renders it only for an ADMIN viewer (`canSetManagerShare`).
 */
import { render as rtlRender, screen, fireEvent, waitFor } from '@testing-library/react'
import { useForm } from '@tanstack/react-form'
import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { FinanceSection } from '../FinanceSection'

function render(ui: ReactElement) {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

vi.mock('@/components/pending-share/cancel-pending-share', () => ({
  PendingShareEditNotice: () => null,
}))
vi.mock('@/components/ui/amount-currency-input', () => ({
  AmountCurrencyInput: () => <div data-testid="amount-currency" />,
}))

function Harness({
  role = 'MANAGER',
  managerSharePercent = 0,
  canSetManagerShare = true,
  isCreate = true,
  onSubmit,
}: {
  role?: string
  managerSharePercent?: number
  canSetManagerShare?: boolean | 'omit'
  isCreate?: boolean
  onSubmit?: () => void
}) {
  const form = useForm({
    defaultValues: {
      role,
      seniorSharePercent: 40,
      dropSharePercent: 5,
      managerSharePercent,
      monthlySalary: '',
      salaryCurrency: 'USD',
    },
    onSubmit: () => onSubmit?.(),
  })
  return (
    <>
      <FinanceSection
        form={form}
        isCreate={isCreate}
        editingUser={null}
        exchangeRates={undefined}
        {...(canSetManagerShare !== 'omit' && { canSetManagerShare })}
      />
      <button data-testid="to-manager" onClick={() => form.setFieldValue('role', 'MANAGER')} />
      <button data-testid="to-junior" onClick={() => form.setFieldValue('role', 'JUNIOR')} />
      <button data-testid="submit" onClick={() => void form.handleSubmit()} />
    </>
  )
}

const slider = () => screen.getByRole('slider', { name: 'Частка менеджера у відсотках' })
const numberInput = () => screen.getByRole('spinbutton', { name: 'Частка менеджера у відсотках' })

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('FinanceSection — MANAGER', () => {
  it('shows the manager share slider at 0 and no salary row', () => {
    render(<Harness />)
    expect(screen.getByText('Частка менеджера (%)')).toBeInTheDocument()
    expect(slider()).toHaveValue('0')
    expect(slider()).toHaveAttribute('min', '0')
    expect(slider()).toHaveAttribute('max', '100')
    expect(screen.queryByTestId('amount-currency')).not.toBeInTheDocument()
  })

  it('shows the hint, and no error before the first submit even at 0', () => {
    render(<Harness />)
    expect(screen.getByText('Скільки чистого прибутку отримує менеджер')).toBeInTheDocument()
    expect(
      screen.queryByText('Вкажіть частку менеджера від чистого прибутку: від 1 до 100%'),
    ).not.toBeInTheDocument()
    expect(numberInput()).not.toHaveAttribute('aria-invalid')
  })

  it('hides the share when the caller does not grant it (the default)', () => {
    render(<Harness canSetManagerShare="omit" />)
    expect(screen.queryByRole('slider')).not.toBeInTheDocument()
  })

  it('refuses a submit at 0 with a field error and marks the input invalid', async () => {
    const onSubmit = vi.fn()
    render(<Harness onSubmit={onSubmit} />)
    fireEvent.click(screen.getByTestId('submit'))
    expect(
      await screen.findByText('Вкажіть частку менеджера від чистого прибутку: від 1 до 100%'),
    ).toBeInTheDocument()
    expect(numberInput()).toHaveAttribute('aria-invalid', 'true')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('submits once the share is above 0', async () => {
    const onSubmit = vi.fn()
    render(<Harness onSubmit={onSubmit} />)
    fireEvent.change(slider(), { target: { value: '40' } })
    fireEvent.click(screen.getByTestId('submit'))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
  })

  it('shows the stored percent on edit', () => {
    render(<Harness isCreate={false} managerSharePercent={30} />)
    expect(slider()).toHaveValue('30')
  })

  it('switching to MANAGER hides the salary and shows the slider; switching away restores it', () => {
    render(<Harness role="JUNIOR" />)
    expect(screen.getByTestId('amount-currency')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('to-manager'))
    expect(slider()).toBeInTheDocument()
    expect(screen.queryByTestId('amount-currency')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('to-junior'))
    expect(screen.queryByRole('slider')).not.toBeInTheDocument()
    expect(screen.getByTestId('amount-currency')).toBeInTheDocument()
  })

  it('a non-ADMIN viewer sees neither the slider nor a salary, and 0 does not block submit', async () => {
    const onSubmit = vi.fn()
    render(<Harness canSetManagerShare={false} managerSharePercent={30} onSubmit={onSubmit} />)
    expect(screen.queryByRole('slider')).not.toBeInTheDocument()
    expect(screen.queryByText('30%')).not.toBeInTheDocument()
    expect(screen.queryByTestId('amount-currency')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('submit'))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
  })
})
