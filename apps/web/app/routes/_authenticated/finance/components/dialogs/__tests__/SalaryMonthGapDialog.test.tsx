/**
 * Backlog 504: an ADMIN sees who has no salary for a finished month and why, and runs the accrual
 * again after a confirm. `financeApi` is the boundary.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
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

function renderDialog(retry: number | false = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry, retryDelay: 0 } } })
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  const onClose = vi.fn()
  const { unmount } = render(
    <QueryClientProvider client={qc}>
      <SalaryMonthGapDialog onClose={onClose} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return { onClose, invalidate, qc, unmount }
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
  onlineManager.setOnline(true)
  vi.useRealTimers()
})

describe('SalaryMonthGapDialog — the list', () => {
  it('opens on the last finished month and shows that it is loading', () => {
    getSalaryMonthGap.mockReturnValue(new Promise(() => {}))
    renderDialog()
    expect(screen.getByRole('dialog', { name: 'Пропущені зарплати' })).toBeInTheDocument()
    expect(screen.getByTestId('salary-gap-loading')).not.toBeEmptyDOMElement()
    expect(
      screen.getByRole('button', { name: 'Закрити вікно пропущених зарплат' }),
    ).toBeInTheDocument()
    expect(getSalaryMonthGap).toHaveBeenCalledWith('2026-11')
  })

  it('lists everyone: the amount that is due, or the reason there is none', async () => {
    renderDialog()
    const due = await screen.findByTestId('salary-gap-row-u-due')
    expect(due).toHaveTextContent('Junior Due')
    expect(due).toHaveTextContent('Джуніор')
    expect(within(due).getByText('Project Alpha')).toHaveClass('text-xs', 'text-muted-foreground')
    expect(due).toHaveTextContent('800,00 USD')
    expect(due).not.toHaveTextContent('Не вказано місячну зарплату')

    expect(screen.getByTestId('salary-gap-row-u-hr')).toHaveTextContent('HR')

    const none = screen.getByTestId('salary-gap-row-u-none')
    // No amount and no stand-in for one.
    expect(none).toHaveTextContent(/^Junior Without SalaryДжуніорНе вказано місячну зарплату$/)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('a junior on no project counts like one on a project: the amount, and no empty line', async () => {
    const free = { ...DUE, userId: 'u-free', displayName: 'Junior Free', projectId: null }
    getSalaryMonthGap.mockResolvedValue(report(DUE, { ...free, projectName: null }, NO_SALARY))
    renderDialog()
    expect(await backfillButton()).toHaveTextContent('Нарахувати зарплати (2)')
    const row = screen.getByTestId('salary-gap-row-u-free')
    expect(row).toHaveTextContent(/^Junior FreeДжуніор800,00\sUSD$/)
    // The amount only: no line for the project.
    expect(within(row).getAllByRole('paragraph')).toHaveLength(1)
  })

  it('the role badge, a block, does not stand inside a paragraph (QA-LOW-7)', async () => {
    renderDialog()
    const due = await screen.findByTestId('salary-gap-row-u-due')
    expect(within(due).getByText('Джуніор')).toBeInTheDocument()
    expect(within(due).queryByText('Джуніор', { selector: 'p *' })).not.toBeInTheDocument()
  })

  it('everyone can be accrued: no hint about a missing salary', async () => {
    getSalaryMonthGap.mockResolvedValue(report(DUE))
    renderDialog()
    expect(await backfillButton()).toHaveTextContent('Нарахувати зарплати (1)')
    expect(screen.queryByTestId('salary-gap-no-salary-hint')).not.toBeInTheDocument()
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
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId('salary-gap-list')).toBeInTheDocument()
  })

  it('the reason of the failure stays while a retry runs', async () => {
    getSalaryMonthGap.mockRejectedValueOnce(new Error('Сервер зайнятий.'))
    getSalaryMonthGap.mockReturnValueOnce(new Promise(() => {}))
    renderDialog()
    const alert = await screen.findByTestId('salary-gap-error')
    expect(alert).toHaveTextContent('Сервер зайнятий.')
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    await screen.findByRole('button', { name: 'Повторити', busy: true })
    expect(alert).toBeInTheDocument()
    expect(alert).toHaveTextContent('Сервер зайнятий.')
  })

  it('a failed load without a reason says what failed', async () => {
    getSalaryMonthGap.mockRejectedValue({})
    renderDialog()
    expect(await screen.findByTestId('salary-gap-error')).toHaveTextContent(
      'Не вдалося завантажити пропущені зарплати',
    )
  })

  it('offline: the load fails instead of waiting for the connection', async () => {
    onlineManager.setOnline(false)
    getSalaryMonthGap.mockRejectedValue(new Error('offline'))
    renderDialog(1)
    expect(await screen.findByTestId('salary-gap-error')).toBeInTheDocument()
    expect(getSalaryMonthGap).toHaveBeenCalledTimes(2)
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
    expect(confirm).toHaveTextContent(`списуються. ${note}`)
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

    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
    // The person without a salary is not accrued either.
    expect(toast.warning).toHaveBeenCalledWith(
      'Не всі зарплати за листопад 2026 р. нараховано. Ще без нарахування: 1',
    )
    expect(toast.success).not.toHaveBeenCalled()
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

  it('says that everyone is accrued when nobody is left', async () => {
    backfillSalaryMonth.mockResolvedValue(report())
    renderDialog()
    fireEvent.click(await backfillButton())
    fireEvent.click(await confirmButton())
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Зарплати за листопад 2026 р. нараховано'),
    )
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('a partial result is a warning, not a success', async () => {
    backfillSalaryMonth.mockResolvedValue(report(HR_DUE, NO_SALARY))
    renderDialog()
    fireEvent.click(await backfillButton())
    fireEvent.click(await confirmButton())
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Не всі зарплати за листопад 2026 р. нараховано. Ще без нарахування: 2',
      ),
    )
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('two presses in one tick send one request, and the button waits for the answer', async () => {
    const answer = deferred<object>()
    backfillSalaryMonth.mockReturnValue(answer.promise)
    const { qc } = renderDialog()
    fireEvent.click(await backfillButton())
    const confirm = await confirmButton()
    act(() => {
      confirm.click()
      confirm.click()
    })
    // Both buttons wait and keep their words; the question stays until the answer.
    await waitFor(() => expect(confirm).toHaveAttribute('aria-disabled', 'true'))
    expect(confirm).toHaveTextContent(/^Нарахувати$/)
    const opener = screen.getByTestId('salary-gap-backfill')
    expect(opener).toHaveAttribute('aria-disabled', 'true')
    expect(opener).toHaveTextContent('Нарахувати зарплати (2)')
    fireEvent.click(confirm)
    // The key a reopened window finds this request by.
    expect(qc.getMutationCache().getAll()[0]?.options.mutationKey).toEqual([
      'salary-month-backfill',
      '2026-11',
    ])
    expect(backfillSalaryMonth).toHaveBeenCalledTimes(1)
    await act(async () => answer.resolve(report()))
    expect(backfillSalaryMonth).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  })

  it('another write on its way does not block the accrual', async () => {
    const { qc } = renderDialog()
    const button = await backfillButton()
    const other = { mutationKey: ['another-write'], mutationFn: () => new Promise(() => {}) }
    await act(async () => {
      void qc.getMutationCache().build(qc, other).execute(undefined)
    })
    await waitFor(() => expect(qc.isMutating()).toBe(1))
    // The cache tells the window about it a tick later.
    await act(() => new Promise((resolve) => setTimeout(resolve)))
    expect(button).toHaveAttribute('aria-disabled', 'false')
  })

  it('says what failed when the server gives no reason', async () => {
    backfillSalaryMonth.mockRejectedValue({ response: { status: 400 } })
    renderDialog()
    fireEvent.click(await backfillButton())
    fireEvent.click(await confirmButton())
    expect(await screen.findByTestId('salary-gap-write-error')).toHaveTextContent(
      'Не вдалося нарахувати зарплати',
    )
    // In the open question, and once it is closed in the window.
    expect(screen.getByRole('alertdialog')).toContainElement(
      screen.getByTestId('salary-gap-write-error'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('salary-gap-write-error')).toBeInTheDocument()
    // The next question starts without the old refusal.
    fireEvent.click(await backfillButton())
    expect(screen.queryByTestId('salary-gap-write-error')).not.toBeInTheDocument()
  })

  it.each([
    ['FINANCE_TRANSACTION_NOT_PENDING', 'Транзакція не в статусі очікування'],
    [
      'FINANCE_SALARY_MONTH_NOT_FINISHED',
      'Нарахувати зарплати можна лише за місяць, який уже завершився',
    ],
  ])('shows the reason the server gives and keeps the list: %s', async (code, reason) => {
    backfillSalaryMonth.mockRejectedValue({
      response: { status: 400, data: { statusCode: 400, code, message: 'x' } },
    })
    renderDialog()
    fireEvent.click(await backfillButton())
    fireEvent.click(await confirmButton())
    expect(await screen.findByTestId('salary-gap-write-error')).toHaveTextContent(reason)
    expect(screen.getByTestId('salary-gap-row-u-due')).toBeInTheDocument()
  })

  it('offline nothing is sent', async () => {
    renderDialog()
    fireEvent.click(await backfillButton())
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    onTestFinished(() => online.mockRestore())
    fireEvent.click(await confirmButton())
    expect(await screen.findByTestId('salary-gap-write-error')).toHaveTextContent(
      'Немає з’єднання. Нічого не змінено',
    )
    expect(backfillSalaryMonth).not.toHaveBeenCalled()
  })

  it('a lost answer: the window says so, reads the list again and sends no second accrual', async () => {
    backfillSalaryMonth.mockRejectedValue({ response: { status: 504 } })
    renderDialog()
    fireEvent.click(await backfillButton())
    fireEvent.click(await confirmButton())
    const notice = await screen.findByTestId('salary-gap-unknown')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(notice).toHaveTextContent('Невідомо, чи збережено зміни')
    expect(notice).toHaveTextContent('Оновіть список: він покаже, кому ще не нараховано.')
    expect(getSalaryMonthGap).toHaveBeenCalledTimes(2)
    expect(await backfillButton()).toBeDisabled()
    expect(toast.error).not.toHaveBeenCalled()

    fireEvent.click(within(notice).getByRole('button', { name: 'Зрозуміло' }))
    await waitFor(() => expect(screen.queryByTestId('salary-gap-unknown')).not.toBeInTheDocument())
    expect(await backfillButton()).toBeEnabled()
  })

  it('a list that cannot be read again after a lost answer is said, and can be asked once more', async () => {
    backfillSalaryMonth.mockRejectedValue({ response: { status: 504 } })
    renderDialog()
    fireEvent.click(await backfillButton())
    fireEvent.click(await confirmButton())
    const notice = await screen.findByTestId('salary-gap-unknown')
    getSalaryMonthGap.mockRejectedValue({ response: { status: 500 } })
    fireEvent.click(within(notice).getByRole('button', { name: 'Оновити' }))
    await waitFor(() =>
      expect(screen.getByTestId('salary-gap-unknown-text')).toHaveTextContent(
        'Не вдалося перевірити.',
      ),
    )
  })

  it('while it accrues, both buttons say so aloud', async () => {
    backfillSalaryMonth.mockReturnValue(new Promise(() => {}))
    renderDialog()
    fireEvent.click(await backfillButton())
    fireEvent.click(await confirmButton())
    await waitFor(() =>
      expect(screen.getAllByTestId('write-live').map((el) => el.textContent)).toEqual([
        'Нараховуємо',
        'Нараховуємо',
      ]),
    )
  })

  it('a lost answer after which everyone has a salary: «Оновити» finds the empty list', async () => {
    backfillSalaryMonth.mockRejectedValue({ response: { status: 504 } })
    renderDialog()
    fireEvent.click(await backfillButton())
    fireEvent.click(await confirmButton())
    const notice = await screen.findByTestId('salary-gap-unknown')
    getSalaryMonthGap.mockResolvedValue(report())
    fireEvent.click(within(notice).getByRole('button', { name: 'Оновити' }))
    expect(await screen.findByTestId('salary-gap-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('salary-gap-unknown')).not.toBeInTheDocument()
  })

  it.each([
    [400, 'Зарплати за листопад 2026 р. не нараховано. Спробуйте ще раз трохи пізніше.'],
    [
      504,
      'Зарплати за листопад 2026 р.: невідомо, чи їх нараховано. Відкрийте «Пропущені зарплати», щоб перевірити.',
    ],
  ])('an answer %s after the window was closed is told by a message', async (status, text) => {
    let refuse!: (error: unknown) => void
    backfillSalaryMonth.mockReturnValue(new Promise((_, reject) => (refuse = reject)))
    const { unmount } = renderDialog()
    fireEvent.click(await backfillButton())
    fireEvent.click(await confirmButton())
    await waitFor(() => expect(backfillSalaryMonth).toHaveBeenCalledTimes(1))
    unmount()
    await act(async () => refuse({ response: { status } }))
    expect(toast.error).toHaveBeenCalledWith(text)
  })
})
