/**
 * PR #1526 (ACCOUNTANT removal) — `RejoinTeamDialog` CREATE_NEW submit path.
 * The accountant picker is gone, so the payload is `{ teamMode, hrIds }` only.
 * When the workspace has exactly one active HR, that HR is preselected once the
 * user list arrives (it loads after the dialog opens), and «Зберегти» posts it.
 *
 * Mocked at the boundaries only (axios, toast); react-query is real.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      Promise.resolve({
        data:
          url === '/users'
            ? [
                {
                  id: '11111111-1111-4111-8111-111111111111',
                  role: 'HR',
                  displayName: 'Olena HR',
                  archivedAt: null,
                },
                {
                  id: '22222222-2222-4222-8222-222222222222',
                  role: 'HR',
                  displayName: 'Old HR',
                  archivedAt: '2026-01-01',
                },
                {
                  id: '33333333-3333-4333-8333-333333333333',
                  role: 'SENIOR',
                  displayName: 'Ihor',
                  archivedAt: null,
                },
                // manager-role plan PR 2: an active MANAGER is not an HR — never listed or posted
                {
                  id: '44444444-4444-4444-8444-444444444444',
                  role: 'MANAGER',
                  displayName: 'Mira Manager',
                  archivedAt: null,
                },
              ]
            : [],
      }),
    ),
    post: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import { RejoinTeamDialog } from '../RejoinTeamDialog'

function renderDialog() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <RejoinTeamDialog open onClose={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

describe('RejoinTeamDialog — CREATE_NEW submit', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    vi.mocked(api.post).mockClear()
    vi.mocked(toast.error).mockClear()
  })

  it('the only active HR is preselected after the user list loads and is posted', async () => {
    renderDialog()
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/users'))
    await waitFor(() => expect(screen.getByText('Olena HR')).toBeInTheDocument())
    expect(screen.queryByText('Mira Manager')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('rejoin-team-submit'))

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/users/me/rejoin-team', {
        teamMode: 'CREATE_NEW',
        hrIds: ['11111111-1111-4111-8111-111111111111'],
      }),
    )
    expect(toast.error).not.toHaveBeenCalled()
  })
})
