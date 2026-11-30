import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import type { SessionUser } from '@crm/shared'
import { useShellNav } from '../use-shell-nav'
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
})
