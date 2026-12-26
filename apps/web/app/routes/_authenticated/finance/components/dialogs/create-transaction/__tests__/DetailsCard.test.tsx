/** `DetailsCard`: the date row, the project row of the kinds that have one, the description. */
import type { ReactNode } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { formatDate, kyivToday } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { DetailsCard } from '../DetailsCard'

const dotted = (day: string) => day.split('-').reverse().join('.')

function card(txDate: string, notes = '', dateReason?: ReactNode) {
  const props = { txDate, setTxDate: vi.fn(), notes, setNotes: vi.fn() }
  render(
    <DetailsCard {...props} dateReason={dateReason}>
      <p>Рядок проєкту</p>
    </DetailsCard>,
    { wrapper: I18nTestProvider },
  )
  return props
}

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('DetailsCard', () => {
  it('today is called «Сьогодні», with its date', () => {
    const today = kyivToday()
    card(today)
    expect(screen.getByRole('region', { name: 'Деталі' })).toBeInTheDocument()
    const date = screen.getByTestId('create-transaction-date')
    expect(date).toHaveTextContent(`Сьогодні, ${dotted(today)}`)
    expect(date).toHaveAttribute('aria-label', `Дата: сьогодні, ${dotted(today)}`)
    expect(screen.getByText('Рядок проєкту')).toBeInTheDocument()
  })

  it('another day is shown as a date alone', () => {
    card('2026-04-07')
    const date = screen.getByTestId('create-transaction-date')
    expect(date).not.toHaveTextContent('Сьогодні')
    expect(date.getAttribute('aria-label')).toBe(`Дата: ${date.textContent}`)
    expect(date.textContent).toBe(formatDate('2026-04-07', 'uk', 'dayMonthYear'))
  })

  it('the reason of the day stands between the day and the next row', () => {
    card('2025-01-02', '', <p>Причина</p>)
    const reason = screen.getByText('Причина')
    expect(screen.getByTestId('create-transaction-date').compareDocumentPosition(reason)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(reason.compareDocumentPosition(screen.getByText('Рядок проєкту'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
  })

  it('the description is named, reports its text and has a quiet placeholder', () => {
    const { setNotes } = card('2026-04-07', 'Хостинг')
    const notes = screen.getByLabelText('Опис')
    expect(notes).toHaveValue('Хостинг')
    expect(notes).toHaveAttribute('placeholder', 'Не вказано')
    fireEvent.change(notes, { target: { value: 'Домен' } })
    expect(setNotes).toHaveBeenCalledWith('Домен')
  })
})
