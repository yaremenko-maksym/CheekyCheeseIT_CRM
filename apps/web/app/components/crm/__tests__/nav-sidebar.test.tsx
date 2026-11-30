/**
 * SR-L-1 (PR #667 fix-round 2, security review round 1). `NavSidebar` used to
 * call `usePendingItems()` with no argument — always `enabled=true` — while
 * its own comment claimed "same pattern as `useActiveTeam` two lines up".
 * `useActiveTeam` actually gates on `useOnboardingGate().isComplete`
 * (`use-active-team.ts`'s own comment: "do not call /api/teams while the
 * user is still in the onboarding wizard — OnboardingGuard would 403
 * non-ADMIN pre-onboarding callers and produce console noise"). NavSidebar
 * did the OPPOSITE of what its comment claimed: a non-ADMIN mid-onboarding
 * (CrmLayout renders the full shell before the onboarding-status response
 * lands — see nav-sidebar.tsx's own case) fired `GET /pending` straight into
 * `OnboardingGuard`'s 403, same class of bug `useActiveTeam` was already
 * fixed for.
 *
 * SR-L-5 (fix-round 3) moved the gate INSIDE `usePendingItems`: forwarding
 * `isComplete` from here fixed nothing, because react-query's `enabled`
 * disables an observer rather than a query, and the SENIOR/DROP dashboards
 * mount a second, ungated observer on the same key
 * (`PendingProjectApprovalsPanel`). So what this file pins now is the
 * opposite of round 2: that this call site passes NOTHING — a sidebar that
 * re-acquires its own opinion about the gate is how the three call sites
 * drifted apart in the first place. Whether a gated query goes to the
 * network at all is pinned where the gate now lives
 * (`use-pending-items.test.ts`).
 */
import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClientProvider, QueryClient } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import type { SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { NavSidebar } from '../nav-sidebar'

let mockIsComplete = false

vi.mock('@/context/onboarding', async (orig) => {
  const real = await orig<typeof import('@/context/onboarding')>()
  return {
    ...real,
    useOnboardingGate: () => ({ isComplete: mockIsComplete, isPending: !mockIsComplete }),
  }
})

let mockMine: unknown[] = []

const usePendingItemsSpy = vi.fn((..._args: unknown[]) => ({
  mine: mockMine,
  proposedByMe: [],
  isLoading: false,
  isError: false,
  dataUpdatedAt: 0,
  refetch: vi.fn(),
}))

vi.mock('@/hooks/use-pending-items', async (orig) => {
  const real = await orig<typeof import('@/hooks/use-pending-items')>()
  return {
    ...real,
    // Spread, not a named parameter: the assertions below are about the
    // ARITY of the call, and a `(enabled?: boolean) => spy(enabled)` shim
    // would manufacture an `undefined` argument that the component never
    // passed, hiding exactly the regression this file guards.
    usePendingItems: (...args: unknown[]) => usePendingItemsSpy(...args),
  }
})

const seniorUser: SessionUser = {
  id: '11111111-1111-1111-1111-111111111111',
  email: 'senior@cc.com',
  displayName: 'Senior',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 26,
  locale: 'uk',
}

const adminUser: SessionUser = {
  ...seniorUser,
  id: '22222222-2222-2222-2222-222222222222',
  email: 'admin@cc.com',
  displayName: 'Admin',
  role: 'ADMIN',
  seniorSharePercent: 0,
}

const juniorUser: SessionUser = {
  ...seniorUser,
  id: '33333333-3333-3333-3333-333333333333',
  email: 'junior@cc.com',
  displayName: 'Junior',
  role: 'JUNIOR',
  seniorSharePercent: 0,
}

function renderSidebar(
  opts: { mobileOpen?: boolean; user?: SessionUser; collapsed?: boolean } = {},
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rootRoute = createRootRoute({
    component: () => (
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <NavSidebar
            user={opts.user ?? seniorUser}
            collapsed={opts.collapsed ?? false}
            onToggle={() => {}}
            mobileOpen={opts.mobileOpen ?? false}
            onMobileClose={() => {}}
          />
        </QueryClientProvider>
      </I18nTestProvider>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(<RouterProvider router={router} />)
}

beforeEach(async () => {
  mockMine = []
  await loadCatalog('uk')
})

describe('NavSidebar — SR-L-5: the onboarding gate is NOT re-decided at this call site', () => {
  it('pre-onboarding (isComplete=false): calls usePendingItems() with no argument — the hook owns the gate', async () => {
    mockIsComplete = false
    usePendingItemsSpy.mockClear()

    renderSidebar()

    // TanStack Router resolves the route match asynchronously — NavSidebar
    // (and therefore its usePendingItems() call) is not mounted on the
    // synchronous first render pass. Wait for the sidebar's own <nav> before
    // asserting on the hook call.
    await screen.findByRole('navigation')

    expect(usePendingItemsSpy).toHaveBeenCalled()
    for (const call of usePendingItemsSpy.mock.calls) {
      expect(call).toEqual([])
    }
  })

  it('post-onboarding (isComplete=true): still no argument — the badge reads whatever the gated query holds', async () => {
    mockIsComplete = true
    usePendingItemsSpy.mockClear()

    renderSidebar()

    await screen.findByRole('navigation')

    expect(usePendingItemsSpy).toHaveBeenCalled()
    for (const call of usePendingItemsSpy.mock.calls) {
      expect(call).toEqual([])
    }
  })
})

// mutation-gate (PR #667 fix-round 2): the «Ждут решения» NAV_ITEMS entry
// (label/to) and the badge-count ternary that targets it by `item.to ===
// '/pending'` had no test distinguishing them from any other nav item or
// from a no-op — nothing here failed if the label text, the link target, or
// the badge-targeting condition itself broke.
describe('NavSidebar — «Чекають рішення» nav item (label, link target, badge targeting)', () => {
  it('renders the "Чекають рішення" label, linking to /pending', async () => {
    mockIsComplete = true

    renderSidebar()

    const link = await screen.findByRole('link', { name: 'Чекають рішення' })
    expect(link).toHaveAttribute('href', '/pending')
  })

  it('badge count attaches to the /pending item ONLY — not to any other nav item', async () => {
    mockIsComplete = true
    mockMine = [{ id: '1' }, { id: '2' }]

    renderSidebar()

    // getByTestId (not queryAllByTestId): the ternary must produce EXACTLY
    // one badge — either the always-true or the `!==`-flipped mutant would
    // put this same fixed testid on every OTHER nav item too, which fails
    // this call with "found multiple elements" rather than a clean
    // assertion mismatch; the always-false / wrong-string mutant instead
    // leaves no element at all, which also fails this call.
    const badge = await screen.findByTestId('nav-pending-badge')
    expect(badge).toHaveTextContent('2')
  })

  // mutation-gate (PR #667 fix-round 2, round 2 of the gate itself): the
  // test above only exercises `badgeCount > 99` at count=2 (false branch) —
  // a mutant that changes the false branch's OWN result, or that flips `>`
  // to `>=` (which only diverges from `>` exactly AT 99), survives a
  // count=2 case because it produces the SAME output as the real code for
  // that one input. These two pin the true branch and the exact boundary.
  it('badge count caps display at "99+" once the count exceeds 99, but shows the exact number AT 99', async () => {
    mockIsComplete = true
    mockMine = Array.from({ length: 100 }, (_, i) => ({ id: String(i) }))

    renderSidebar()

    const badgeOver = await screen.findByTestId('nav-pending-badge')
    expect(badgeOver).toHaveTextContent('99+')
  })

  it('badge count shows the exact number "99" at the boundary — not "99+"', async () => {
    mockIsComplete = true
    mockMine = Array.from({ length: 99 }, (_, i) => ({ id: String(i) }))

    renderSidebar()

    const badgeAtBoundary = await screen.findByTestId('nav-pending-badge')
    expect(badgeAtBoundary).toHaveTextContent('99')
    expect(badgeAtBoundary).not.toHaveTextContent('99+')
  })

  // mutation-gate: the badge's own classNames (both the always-applied base
  // and the collapsed-vs-expanded ternary) had no assertion at all — a
  // mutant turning either string to "" changed nothing any test checked.
  it('badge carries its base classes and the expanded-state (non-collapsed) position classes', async () => {
    mockIsComplete = true
    mockMine = [{ id: '1' }]

    renderSidebar()

    const badge = await screen.findByTestId('nav-pending-badge')
    // Base classes (always applied, line 329's own literal).
    expect(badge).toHaveClass('rounded-full', 'bg-primary')
    // `collapsed` is false in this harness (renderSidebar's own prop) — the
    // expanded branch of the ternary, not the `absolute -top-0.5
    // -right-0.5` collapsed branch.
    expect(badge).toHaveClass('ml-auto', 'px-1')
    expect(badge).not.toHaveClass('absolute')
  })

  // mutation-gate: the MOBILE Sheet's own copy of the same `item.badgeCount
  // > 99 ? '99+' : item.badgeCount` ternary is a SEPARATE JSX expression
  // from the desktop one above — evaluated (and therefore "covered") every
  // render regardless of `mobileOpen`, since it is a plain child expression
  // inside `SheetContent`'s JSX, but its RESULT was never read by any
  // assertion. Radix's Dialog/Sheet does not mount `SheetContent` into the
  // DOM at all while `open=false` (confirmed by `mobileOpen={true}` being
  // required below for `nav-pending-badge-mobile` to be findable) — so this
  // is the only way to observe it.
  it('mobile Sheet badge (separate JSX from the desktop one) also caps at "99+"', async () => {
    mockIsComplete = true
    mockMine = Array.from({ length: 100 }, (_, i) => ({ id: String(i) }))

    renderSidebar({ mobileOpen: true })

    const mobileBadge = await screen.findByTestId('nav-pending-badge-mobile')
    expect(mobileBadge).toHaveTextContent('99+')
  })

  // mutation-gate: count=100 alone only distinguishes the mobile ternary's
  // condition-forced-false mutant from real behaviour — same gap the
  // desktop pair of tests above closes with an EXACT boundary case (99
  // itself is the only input where `>` and `>=` disagree).
  it('mobile Sheet badge shows the exact number "99" at the boundary — not "99+"', async () => {
    mockIsComplete = true
    mockMine = Array.from({ length: 99 }, (_, i) => ({ id: String(i) }))

    renderSidebar({ mobileOpen: true })

    const mobileBadge = await screen.findByTestId('nav-pending-badge-mobile')
    expect(mobileBadge).toHaveTextContent('99')
    expect(mobileBadge).not.toHaveTextContent('99+')
  })
})

// MUT-1 (fix-round 2): every NAV_ITEMS entry pairs a `label: msg\`...\`` with
// a `to: '...'` route — mutating EITHER to empty produced no failure before
// this block, because no test asserted a link's accessible name AND its
// `href` together for most items. `getByRole('link', { name })` fails on
// BOTH mutants at once: an empty label means the name lookup itself fails,
// and (for items whose label is unique) an empty `to` still resolves the
// link by name but the `href` assertion then catches the empty target.
describe('NAV_ITEMS — label + route target, per role (MUT-1)', () => {
  it('SENIOR sees Дашборд / Команда / Проєкти / Фінанси / Співбесіди / Документи / Профіль, each linking to its own route', async () => {
    renderSidebar({ user: seniorUser })
    await screen.findByRole('navigation')

    const cases: [string, string][] = [
      ['Дашборд', '/'],
      ['Команда', '/team'],
      ['Проєкти', '/projects'],
      ['Фінанси', '/finance'],
      ['Співбесіди', '/interviews'],
      ['Документи', '/documents'],
      ['Профіль', '/profile'],
    ]
    for (const [label, to] of cases) {
      expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', to)
    }
  })

  it('ADMIN additionally sees Користувачі / Адмін / Статистика / Вакансії, each linking to its own route', async () => {
    renderSidebar({ user: adminUser })
    await screen.findByRole('navigation')

    const cases: [string, string][] = [
      ['Користувачі', '/users'],
      ['Адмін', '/admin'],
      ['Статистика', '/stats'],
      ['Вакансії', '/vacancies'],
      ['Черга зовнішніх вакансій', '/job-queue'],
    ]
    for (const [label, to] of cases) {
      expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', to)
    }
  })

  it('HR sees «Черга зовнішніх вакансій» → /job-queue', async () => {
    renderSidebar({ user: { ...seniorUser, role: 'HR' } })
    await screen.findByRole('navigation')
    expect(screen.getByRole('link', { name: 'Черга зовнішніх вакансій' })).toHaveAttribute(
      'href',
      '/job-queue',
    )
  })

  it('SENIOR does not see the external vacancy queue', async () => {
    renderSidebar({ user: seniorUser })
    await screen.findByRole('navigation')
    expect(screen.queryByRole('link', { name: 'Черга зовнішніх вакансій' })).toBeNull()
  })

  it('JUNIOR sees Мій проєкт / Легенда, each linking to its own route', async () => {
    renderSidebar({ user: juniorUser })
    await screen.findByRole('navigation')

    const cases: [string, string][] = [
      ['Мій проєкт', '/project'],
      ['Легенда', '/legend'],
    ]
    for (const [label, to] of cases) {
      expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', to)
    }
  })

  // manager-role plan PR 2 + PR 3: MANAGER's route map is /profile, /onboarding, /pending, /team
  // and /projects, so the menu shows no other item and no role-specific nav testid
  it('MANAGER sees his self routes, the team and the projects', async () => {
    renderSidebar({ user: { ...seniorUser, role: 'MANAGER' } })
    const nav = await screen.findByRole('navigation')
    const hrefs = within(nav)
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'))
      .sort()
    expect(hrefs).toEqual(['/pending', '/profile', '/projects', '/team'])
    expect(nav).not.toHaveAttribute('data-testid')
  })
})

// MUT-1 (fix-round 2): the collapse-toggle's `aria-label` (and its tooltip
// content, the SAME ternary evaluated a second time) — only the `collapsed:
// false` branch ("Згорнути") was ever rendered by any test; "Розгорнути"
// (collapsed: true) was pure no-coverage.
describe('collapse-toggle button (MUT-1)', () => {
  it('names itself "Згорнути" when expanded (collapsed=false)', async () => {
    renderSidebar({ collapsed: false })
    expect(await screen.findByLabelText('Згорнути')).toBeInTheDocument()
  })

  it('names itself "Розгорнути" when collapsed (collapsed=true)', async () => {
    renderSidebar({ collapsed: true })
    expect(await screen.findByLabelText('Розгорнути')).toBeInTheDocument()
  })
})

// MUT-1 (fix-round 2): TWO separate `<nav aria-label={t\`Основна
// навігація\`}>` elements exist — desktop (always mounted, CSS-hidden on
// mobile) and the mobile Sheet's own copy (mounted only while open).
// `findByRole('navigation')` with no `name` option (the pre-existing SR-L-5
// tests above) resolves regardless of the label's actual text — it never
// pinned the STRING.
describe('nav landmark aria-label (MUT-1)', () => {
  it('desktop nav names itself "Основна навігація"', async () => {
    renderSidebar()
    expect(await screen.findByRole('navigation', { name: 'Основна навігація' })).toBeInTheDocument()
  })

  it('the mobile Sheet nav (a SEPARATE JSX node from the desktop one) also carries the label', async () => {
    renderSidebar({ mobileOpen: true })
    // While the Sheet (a modal dialog) is open, Radix marks the desktop
    // <aside> `aria-hidden` (standard modal background-inert behavior), so
    // the DEFAULT (accessible-only) query would resolve to just the Sheet's
    // OWN <nav> (line 271's separate JSX, not line 201's) — already proof
    // enough that IT carries the label. `{ hidden: true }` additionally
    // includes the aria-hidden desktop one, confirming there are TWO such
    // landmarks (not that the same one was found twice).
    const navs = await screen.findAllByRole('navigation', {
      name: 'Основна навігація',
      hidden: true,
    })
    expect(navs).toHaveLength(2)
  })
})
