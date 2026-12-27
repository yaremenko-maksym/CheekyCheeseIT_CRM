import type { Page } from '@playwright/test'
import {
  USERS,
  ALL_USERS,
  TEAMS,
  DROP_TEAM_VACANT,
  DROP_TEAM,
  ALL_TEAMS,
  type MockUser,
} from './mock-data'
import { buildAdminViewingUser, buildSelfView } from './view-builders'
import { API_GLOB, API_RE, jsonOk, jsonValid, noContent } from './route-helpers'
// By path, like fixtures/job-queue.ts: apps/e2e has no @crm/shared dependency.
import { sessionUserSchema } from '../../../../packages/shared/src/schemas/auth'
import { notificationsListResponseSchema } from '../../../../packages/shared/src/schemas/notifications'
import { pendingResponseSchema } from '../../../../packages/shared/src/schemas/pending'
import {
  balanceSchema,
  pendingSettlementListResponseSchema,
} from '../../../../packages/shared/src/schemas/finance/payout'
import { userWithPermissionsResponseSchema } from '../../../../packages/shared/src/schemas/users'
import { archiveImpactSchema } from '../../../../packages/shared/src/schemas/projects'
import { seniorAvailabilityResponseSchema } from '../../../../packages/shared/src/schemas/senior-availability'
import {
  teamHrOptionSchema,
  teamRejoinOptionSchema,
  teamSchema,
  teamWriteResponseSchema,
} from '../../../../packages/shared/src/schemas/teams'

export async function mockCoreRoutes(page: Page, user: MockUser) {
  // Auth — the API answers with `sessionUserSchema.parse(...)` (auth.controller), so the
  // fixture user's profile-only fields (telegram, techStack, ...) never reach the browser.
  // A fixture user the API could not send goes to jsonValid raw, so the failure names the route.
  await page.route(`${API_GLOB}/auth/me`, (r) => {
    const parsed = sessionUserSchema.safeParse(user)
    return jsonValid(r, sessionUserSchema, parsed.success ? parsed.data : user)
  })
  await page.route(`${API_GLOB}/auth/logout`, (r) => noContent(r))

  // Notifications (Round 4 — Invoice Signing Epic) — NotificationsBell mounts
  // in the CRM header layout and immediately fires GET /api/notifications via
  // useNotificationsList() with a 30s polling interval. Without these mocks
  // the request hits the real backend → 401 → axios interceptor →
  // window.location.href = '/login' → user gets logged out mid-test (same
  // failure mode as PR #48 documents mocks). Register specific sub-routes
  // before the generic list route so PATCH /:id/read and PATCH /read-all
  // hit the right handlers.
  await page.route(new RegExp(`${API_RE}/notifications/read-all$`), (r) => noContent(r))
  await page.route(new RegExp(`${API_RE}/notifications/([^/?]+)/read$`), (r) => noContent(r))
  await page.route(new RegExp(`${API_RE}/notifications(\\?.*)?$`), (r) =>
    jsonValid(r, notificationsListResponseSchema, { items: [], unreadCount: 0 }),
  )

  // task-pending-screen, PR #667 fix-round 5 — NavSidebar mounts
  // usePendingItems() unconditionally (badge count) on EVERY authenticated
  // page via `useOnboardingGate().isComplete` (that gate is already mocked
  // above via /onboarding/status). Without this mock GET /pending hits the
  // real backend → 401 → axios interceptor → window.location.href = '/login'
  // → the test loses its session mid-click (same failure mode as the
  // notifications mock above). The `$` anchor is required — without it this
  // pattern would also swallow /pending-settlements/* below (registered
  // after, so a wider first match would still steal the request).
  // Shape matches `pendingResponseSchema` in packages/shared/src/schemas/
  // pending.ts. Mock is role-agnostic (empty for everyone) — specs for the
  // /pending screen itself (pending.spec.ts) use loginViaApi, not this mock.
  await page.route(new RegExp(`${API_RE}/pending(\\?.*)?$`), (r) =>
    jsonValid(r, pendingResponseSchema, { mine: [], proposedByMe: [] }),
  )

  // task-drop-company-debt-and-invoices. Senior IOUs are owed by the
  // company — DROP no longer has any debts. Replaced
  // `/pending-settlements/drop` with `/pending-settlements/admin`.
  await page.route(new RegExp(`${API_RE}/pending-settlements/senior(\\?.*)?$`), (r) =>
    jsonValid(r, pendingSettlementListResponseSchema, []),
  )
  await page.route(new RegExp(`${API_RE}/pending-settlements/admin(\\?.*)?$`), (r) =>
    jsonValid(r, pendingSettlementListResponseSchema, []),
  )

  // balance.service always sends its fixed breakdown keys and `stale`; `breakdown` is a free-form
  // record in the schema, so only the API code says which keys are real.
  await page.route(new RegExp(`${API_RE}/balances/admin/([^/?]+)(\\?.*)?$`), (r) =>
    jsonValid(r, balanceSchema, {
      balance: 0,
      currency: 'USD',
      breakdown: { income: 0, dividends: 0, expenses: 0 },
      stale: false,
    }),
  )
  await page.route(new RegExp(`${API_RE}/balances/senior/([^/?]+)(\\?.*)?$`), (r) =>
    jsonValid(r, balanceSchema, {
      balance: 0,
      currency: 'USD',
      breakdown: { crypto_income: 0, paid_income: 0, platform_income: 0, expenses: 0 },
      stale: false,
    }),
  )

  // Users — register specific sub-routes before the generic one
  // The user writes (PATCH me, me/requisites, PATCH and DELETE :id, unarchive, POST /users) answer
  // the caller's read of the user cut to userProfileSchema (audit §K). These mocks stay raw: they echo
  // the fixture with the request body, which is not built to that schema.
  // /users/me — profile shell expects UserWithPermissionsResponse shape
  await page.route(`${API_GLOB}/users/me`, (r) =>
    r.request().method() === 'PATCH'
      ? jsonOk(r, { ...user, ...(JSON.parse(r.request().postData() ?? '{}') as object) })
      : jsonValid(r, userWithPermissionsResponseSchema, buildSelfView(user)),
  )
  // /users/me/requisites — PATCH for self requisites update
  await page.route(`${API_GLOB}/users/me/requisites`, (r) =>
    jsonOk(r, { ...user, ...(JSON.parse(r.request().postData() ?? '{}') as object) }),
  )
  // /users/:id/archive-impact — used by ArchiveConfirmDialog to populate warning text
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/archive-impact$`), (r) => {
    const targetId = r.request().url().split('/').slice(-2, -1)[0]
    const target = ALL_USERS.find((u) => u.id === targetId) ?? user
    // user-archive.service getArchiveImpact always sends `pendingTransactions`, and `projectNames`
    // beside a SENIOR's `projectsCount`.
    const impact = (() => {
      switch (target.role) {
        case 'SENIOR':
          return {
            type: 'user' as const,
            role: 'SENIOR' as const,
            isPaired: true,
            teamName: 'Alpha Team',
            projectsCount: 2,
            projectNames: ['AI Platform v2', 'EdTech Portal'],
            juniorsAffected: 1,
            hrAccountantsOnTeam: 2,
            pendingTransactions: [],
          }
        case 'HR':
          return {
            type: 'user' as const,
            role: 'HR' as const,
            teamsCount: 1,
            pendingTransactions: [],
          }
        case 'JUNIOR':
          return {
            type: 'user' as const,
            role: 'JUNIOR' as const,
            projectsCount: 1,
            pendingTransactions: [],
          }
        default:
          return {
            type: 'user' as const,
            role: 'ADMIN' as const,
            noDependencies: true,
            pendingTransactions: [],
          }
      }
    })()
    return jsonValid(r, archiveImpactSchema, impact)
  })

  /** Who was archived in this test: his profile says so with the date of the archive answer. */
  const archived = new Set<string>()
  const ARCHIVED_AT = '2026-01-01T00:00:00.000Z'

  // /users/:id/unarchive — pair-unarchive for SENIOR, single for others
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/unarchive$`), (r) => {
    const targetId = r.request().url().split('/').slice(-2, -1)[0]
    const target = ALL_USERS.find((u) => u.id === targetId) ?? user
    archived.delete(targetId!)
    return jsonOk(r, { ...target, archivedAt: null })
  })

  // /users/:id/team — used by UserDialog Edit to seed the HR selection. Raw, no schema: the API
  // answers TeamMemberPreview[], an interface local to apps/api.
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/team$`), (r) =>
    jsonOk(r, [
      {
        id: USERS.hr.id,
        displayName: USERS.hr.displayName,
        role: 'HR',
        avatarUrl: null,
        avatarDocumentId: null,
      },
    ]),
  )

  // /users/:id/availability — the senior-availability card on a senior's overview: never set
  // on GET; a PUT is echoed back (the shape is the request body)
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/availability$`), (r) =>
    jsonValid(
      r,
      seniorAvailabilityResponseSchema,
      r.request().method() === 'PUT' ? r.request().postDataJSON() : null,
    ),
  )

  // /users/:id — profile shell expects UserWithPermissionsResponse shape for view mode
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)$`), (r) => {
    const id = r.request().url().split('/').at(-1)
    const found = ALL_USERS.find((u) => u.id === id) ?? user
    const method = r.request().method()
    if (method === 'PATCH' || method === 'DELETE') {
      if (method === 'DELETE') archived.add(id!)
      return jsonOk(r, {
        ...found,
        ...(JSON.parse(r.request().postData() ?? '{}') as object),
        ...(method === 'DELETE' && { archivedAt: ARCHIVED_AT }),
      })
    }
    // GET — return UserWithPermissionsResponse; viewer is `user`, target is `found`
    const view = buildAdminViewingUser(found) as { user: object }
    return jsonValid(r, userWithPermissionsResponseSchema, {
      ...view,
      user: { ...view.user, ...(archived.has(id!) && { archivedAt: ARCHIVED_AT }) },
    })
  })
  // Drop role - phase 1 (AC1): POST /api/users/drops creates a DROP user AND atomically
  // provisions a drop-team. The API answers createDropResponseSchema, `{ user, teamId }` (audit §K);
  // this mock stays raw because its `user` is the drop fixture, not built to userProfileSchema.
  await page.route(new RegExp(`${API_RE}/users/drops$`), (r) => {
    if (r.request().method() !== 'POST') return r.fallback()
    const body = JSON.parse(r.request().postData() ?? '{}') as Record<string, unknown>
    const newUser = {
      ...USERS.drop,
      id: 'drop-new-id',
      email: (body.email as string) ?? USERS.drop.email,
      displayName: (body.displayName as string) ?? USERS.drop.displayName,
      dropSharePercent: (body.dropSharePercent as number) ?? 5,
    }
    return jsonOk(r, { user: newUser, teamId: DROP_TEAM_VACANT.id }, 201)
  })

  // Drop role - phase 1 (AC7): POST /api/users/me/rejoin-team — teamless
  // SENIOR rejoins via CREATE_NEW (auto-team) or JOIN_DROP_TEAM (existing
  // drop-team). The API answers `{ teamId }` (rejoin-team.service); no
  // `@crm/shared` schema covers it, so it stays a raw mock.
  await page.route(new RegExp(`${API_RE}/users/me/rejoin-team$`), (r) => {
    if (r.request().method() !== 'POST') return r.fallback()
    const body = (r.request().postDataJSON() ?? {}) as { dropTeamId?: string }
    return jsonOk(r, { teamId: body.dropTeamId ?? TEAMS[0]!.id })
  })

  // /users — supports `?archived=true|false` filter
  await page.route(new RegExp(`${API_RE}/users(\\?.*)?$`), (r) => {
    if (r.request().method() === 'POST') {
      return jsonOk(
        r,
        {
          ...USERS.junior,
          id: 'new-user-id',
          ...(JSON.parse(r.request().postData() ?? '{}') as object),
        },
        201,
      )
    }
    const url = new URL(r.request().url())
    const archived = url.searchParams.get('archived') === 'true'
    // For the mock: archived list is empty unless explicitly testing archived flows. Raw, schema
    // rejects the real answer: findAll sends USER_LIST_PROJECTION rows plus `hasActiveProject`,
    // which userProfileSchema does not declare.
    return jsonOk(r, archived ? [] : ALL_USERS)
  })

  // Teams. PATCH /teams/:id and rotate-senior answer `teamWriteResponseSchema` (audit §K): the
  // team row without `members`, plus `managerId`; only the schema's keys of a PATCH body come back.
  const teamWrite = (team: (typeof ALL_TEAMS)[number] | undefined, patch: object = {}) =>
    Object.fromEntries(
      Object.entries({ ...team, managerId: null, ...patch }).filter(
        ([k]) => k in teamWriteResponseSchema.shape,
      ),
    )
  // Drop role - phase 1 (AC4): rotate-senior on a drop-team. Register
  // BEFORE the generic `/teams/:id` matcher so PATCH on the rotate path
  // doesn't accidentally hit the team-update handler.
  await page.route(new RegExp(`${API_RE}/teams/([^/?]+)/rotate-senior$`), (r) => {
    if (r.request().method() !== 'PATCH' && r.request().method() !== 'POST') {
      return r.fallback()
    }
    const teamId = r.request().url().split('/').slice(-2, -1)[0]
    const team = ALL_TEAMS.find((t) => t.id === teamId) ?? DROP_TEAM
    return jsonValid(r, teamWriteResponseSchema, teamWrite(team))
  })
  // addTeamMember and removeTeamMember return nothing: Nest answers POST 201, DELETE 200, no body.
  await page.route(new RegExp(`${API_RE}/teams/([^/?]+)/members`), (r) =>
    noContent(r, r.request().method() === 'DELETE' ? 200 : 201),
  )
  await page.route(new RegExp(`${API_RE}/teams/([^/?]+)$`), (r) => {
    const teamId = r.request().url().split('/').at(-1)
    // Drop role - phase 1: search across senior + drop fixtures.
    const team = ALL_TEAMS.find((t) => t.id === teamId) ?? TEAMS[0]

    // DELETE archives the team and answers findOne, the GET shape.
    return r.request().method() === 'DELETE'
      ? jsonValid(r, teamSchema, { ...team, archivedAt: '2026-01-01T00:00:00.000Z' })
      : r.request().method() === 'GET'
        ? jsonValid(r, teamSchema, team)
        : jsonValid(
            r,
            teamWriteResponseSchema,
            teamWrite(team, JSON.parse(r.request().postData() ?? '{}') as object),
          )
  })
  // After the `/teams/:id` matcher: the last registered route wins.
  await page.route(`${API_GLOB}/teams/hr-options`, (r) =>
    jsonValid(r, teamHrOptionSchema.array(), [
      { id: USERS.hr.id, displayName: USERS.hr.displayName },
    ]),
  )
  await page.route(`${API_GLOB}/teams/rejoin-options`, (r) =>
    jsonValid(r, teamRejoinOptionSchema.array(), [
      { id: DROP_TEAM_VACANT.id, name: DROP_TEAM_VACANT.name },
    ]),
  )
  // No web caller sends POST /teams, so only the list is mocked.
  await page.route(`${API_GLOB}/teams`, (r) => jsonValid(r, teamSchema.array(), TEAMS))
  // The user dialog seeds a SENIOR edit from live and archived teams (PR #1571 CR-M-1); the glob
  // above does not match a query string. The fixture has no archived teams, so the list is the same.
  await page.route(`${API_GLOB}/teams?archived=all`, (r) => jsonValid(r, teamSchema.array(), TEAMS))
}
