/**
 * UserProfileShell — the avatar dialog is lazy: absent until the first open, then kept mounted
 * after a close. Unmounting it mid-save would drop its `mutate(..., { onSuccess })` toast.
 */
import type { ReactNode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@tanstack/react-router', () => ({
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => vi.fn(),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'target-1', role: 'SENIOR' } }),
}))
vi.mock('@/context/onboarding', () => ({
  useOnboardingGate: () => ({ isComplete: true, isError: false }),
}))
vi.mock('@/hooks/use-active-team', () => ({ useActiveTeam: () => ({ isTeamless: false }) }))
vi.mock('@/hooks/use-user-profile', () => {
  const query = {
    data: {
      user: { id: 'target-1', role: 'SENIOR', avatarDocumentId: 'doc-1', avatarUrl: null },
      permissions: { tabs: ['overview'], actions: [], fields: {} },
      data: {},
    },
    isLoading: false,
    isError: false,
    error: null,
  }
  return { useMe: () => query, useUser: () => query }
})
vi.mock('../tabs/OverviewTab', () => ({ OverviewTab: () => null }))
vi.mock('../tabs/NotificationSettingsTab', () => ({ NotificationSettingsTab: () => null }))
vi.mock('../ProfileIdentity', () => ({
  ProfileIdentitySkeleton: () => <div data-slot="skeleton" />,
  ProfileIdentity: ({ onAvatarClick }: { onAvatarClick?: () => void }) => (
    <button data-testid="open-avatar" disabled={!onAvatarClick} onClick={onAvatarClick} />
  ),
}))
vi.mock('../AvatarUploadDialog', () => ({
  AvatarUploadDialog: ({
    user,
    onClose,
  }: {
    user: { avatarDocumentId: string | null }
    onClose: () => void
  }) => (
    <button
      type="button"
      data-testid="avatar-dialog"
      data-document={user.avatarDocumentId}
      onClick={onClose}
    />
  ),
}))

// Import AFTER mocks are registered.
import { UserProfileShell } from '../UserProfileShell'

beforeEach(() => loadCatalog('uk'))

function shell(mode: 'self' | 'view') {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <UserProfileShell mode={mode} userId="target-1" tab="notifications" onTabChange={vi.fn()} />
    </QueryClientProvider>
  )
}

/** Gives a wrongly mounted lazy dialog the time to show up. */
async function settleLazy() {
  await act(async () => {
    await import('../AvatarUploadDialog')
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('UserProfileShell — avatar dialog', () => {
  it('is there only while it is open', async () => {
    render(shell('self'), { wrapper: I18nTestProvider })
    await settleLazy()
    expect(screen.queryByTestId('avatar-dialog')).toBeNull()

    fireEvent.click(screen.getByTestId('open-avatar'))
    const dialog = await screen.findByTestId('avatar-dialog')
    expect(dialog).toHaveAttribute('data-document', 'doc-1')

    fireEvent.click(dialog)
    expect(screen.queryByTestId('avatar-dialog')).toBeNull()
  })

  it("is not offered on somebody else's profile", async () => {
    const { rerender } = render(shell('self'), { wrapper: I18nTestProvider })
    fireEvent.click(screen.getByTestId('open-avatar'))
    await screen.findByTestId('avatar-dialog')

    rerender(shell('view'))
    expect(screen.getByTestId('open-avatar')).toBeDisabled()
    expect(screen.queryByTestId('avatar-dialog')).toBeNull()
  })
})
