/** The persona form of the legend page. */
import type { ComponentType } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: object) => ({ options }),
  useNavigate: () => vi.fn(),
}))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'j', role: 'JUNIOR' } }) }))
vi.mock('@/hooks/use-junior-projects', () => ({
  useJuniorProjects: () => ({ data: [{ id: 'p-1', companyName: 'Бета' }] }),
}))
vi.mock('@/hooks/use-legend', () => ({
  useLegend: () => ({ data: null }),
  useUpsertLegend: () => ({ isPending: false }),
  useAddLegendEntry: () => ({ isPending: false }),
}))

import { Route } from '../legend'

it('the day of birth offers a calendar without «Сьогодні»', async () => {
  await loadCatalog('uk')
  const Page = (Route as unknown as { options: { component: ComponentType } }).options.component
  render(<Page />, { wrapper: I18nTestProvider })
  const user = userEvent.setup({ delay: null })
  const persona = within(screen.getByTestId('legend-persona-block'))
  await user.click(persona.getByRole('button', { name: 'Редагувати персону' }))
  await user.click(persona.getByRole('button', { name: /Дата народження/ }))
  expect(screen.getByRole('grid')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Сьогодні' })).toBeNull()
})
