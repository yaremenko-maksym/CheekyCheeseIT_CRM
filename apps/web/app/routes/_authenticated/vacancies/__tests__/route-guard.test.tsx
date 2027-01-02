/**
 * task-crm-vacancies-ui (AC2) — RBAC route guard on `/vacancies`.
 *
 * SENIOR/JUNIOR/DROP hitting the page directly (URL, not nav
 * link) must be redirected — the sidebar hides the nav item too, but that
 * alone is not a security boundary (a denied role can still type the URL).
 *
 * Strategy: mock `useAuth` + `useNavigate` (same pattern as
 * `UserProfileShell.drop-redirect.test.tsx`) so `useRoleGuard` — the SAME
 * hook every other CRM page uses — resolves deterministically without a
 * full router.
 */
import { screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog } from '@/test/i18n'
import { renderWithClient, resetServer } from './fake-api'

beforeEach(async () => {
  await loadCatalog('uk')
  resetServer()
})

const navigateMock = vi.fn()
let viewerRole: string | null = 'ADMIN'

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
  Link: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  // `index.tsx` also evaluates `export const Route = createFileRoute(...)({...})`
  // at module-load time — the mock must provide a callable stand-in so that
  // import doesn't throw; the page reads its filter from it.
  createFileRoute: () => (options: object) => ({ ...options, useSearch: () => ({}) }),
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: viewerRole ? { id: 'viewer-1', role: viewerRole } : null,
    isLoading: false,
  }),
}))

vi.mock('@/lib/axios', async () => ({ api: (await import('./fake-api')).api }))

// Import AFTER mocks are registered.
import { VacanciesListPage } from '../index'

describe('/vacancies — RBAC guard (AC2)', () => {
  beforeEach(() => {
    navigateMock.mockReset()
  })
  afterEach(() => {
    vi.clearAllMocks()
  })

  for (const role of ['SENIOR', 'DROP']) {
    it(`${role} → redirected to / (role home), page content NOT rendered`, () => {
      viewerRole = role
      renderWithClient(<VacanciesListPage />)
      expect(navigateMock).toHaveBeenCalledWith({ to: '/', replace: true })
      expect(screen.queryByTestId('vacancies-page')).not.toBeInTheDocument()
    })
  }

  it('JUNIOR → redirected to /project (own hub), page content NOT rendered', () => {
    viewerRole = 'JUNIOR'
    renderWithClient(<VacanciesListPage />)
    expect(navigateMock).toHaveBeenCalledWith({ to: '/project', replace: true })
    expect(screen.queryByTestId('vacancies-page')).not.toBeInTheDocument()
  })

  // manager-role plan PR 3b: a MANAGER works the vacancies he created
  for (const role of ['ADMIN', 'HR', 'MANAGER']) {
    it(`${role} → NOT redirected, page renders`, () => {
      viewerRole = role
      renderWithClient(<VacanciesListPage />)
      expect(navigateMock).not.toHaveBeenCalled()
      expect(screen.getByTestId('vacancies-page')).toBeInTheDocument()
    })
  }
})
