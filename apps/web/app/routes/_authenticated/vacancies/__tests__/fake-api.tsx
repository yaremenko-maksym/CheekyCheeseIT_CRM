import type { ReactElement } from 'react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { AxiosError, type AxiosResponse } from 'axios'
import { vi } from 'vitest'
import type { SessionUser, Vacancy, VacancyApplication } from '@crm/shared'
import { I18nTestProvider } from '@/test/i18n'

// The answers go through the shared schemas, so the ids are uuids.
export const APP_0 = 'b0000000-0000-4000-8000-000000000000'
export const APP_1 = 'b0000000-0000-4000-8000-000000000001'
export const APP_2 = 'b0000000-0000-4000-8000-000000000002'
export const APP_3 = 'b0000000-0000-4000-8000-000000000003'
export const VAC_0 = 'a0000000-0000-4000-8000-000000000000'
export const VAC_1 = 'a0000000-0000-4000-8000-000000000001'
export const VAC_2 = 'a0000000-0000-4000-8000-000000000002'
export const VAC_9 = 'a0000000-0000-4000-8000-000000000009'
export const VAC_NEW = 'a0000000-0000-4000-8000-0000000000ff'

/** An invented vacancy, with everything a publish asks for. */
export function makeVacancy(overrides: Partial<Vacancy> = {}): Vacancy {
  return {
    id: VAC_1,
    slug: 'senior-react-developer',
    title: 'Senior React Developer',
    domain: 'AI',
    seniority: 'SENIOR',
    employmentType: 'FULL_TIME',
    location: 'Remote',
    publishedAt: null,
    descriptionMd: 'A description long enough.',
    status: 'DRAFT',
    closedAt: null,
    applicationsCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    translations: null,
    skills: null,
    experienceMonths: null,
    qualifications: null,
    responsibilities: null,
    jobBenefits: null,
    workHours: null,
    salaryMin: '3000.00',
    salaryMax: '5000.00',
    salaryCurrency: 'USDT',
    salaryPeriod: 'MONTH',
    ...overrides,
  }
}

/** An invented application with every contact and a resume file. */
export function makeApplication(overrides: Partial<VacancyApplication> = {}): VacancyApplication {
  return {
    id: APP_1,
    vacancyId: VAC_1,
    fullName: 'Олена Вигадана',
    email: 'olena@example.com',
    telegram: '@olena_example',
    linkedinUrl: 'https://www.linkedin.com/in/olena-example/',
    githubUrl: 'https://github.com/olena-example',
    coverLetter: 'Invented cover letter.',
    resumeSizeBytes: 12345,
    status: 'NEW',
    createdAt: '2026-02-03T10:00:00.000Z',
    ...overrides,
  }
}

/** What the server holds; a test changes it to play the other user. */
export const server: { vacancies: Vacancy[]; applications: VacancyApplication[] } = {
  vacancies: [],
  applications: [],
}
export const RESUME_URL = 'https://files.example/resume.pdf'

const amounts = (dto: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(dto).map(([key, value]) =>
      key === 'salaryMin' || key === 'salaryMax'
        ? [key, (value as number).toFixed(2)]
        : [key, value],
    ),
  )

/** The routes of the vacancies as the real API answers them. */
const answers = {
  get: async (url: string): Promise<{ data: unknown }> => ({
    data: url.endsWith('/resume-url')
      ? { url: RESUME_URL, expiresAt: '2026-01-01T00:10:00.000Z' }
      : structuredClone(url.endsWith('/applications') ? server.applications : server.vacancies),
  }),
  patch: async (url: string, dto: Record<string, unknown>): Promise<{ data: unknown }> => {
    const [, , id, , applicationId] = url.split('/')
    if (applicationId) {
      server.applications = server.applications.map((a) =>
        a.id === applicationId ? ({ ...a, ...dto } as VacancyApplication) : a,
      )
      return { data: server.applications.find((a) => a.id === applicationId) }
    }
    server.vacancies = server.vacancies.map((v) =>
      v.id === id
        ? ({ ...v, ...amounts(dto), updatedAt: '2026-01-02T00:00:00.000Z' } as Vacancy)
        : v,
    )
    return { data: server.vacancies.find((v) => v.id === id) }
  },
  post: async (_url: string, dto: Record<string, unknown>): Promise<{ data: unknown }> => {
    const created = makeVacancy({ ...(amounts(dto) as Partial<Vacancy>), id: VAC_NEW })
    server.vacancies = [created, ...server.vacancies]
    return { data: created }
  },
  delete: async (url: string): Promise<{ data: unknown }> => {
    const [, , id, , applicationId] = url.split('/')
    if (applicationId)
      server.applications = server.applications.filter((a) => a.id !== applicationId)
    else server.vacancies = server.vacancies.filter((v) => v.id !== id)
    return { data: undefined }
  },
}

export const api = {
  get: vi.fn(answers.get),
  patch: vi.fn(answers.patch),
  post: vi.fn(answers.post),
  delete: vi.fn(answers.delete),
}

export function resetServer(
  vacancies: Vacancy[] = [],
  applications: VacancyApplication[] = [],
): void {
  server.vacancies = vacancies
  server.applications = applications
  api.get.mockReset().mockImplementation(answers.get)
  api.patch.mockReset().mockImplementation(answers.patch)
  api.post.mockReset().mockImplementation(answers.post)
  api.delete.mockReset().mockImplementation(answers.delete)
}

export const refusal = (status: number) =>
  new AxiosError('refused', 'ERR_BAD_REQUEST', undefined, undefined, {
    status,
    data: {},
  } as AxiosResponse)
/** A refusal without a text of its own: the screen says its own words. */
export const silentRefusal = () => ({ isAxiosError: true, response: { status: 400, data: {} } })
export const noAnswer = () => new AxiosError('Network Error', 'ERR_NETWORK')

/** A call that waits until the test lets it go. */
export function held<T>(answer: () => Promise<T>) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  return { release, answer: () => gate.then(answer) }
}

export const viewer = { id: 'admin-1', role: 'ADMIN' } as SessionUser

export function renderWithClient(ui: ReactElement) {
  // It hears the browser's events only while a client is mounted.
  onlineManager.setOnline(navigator.onLine)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrap = (node: ReactElement) => (
    <I18nTestProvider>
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </I18nTestProvider>
  )
  const view = render(wrap(ui))
  return { client, rerender: (node: ReactElement) => view.rerender(wrap(node)) }
}

export function setOnline(online: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
  window.dispatchEvent(new Event(online ? 'online' : 'offline'))
}
