/**
 * manager-role plan PR 2: AdminActionsMenu tells useUnarchiveUser whether the target is a SENIOR
 * (the senior path re-opens the team step). A MANAGER is not a senior, so he takes the plain path.
 */
import { render } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { UserProfileDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const unarchiveSpy = vi.fn()
vi.mock('@/hooks/use-user-profile', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/hooks/use-user-profile')>()
  return {
    ...real,
    useUnarchiveUser: (userId: string, opts?: { isSenior?: boolean }) => {
      unarchiveSpy(userId, opts)
      return real.useUnarchiveUser(userId, opts)
    },
  }
})

import { AdminActionsMenu } from '../AdminActionsMenu'

function renderMenu(role: UserProfileDto['role']) {
  const user = {
    id: 'u-1',
    role,
    displayName: 'Test',
    archivedAt: new Date('2026-10-01T00:00:00Z'),
  } as unknown as UserProfileDto
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <AdminActionsMenu userId="u-1" user={user} actions={['archive']} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

beforeEach(async () => {
  unarchiveSpy.mockReset()
  await loadCatalog('uk')
})

describe('AdminActionsMenu — unarchive role flag', () => {
  it.each<[UserProfileDto['role'], boolean]>([
    ['SENIOR', true],
    ['MANAGER', false],
    ['JUNIOR', false],
  ])('%s: isSenior is %s', (role, isSenior) => {
    renderMenu(role)
    expect(unarchiveSpy).toHaveBeenCalledWith('u-1', { isSenior })
  })
})
