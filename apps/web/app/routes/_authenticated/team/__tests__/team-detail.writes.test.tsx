/**
 * Audit §K: the team page's two writes, the team PATCH and the rotate-senior POST, go to their
 * routes with the body the page builds.
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN', displayName: 'A' }, isLoading: false }),
}))

vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
  createFileRoute: () => (options: unknown) => ({
    options,
    useParams: () => ({ teamId: 'team-1' }),
  }),
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), patch: vi.fn(), post: vi.fn() } }))
vi.mock('../team-detail/components/TeamDetailHeader', () => ({
  TeamDetailHeader: (p: { onEdit: () => void; onRotateSenior: () => void }) => (
    <>
      <button onClick={p.onEdit}>edit</button>
      <button onClick={p.onRotateSenior}>rotate</button>
    </>
  ),
}))
vi.mock('../team-detail/components/RotateSeniorDialog', () => ({
  RotateSeniorDialog: (p: {
    open: boolean
    onSelect: (id: string) => void
    onSubmit: () => void
  }) =>
    p.open ? (
      <>
        <button onClick={() => p.onSelect('senior-2')}>pick</button>
        <button onClick={p.onSubmit}>confirm</button>
      </>
    ) : null,
}))
vi.mock('../team-detail/api', () => ({
  fetchProjects: vi.fn().mockResolvedValue([]),
  fetchTeam: vi.fn().mockResolvedValue({
    id: 'team-1',
    name: 'Team',
    notes: 'N',
    seniorSharePercentOverride: 20,
    type: 'DROP',
    archivedAt: null,
    members: [],
  }),
}))

import { api } from '@/lib/axios'
import { Route } from '../$teamId'

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(api.get).mockResolvedValue({ data: [] })
  vi.mocked(api.patch).mockReset().mockResolvedValue({ data: {} })
  vi.mocked(api.post).mockReset().mockResolvedValue({ data: {} })
})

function renderPage() {
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

describe('team page — the team writes', () => {
  it('saving the edit form PATCHes the team with name, notes and the share override', async () => {
    renderPage()
    const user = userEvent.setup()
    await user.click(await screen.findByText('edit'))
    const name = await screen.findByLabelText(/Назва/)
    await user.clear(name)
    await user.type(name, 'Renamed')
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledExactlyOnceWith('/teams/team-1', {
        name: 'Renamed',
        notes: 'N',
        seniorSharePercentOverride: 20,
      }),
    )
  })

  it('confirming the rotation POSTs the chosen senior to rotate-senior', async () => {
    renderPage()
    const user = userEvent.setup()
    await user.click(await screen.findByText('rotate'))
    await user.click(await screen.findByText('pick'))
    await user.click(screen.getByText('confirm'))
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledExactlyOnceWith('/teams/team-1/rotate-senior', {
        newSeniorId: 'senior-2',
      }),
    )
  })
})
