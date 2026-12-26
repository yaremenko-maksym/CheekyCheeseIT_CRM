/**
 * Audit §K: the team page's two writes, the team PATCH and the rotate-senior POST, go to their
 * routes with the body the page builds.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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
  TeamDetailHeader: (p: {
    onEdit: () => void
    onAddMember: () => void
    onRotateSenior: () => void
  }) => (
    <>
      <button onClick={p.onEdit}>edit</button>
      <button onClick={p.onAddMember}>add</button>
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

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { fetchTeam } from '../team-detail/api'
import { Route } from '../$teamId'

beforeEach(async () => {
  vi.mocked(toast.success).mockClear()
  vi.mocked(toast.error).mockClear()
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

  // An unhandled rejection fails the Vitest run, so both refusal tests are red when nobody catches it.
  it('a refused rename says why and keeps the form open', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(new Error('x'))
    renderPage()
    const user = userEvent.setup()
    await user.click(await screen.findByText('edit'))
    await screen.findByLabelText(/Назва/)
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(screen.getByLabelText(/Назва/)).toBeInTheDocument()
  })

  function mockTwoHrs() {
    vi.mocked(api.get).mockImplementation((url) =>
      Promise.resolve({
        data:
          url === '/users'
            ? [
                { id: 'hr-1', displayName: 'Anna', role: 'HR' },
                { id: 'hr-2', displayName: 'Boris', role: 'HR' },
              ]
            : [],
      }),
    )
  }

  it('a refused member stays selected, the added one is not sent again', async () => {
    mockTwoHrs()
    vi.mocked(api.post).mockResolvedValueOnce({ data: {} }).mockRejectedValueOnce(new Error('x'))
    renderPage()
    const user = userEvent.setup()
    await user.click(await screen.findByText('add'))
    await user.click(await screen.findByRole('button', { name: /Anna/ }))
    await user.click(screen.getByRole('button', { name: /Boris/ }))
    await user.click(screen.getByRole('button', { name: 'Додати (2)' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(toast.success).not.toHaveBeenCalled()

    await user.click(await screen.findByRole('button', { name: 'Додати (1)' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.post).mock.calls.map(([, body]) => body)).toEqual([
      { userId: 'hr-1' },
      { userId: 'hr-2' },
      { userId: 'hr-2' },
    ])
  })

  it('two fast presses add everybody once and say so once', async () => {
    mockTwoHrs()
    renderPage()
    const user = userEvent.setup()
    await user.click(await screen.findByText('add'))
    await user.click(await screen.findByRole('button', { name: /Anna/ }))
    await user.click(screen.getByRole('button', { name: /Boris/ }))
    const submit = screen.getByRole('button', { name: 'Додати (2)' })
    fireEvent.click(submit)
    fireEvent.click(submit)
    await waitFor(() => expect(submit).not.toBeInTheDocument())
    expect(vi.mocked(api.post).mock.calls.map(([, body]) => body)).toEqual([
      { userId: 'hr-1' },
      { userId: 'hr-2' },
    ])
    expect(toast.success).toHaveBeenCalledTimes(1)
  })

  it('an answer after the dialog was closed neither selects the added person again nor closes the new dialog', async () => {
    mockTwoHrs()
    let answer: (value: unknown) => void = () => {}
    vi.mocked(api.post).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    renderPage()
    const user = userEvent.setup()
    await user.click(await screen.findByText('add'))
    await user.click(await screen.findByRole('button', { name: /Anna/ }))
    await user.click(screen.getByRole('button', { name: 'Додати (1)' }))
    await user.click(screen.getByRole('button', { name: 'Скасувати' }))
    await user.click(screen.getByText('add'))
    await user.click(await screen.findByRole('button', { name: /Boris/ }))
    answer({ data: {} })
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))

    await user.click(await screen.findByRole('button', { name: 'Додати (1)' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2))
    expect(vi.mocked(api.post).mock.calls.map(([, body]) => body)).toEqual([
      { userId: 'hr-1' },
      { userId: 'hr-2' },
    ])
    expect(screen.queryByRole('button', { name: /Boris/ })).not.toBeInTheDocument()
  })

  it('a chosen person whom somebody else added is neither counted nor sent again', async () => {
    mockTwoHrs()
    vi.mocked(api.post).mockRejectedValueOnce(new Error('already a member'))
    renderPage()
    const user = userEvent.setup()
    await user.click(await screen.findByText('add'))
    await user.click(await screen.findByRole('button', { name: /Anna/ }))
    await user.click(screen.getByRole('button', { name: /Boris/ }))
    const team = await fetchTeam('team-1')
    vi.mocked(fetchTeam).mockResolvedValue({
      ...team,
      members: [{ userId: 'hr-1', displayName: 'Anna', role: 'HR' }],
    } as unknown as typeof team)
    // The refusal reads the team again: Anna is a member now.
    await user.click(screen.getByRole('button', { name: 'Додати (2)' }))
    await user.click(await screen.findByRole('button', { name: 'Додати (1)' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.post).mock.calls.map(([, body]) => body)).toEqual([
      { userId: 'hr-1' },
      { userId: 'hr-2' },
    ])
    vi.mocked(fetchTeam).mockResolvedValue(team)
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
