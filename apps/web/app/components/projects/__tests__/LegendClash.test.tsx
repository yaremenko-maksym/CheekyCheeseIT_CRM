/** What somebody else wrote is shown under the names the fields have in the form. */
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { Legend } from '@crm/shared'
import { LEGEND_FIELDS, LegendChangedError } from '@/hooks/use-legend'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { LegendClash } from '../LegendClash'

it('names every field, reads a date as a date and an empty field as empty', async () => {
  await loadCatalog('uk')
  const now = {
    fullName: 'Maksym Karpenko',
    dateOfBirth: '1994-03-14',
    address: 'Lviv',
    presentedRole: 'Lead Engineer',
    presentedStack: 'React',
    backstory: 'Six years',
    hobbies: null,
    notes: 'Kept',
  } as Legend
  render(<LegendClash clash={new LegendChangedError(now, LEGEND_FIELDS)} />, {
    wrapper: I18nTestProvider,
  })
  const pairs = screen
    .getAllByRole('term')
    .map((term, i) => [term.textContent, screen.getAllByRole('definition')[i]?.textContent])
  expect(Object.fromEntries(pairs)).toEqual({
    ПІБ: 'Maksym Karpenko',
    'Дата народження': '14.03.1994',
    Адреса: 'Lviv',
    'Посада для клієнта': 'Lead Engineer',
    'Стек для клієнта': 'React',
    Бекстори: 'Six years',
    Хобі: 'Не вказано',
    Примітки: 'Kept',
  })
})
