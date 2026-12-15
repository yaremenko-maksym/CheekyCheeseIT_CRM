/**
 * `TypeSelector`: the EXPENSE card tells an ADMIN that an expense can be shared with a manager;
 * a non-ADMIN viewer (MANAGER — the only other role offered EXPENSE) sees a project expense.
 */
import { render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { TypeSelector } from '../TypeSelector'
import type { DialogTxType } from '../shared'

beforeEach(async () => {
  await loadCatalog('uk')
})

function renderCard(type: DialogTxType, isAdmin: boolean) {
  render(
    <TypeSelector availableTypes={[type]} type={type} onSelectType={vi.fn()} isAdmin={isAdmin} />,
    { wrapper: I18nTestProvider },
  )
  return screen.getByTestId(`create-transaction-type-${type.toLowerCase()}`)
}

describe('TypeSelector — card description', () => {
  it('an ADMIN sees the EXPENSE card as a company expense or one shared with a manager', () => {
    const card = renderCard('EXPENSE', true)
    expect(within(card).getByText('Витрата компанії або спільна з менеджером')).toBeInTheDocument()
  })

  it('a non-ADMIN sees the EXPENSE card as a project expense', () => {
    const card = renderCard('EXPENSE', false)
    // Text follows the non-admin EXPENSE card description in create-transaction/shared.tsx.
    expect(within(card).getByText('Витрата за проєктом або без проєкту')).toBeInTheDocument()
    expect(card).not.toHaveTextContent('спільна з менеджером')
  })

  it('an ADMIN sees a non-EXPENSE card with its own description', () => {
    const card = renderCard('SALARY', true)
    expect(within(card).getByText('Зарплата співробітнику')).toBeInTheDocument()
    expect(card).not.toHaveTextContent('спільна з менеджером')
  })
})
