/**
 * QA round of #1731: a refused removal of a team member was silent. The page now says why, once,
 * and the member stays in the list.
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
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), delete: vi.fn() } }))
vi.mock('../team-detail/components/TeamDetailHeader', () => ({ TeamDetailHeader: () => null }))
vi.mock('../team-detail/api', () => ({
  fetchProjects: vi.fn().mockResolvedValue([]),
  fetchTeam: vi.fn().mockResolvedValue({
    id: 'team-1',
    name: 'Team',
    type: 'SENIOR',
    archivedAt: null,
    members: ['hr-1', 'hr-2'].map((userId) => ({
      id: `m-${userId}`,
      userId,
      role: 'HR',
      displayName: `Name ${userId}`,
      email: `${userId}@test.dev`,
      leftAt: null,
      technicalRoles: [],
    })),
  }),
}))

import { toast } from 'sonner'
import { API_ERROR_MESSAGES } from '@crm/shared'
import { api } from '@/lib/axios'
import { fetchTeam } from '../team-detail/api'
import { Route } from '../$teamId'

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(api.get).mockResolvedValue({ data: [] })
  vi.mocked(api.delete).mockReset()
  vi.mocked(toast.error).mockClear()
})

async function removeFirstMember() {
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
  const buttons = await screen.findAllByTitle('Виключити')
  await userEvent.setup().click(buttons[0]!)
  await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/teams/team-1/members/hr-1'))
}

describe('team page — a refused removal of a member', () => {
  it.each([
    [404, 'TEAM_MEMBER_NOT_FOUND'],
    [400, 'HR_REQUIRED_MINIMUM_ONE'],
  ] as const)('a %i %s is shown once', async (statusCode, code) => {
    vi.mocked(api.delete).mockRejectedValueOnce({
      response: { status: statusCode, data: { statusCode, code, message: 'refused' } },
    })
    await removeFirstMember()
    await waitFor(() =>
      expect(vi.mocked(toast.error).mock.calls).toEqual([[API_ERROR_MESSAGES[code].message]]),
    )
    expect(screen.getByText('Name hr-1')).toBeInTheDocument()
  })

  it('a member who is already gone leaves the page: the team is read again (backlog 567)', async () => {
    const team = await fetchTeam('team-1')
    vi.mocked(fetchTeam)
      .mockClear()
      .mockResolvedValueOnce(team)
      .mockResolvedValueOnce({ ...team, members: team.members.slice(1) })
    vi.mocked(api.delete).mockRejectedValueOnce({
      response: { status: 404, data: { statusCode: 404, code: 'TEAM_MEMBER_NOT_FOUND' } },
    })
    await removeFirstMember()
    await waitFor(() => expect(screen.queryByText('Name hr-1')).toBeNull())
    expect(screen.getByText('Name hr-2')).toBeInTheDocument()
  })

  it('a failure without a reason gets a text of its own', async () => {
    vi.mocked(api.delete).mockRejectedValueOnce({})
    await removeFirstMember()
    await waitFor(() =>
      expect(vi.mocked(toast.error).mock.calls).toEqual([
        ['Не вдалося виключити учасника — спробуйте ще раз'],
      ]),
    )
  })
})
