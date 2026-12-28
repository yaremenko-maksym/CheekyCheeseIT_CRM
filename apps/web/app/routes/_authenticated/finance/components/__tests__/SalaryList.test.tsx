/** HR / JUNIOR salary list on phone and tablet (§5, §4 rows «HR / JUNIOR loading / error / empty»). */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { SalaryList, type SalaryListProps } from '../SalaryList'

beforeAll(async () => {
  await loadCatalog('uk')
})

function salary(over: Partial<TransactionDto>): TransactionDto {
  return {
    id: 's',
    type: 'SALARY',
    status: 'PAID',
    amount: '2150',
    currency: 'USD',
    senderId: null,
    receiverId: 'me',
    senderLabel: null,
    receiverLabel: null,
    receiverName: null,
    senderName: null,
    projectName: 'Альфа',
    payoutRequestId: null,
    deletedAt: null,
    salaryMonth: '2026-10',
    txDate: '2026-11-05T00:00:00.000Z',
    createdAt: '2026-11-05T09:00:00.000Z',
    ...over,
  } as TransactionDto
}

const ROWS = [
  salary({ id: 'nov', salaryMonth: '2026-11', status: 'PENDING_PAYMENT', txDate: null }),
  salary({ id: 'oct' }),
]

function setup(over: Partial<SalaryListProps> = {}) {
  const onDetail = vi.fn()
  const onRetry = vi.fn()
  render(
    <I18nTestProvider>
      <SalaryList
        rows={ROWS}
        loading={false}
        error={false}
        onRetry={onRetry}
        onDetail={onDetail}
        showProject
        {...over}
      />
    </I18nTestProvider>,
  )
  return { onDetail, onRetry }
}

describe('SalaryList', () => {
  beforeEach(() =>
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T10:00:00.000Z') }),
  )
  afterEach(() => vi.useRealTimers())

  it('titles each row by its salary month and signs the amount as received', () => {
    setup()
    const rows = screen.getAllByTestId('salary-list-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent(/Листопад 2026/i)
    expect(rows[0]).toHaveTextContent('+2 150,00 USD')
  })

  it('in English the paid date is day first, with a slash', async () => {
    await loadCatalog('en')
    setup()
    expect(screen.getAllByTestId('salary-list-row')[1]).toHaveTextContent('05/11')
    await loadCatalog('uk')
  })

  it('shows the pill only when not paid, and the paid date otherwise', () => {
    setup()
    const [nov, oct] = screen.getAllByTestId('salary-list-row')
    expect(within(nov!).getByText('Очікує виплати')).toBeInTheDocument()
    expect(within(oct!).queryByText('Оплачено')).toBeNull()
    expect(oct).toHaveTextContent('05.11')
    expect(oct).not.toHaveTextContent('05.11.2026')
  })

  it('the paid date carries its year when that is not the current one (M12)', () => {
    vi.setSystemTime(new Date('2027-01-10T10:00:00.000Z'))
    setup()
    expect(screen.getAllByTestId('salary-list-row')[1]).toHaveTextContent('05.11.2026')
  })

  it('JUNIOR rows name the project; HR rows do not', () => {
    setup()
    expect(screen.getAllByTestId('salary-list-row')[0]).toHaveTextContent('Альфа')
  })

  it('a JUNIOR row without a project carries the type label alone', () => {
    setup({ rows: [{ ...ROWS[0]!, projectName: null }] })
    const row = screen.getByTestId('salary-list-row')
    expect(row).toHaveTextContent('Зарплата')
    expect(row).not.toHaveTextContent(/проєкт|null/i)
  })

  it('HR rows carry the type label without the project', () => {
    setup({ showProject: false })
    const row = screen.getAllByTestId('salary-list-row')[0]!
    expect(row).toHaveTextContent('Зарплата')
    expect(row).not.toHaveTextContent('Альфа')
  })

  it('opens the detail on press', () => {
    const { onDetail } = setup()
    fireEvent.click(within(screen.getAllByTestId('salary-list-row')[1]!).getByRole('button'))
    expect(onDetail).toHaveBeenCalledWith(ROWS[1])
  })

  it('error with no data names the failure and retries (no longer reads as empty)', () => {
    const { onRetry } = setup({ rows: [], error: true })
    expect(screen.getByRole('alert')).toHaveTextContent('Не вдалося завантажити виплати')
    expect(screen.queryByText('Зарплат ще немає')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('empty reads «Зарплат ще немає»', () => {
    setup({ rows: [] })
    expect(screen.getByText('Зарплат ще немає')).toBeInTheDocument()
  })

  it('loading shows skeleton rows and no search', () => {
    setup({ loading: true })
    expect(screen.getByRole('status', { name: 'Завантаження виплат' })).toBeInTheDocument()
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.queryByTestId('salary-list-row')).toBeNull()
  })
})

describe('SalaryList — cold offline (§9.3)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('offline with nothing cached: its own state instead of the skeleton', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    setup({ rows: [], loading: true })
    expect(screen.getByTestId('finance-offline-cold')).toHaveTextContent('Немає з’єднання')
    expect(screen.queryByText('Не вдалося завантажити виплати')).not.toBeInTheDocument()
  })

  it('offline with cached rows: the rows stay under the stamped offline notice', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    setup({ updatedAt: Date.parse('2026-12-05T09:32:00.000Z') })
    expect(screen.queryByTestId('finance-offline-cold')).not.toBeInTheDocument()
    expect(screen.getByTestId('finance-offline-notice')).toHaveTextContent(
      /^Немає з’єднання\. Показано дані станом на .+; збереження не пройде, введене залишиться у формі\.$/,
    )
  })

  it('a failed refetch over cached rows: the stamped alert with «Повторити», not the full error', () => {
    const { onRetry } = setup({ error: true, updatedAt: Date.parse('2026-12-05T09:32:00.000Z') })
    const alert = screen.getByTestId('finance-refetch-failed')
    fireEvent.click(within(alert).getByRole('button', { name: 'Повторити' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Не вдалося завантажити виплати')).not.toBeInTheDocument()
  })
})

describe('SalaryList edges (mutation round 2)', () => {
  afterEach(() => vi.restoreAllMocks())
  const offline = () => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)

  it('offline with a cached empty result: the stale notice and the empty state, not cold offline', () => {
    offline()
    setup({ rows: [], updatedAt: Date.now() })
    expect(screen.getByText('Зарплат ще немає')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Повторити' })).not.toBeInTheDocument()
  })

  it('offline with rows but no stamp: the rows are still shown', () => {
    offline()
    setup()
    expect(screen.getAllByTestId('salary-list-row')).toHaveLength(2)
  })

  it('a paid row shows its payment day as dd.MM in UTC', () => {
    setup({ rows: [salary({ id: 'p', txDate: '2026-12-05T23:30:00.000Z' })] })
    expect(screen.getByTestId('salary-list-row')).toHaveTextContent('05.12')
  })

  it('loading shows four skeleton rows', () => {
    setup({ loading: true })
    expect(within(screen.getByRole('status')).getAllByRole('listitem')).toHaveLength(4)
  })

  it('the load error says nothing changed', () => {
    setup({ rows: [], error: true })
    expect(screen.getByRole('alert')).toHaveTextContent('Спробуйте ще раз трохи пізніше.')
  })

  it('a salary without a month is titled «Без місяця»', () => {
    setup({ rows: [salary({ id: 'n', salaryMonth: null })] })
    expect(screen.getByTestId('salary-list-row')).toHaveTextContent('Без місяця')
  })

  it('cached rows online with no error show no stale notice', () => {
    setup({ updatedAt: Date.now() })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('a failed refetch names the age of the cached data', () => {
    const at = new Date().setHours(9, 41, 0, 0)
    setup({ updatedAt: at, error: true })
    expect(screen.getByRole('alert')).toHaveTextContent('09:41')
  })
})
