import type { ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    Link: ({ children, to }: { children?: ReactNode; to?: string }) => (
      <a href={to ?? '#'}>{children}</a>
    ),
  }
})

import { ProjectNotFound } from '../ProjectNotFound'

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('ProjectNotFound (QA-LOW-2)', () => {
  it('renders the not-found copy and a back link to /projects', () => {
    render(
      <I18nTestProvider>
        <ProjectNotFound />
      </I18nTestProvider>,
    )
    const root = screen.getByTestId('project-not-found')
    expect(root.textContent).toContain('Проєкт не знайдено')
    expect(root.textContent).toContain('Можливо, у вас немає доступу до цього проєкту')
    const link = screen.getByRole('link')
    expect(link.getAttribute('href')).toBe('/projects')
    expect(link.textContent).toBe('Повернутися до списку')
  })
})
