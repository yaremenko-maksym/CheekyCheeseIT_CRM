/** The records of the check sheet and the line above them (Task 1.3, slice 1b). */
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { formatDate } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { tx } from '../../../../__tests__/draft-fixtures'
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'adm', role: 'ADMIN' } }) }))

import { CheckedRows, moment } from '../CheckedRows'

const NOW = new Date(2026, 11, 20, 13, 5, 9)
const refetch = vi.fn()
type Props = Parameters<typeof CheckedRows>[0]
const LIST = { rows: [], offset: 0, startedAt: 0 }

function show({ checked, ...props }: Partial<Omit<Props, 'checked'>> & { checked?: object } = {}) {
  render(
    <I18nTestProvider>
      <CheckedRows
        since={new Date(2026, 11, 20, 12, 0).getTime()}
        rows={[]}
        note={null}
        checked={
          {
            list: LIST,
            isError: false,
            isFetching: false,
            updatedAt: NOW.getTime(),
            refetch,
            ...checked,
          } as unknown as Props['checked']
        }
        {...props}
      />
    </I18nTestProvider>,
  )
}
const row = (over: Partial<TransactionDto>) => [{ tx: tx(over), tag: 'new' as const }]
const plain = (el: HTMLElement) => (el.textContent ?? '').replace(/\s/g, ' ')
const day = formatDate('2026-12-20T12:00:00.000Z', 'uk')
const loading = () => screen.queryByTestId('check-list-loading')
const none = () => screen.queryByText('Нових записів з 12:00 немає')

beforeEach(async () => {
  await loadCatalog('uk')
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  refetch.mockReset()
})
afterEach(() => vi.useRealTimers())

describe('the line above the records', () => {
  it('says since when they are and when they were read', () => {
    show()
    expect(screen.getByText('Лише ваші записи з 12:00')).toBeInTheDocument()
    expect(screen.getByRole('status').textContent).toBe('Оновлено о 13:05:09')
  })

  it('adds what the last read found', () => {
    show({ note: 'Є новий запис' })
    expect(screen.getByRole('status').textContent).toBe('Оновлено о 13:05:09. Є новий запис')
  })

  it('has 24 hours in English too', async () => {
    await loadCatalog('en')
    show()
    expect(screen.getByRole('status')).toHaveTextContent('13:05:09')
    expect(screen.getByRole('status')).not.toHaveTextContent('PM')
  })

  it('«Оновити» reads again and shows that it does', () => {
    show({ checked: { isFetching: true } })
    const refresh = screen.getByRole('button', { name: 'Оновити' })
    expect(refresh).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(refresh)
    expect(refetch).toHaveBeenCalledTimes(1)
  })
})

describe('without records to show', () => {
  it('the first read has a placeholder and says nothing yet', () => {
    show({ checked: { list: undefined } })
    expect(loading()).toBeInTheDocument()
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(none()).not.toBeInTheDocument()
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })

  it('a failed read says so and offers to repeat; no old list reads as an answer', () => {
    show({ checked: { list: undefined, isError: true }, rows: row({}) })
    expect(screen.getByRole('alert')).toHaveTextContent('Не вдалося оновити список')
    expect(screen.getByRole('button', { name: 'Повторити' })).toBeInTheDocument()
    expect(loading()).not.toBeInTheDocument()
    expect(none()).not.toBeInTheDocument()
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })

  it('an empty answer says there is nothing new', () => {
    show()
    expect(none()).toBeInTheDocument()
    expect(loading()).not.toBeInTheDocument()
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })
})

describe('a record', () => {
  it.each<[string, Partial<TransactionDto>, string, string]>([
    ['its note', { notes: 'Аванс', projectName: 'Альфа' }, 'Аванс', `Зарплата, Альфа, ${day}`],
    ['its kind without a note', {}, 'Зарплата', day],
    [
      'what an expense was for',
      { type: 'EXPENSE', receiverLabel: 'Хостинг' },
      'Хостинг',
      `Витрата, ${day}`,
    ],
    ['no label of another kind', { receiverLabel: 'Хостинг' }, 'Зарплата', day],
  ])('is named by %s', (_name, over, title, details) => {
    show({ rows: row(over) })
    expect(screen.getByRole('list')).toBeInTheDocument()
    expect(none()).not.toBeInTheDocument()
    expect(screen.getByText(title)).toBeInTheDocument()
    expect(screen.getByText(details)).toBeInTheDocument()
    expect(plain(screen.getByTestId('check-list-row'))).toContain('−100,00 USD')
  })

  it('without a day of its own has the day it was made', () => {
    show({ rows: row({ txDate: null, createdAt: '2026-12-18T10:00:00.000Z' }) })
    expect(screen.getByText(formatDate('2026-12-18T10:00:00.000Z', 'uk'))).toBeInTheDocument()
  })

  it('ends with its tag and time', () => {
    const createdAt = new Date(2026, 11, 20, 12, 30).toISOString()
    show({ rows: row({ createdAt }) })
    expect(screen.getByText('Нова, 12:30')).toBeInTheDocument()
  })
})

it('a moment of another day has its date', () => {
  const at = new Date(2026, 11, 19, 12, 30)
  expect(moment(at.getTime(), 'uk')).toBe(`${formatDate(at, 'uk')} 12:30`)
})
