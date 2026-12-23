/**
 * manager-role plan PR 3b part 4 — `/vacancies/$vacancyId` for a MANAGER.
 *
 * The API lets a MANAGER work the vacancies he created (list, edit, the
 * applications), but deleting an application erases the resume file and
 * stays ADMIN / HR. The page opens for him and hands each candidate card
 * `canDelete=false`; ADMIN / HR keep it.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Vacancy, VacancyApplication } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { viewer, navigateMock } = vi.hoisted(() => ({
  viewer: { role: 'MANAGER' as string, signedOut: false, tab: 'applications' },
  navigateMock: vi.fn(),
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: viewer.signedOut ? null : { id: 'viewer-1', role: viewer.role },
    isLoading: false,
  }),
}))

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => navigateMock,
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
    createFileRoute: () => (options: unknown) => ({
      options,
      useParams: () => ({ vacancyId: 'vac-1' }),
      useSearch: () => ({ tab: viewer.tab }),
    }),
  }
})

const VACANCY = {
  id: 'vac-1',
  slug: 'senior-react-developer',
  title: 'Senior React Developer',
  domain: 'AI',
  seniority: 'SENIOR',
  employmentType: 'FULL_TIME',
  location: 'Remote',
  publishedAt: null,
  descriptionMd: 'Some description',
  status: 'DRAFT',
  closedAt: null,
  applicationsCount: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  translations: null,
  skills: null,
  experienceMonths: null,
  qualifications: null,
  responsibilities: null,
  jobBenefits: null,
  workHours: null,
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  salaryPeriod: null,
} as unknown as Vacancy

const APPLICATION = { id: 'app-1', status: 'NEW' } as unknown as VacancyApplication

const idle = { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }
vi.mock('@/hooks/use-vacancies', () => ({
  useVacancy: () => ({ data: VACANCY, isLoading: false }),
  useVacancyApplications: () => ({ data: [APPLICATION], isLoading: false }),
  useUpdateVacancy: () => idle,
  useDeleteVacancy: () => idle,
}))

vi.mock('../components/CandidateCard', () => ({
  CandidateCard: ({ canDelete }: { canDelete?: boolean }) => (
    <div data-testid="candidate" data-can-delete={String(canDelete)} />
  ),
}))

import { Route } from '../$vacancyId'

function renderPage(role: string) {
  viewer.role = role
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

beforeEach(async () => {
  viewer.signedOut = false
  viewer.tab = 'applications'
  navigateMock.mockReset()
  await loadCatalog('uk')
})

describe('/vacancies/$vacancyId — application delete follows the API', () => {
  it('MANAGER opens the page; his candidate cards carry no delete', async () => {
    renderPage('MANAGER')
    expect(await screen.findByTestId('candidate')).toHaveAttribute('data-can-delete', 'false')
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it.each(['ADMIN', 'HR'])('%s keeps the delete', async (role) => {
    renderPage(role)
    expect(await screen.findByTestId('candidate')).toHaveAttribute('data-can-delete', 'true')
  })
})

describe('/vacancies/$vacancyId — a refused save', () => {
  it('moves the focus to the refused salary bound', async () => {
    viewer.tab = 'details'
    renderPage('MANAGER')
    const max = await screen.findByTestId('vacancy-form-salary-max')
    fireEvent.change(max, { target: { value: '10000001' } })
    fireEvent.click(screen.getByTestId('vacancy-edit-submit'))
    await waitFor(() => expect(max).toHaveFocus())
    expect(idle.mutateAsync).not.toHaveBeenCalled()
  })
})

describe('/vacancies/$vacancyId — before the session user is known', () => {
  it('renders without throwing and offers no application delete', () => {
    viewer.signedOut = true
    renderPage('MANAGER')
    for (const card of screen.queryAllByTestId('candidate')) {
      expect(card).toHaveAttribute('data-can-delete', 'false')
    }
  })
})
