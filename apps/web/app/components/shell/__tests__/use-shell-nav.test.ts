import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import type { SessionUser } from '@crm/shared'
import { useShellNav } from '../use-shell-nav'
import { findWrite } from '@/lib/user-writes'
import { testUser } from './shell-test-utils'

vi.mock('@/hooks/use-pending-items', () => ({ usePendingItems: () => ({ mine: [] }) }))
vi.mock('@/hooks/use-active-team', () => ({
  useActiveTeam: () => ({ team: null, isTeamless: true, isLoading: false }),
}))

describe('useShellNav', () => {
  it('a teamless SENIOR loses the team-only destinations in every set', () => {
    const senior: SessionUser = { ...testUser, role: 'SENIOR' }
    const { result } = renderHook(() => useShellNav(senior))
    const { nav, tabs, more, rail } = result.current
    for (const set of [nav, tabs, more, rail]) {
      expect(set.map((i) => i.to)).not.toContain('/projects')
      expect(set.map((i) => i.to)).not.toContain('/interviews')
    }
  })

  it('brings back what the last page of this person left unsettled, for every account', () => {
    const left = (viewer: string) =>
      sessionStorage.setItem(
        'users-writes',
        JSON.stringify({ viewer, writes: [{ kind: 'edit', userId: 'u-9', failed: true }] }),
      )
    left('first')
    const { result, rerender } = renderHook(({ id }) => useShellNav({ ...testUser, id }), {
      initialProps: { id: 'nobody' },
    })
    expect(findWrite('reloaded-0')).toBeUndefined()
    left('second')
    rerender({ id: 'second' })
    expect(findWrite('reloaded-0')).toMatchObject({ userId: 'u-9', state: 'failed' })
    const users = result.current.nav.find((item) => item.id === 'users')!
    expect(result.current.alertOf(users)).toBe(true)
  })
})
