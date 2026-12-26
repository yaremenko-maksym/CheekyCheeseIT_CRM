/**
 * TeamTab.empty-state.test.tsx — task-web-border-hack-and-honest-empty-state
 * (defect 69) AC9.
 *
 * An empty `/users/:id/team` response has two possible real-world causes —
 * the profile genuinely has no team, or the roster is non-empty but masked
 * out for this viewer (getTeamMembersForUser). The frontend cannot and must
 * not distinguish the two (owner decision 2026-08-17), so the empty-state
 * copy is a single honest string that stays true in both cases. This test
 * pins that literal string so a future edit can't silently reintroduce the
 * old "Не состоит в команде" claim (which asserted "no team" as fact).
 *
 * Asserts on the literal (not an imported constant) per AC9 — the constant
 * itself could drift from what's actually rendered without either test or
 * reviewer noticing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const getMock = vi.fn()

vi.mock('@/lib/axios', () => ({
  api: { get: (url: string) => getMock(url) },
}))

// Stub TanStack Router Link — no router context available in unit tests
//.
vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    Link: ({ children, params }: { children?: ReactNode; params: { userId?: string } }) => (
      <a href={params.userId ?? '#'}>{children}</a>
    ),
  }
})

// Import AFTER the mock is registered.
import { TeamTab } from '../TeamTab'

function renderTab(userId: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <TeamTab userId={userId} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

beforeEach(() => loadCatalog('uk'))

describe('TeamTab — honest empty state', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('says nothing about the team while it loads', () => {
    getMock.mockReturnValueOnce(new Promise(() => {}))
    renderTab('u-1')
    expect(screen.queryByText('Немає даних про склад команди')).not.toBeInTheDocument()
  })

  it('opened offline it has no roster and says the same', () => {
    onlineManager.setOnline(false)
    try {
      renderTab('u-1')
      expect(screen.getByText('Немає даних про склад команди')).toBeInTheDocument()
      expect(getMock).not.toHaveBeenCalled()
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('a member leads to his own profile', async () => {
    getMock.mockResolvedValueOnce({ data: [{ id: 'u-2', role: 'JUNIOR', displayName: 'Марко' }] })
    renderTab('u-1')
    expect(await screen.findByRole('link')).toHaveAttribute('href', 'u-2')
  })

  it('shows the honest empty-state copy when the roster is empty', async () => {
    getMock.mockResolvedValueOnce({ data: [] })
    renderTab('u-1')

    await waitFor(() => {
      expect(screen.getByText('Немає даних про склад команди')).toBeInTheDocument()
    })

    // The old wording claimed a fact ("not on a team") that a masked-but-real
    // roster would make false — must not reappear.
    expect(screen.queryByText('Не состоит в команде')).not.toBeInTheDocument()
  })

  it('shows the honest empty-state copy when the request fails (masked as empty)', async () => {
    getMock.mockRejectedValueOnce(new Error('403'))
    renderTab('u-2')

    await waitFor(() => {
      expect(screen.getByText('Немає даних про склад команди')).toBeInTheDocument()
    })
  })

  it('renders the roster (not the empty state) when members are present', async () => {
    getMock.mockResolvedValueOnce({
      data: [
        {
          id: 'm-1',
          displayName: 'Ivan Petrenko',
          role: 'JUNIOR',
          avatarUrl: null,
          avatarDocumentId: null,
        },
      ],
    })
    renderTab('u-3')

    await waitFor(() => {
      expect(screen.getByText('Ivan Petrenko')).toBeInTheDocument()
    })
    expect(screen.queryByText('Немає даних про склад команди')).not.toBeInTheDocument()
  })

  it('shows role labels from ROLE_LABEL_MESSAGES on uk/en, not the raw enum', async () => {
    getMock.mockResolvedValueOnce({
      data: [
        {
          id: 'm-1',
          displayName: 'Anna Senior',
          role: 'SENIOR',
          avatarUrl: null,
          avatarDocumentId: null,
        },
        {
          id: 'm-2',
          displayName: 'Boris Junior',
          role: 'JUNIOR',
          avatarUrl: null,
          avatarDocumentId: null,
        },
        { id: 'm-3', displayName: 'Olha HR', role: 'HR', avatarUrl: null, avatarDocumentId: null },
      ],
    })
    renderTab('u-4')

    await waitFor(() => {
      expect(screen.getByText('Сеньйор')).toBeInTheDocument()
    })
    expect(screen.getByText('Джуніор')).toBeInTheDocument()
    expect(screen.getByText('HR')).toBeInTheDocument()
  })

  it('shows role labels in en when the en catalog is active', async () => {
    await loadCatalog('en')
    getMock.mockResolvedValueOnce({
      data: [
        {
          id: 'm-1',
          displayName: 'Anna Senior',
          role: 'SENIOR',
          avatarUrl: null,
          avatarDocumentId: null,
        },
      ],
    })
    renderTab('u-5')

    await waitFor(() => {
      expect(screen.getByText('Senior')).toBeInTheDocument()
    })
  })
})
