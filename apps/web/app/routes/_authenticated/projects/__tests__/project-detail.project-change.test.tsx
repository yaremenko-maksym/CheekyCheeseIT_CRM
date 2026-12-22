/**
 * CR-M-1 (PR #1724): Back/Forward or a notification link changes `$projectId` without leaving the
 * page component. An open edit dialog must not carry what was typed for project A to project B.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
  type AnyRoute,
} from '@tanstack/react-router'
import { beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'adm-1', role: 'ADMIN' } }) }))
vi.mock('@/hooks/use-role-guard', () => ({ useRoleGuard: () => ({ denied: false }) }))
vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

// The edit dialog and its fields are real; the rest of the page body is not the subject.
vi.mock('../ProjectHero', () => ({
  ProjectHero: ({ project, onEdit }: { project: { name: string }; onEdit: () => void }) => (
    <button onClick={onEdit}>edit {project.name}</button>
  ),
}))
vi.mock('../ProjectOverviewTab', () => ({ ProjectOverviewTab: () => null }))
vi.mock('../ProjectTransactions', () => ({ ProjectTransactions: () => null }))
vi.mock('../ProjectTeamCards', () => ({ ProjectEffectiveTeamCard: () => null }))
vi.mock('../ProjectMemberDialogs', () => ({ ProjectMemberDialogs: () => null }))
vi.mock('../ProjectDropDialogs', () => ({ ProjectDropDialogs: () => null }))

import { api } from '@/lib/axios'
import { Route } from '../$projectId'

const project = (id: string, name: string) => ({
  id,
  name,
  companyName: `${name} Ltd`,
  domain: 'FinTech',
  status: 'ACTIVE',
  archivedAt: null,
  seniorId: 'sen-1',
  dropId: null,
  members: [],
  pendingSeniorShare: null,
  effectiveTeam: null,
  rate: 40,
  currency: 'EUR',
  seniorSharePercentDefault: 26,
  paymentType: 'FOP',
})

const PROJECTS = [project('p-a', 'Alpha'), project('p-b', 'Beta')]

/** The real route under a real router, so that the project changes the way it does in the app. */
async function openAlpha() {
  const root = createRootRoute()
  const path = '/projects/$projectId'
  const place = { id: path, path, getParentRoute: () => root }
  const page = (Route as unknown as AnyRoute).update(place as never)
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ['/projects/p-b', '/projects/p-a'] }),
  })
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  for (const p of PROJECTS) qc.setQueryData(['projects', p.id], p)
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  fireEvent.click(await screen.findByRole('button', { name: 'edit Alpha' }))
  return { qc, back: () => act(() => router.history.back()) }
}

const nameField = () => screen.getByLabelText('Назва проєкту')

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(api.patch).mockReset().mockResolvedValue({ data: {} })
  vi.mocked(api.get).mockImplementation((url) =>
    Promise.resolve({ data: PROJECTS.find((p) => url === `/projects/${p.id}`) ?? [] }),
  )
})

it('another project closes the edit dialog, and its own dialog starts from its own values', async () => {
  const { back } = await openAlpha()
  fireEvent.change(nameField(), { target: { value: 'Typed for Alpha' } })

  back()
  const editBeta = await screen.findByText('edit Beta')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

  fireEvent.click(editBeta)
  expect(nameField()).toHaveValue('Beta')
  fireEvent.change(screen.getByLabelText('Загальні нотатки'), { target: { value: 'For Beta' } })
  fireEvent.click(screen.getByRole('button', { name: 'Зберегти' }))
  await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
  expect(api.patch).toHaveBeenCalledWith('/projects/p-b', { notesGeneral: 'For Beta' })
})

it('a save of the first project that ends later does not close the dialog of the second', async () => {
  let finish: (value: unknown) => void = () => {}
  vi.mocked(api.patch).mockReturnValue(new Promise((resolve) => (finish = resolve)))
  const { qc, back } = await openAlpha()
  fireEvent.change(nameField(), { target: { value: 'Alpha 2' } })
  fireEvent.click(screen.getByRole('button', { name: 'Зберегти' }))
  await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))

  back()
  fireEvent.click(await screen.findByText('edit Beta'))
  const refresh = vi.spyOn(qc, 'invalidateQueries')
  finish({ data: {} })
  await waitFor(() => expect(refresh).toHaveBeenCalledWith({ queryKey: ['projects'] }))
  expect(nameField()).toHaveValue('Beta')
})
