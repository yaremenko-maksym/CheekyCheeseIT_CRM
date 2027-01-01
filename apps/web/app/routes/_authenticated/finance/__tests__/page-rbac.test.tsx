/**
 * PR #1526 (ACCOUNTANT removal) — /finance page RBAC through the REAL page:
 *   - the route guard admits ADMIN, SENIOR, HR, DROP and JUNIOR, and bounces the
 *     retired ACCOUNTANT role;
 *   - «Нова транзакція» is offered to ADMIN and SENIOR only on the shared table
 *     (HR and DROP get their own views, JUNIOR has no create action);
 *   - «Перевірити хеш» (issue #1697) is offered to ADMIN only;
 *   - «Пропущені зарплати» (backlog 504) is offered to ADMIN only.
 *
 * Mocked at the boundaries only (auth, router, axios), same as
 * `salary-part-prefill.test.tsx`; `useRoleGuard` is the real hook.
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { navigateMock, viewer } = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  viewer: { role: 'ADMIN' as string | null },
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: viewer.role ? { id: 'viewer-1', role: viewer.role, displayName: 'Viewer' } : null,
    isLoading: false,
  }),
}))

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useBlocker: () => ({ status: 'idle' }),
    useNavigate: () => navigateMock,
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
    createFileRoute: () => (options: unknown) => ({
      options,
      useSearch: () => ({}),
    }),
  }
})

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockResolvedValue({ data: [] }),
    post: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

import { api } from '@/lib/axios'
import { MANAGER_DTO } from '../components/__tests__/__fixtures__/manager-mapped-dtos'
import { Route } from '../index'

function renderPage(role: SessionUser['role'] | null) {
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

const CREATE = 'finance-create-transaction-button'

describe('/finance — route guard', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    navigateMock.mockReset()
  })

  it.each<SessionUser['role']>(['ADMIN', 'SENIOR', 'HR', 'DROP', 'JUNIOR', 'MANAGER'])(
    '%s is admitted (no redirect)',
    (role) => {
      renderPage(role)
      expect(navigateMock).not.toHaveBeenCalled()
    },
  )
})

describe('/finance — «Нова транзакція» visibility', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    navigateMock.mockReset()
  })

  // Manager-role plan PR 7b: a MANAGER now creates ADMIN_INCOME and SALARY.
  it.each<SessionUser['role']>(['ADMIN', 'SENIOR', 'MANAGER'])(
    '%s sees the create button',
    async (role) => {
      renderPage(role)
      expect(await screen.findByTestId(CREATE)).toBeInTheDocument()
    },
  )

  it.each<SessionUser['role']>(['JUNIOR'])('%s does not see the create button', async (role) => {
    renderPage(role)
    await waitFor(() => expect(screen.getByTestId('finance-page')).toBeInTheDocument())
    expect(screen.queryByTestId(CREATE)).not.toBeInTheDocument()
  })

  // No user yet: the guard does not deny (nothing to check), so the shared
  // table renders, and it must not offer a create action to nobody.
  it('a viewer with no session does not see the create button', async () => {
    renderPage(null)
    await waitFor(() => expect(screen.getByTestId('finance-page')).toBeInTheDocument())
    expect(screen.queryByTestId(CREATE)).not.toBeInTheDocument()
  })
})

it('the payout button of a SENIOR is a full touch target below 1024 px', async () => {
  await loadCatalog('uk')
  const income = {
    ...MANAGER_DTO.payableSalary,
    type: 'SENIOR_INCOME',
    status: 'VALIDATED',
    payoutRequestId: null,
    receiverId: 'viewer-1',
  }
  vi.mocked(api.get).mockImplementation((url) =>
    Promise.resolve({ data: url === '/transactions' ? [income] : [] }),
  )
  try {
    renderPage('SENIOR')
    // 48 px, and 36 px only from 1024 px on.
    expect(await screen.findByTestId('company-share-cta-button')).toHaveClass('h-12', 'lg:h-9')
  } finally {
    vi.mocked(api.get).mockResolvedValue({ data: [] })
  }
})

describe('/finance — «Перевірити хеш» visibility', () => {
  const CHECK_HASH = 'finance-check-hash-button'

  beforeEach(async () => {
    await loadCatalog('uk')
    navigateMock.mockReset()
  })

  it('ADMIN sees it to the left of the create button; it opens and closes the window', async () => {
    const user = userEvent.setup({ delay: null })
    renderPage('ADMIN')
    const button = await screen.findByTestId(CHECK_HASH)
    expect(button).toHaveAccessibleName('Перевірити хеш')
    expect(button).toHaveTextContent('Перевірити хеш')
    expect(
      button.compareDocumentPosition(screen.getByTestId(CREATE)) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(button)
    expect(screen.getByRole('dialog', { name: 'Перевірити хеш' })).toBeInTheDocument()
    await user.click(screen.getByTestId('check-hash-close-button'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it.each<SessionUser['role']>(['SENIOR', 'MANAGER'])(
    '%s sees the create button and not this one',
    async (role) => {
      renderPage(role)
      expect(await screen.findByTestId(CREATE)).toBeInTheDocument()
      expect(screen.queryByTestId(CHECK_HASH)).not.toBeInTheDocument()
    },
  )

  it.each<SessionUser['role'] | null>(['JUNIOR', 'HR', 'DROP', null])(
    '%s gets a page without it',
    async (role) => {
      renderPage(role)
      expect(await screen.findAllByTestId(/./)).not.toHaveLength(0)
      expect(navigateMock).not.toHaveBeenCalled()
      expect(screen.queryByTestId(CHECK_HASH)).not.toBeInTheDocument()
    },
  )

  it('the retired ACCOUNTANT role is sent away and does not see it', async () => {
    renderPage('ACCOUNTANT' as SessionUser['role'])
    await waitFor(() => expect(navigateMock).toHaveBeenCalled())
    expect(screen.queryByTestId(CHECK_HASH)).not.toBeInTheDocument()
  })
})

describe('/finance — «Пропущені зарплати» visibility', () => {
  const SALARY_GAP = 'finance-salary-gap-button'

  beforeEach(async () => {
    await loadCatalog('uk')
    navigateMock.mockReset()
  })

  it('ADMIN sees it; it opens and closes the window', async () => {
    const user = userEvent.setup({ delay: null })
    renderPage('ADMIN')
    const button = await screen.findByTestId(SALARY_GAP)
    expect(button).toHaveAccessibleName('Пропущені зарплати')
    expect(button).toHaveTextContent('Пропущені зарплати')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(button)
    expect(screen.getByRole('dialog', { name: 'Пропущені зарплати' })).toBeInTheDocument()
    await user.click(screen.getByTestId('salary-gap-close'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it.each<SessionUser['role']>(['SENIOR', 'MANAGER'])(
    '%s sees the create button and not this one',
    async (role) => {
      renderPage(role)
      expect(await screen.findByTestId(CREATE)).toBeInTheDocument()
      expect(screen.queryByTestId(SALARY_GAP)).not.toBeInTheDocument()
    },
  )

  it.each<SessionUser['role'] | null>(['JUNIOR', 'HR', 'DROP', null])(
    '%s gets a page without it',
    async (role) => {
      renderPage(role)
      expect(await screen.findAllByTestId(/./)).not.toHaveLength(0)
      expect(screen.queryByTestId(SALARY_GAP)).not.toBeInTheDocument()
    },
  )
})
