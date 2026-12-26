/**
 * Backlog 504: an ADMIN sees who has no salary for a finished month and why, and runs the accrual
 * again after a confirm. `financeApi` is the boundary.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const getSalaryMonthGap = vi.fn()
const backfillSalaryMonth = vi.fn()
vi.mock('../../../api', () => ({
  financeApi: {
    getSalaryMonthGap: (...a: unknown[]) => getSalaryMonthGap(...a),
    backfillSalaryMonth: (...a: unknown[]) => backfillSalaryMonth(...a),
  },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }))

import { toast } from 'sonner'
import { SalaryMonthGapDialog } from '../SalaryMonthGapDialog'

const DUE = {
  userId: 'u-due',
  displayName: 'Junior Due',
  role: 'JUNIOR',
  expectedAmount: 800,
  projectId: 'p-1',
  projectName: 'Project Alpha',
  reason: null,
}
const NO_SALARY = {
  userId: 'u-none',
  displayName: 'Junior Without Salary',
  role: 'JUNIOR',
  expectedAmount: null,
  projectId: null,
  projectName: null,
  reason: 'MISSING_MONTHLY_SALARY',
}
const HR_DUE = { ...DUE, userId: 'u-hr', displayName: 'HR Due', role: 'HR', projectName: null }
const report = (...missing: object[]) => ({ month: '2026-11', missing })

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  const onClose = vi.fn()
  render(
    <QueryClientProvider client={qc}>
      <SalaryMonthGapDialog onClose={onClose} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return { onClose, invalidate, qc }
}

const backfillButton = () => screen.findByTestId('salary-gap-backfill')
const confirmButton = () => screen.findByTestId('salary-gap-backfill-confirm')

beforeAll(async () => {
  await loadCatalog('uk')
})

beforeEach(() => {
  // Only the clock is fixed: the last finished month is 2026-11.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00.000Z') })
  vi.mocked(toast.success).mockReset()
  vi.mocked(toast.warning).mockReset()
  vi.mocked(toast.error).mockReset()
  getSalaryMonthGap.mockReset().mockResolvedValue(report(DUE, HR_DUE, NO_SALARY))
  backfillSalaryMonth.mockReset().mockResolvedValue(report())
})

afterEach(() => {
  vi.useRealTimers()
})

describe('SalaryMonthGapDialog — the list', () => {
  it('opens on the last finished month and shows that it is loading', () => {
    getSalaryMonthGap.mockReturnValue(new Promise(() => {}))
    renderDialog()
    expect(screen.getByRole('dialog', { name: 'Пропущені зарплати' })).toBeInTheDocument()
    expect(screen.getByTestId('salary-gap-loading')).toBeInTheDocument()
    expect(getSalaryMonthGap).toHaveBeenCalledWith('2026-11')
  })

  it('lists everyone: the amount that is due, or the reason there is none', async () => {
    renderDialog()
    const due = await screen.findByTestId('salary-gap-row-u-due')
    expect(due).toHaveTextContent('Junior Due')
    expect(due).toHaveTextContent('Джуніор')
    expect(due).toHaveTextContent('Project Alpha')
    expect(due).toHaveTextContent('800')
    expect(due).not.toHaveTextContent('Не вказано місячну зарплату')

    expect(screen.getByTestId('salary-gap-row-u-hr')).toHaveTextContent('HR')

    const none = screen.getByTestId('salary-gap-row-u-none')
    expect(none).toHaveTextContent('Junior Without Salary')
    expect(none).toHaveTextContent('Не вказано місячну зарплату')
    expect(none).not.toHaveTextContent('0')
  })

  it('nobody missing: says so and offers no accrual', async () => {
    getSalaryMonthGap.mockResolvedValue(report())
    renderDialog()
    expect(await screen.findByTestId('salary-gap-empty')).toHaveTextContent(
      'Пропущених зарплат за листопад 2026 р. не знайдено',
    )
    expect(screen.queryByTestId('salary-gap-backfill')).not.toBeInTheDocument()
  })

  it('a failed load is an error with a retry, never an empty list', async () => {
    getSalaryMonthGap.mockRejectedValueOnce(new Error('offline'))
    renderDialog()
    expect(await screen.findByTestId('salary-gap-error')).toBeInTheDocument()
    expect(screen.queryByTestId('salary-gap-empty')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }))
    expect(await screen.findByTestId('salary-gap-list')).toBeInTheDocument()
  })

  it('a failed refresh keeps the list that already loaded', async () => {
    const { qc } = renderDialog()
    await screen.findByTestId('salary-gap-list')
    getSalaryMonthGap.mockRejectedValue(new Error('offline'))
    const queryKey = ['finance-summary', 'salary-month-gap', '2026-11']
    await act(async () => qc.refetchQueries({ queryKey }))
    expect(qc.getQueryState(queryKey)?.status).toBe('error')
    expect(screen.getByTestId('salary-gap-list')).toBeInTheDocument()
    expect(screen.queryByTestId('salary-gap-error')).not.toBeInTheDocument()
  })

  it('only people without a salary: no accrual to run, and what to do instead', async () => {
    getSalaryMonthGap.mockResolvedValue(report(NO_SALARY))
    renderDialog()
    expect(await screen.findByTestId('salary-gap-no-salary-hint')).toBeInTheDocument()
    expect(screen.queryByTestId('salary-gap-backfill')).not.toBeInTheDocument()
  })
})

describe('SalaryMonthGapDialog — the accrual', () => {
  it('asks first, and a cancel sends nothing', async () => {
    renderDialog()
    fireEvent.click(await backfillButton())
    const confirm = await screen.findByRole('alertdialog')
    expect(confirm).toHaveTextContent('очікують на виплату: 2')
    // Said in the window and again in the confirmation.
    const note = 'Суми беруться із зарплат, які діють сьогодні, а не в обраному місяці.'
    expect(screen.getByTestId('salary-gap-amounts-note')).toHaveTextContent(note)
    expect(confirm).toHaveTextContent(note)
    expect(confirm).toHaveTextContent('Кожен отримає сповіщення.')
    // Only the people who get a salary, not the one without an amount.
    expect(within(confirm).getByTestId('salary-gap-confirm-names')).toHaveTextContent(
      new RegExp(`^${DUE.displayName}, ${HR_DUE.displayName}$`),
    )
    expect(backfillSalaryMonth).not.toHaveBeenCalled()
    fireEvent.click(within(confirm).getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(backfillSalaryMonth).not.toHaveBeenCalled()
  })

  it('shows who is left after it, refreshes the lists and stays open', async () => {
    getSalaryMonthGap.mockResolvedValueOnce(report(DUE, NO_SALARY))
    getSalaryMonthGap.mockResolvedValue(report(NO_SALARY))
    backfillSalaryMonth.mockResolvedValue(report(NO_SALARY))
    const { invalidate, onClose } = renderDialog()
    fireEvent.click(await backfillButton())
    fireEvent.click(await confirmButton())

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    expect(backfillSalaryMonth).toHaveBeenCalledWith('2026-11')
    await waitFor(() =>
      expect(screen.queryByTestId('salary-gap-row-u-due')).not.toBeInTheDocument(),
    )
    expect(screen.getByTestId('salary-gap-row-u-none')).toBeInTheDocument()
    expect(invalidate.mock.calls.map(([f]) => f?.queryKey)).toEqual([
      ['transactions'],
      ['finance-summary'],
    ])
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a partial result is a warning, not a success', async () => {
    backfillSalaryMonth.mockResolvedValue(report(HR_DUE, NO_SALARY))
    renderDialog()
    fireEvent.click(await backfillButton())
    fireEvent.click(await confirmButton())
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Зарплати за листопад 2026 р. нараховано не всі. Ще без нарахування: 1',
      ),
    )
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('two presses in one tick send one request, and the button waits for the answer', async () => {
    const answer = deferred<object>()
    backfillSalaryMonth.mockReturnValue(answer.promise)
    renderDialog()
    fireEvent.click(await backfillButton())
    const confirm = await confirmButton()
    act(() => {
      confirm.click()
      confirm.click()
    })
    await waitFor(() => expect(screen.getByTestId('salary-gap-backfill')).toBeDisabled())
    expect(backfillSalaryMonth).toHaveBeenCalledTimes(1)
    await act(async () => answer.resolve(report(NO_SALARY)))
    expect(toast.success).toHaveBeenCalledTimes(1)
  })

  it('shows the reason the server gives and keeps the list', async () => {
    backfillSalaryMonth.mockRejectedValue(new Error('Сервер не відповідає'))
    renderDialog()
    fireEvent.click(await backfillButton())
    fireEvent.click(await confirmButton())
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Сервер не відповідає'))
    expect(screen.getByTestId('salary-gap-row-u-due')).toBeInTheDocument()
  })
})
