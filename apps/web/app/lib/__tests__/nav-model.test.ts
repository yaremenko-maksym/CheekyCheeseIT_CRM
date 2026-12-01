import { describe, expect, it } from 'vitest'
import { ROLES } from '@crm/shared'
import { DASHBOARD_NAV_ROLES, isRouteAllowed, type Role } from '@/lib/route-access'
import {
  NAV_GROUPS,
  NAV_ITEMS,
  TAB_BAR,
  moreItemsFor,
  navItemsFor,
  railItemsFor,
  tabItemsFor,
  type NavItem,
} from '@/lib/nav-model'

const CONTEXTS = [{ isTeamless: false }, { isTeamless: true }] as const

// The oracle is route-access, never nav-model. `/` is fail-open in route-access (every role may
// open it; JUNIOR is redirected to /project), so its menu entry is gated by DASHBOARD_NAV_ROLES,
// which route-access exports for exactly this purpose.
function oracle(item: NavItem, role: Role, isTeamless: boolean): boolean {
  const allowed =
    item.to === '/' ? DASHBOARD_NAV_ROLES.includes(role) : isRouteAllowed(item.to, role)
  const teamlessLoss =
    role === 'SENIOR' && isTeamless && ['/projects', '/interviews'].includes(item.to)
  return allowed && !teamlessLoss
}

const ids = (items: readonly NavItem[]) => items.map((i) => i.id)
// MANAGER has no designed tab set yet (#1530, scope PR #1551).
const FULL_NAV_ROLES = ROLES.filter((role) => role !== 'MANAGER')

describe('nav-model', () => {
  for (const role of ROLES) {
    for (const ctx of CONTEXTS) {
      it(`nav shows exactly the routes the role may open (${role}, teamless=${ctx.isTeamless})`, () => {
        const nav = navItemsFor(role, ctx)
        for (const item of NAV_ITEMS) {
          expect(nav.includes(item), `${item.to}`).toBe(oracle(item, role, ctx.isTeamless))
        }
        const tabs = tabItemsFor(role, ctx)
        const more = moreItemsFor(role, ctx)
        expect(tabs.filter((t) => more.includes(t))).toEqual([])
        expect(new Set([...tabs, ...more])).toEqual(new Set(nav))
        expect(tabs.length + more.length).toBe(nav.length)
      })
    }
  }

  it('tab bar has 4 items per role, also for a teamless SENIOR', () => {
    for (const role of FULL_NAV_ROLES) {
      for (const ctx of CONTEXTS) {
        expect(tabItemsFor(role, ctx), `${role} ${ctx.isTeamless}`).toHaveLength(4)
      }
    }
    // MANAGER's tab ids are only profile + pending (#1530); /team and /projects (#1551) go to «Ще».
    for (const ctx of CONTEXTS) {
      expect(ids(tabItemsFor('MANAGER', ctx))).toEqual(['profile', 'pending'])
    }
    expect(ids(tabItemsFor('SENIOR', { isTeamless: false }))).toEqual([
      'dashboard',
      'finance',
      'team',
      'projects',
    ])
    // /projects drops out; the next id in TAB_BAR.SENIOR takes the slot.
    expect(ids(tabItemsFor('SENIOR', { isTeamless: true }))).toEqual([
      'dashboard',
      'finance',
      'team',
      'documents',
    ])
  })

  it('tab sets follow shell-v2 §1', () => {
    const ctx = { isTeamless: false }
    expect(ids(tabItemsFor('ADMIN', ctx))).toEqual(['finance', 'users', 'stats', 'admin'])
    expect(ids(tabItemsFor('JUNIOR', ctx))).toEqual(['project', 'finance', 'legend', 'documents'])
    expect(ids(tabItemsFor('HR', ctx))).toEqual(['dashboard', 'interviews', 'vacancies', 'team'])
    expect(ids(tabItemsFor('DROP', ctx))).toEqual(['dashboard', 'finance', 'documents', 'team'])
  })

  it('every TAB_BAR id names a NAV_ITEMS entry and lists at least 5', () => {
    const known = new Set(NAV_ITEMS.map((i) => i.id))
    for (const role of FULL_NAV_ROLES) expect(TAB_BAR[role].length).toBeGreaterThanOrEqual(5)
    for (const role of ROLES) {
      for (const id of TAB_BAR[role]) expect(known.has(id), id).toBe(true)
    }
  })

  it('every item except the profile belongs to a known group', () => {
    const groups = new Set<string | null>(NAV_GROUPS.map((g) => g.id))
    const ungrouped = NAV_ITEMS.filter((item) => !groups.has(item.group))
    expect(ids(ungrouped)).toEqual(['profile'])
    expect(ungrouped[0]?.group).toBeNull()
  })

  it('the rail lists the tab set first, then the rest in group order, without the profile', () => {
    expect(ids(railItemsFor('ADMIN', { isTeamless: false }))).toEqual([
      'finance',
      'users',
      'stats',
      'admin',
      'dashboard',
      'pending',
      'team',
      'projects',
      'interviews',
      'documents',
      'vacancies',
      'job-queue',
    ])
  })

  // OD-7: a rail label is one line at the default size; the two long names get the foundation's
  // short rail labels (tablet-rail-768), the full name stays the tooltip and the accessible name.
  it('maps exactly «Чекають рішення» to «Рішення» and the queue to «Черга» on the rail', () => {
    const short = NAV_ITEMS.filter((item) => item.railLabel !== undefined).map((item) => [
      item.id,
      item.railLabel?.message,
    ])
    expect(short).toEqual([
      ['pending', 'Рішення'],
      ['job-queue', 'Черга'],
    ])
  })
})
