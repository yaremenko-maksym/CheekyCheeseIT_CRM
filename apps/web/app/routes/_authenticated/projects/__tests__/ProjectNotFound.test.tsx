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

import { ProjectLoadError, ProjectNotFound } from '../ProjectNotFound'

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
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Проєкт не знайдено')
    expect(root.textContent).toContain('Можливо, у вас немає доступу до цього проєкту')
    const link = screen.getByRole('link')
    expect(link.getAttribute('href')).toBe('/projects')
    expect(link.textContent).toBe('Повернутися до списку')
  })
})

it.each([true, false])('the retry of a project that did not load, on its way: %s', (busy) => {
  render(
    <I18nTestProvider>
      <ProjectLoadError online busy={busy} onRetry={vi.fn()} />
    </I18nTestProvider>,
  )
  const retry = screen.getByRole('button', { name: 'Повторити' })
  expect(retry.getAttribute('aria-busy')).toBe(busy ? 'true' : null)
  expect(retry).toHaveClass('h-11', 'motion-safe:aria-busy:[&>svg]:animate-spin')
  // The page of the viewer's own project has a heading already.
  expect(screen.queryByRole('heading')).toBeNull()
})

it.each([
  [true, 'Не вдалося завантажити проєкт'],
  [false, 'Немає з’єднання'],
])('is the heading of a page that has no other; online: %s', (online, title) => {
  render(
    <I18nTestProvider>
      <ProjectLoadError titleAs="h1" online={online} busy={false} onRetry={vi.fn()} />
    </I18nTestProvider>,
  )
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(title)
})
