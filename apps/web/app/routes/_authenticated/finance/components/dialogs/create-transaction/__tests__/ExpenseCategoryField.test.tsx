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
    expect(input).toHaveAccessibleDescription('Вкажіть категорію витрати')
  })

  it('without an error the input is valid and has no destructive border', () => {
    const input = renderField()
    expect(input).not.toHaveClass('border-destructive')
    expect(input).toHaveAttribute('aria-invalid', 'false')
    expect(input).not.toHaveAttribute('aria-describedby')
    expect(screen.queryByTestId('create-transaction-error-category')).not.toBeInTheDocument()
  })

  it('is a 48 px field with 16 px text: iOS does not zoom into it', () => {
    expect(renderField()).toHaveClass('h-12', 'text-base')
  })

  it('the visible «Категорія» label names the input', () => {
    const input = renderField()
    expect(screen.getByRole('textbox', { name: 'Категорія' })).toBe(input)
  })
})
