/**
 * `/team` — the MANAGER entry point to user create (manager-role plan PR 3, part 2b). He has no
 * `/users` screen, so the team list header carries the "add user" button for him alone and opens
 * the shared `UserDialog` in create mode. Data never arrives (`api.get` stays pending).
 */
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

type Role = SessionUser['role']

const { viewer } = vi.hoisted(() => ({ viewer: { role: 'MANAGER' as string | null } }))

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
    useNavigate: () => vi.fn(),
    useParams: () => ({}),
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
    createFileRoute: () => (options: unknown) => ({
      options,
      useSearch: () => ({}),
      useNavigate: () => vi.fn(),
    }),
  }
})

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(() => new Promise(() => {})) } }))

vi.mock('@/components/users/UserDialog', () => ({
  UserDialog: (p: { mode: string; open: boolean; onClose: () => void }) =>
    p.open ? (
      <div data-testid="user-dialog-stub" data-mode={p.mode}>
        <button type="button" data-testid="user-dialog-stub-close" onClick={p.onClose} />
      </div>
    ) : null,
}))

vi.mock('../components/HrCreateSeniorDialog', () => ({
  HrCreateSeniorDialog: (p: { open: boolean; onClose: () => void }) => (
    <button data-testid="senior-dialog-stub" data-open={p.open} onClick={p.onClose} />
  ),
}))

import { Route } from '../../route'

const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })

function page() {
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  return (
    <QueryClientProvider client={qc}>
      <Page />
    </QueryClientProvider>
  )
}

function renderPage(role: Role | null) {
  viewer.role = role
  return render(page(), { wrapper: I18nTestProvider })
}

beforeEach(async () => {
  qc.clear()
  await loadCatalog('uk')
})

describe('/team — MANAGER create-user entry point', () => {
  it('MANAGER: the button opens the shared user dialog in create mode', async () => {
    renderPage('MANAGER')
    expect(screen.queryByTestId('user-dialog-stub')).toBeNull()
    const button = screen.getByTestId('team-create-user-button')
    expect(button.textContent).toBe('Додати користувача')
    await userEvent.setup().click(button)
    // UserDialog is now lazy-loaded behind Suspense — wait for the chunk to resolve.
    const dialog = await screen.findByTestId('user-dialog-stub')
    expect(dialog.dataset.mode).toBe('create')
  })

  it('closing the dialog unmounts it, and the button opens a fresh one', async () => {
    const user = userEvent.setup()
    renderPage('MANAGER')
    await user.click(screen.getByTestId('team-create-user-button'))
    await user.click(await screen.findByTestId('user-dialog-stub-close'))
    expect(screen.queryByTestId('user-dialog-stub')).toBeNull()
    await user.click(screen.getByTestId('team-create-user-button'))
    await screen.findByTestId('user-dialog-stub')
  })

  it('no session user yet: no button, no crash', () => {
    renderPage(null)
    expect(screen.queryByTestId('team-create-user-button')).toBeNull()
  })

  it.each(['ADMIN', 'SENIOR', 'HR', 'DROP'] as Role[])('%s gets no such button', (role) => {
    renderPage(role)
    expect(screen.queryByTestId('team-create-user-button')).toBeNull()
  })
})

describe('/team — HR create-senior dialog', () => {
  // Unmounting it mid-save would drop its pending state and allow a second POST /users.
  it('mounts on the first open and stays mounted after a close', async () => {
    const user = userEvent.setup()
    renderPage('HR')
    // Gives a wrongly mounted lazy dialog the time to show up.
    await act(async () => {
      await import('../components/HrCreateSeniorDialog')
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(screen.queryByTestId('senior-dialog-stub')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Створити сеньйора' }))
    const dialog = await screen.findByTestId('senior-dialog-stub')
    expect(dialog.dataset.open).toBe('true')
    await user.click(dialog)
    expect(screen.getByTestId('senior-dialog-stub').dataset.open).toBe('false')
  })

  it('goes away when the session is no longer an HR one', async () => {
    const user = userEvent.setup()
    const { rerender } = renderPage('HR')
    await user.click(screen.getByRole('button', { name: 'Створити сеньйора' }))
    await screen.findByTestId('senior-dialog-stub')
    viewer.role = 'SENIOR'
    rerender(page())
    expect(screen.queryByTestId('senior-dialog-stub')).toBeNull()
  })
})
