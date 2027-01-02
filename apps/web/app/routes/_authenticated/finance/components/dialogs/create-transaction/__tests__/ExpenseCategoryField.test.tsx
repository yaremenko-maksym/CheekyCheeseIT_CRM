/**
 * `ExpenseCategoryField`: the free-text category input flags its error state through the
 * destructive border and `aria-invalid`, and keeps its compact `text-sm` size either way.
 */
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { ExpenseCategoryField } from '../ExpenseCategoryField'

beforeEach(async () => {
  await loadCatalog('uk')
})

function renderField(error?: string) {
  render(<ExpenseCategoryField category="" setCategory={vi.fn()} error={error} />, {
    wrapper: I18nTestProvider,
  })
  return screen.getByTestId('create-transaction-expense-category-input')
}

describe('ExpenseCategoryField', () => {
  it('with an error the input is marked invalid with a destructive border', () => {
    const input = renderField('Вкажіть категорію витрати')
    expect(input).toHaveClass('border-destructive')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByTestId('create-transaction-error-category')).toHaveTextContent(
      'Вкажіть категорію витрати',
    )
  })

  it('without an error the input is valid and has no destructive border', () => {
    const input = renderField()
    expect(input).not.toHaveClass('border-destructive')
    expect(input).not.toHaveAttribute('aria-invalid')
    expect(input).not.toHaveAttribute('aria-describedby')
    expect(screen.queryByTestId('create-transaction-error-category')).not.toBeInTheDocument()
  })

  it('is 44 px high below 1024 px, and overrides the base text-base size with text-sm', () => {
    const input = renderField()
    expect(input).toHaveClass('max-lg:min-h-11', 'text-sm')
    expect(input).not.toHaveClass('text-base')
  })

  it('every suggestion is 44 px high below 1024 px', () => {
    renderField()
    for (const chip of screen.getAllByRole('button')) expect(chip).toHaveClass('max-lg:min-h-11')
  })

  it('the visible «Категорія» label names the input', () => {
    const input = renderField()
    expect(screen.getByRole('textbox', { name: 'Категорія' })).toBe(input)
  })
})
