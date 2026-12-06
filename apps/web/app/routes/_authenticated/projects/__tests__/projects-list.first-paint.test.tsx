/**
 * /projects list through the REAL page (boundaries mocked as in page-guards.rbac.test.tsx;
 * ProjectRow stubbed, it has its own tests): a legacy row in the v2 shell paints its final
 * opacity on the first frame, with no entrance fade.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: 'viewer-1', role: 'ADMIN', displayName: 'Viewer' },
    isLoading: false,
  }),
}))

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => vi.fn(),
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
    createFileRoute: () => (options: unknown) => ({
      options,
      useSearch: () => ({}),
      useNavigate: () => vi.fn(),
    }),
  }
})

const { projectsReply } = vi.hoisted(() => ({
  projectsReply: { current: null as Promise<{ data: unknown }> | null },
}))
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      url.startsWith('/projects') && projectsReply.current
        ? projectsReply.current
        : Promise.resolve({ data: [] }),
    ),
    post: vi.fn(() => new Promise(() => {})),
    patch: vi.fn(() => new Promise(() => {})),
    delete: vi.fn(() => new Promise(() => {})),
  },
}))

vi.mock('@/components/projects/ProjectRow', () => ({
  ProjectRow: ({ project }: { project: { companyName: string } }) => (
    <div>{project.companyName}</div>
  ),
}))

import { Route as ProjectsRoute } from '../index'

const PROJECT = {
  id: '6e0c2c7e-0000-4000-8000-000000000001',
  name: 'Apollo',
  companyName: 'Apollo',
  startDate: '2026-01-01',
  rate: '50',
  status: 'ACTIVE',
  archivedAt: null,
  members: [],
}

const BOREALIS = {
  ...PROJECT,
  id: '6e0c2c7e-0000-4000-8000-000000000002',
  name: 'Borealis',
  companyName: 'Borealis',
}

function renderPage() {
  const Page = (ProjectsRoute as unknown as { options: { component: React.ComponentType } }).options
    .component
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

beforeEach(async () => {
  projectsReply.current = Promise.resolve({ data: [PROJECT] })
  await loadCatalog('uk')
})

describe('/projects — first paint', () => {
  it('a row that joins the list later paints at full opacity, with no entrance fade', async () => {
    projectsReply.current = Promise.resolve({ data: [PROJECT, BOREALIS] })
    renderPage()
    await screen.findByText('Borealis')
    const search = screen.getByPlaceholderText('Пошук за компанією, проєктом, сеньйором…')
    fireEvent.change(search, { target: { value: 'Apo' } })
    await waitFor(() => expect(screen.queryByText('Borealis')).toBeNull())
    // Clearing the search brings Borealis back into the already-mounted list.
    fireEvent.change(search, { target: { value: '' } })
    expect(screen.getByTestId(`project-card-${BOREALIS.id}`).style.opacity).toBe('1')
  })
})
