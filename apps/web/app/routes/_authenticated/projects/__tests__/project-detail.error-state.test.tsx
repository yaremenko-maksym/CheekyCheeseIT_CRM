/**
 * QA-LOW-2: a refused (403) or missing (404) project ended in an endless skeleton. The page now
 * shows `ProjectNotFound` once the project query fails, and keeps the skeleton while it loads.
 */
import type { ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const useQueryMock = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (opts: Record<string, unknown>) => ({
    ...opts,
    useParams: () => ({ projectId: 'p-1' }),
  }),
  Link: ({ children, to }: { children?: ReactNode; to?: string }) => (
    <a href={to ?? '#'}>{children}</a>
  ),
}))

vi.mock('@tanstack/react-query', () => ({
  useQuery: (opts: { queryKey: unknown[] }) => useQueryMock(opts),
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'mgr-1', role: 'MANAGER' } }),
}))

vi.mock('@/hooks/use-role-guard', () => ({
  useRoleGuard: () => ({ denied: false }),
}))

import { Route } from '../$projectId'

const Page = (Route as unknown as { component: () => ReactNode }).component

/** The project query answers `project`; every other query is idle. */
function projectQuery(project: Record<string, unknown>) {
  useQueryMock.mockImplementation((opts: { queryKey: unknown[] }) =>
    opts.queryKey[0] === 'projects' ? project : { data: undefined, isLoading: false, error: null },
  )
}

beforeAll(async () => {
  await loadCatalog('uk')
})

beforeEach(() => {
  useQueryMock.mockReset()
})

describe('project detail page — error state (QA-LOW-2)', () => {
  it('a failed project query (403) shows the not-found state, not the skeleton', () => {
    projectQuery({ data: undefined, isLoading: false, error: new Error('403') })
    render(<Page />, { wrapper: I18nTestProvider })
    expect(screen.getByTestId('project-not-found')).toBeInTheDocument()
  })

  it('while the project loads, the skeleton stays and the not-found state is absent', () => {
    projectQuery({ data: undefined, isLoading: true, error: null })
    render(<Page />, { wrapper: I18nTestProvider })
    expect(screen.queryByTestId('project-not-found')).toBeNull()
  })
})
