/**
 * Backlog 504: an ADMIN sets the manager and the percent an unpaid junior salary or a manager
 * settlement counts for. The server's refusals are pinned in the api specs; `financeApi` is the
 * boundary here.
 */
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const setManagerAttribution = vi.fn()
const get = vi.fn()
vi.mock('../../../api', () => ({
  financeApi: { setManagerAttribution: (...a: unknown[]) => setManagerAttribution(...a) },
}))
vi.mock('@/lib/axios', () => ({ api: { get: (...a: unknown[]) => get(...a) } }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'adm', role: 'ADMIN' } }) }))

import { setSessionCheck } from '@/lib/session-check'
import { clearSnackbars } from '@/lib/undo-toast'
import { toldNow } from '@/test/told'
import { resetRowFailures, useRowFailures } from '../../../row-failures'
import { getRowWrite, resetRowWrites } from '../../../row-writes'
import { ManagerAttributionDialog } from '../ManagerAttributionDialog'

const KOSTYA = '00000000-0000-4000-8000-000000000001'
const USERS = [
  { id: KOSTYA, displayName: 'Kostya', role: 'MANAGER' },
  { id: '00000000-0000-4000-8000-000000000002', displayName: 'Junior One', role: 'JUNIOR' },
]
const SALARY = {
  id: 'tx-a',
  type: 'SALARY',
  status: 'PENDING',
  amount: '800',
  currency: 'USD',
  receiverName: 'Junior One',
  salaryMonth: '2026-12',
  projectName: 'Alpha',
  txDate: '2026-12-01T00:00:00.000Z',
  createdAt: '2026-12-01T08:00:00.000Z',
} as TransactionDto
const SALARY_SUBJECT = 'Junior One, грудень 2026 р., Alpha, 01.12.2026, 800,00\u00a0USD'
const SETTLEMENT = {
  ...SALARY,
  id: 'tx-b',
  type: 'EXPENSE',
  expenseScope: 'MANAGER_SETTLEMENT',
  receiverName: null,
  salaryMonth: null,
  projectName: null,
  txDate: '2026-12-09T00:00:00.000Z',
} as TransactionDto

const PERCENT = 'manager-attribution-percent-input'
const GONE = 'Поточного менеджера немає серед активних. Виберіть іншого.'
const save = () => screen.getByTestId('manager-attribution-save')

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function renderDialog(tx: TransactionDto | null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  const onClose = vi.fn()
  const ui = (row: TransactionDto | null) => (
    <QueryClientProvider client={qc}>
      <ManagerAttributionDialog tx={row} onClose={onClose} />
    </QueryClientProvider>
  )
  const view = render(ui(tx), { wrapper: I18nTestProvider })
  return { qc, onClose, invalidate, show: (row: TransactionDto | null) => view.rerender(ui(row)) }
}

async function choose(name: string) {
  const trigger = await screen.findByTestId('manager-attribution-manager-trigger')
  await waitFor(() => expect(trigger).toBeEnabled())
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole('option', { name }))
}

async function fill(percent: string) {
  await choose('Kostya')
  fireEvent.change(screen.getByTestId(PERCENT), { target: { value: percent } })
}

beforeAll(async () => {
  await loadCatalog('uk')
})

beforeEach(() => {
  setSessionCheck({ confirmUserId: () => Promise.resolve('adm'), knownUserId: () => 'adm' })
  clearSnackbars()
  resetRowWrites()
  resetRowFailures()
  setManagerAttribution.mockReset().mockResolvedValue({})
  get.mockReset().mockResolvedValue({ data: USERS })
})

describe('ManagerAttributionDialog', () => {
  it('is closed without a row', () => {
    renderDialog(null)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('says in English that the managers load, not that something uploads', async () => {
    await loadCatalog('en')
    try {
      renderDialog(SALARY)
      const trigger = screen.getByTestId('manager-attribution-manager-trigger')
      expect(trigger).toHaveTextContent(/^Loading managers$/)
      await waitFor(() => expect(trigger).toBeEnabled())
    } finally {
      await loadCatalog('uk')
    }
  })

  it('names the row and offers managers only', async () => {
    const { qc } = renderDialog(SALARY)
    const dialog = screen.getByRole('dialog', { name: 'Змінити менеджера' })
    expect(dialog).toHaveTextContent(SALARY_SUBJECT.replace('\u00a0', ' '))
    const trigger = screen.getByTestId('manager-attribution-manager-trigger')
    expect(trigger).toHaveTextContent('Завантажуємо менеджерів')
    // An unanswered request is not an empty list.
    expect(screen.queryByText('Активних менеджерів немає')).not.toBeInTheDocument()
    await waitFor(() => expect(trigger).toBeEnabled())
    expect(trigger).toHaveTextContent('Виберіть менеджера')
    expect(trigger).toHaveClass('pointer-coarse:h-11')
    expect(screen.queryByText('Активних менеджерів немає')).not.toBeInTheDocument()
    fireEvent.click(trigger)
    const options = await screen.findAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['Без менеджера', 'Kostya'])
    // The key the other finance dialogs read the same list under.
    expect(qc.getQueryData(['users-all'])).toEqual(USERS)
  })

  it('opens with the stored manager and percent, and saves a new percent for the same manager', async () => {
    renderDialog({ ...SALARY, managerId: KOSTYA, managerSharePercent: 26 })
    const trigger = screen.getByTestId('manager-attribution-manager-trigger')
    // The name is not known before the list loads.
    expect(trigger).toHaveTextContent('Завантажуємо менеджерів')
    await waitFor(() => expect(trigger).toHaveTextContent('Kostya'))
    expect(screen.getByTestId(PERCENT)).toHaveValue('26')
    expect(screen.queryByText(GONE)).not.toBeInTheDocument()
    fireEvent.change(screen.getByTestId(PERCENT), { target: { value: '30' } })
    fireEvent.click(save())
    await waitFor(() =>
      expect(setManagerAttribution).toHaveBeenCalledWith('tx-a', {
        managerId: KOSTYA,
        managerSharePercent: 30,
      }),
    )
  })

  it('has nothing to save while the stored values stand', async () => {
    renderDialog({ ...SALARY, managerId: KOSTYA, managerSharePercent: 26 })
    const percent = await screen.findByTestId(PERCENT)
    expect(save()).toBeDisabled()
    fireEvent.change(percent, { target: { value: '30' } })
    expect(save()).toBeEnabled()
    fireEvent.change(percent, { target: { value: ' 26 ' } })
    expect(save()).toBeDisabled()
    // An empty percent has to be named, so the button answers.
    fireEvent.change(percent, { target: { value: '' } })
    expect(save()).toBeEnabled()
    fireEvent.change(percent, { target: { value: '26' } })
    await choose('Без менеджера')
    expect(save()).toBeEnabled()
  })

  it('the stored percent has its place, and nothing to save, before the managers are here', () => {
    get.mockReturnValue(new Promise(() => {}))
    renderDialog({ ...SALARY, managerId: KOSTYA, managerSharePercent: 26 })
    expect(screen.getByTestId(PERCENT)).toHaveValue('26')
    expect(save()).toBeDisabled()
  })

  it('a stored percent of zero is a percent', () => {
    renderDialog({ ...SALARY, managerId: KOSTYA, managerSharePercent: 0 })
    expect(screen.getByTestId(PERCENT)).toHaveValue('0')
    expect(save()).toBeDisabled()
  })

  it('a stored manager without a percent is asked for one', async () => {
    renderDialog({ ...SALARY, managerId: KOSTYA, managerSharePercent: null })
    const trigger = screen.getByTestId('manager-attribution-manager-trigger')
    await waitFor(() => expect(trigger).toHaveTextContent('Kostya'))
    expect(save()).toBeEnabled()
  })

  it('a salary stored without a manager opens as "without a manager"', async () => {
    renderDialog({ ...SALARY, managerId: null, managerSharePercent: null })
    const trigger = screen.getByTestId('manager-attribution-manager-trigger')
    await waitFor(() => expect(trigger).toBeEnabled())
    expect(trigger).toHaveTextContent('Без менеджера')
    expect(screen.queryByText(GONE)).not.toBeInTheDocument()
    expect(save()).toBeDisabled()
    // Another choice wins over the stored one.
    await choose('Kostya')
    expect(trigger).toHaveTextContent('Kostya')
    expect(save()).toBeEnabled()
  })

  it('a settlement that lost its manager asks for one', async () => {
    renderDialog({ ...SETTLEMENT, managerId: null, managerSharePercent: null })
    const trigger = screen.getByTestId('manager-attribution-manager-trigger')
    await waitFor(() => expect(trigger).toBeEnabled())
    expect(trigger).toHaveTextContent('Виберіть менеджера')
  })

  it('a stored manager who is no longer active has to be replaced', async () => {
    renderDialog({ ...SALARY, managerId: USERS[1]!.id, managerSharePercent: 26 })
    expect(screen.queryByText(GONE)).not.toBeInTheDocument()
    expect(await screen.findByText(GONE)).toBeInTheDocument()
    expect(screen.getByTestId('manager-attribution-manager-trigger')).toHaveTextContent(
      'Виберіть менеджера',
    )
    fireEvent.click(save())
    expect(setManagerAttribution).not.toHaveBeenCalled()
    await choose('Kostya')
    expect(screen.queryByText(GONE)).not.toBeInTheDocument()
    expect(screen.getByTestId(PERCENT)).toHaveValue('26')
  })

  it('marks no field before the first press', async () => {
    renderDialog(SALARY)
    const trigger = screen.getByTestId('manager-attribution-manager-trigger')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(trigger).not.toHaveClass('border-destructive')
    await choose('Kostya')
    const percent = screen.getByTestId(PERCENT)
    expect(percent).toHaveValue('')
    expect(percent).toHaveAttribute('aria-invalid', 'false')
    expect(screen.getByText('Ціле число від 0 до 100')).toHaveClass(
      'text-xs',
      'text-muted-foreground',
    )
    expect(save()).toHaveTextContent('Зберегти')
  })

  it('saves the manager with the percent, refreshes the lists and closes', async () => {
    const { onClose, invalidate } = renderDialog(SALARY)
    await fill('26')
    fireEvent.click(save())
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(setManagerAttribution).toHaveBeenCalledWith('tx-a', {
      managerId: KOSTYA,
      managerSharePercent: 26,
    })
    expect(toldNow()).toEqual(['Менеджера транзакції змінено: 800,00\u00a0USD, Junior One'])
    const refreshed = invalidate.mock.calls.map(([f]) => f?.queryKey)
    expect(refreshed).toContainEqual(['transactions'])
    expect(refreshed).toContainEqual(['finance-summary'])
  })

  it('a salary may be left without a manager: no percent is asked for or sent', async () => {
    renderDialog(SALARY)
    await choose('Без менеджера')
    expect(screen.queryByTestId(PERCENT)).not.toBeInTheDocument()
    fireEvent.click(save())
    await waitFor(() =>
      expect(setManagerAttribution).toHaveBeenCalledWith('tx-a', {
        managerId: null,
        managerSharePercent: null,
      }),
    )
  })

  it('a settlement always keeps a manager, and its date names it', async () => {
    renderDialog(SETTLEMENT)
    // Nothing stands in for the receiver, the month and the project it does not have.
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription('09.12.2026, 800,00\u00a0USD')
    const trigger = screen.getByTestId('manager-attribution-manager-trigger')
    await waitFor(() => expect(trigger).toBeEnabled())
    fireEvent.click(trigger)
    expect(await screen.findByRole('option', { name: 'Kostya' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Без менеджера' })).not.toBeInTheDocument()
  })

  it('cannot save before the list of managers is there: loading, failed, asked again (QA-LOW-6)', async () => {
    get.mockRejectedValueOnce(new Error('offline'))
    renderDialog({ ...SALARY, managerId: KOSTYA, managerSharePercent: 26 })
    expect(save()).toBeDisabled()
    await screen.findByTestId('manager-attribution-load-error')
    expect(save()).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    fireEvent.change(await screen.findByTestId(PERCENT), { target: { value: '30' } })
    expect(save()).toBeEnabled()
  })

  it('asks for a manager and sends nothing without one', async () => {
    renderDialog(SALARY)
    await waitFor(() => expect(save()).toBeEnabled())
    fireEvent.click(save())
    expect(screen.getByRole('alert')).toHaveTextContent('Виберіть менеджера')
    const trigger = screen.getByTestId('manager-attribution-manager-trigger')
    expect(trigger).toHaveClass('border-destructive')
    expect(trigger).toHaveAccessibleDescription('Виберіть менеджера')
    expect(setManagerAttribution).not.toHaveBeenCalled()
  })

  it('a refused save moves the focus to the field that blocks it (CR-L-20)', async () => {
    renderDialog(SALARY)
    const trigger = screen.getByTestId('manager-attribution-manager-trigger')
    await waitFor(() => expect(trigger).toBeEnabled())
    fireEvent.click(save())
    await waitFor(() => expect(trigger).toHaveFocus())
    await fill('101')
    // The closed list gives the focus back a moment later; a person presses the button after that.
    await waitFor(() => expect(trigger).toHaveFocus())
    fireEvent.click(save())
    await waitFor(() => expect(screen.getByTestId(PERCENT)).toHaveFocus())
  })

  it.each(['', '101', '12.5', '-1', 'abc'])('refuses the percent %j', async (percent) => {
    renderDialog(SALARY)
    await fill(percent)
    fireEvent.click(save())
    expect(screen.getByRole('alert')).toHaveTextContent('Ціле число від 0 до 100')
    expect(screen.getByRole('alert')).toHaveClass('text-xs', 'text-destructive')
    expect(screen.getByTestId(PERCENT)).toHaveAttribute('aria-invalid', 'true')
    expect(setManagerAttribution).not.toHaveBeenCalled()

    // The mark goes with the mistake, not with the next press.
    fireEvent.change(screen.getByTestId(PERCENT), { target: { value: '26' } })
    expect(screen.getByTestId(PERCENT)).toHaveAttribute('aria-invalid', 'false')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each(['0', '100', ' 26 '])('takes the percent %j', async (percent) => {
    renderDialog(SALARY)
    await fill(percent)
    fireEvent.click(save())
    await waitFor(() =>
      expect(setManagerAttribution).toHaveBeenCalledWith('tx-a', {
        managerId: KOSTYA,
        managerSharePercent: Number(percent),
      }),
    )
  })

  it('two presses in one tick send one request', async () => {
    const answer = deferred<object>()
    setManagerAttribution.mockReturnValue(answer.promise)
    renderDialog(SALARY)
    await fill('26')
    act(() => {
      save().click()
      save().click()
    })
    await waitFor(() => expect(save()).toHaveAttribute('aria-disabled', 'true'))
    // The label, the width and the focus stay; the fields wait.
    expect(save()).toHaveTextContent(/^Зберегти$/)
    expect(screen.getByTestId(PERCENT)).toBeDisabled()
    fireEvent.click(save())
    expect(setManagerAttribution).toHaveBeenCalledTimes(1)
    await act(async () => answer.resolve({}))
    expect(toldNow()).toHaveLength(1)
    expect(setManagerAttribution).toHaveBeenCalledTimes(1)
  })

  it('shows the reason the server gives and stays open', async () => {
    setManagerAttribution.mockRejectedValue({
      response: {
        status: 400,
        data: { statusCode: 400, code: 'MANAGER_ASSIGN_NOT_A_MANAGER', message: 'Not a manager' },
      },
    })
    const { onClose } = renderDialog(SALARY)
    await fill('26')
    // The closing list gives the focus back to its trigger; only then does it stay on the button.
    await waitFor(() =>
      expect(screen.getByTestId('manager-attribution-manager-trigger')).toHaveFocus(),
    )
    save().focus()
    fireEvent.click(save())
    expect(await screen.findByTestId('manager-attribution-error')).toHaveTextContent(
      'Обрана людина не є активним менеджером',
    )
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId(PERCENT)).toHaveValue('26')
    expect(save()).toHaveFocus()
  })

  it('says what failed when the server gives no reason', async () => {
    setManagerAttribution.mockRejectedValue({ response: { status: 400 } })
    renderDialog(SALARY)
    await fill('26')
    fireEvent.click(save())
    expect(await screen.findByTestId('manager-attribution-error')).toHaveTextContent(
      'Не вдалося змінити менеджера',
    )
  })

  it('a late success for row A leaves the form of row B open and empty', async () => {
    const answer = deferred<object>()
    setManagerAttribution.mockReturnValue(answer.promise)
    const { onClose, show } = renderDialog(SALARY)
    await fill('26')
    fireEvent.click(save())
    await waitFor(() => expect(setManagerAttribution).toHaveBeenCalledTimes(1))

    show(SETTLEMENT)
    expect(screen.queryByTestId(PERCENT)).not.toBeInTheDocument()
    await act(async () => answer.resolve({}))

    // The window shows row B by now, so the message names row A.
    expect(toldNow()).toEqual(['Менеджера транзакції змінено: 800,00\u00a0USD, Junior One'])
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(save()).toBeEnabled()
  })

  it('offline nothing is sent, and the form keeps what was typed', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    onTestFinished(() => online.mockRestore())
    const { onClose } = renderDialog(SALARY)
    await fill('26')
    fireEvent.click(save())
    expect(await screen.findByTestId('manager-attribution-error')).toHaveTextContent(
      'Немає з’єднання. Нічого не змінено, дані у формі залишились.',
    )
    expect(setManagerAttribution).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId(PERCENT)).toHaveValue('26')
  })

  it('a lost answer closes the form without a message and marks the row', async () => {
    setManagerAttribution.mockRejectedValue({ response: { status: 504 } })
    const { onClose } = renderDialog(SALARY)
    await fill('26')
    fireEvent.click(save())
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(toldNow()).toEqual([])
    // What was sent stays with the marker: only that can be compared later.
    expect(getRowWrite('tx-a')).toMatchObject({
      phase: 'unknown',
      attribution: { managerId: KOSTYA, managerSharePercent: 26 },
    })
    // One write at a time: the next form of the row sends nothing.
    fireEvent.click(save())
    expect(await screen.findByTestId('manager-attribution-error')).toHaveTextContent(
      'Недоступно: результат попередньої дії ще невідомий',
    )
    expect(setManagerAttribution).toHaveBeenCalledTimes(1)
  })

  it('a refusal that comes after the form was closed is kept for the row', async () => {
    let refuse!: (error: unknown) => void
    setManagerAttribution.mockReturnValue(new Promise((_, reject) => (refuse = reject)))
    const { show } = renderDialog(SALARY)
    await fill('26')
    fireEvent.click(save())
    await waitFor(() => expect(setManagerAttribution).toHaveBeenCalledTimes(1))
    show(null)
    await act(async () => refuse({ response: { status: 400 } }))
    const { result } = renderHook(() => useRowFailures())
    expect(result.current).toMatchObject([{ action: 'attribution', rows: [{ id: 'tx-a' }] }])
  })

  it('a users list that did not load says so and can be asked again', async () => {
    get.mockRejectedValueOnce(new Error('offline'))
    renderDialog(SALARY)
    const alert = await screen.findByTestId('manager-attribution-load-error')
    expect(alert).toHaveTextContent('Не вдалося завантажити менеджерів')
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    await choose('Kostya')
    expect(screen.getByTestId(PERCENT)).toBeInTheDocument()
  })

  it('says when there is no manager to choose', async () => {
    get.mockResolvedValue({ data: [USERS[1]] })
    renderDialog({ ...SETTLEMENT, managerId: 'gone' })
    expect(await screen.findByText('Активних менеджерів немає')).toBeInTheDocument()
    // "Choose another" would contradict it.
    expect(screen.queryByText(GONE)).not.toBeInTheDocument()
  })
})
