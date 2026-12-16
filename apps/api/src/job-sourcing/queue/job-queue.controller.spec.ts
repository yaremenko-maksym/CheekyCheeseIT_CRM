import { ParseUUIDPipe, RequestMethod } from '@nestjs/common'
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants'
import type { SessionUser } from '@crm/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'
import { ROLES_KEY } from '../../common/decorators/roles.decorator'
import { RolesGuard } from '../../common/guards/roles.guard'
import { JobQueueController } from './job-queue.controller'
import type { JobQueueService } from './job-queue.service'
import type { JobQueueActionsService } from './queue-actions.service'
import type { BlockPickService } from './block-pick.service'
import type { ManualParseService } from './manual-parse.service'
import type { JobQueueRecomputeService } from './queue-recompute.service'

/**
 * r5 Task 6.4 — unit doubles for the `/job-queue` controller (the mutation gate never runs the
 * integration specs). The guard chain over a real database is job-queue-rbac.integration.spec.ts.
 * Expected values are literals: the plan's table and this task's throttle decisions.
 */
const HR = { id: 'h', role: 'HR' } as SessionUser
const OPP = '11111111-2222-4333-8444-555555555555'
const SUB = '66666666-7777-4888-9999-aaaaaaaaaaaa'
const KEY = '77777777-8888-4999-8aaa-bbbbbbbbbbbb'
const SENIOR = '88888888-9999-4aaa-8bbb-cccccccccccc'
const TEAM = '99999999-aaaa-4bbb-8ccc-dddddddddddd'
const T = '2026-11-04T10:00:00.000Z'
const RUN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const ADMIN = { id: 'a', role: 'ADMIN' } as SessionUser

const LIST = {
  items: [],
  nextCursor: null,
  counts: { NEW: 0, SUBMITTED: 0, HIDDEN: 0 },
  generation: null,
  sourcingNotice: null,
}
const PAGE = { items: [], totalCount: 0, nextCursor: null }
const CARD = {
  opportunityId: OPP,
  revision: 1,
  title: 't',
  companyName: null,
  location: null,
  primarySource: {
    sourceRecordId: SUB,
    sourceType: 'GREENHOUSE_ATS',
    url: 'https://jobs.example.test/1',
  },
  applicationUrl: null,
  alsoSeenOnCount: 0,
  availability: 'OPEN',
  eligibility: 'LEAD',
  seniority: 'SENIOR',
  matchedKeywords: ['react'],
  matchedSeniorCount: 0,
  submittedSeniorCount: 0,
  stopListedSeniorCount: 0,
  openedByTeam: false,
  hidden: false,
  publishedAt: null,
  firstSeenAt: T,
  descriptionMd: '',
  newerThanList: false,
  seniors: PAGE,
  sources: PAGE,
  possibleDuplicates: null,
  lastSeenAt: T,
  stackKeywords: [],
  noMatchReason: 'TRIAGE',
  engagementForm: null,
  dismissal: null,
}
const SUBMISSION = {
  submission: {
    id: SUB,
    opportunityId: OPP,
    seniorId: SENIOR,
    state: 'TAKEN',
    submittedAt: T,
    cancelledAt: null,
    version: 1,
    submittedByName: null,
  },
}
const DISMISSAL = { opportunityId: OPP, scope: 'TEAM', reason: 'SPAM', hidden: true, version: 1 }
const GRANT = {
  id: RUN,
  opportunityId: OPP,
  teamId: TEAM,
  assignedBy: SENIOR,
  policyVersion: 2,
  opportunityRevision: 4,
  grantVersion: 1,
  evidence: { reason: 'Fits' },
  expiresAt: T,
  revokedAt: null,
  createdAt: T,
}
const SUBSCRIPTION = {
  id: SUB,
  teamId: TEAM,
  roleFamily: 'SOFTWARE',
  sourceTypes: [],
  policyVersion: 2,
  subscriptionVersion: 1,
  expiresAt: T,
  revokedAt: null,
  createdAt: T,
}
const GRANT_BODY = {
  teamId: TEAM,
  expectedOpportunityRevision: 4,
  policyVersion: 2,
  reason: 'Fits',
  expiresAt: T,
  idempotencyKey: KEY,
}
const SUBSCRIBE_BODY = {
  teamId: TEAM,
  roleFamily: 'SOFTWARE',
  sourceTypes: [],
  policyVersion: 2,
  expiresAt: T,
  reason: 'Backend',
  idempotencyKey: KEY,
}

function harness() {
  const queue = {
    list: vi.fn(async () => LIST),
    card: vi.fn(async () => CARD),
    sources: vi.fn(async () => PAGE),
    seniors: vi.fn(async () => PAGE),
    seniorOptions: vi.fn(async (): Promise<unknown> => ({
      items: [
        {
          id: OPP,
          name: 'A Senior',
          teamId: TEAM,
          teamName: 'Alpha',
          technicalRoles: ['QA_ENGINEER'],
        },
      ],
    })),
  }
  const actions = {
    submit: vi.fn(async () => SUBMISSION),
    cancelSubmission: vi.fn(async () => SUBMISSION),
    dismiss: vi.fn(async () => DISMISSAL),
    undo: vi.fn(async () => ({ ...DISMISSAL, hidden: false, version: 2 })),
    opened: vi.fn(async () => undefined),
    suppress: vi.fn(async () => undefined),
    createManualCard: vi.fn(async () => SUBMISSION),
    grantTeamTriage: vi.fn(async () => GRANT),
    revokeTeamTriage: vi.fn(async () => ({ ...GRANT, grantVersion: 2, revokedAt: T })),
    subscribeTeamTriage: vi.fn(async () => SUBSCRIPTION),
    unsubscribeTeamTriage: vi.fn(async () => ({
      ...SUBSCRIPTION,
      subscriptionVersion: 2,
      revokedAt: T,
    })),
  }
  const recomputes = { enqueue: vi.fn(async () => ({ runId: RUN })) }
  const parses = {
    parse: vi.fn(async (): Promise<unknown> => ({ isVacancy: true, title: 'Go Developer' })),
  }
  const picks = {
    pick: vi.fn(async (): Promise<unknown> => ({ isVacancy: true, title: 'Go Developer' })),
  }
  return {
    controller: new JobQueueController(
      queue as unknown as JobQueueService,
      actions as unknown as JobQueueActionsService,
      recomputes as unknown as JobQueueRecomputeService,
      parses as unknown as ManualParseService,
      picks as unknown as BlockPickService,
    ),
    queue,
    actions,
    recomputes,
    parses,
    picks,
  }
}

const proto = JobQueueController.prototype
type Handler = keyof typeof proto & string
const handler = (name: Handler) => proto[name] as unknown as object
const throttle = (h: object, kind: 'LIMIT' | 'TTL'): unknown =>
  (Reflect.getMetadata(`THROTTLER:${kind}default`, h) as () => number)()

describe('JobQueueController — routing and gates', () => {
  // In a hook, not the test body: a failing assertion must not leak a stubbed env into later tests.
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('is mounted at /job-queue behind RolesGuard', () => {
    expect(Reflect.getMetadata(PATH_METADATA, JobQueueController)).toBe('job-queue')
    expect(Reflect.getMetadata(GUARDS_METADATA, JobQueueController)).toEqual([RolesGuard])
  })

  // [handler, method, path, roles, throttle limit per minute, explicit HTTP code]
  it.each([
    ['list', RequestMethod.GET, '/', ['ADMIN', 'HR', 'MANAGER'], 30, undefined],
    ['card', RequestMethod.GET, ':id', ['ADMIN', 'HR', 'MANAGER'], 120, undefined],
    ['sources', RequestMethod.GET, ':id/sources', ['ADMIN', 'HR', 'MANAGER'], 60, undefined],
    ['seniors', RequestMethod.GET, ':id/seniors', ['ADMIN', 'HR', 'MANAGER'], 60, undefined],
    ['seniorOptions', RequestMethod.GET, 'seniors', ['ADMIN', 'HR', 'MANAGER'], 60, undefined],
    ['parseManual', RequestMethod.POST, 'manual/parse', ['ADMIN', 'HR', 'MANAGER'], 10, 200],
    ['pickManual', RequestMethod.POST, 'manual/pick', ['ADMIN', 'HR', 'MANAGER'], 10, 200],
    ['submit', RequestMethod.POST, ':id/submissions', ['ADMIN', 'HR', 'MANAGER'], 30, undefined],
    [
      'cancel',
      RequestMethod.POST,
      ':id/submissions/:submissionId/cancel',
      ['ADMIN', 'HR', 'MANAGER'],
      30,
      200,
    ],
    ['dismiss', RequestMethod.POST, ':id/dismiss', ['ADMIN', 'HR', 'MANAGER'], 60, 200],
    ['undo', RequestMethod.POST, ':id/undo', ['ADMIN', 'HR', 'MANAGER'], 60, 200],
    ['opened', RequestMethod.POST, ':id/opened', ['ADMIN', 'HR', 'MANAGER'], 120, 204],
    ['suppress', RequestMethod.POST, ':id/suppress', ['ADMIN'], 30, 204],
    ['recompute', RequestMethod.POST, 'recompute', ['ADMIN'], 6, 202],
    ['createManualCard', RequestMethod.POST, 'manual', ['ADMIN', 'HR', 'MANAGER'], 30, 201],
    ['grantTeamTriage', RequestMethod.POST, ':id/team-triage', ['ADMIN'], 30, 201],
    ['revokeTeamTriage', RequestMethod.DELETE, ':id/team-triage/:teamId', ['ADMIN'], 30, 200],
    ['subscribeTeamTriage', RequestMethod.POST, 'team-triage-subscriptions', ['ADMIN'], 30, 201],
    [
      'unsubscribeTeamTriage',
      RequestMethod.DELETE,
      'team-triage-subscriptions/:id',
      ['ADMIN'],
      30,
      200,
    ],
  ] as const)('%s: %s %s, roles %j, %i/min, code %s', (name, method, path, roles, limit, code) => {
    const h = handler(name)
    expect(Reflect.getMetadata(METHOD_METADATA, h)).toBe(method)
    expect(Reflect.getMetadata(PATH_METADATA, h)).toBe(path)
    expect(Reflect.getMetadata(ROLES_KEY, h)).toEqual(roles)
    // `RelaxableThrottle` stores resolvers, read per request: unrelaxed, the production cap.
    vi.stubEnv('THROTTLE_RELAXED', '')
    expect(throttle(h, 'LIMIT')).toBe(limit)
    expect(throttle(h, 'TTL')).toBe(60_000)
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, h)).toBe(code)
  })

  it('every cap is the RelaxableThrottle one: raised only when relaxed outside production', () => {
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('THROTTLE_RELAXED', 'true')
    vi.stubEnv('THROTTLER_LIMIT', '1000')
    expect(throttle(handler('list'), 'LIMIT')).toBe(1000)
    vi.stubEnv('NODE_ENV', 'production')
    expect(throttle(handler('list'), 'LIMIT')).toBe(30)
  })

  it.each([
    ['card', ['id']],
    ['sources', ['id']],
    ['seniors', ['id']],
    ['submit', ['id']],
    ['cancel', ['id', 'submissionId']],
    ['dismiss', ['id']],
    ['undo', ['id']],
    ['opened', ['id']],
    ['suppress', ['id']],
    ['grantTeamTriage', ['id']],
    ['revokeTeamTriage', ['id', 'teamId']],
    ['unsubscribeTeamTriage', ['id']],
  ] as const)('%s: every path id goes through ParseUUIDPipe', (name, params) => {
    const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, JobQueueController, name) as Record<
      string,
      { data?: unknown; pipes?: unknown[] }
    >
    const withPipe = Object.values(args)
      .filter((a) => typeof a.data === 'string' && (a.pipes ?? []).includes(ParseUUIDPipe))
      .map((a) => a.data)
      .sort()
    expect(withPipe).toEqual([...params].sort())
  })
})

describe('JobQueueController — reads', () => {
  it('list: parses the query (defaults applied) and passes the caller', async () => {
    const h = harness()
    expect(await h.controller.list({ teamId: TEAM }, HR)).toEqual(LIST)
    expect(h.queue.list).toHaveBeenCalledWith(HR, {
      teamId: TEAM,
      tab: 'NEW',
      sort: 'relevance',
      limit: 20,
    })
  })

  it('list: a limit string is coerced', async () => {
    const h = harness()
    await h.controller.list({ limit: '50' }, HR)
    expect(h.queue.list).toHaveBeenCalledWith(HR, { tab: 'NEW', sort: 'relevance', limit: 50 })
  })

  it('list: the sort reaches the service, and an unknown one is refused', async () => {
    const h = harness()
    await h.controller.list({ sort: 'published' }, HR)
    expect(h.queue.list).toHaveBeenCalledWith(HR, { tab: 'NEW', sort: 'published', limit: 20 })
    await expect(async () => h.controller.list({ sort: 'newest' }, HR)).rejects.toThrow()
    expect(h.queue.list).toHaveBeenCalledTimes(1)
  })

  it.each([
    { limit: '51' },
    { limit: '0' },
    { teamId: 'not-a-uuid' },
    { cursor: 'x'.repeat(301) },
    { cursor: '' },
    { tab: 'IN_PROGRESS' },
    { unknown: '1' },
    { teamId: [TEAM, TEAM] },
  ])('list: refuses query %j before the service is called', async (query) => {
    const h = harness()
    await expect(h.controller.list(query, HR)).rejects.toThrow(ZodError)
    expect(h.queue.list).not.toHaveBeenCalled()
  })

  it('seniorOptions: passes the caller and the team, and answers the items', async () => {
    const h = harness()
    expect(await h.controller.seniorOptions({ teamId: TEAM }, HR)).toEqual({
      items: [
        {
          id: OPP,
          name: 'A Senior',
          teamId: TEAM,
          teamName: 'Alpha',
          technicalRoles: ['QA_ENGINEER'],
        },
      ],
    })
    expect(h.queue.seniorOptions).toHaveBeenCalledWith(HR, { teamId: TEAM })
  })

  it.each([{ cursor: 'abc' }, { teamId: 'nope' }, { other: '1' }])(
    'seniorOptions: refuses query %j before the service is called',
    async (query) => {
      const h = harness()
      await expect(h.controller.seniorOptions(query, HR)).rejects.toThrow(ZodError)
      expect(h.queue.seniorOptions).not.toHaveBeenCalled()
    },
  )

  it('seniorOptions: a field beyond id, name, team and roles never leaves the API', async () => {
    const h = harness()
    h.queue.seniorOptions.mockResolvedValue({
      items: [
        {
          id: OPP,
          name: 'A Senior',
          teamId: TEAM,
          teamName: 'Alpha',
          technicalRoles: [],
          email: 'x@example.com',
        },
      ],
    })
    await expect(h.controller.seniorOptions({}, HR)).rejects.toThrow(ZodError)
  })

  it('card: passes the id, the caller and the team', async () => {
    const h = harness()
    expect(await h.controller.card(OPP, { teamId: TEAM }, HR)).toEqual(CARD)
    expect(h.queue.card).toHaveBeenCalledWith(HR, OPP, { teamId: TEAM })
  })

  it.each([{ cursor: 'abc' }, { teamId: 'nope' }, { other: '1' }])(
    'card: refuses query %j (a cursor belongs to a continuation)',
    async (query) => {
      const h = harness()
      await expect(h.controller.card(OPP, query, HR)).rejects.toThrow(ZodError)
      expect(h.queue.card).not.toHaveBeenCalled()
    },
  )

  it.each(['sources', 'seniors'] as const)(
    '%s: passes the scope query and refuses an oversized cursor',
    async (name) => {
      const h = harness()
      expect(await h.controller[name](OPP, { teamId: TEAM, cursor: 'c' }, HR)).toEqual(PAGE)
      expect(h.queue[name]).toHaveBeenCalledWith(HR, OPP, { teamId: TEAM, cursor: 'c' })
      const bad = harness()
      await expect(bad.controller[name](OPP, { cursor: 'x'.repeat(301) }, HR)).rejects.toThrow(
        ZodError,
      )
      expect(bad.queue[name]).not.toHaveBeenCalled()
    },
  )

  it('a service answer that breaks the response schema is refused on the way out', async () => {
    const h = harness()
    h.queue.card.mockResolvedValueOnce({ ...CARD, secret: 'x' } as typeof CARD)
    await expect(h.controller.card(OPP, {}, HR)).rejects.toThrow(ZodError)
    h.queue.list.mockResolvedValueOnce({ ...LIST, extra: 1 } as typeof LIST)
    await expect(h.controller.list({}, HR)).rejects.toThrow(ZodError)
  })
})

describe('JobQueueController — writes', () => {
  it('submit: parses the body (default confirm false) and answers the submission', async () => {
    const h = harness()
    const body = { seniorId: SENIOR, idempotencyKey: KEY, expectedOpportunityRevision: 3 }
    expect(await h.controller.submit(OPP, body, HR)).toEqual(SUBMISSION)
    expect(h.actions.submit).toHaveBeenCalledWith(HR, OPP, {
      ...body,
      confirmPossibleDuplicate: false,
    })
  })

  it('cancel: passes both ids and the body', async () => {
    const h = harness()
    const body = { idempotencyKey: KEY, expectedVersion: 1 }
    expect(await h.controller.cancel(OPP, SUB, body, HR)).toEqual(SUBMISSION)
    expect(h.actions.cancelSubmission).toHaveBeenCalledWith(HR, OPP, SUB, body)
  })

  it('dismiss and undo: pass the parsed body', async () => {
    const h = harness()
    const dismiss = { scope: 'TEAM', reason: 'SPAM', idempotencyKey: KEY, teamId: TEAM }
    expect(await h.controller.dismiss(OPP, dismiss, HR)).toEqual(DISMISSAL)
    expect(h.actions.dismiss).toHaveBeenCalledWith(HR, OPP, dismiss)
    const undo = { scope: 'TEAM', idempotencyKey: KEY, expectedVersion: 1 }
    expect(await h.controller.undo(OPP, undo, HR)).toEqual({
      ...DISMISSAL,
      hidden: false,
      version: 2,
    })
    expect(h.actions.undo).toHaveBeenCalledWith(HR, OPP, undo)
  })

  it('opened and suppress: answer nothing (204) after the service ran', async () => {
    const h = harness()
    expect(await h.controller.opened(OPP, { sourceRecordId: SUB }, HR)).toBeUndefined()
    expect(h.actions.opened).toHaveBeenCalledWith(HR, OPP, { sourceRecordId: SUB })
    expect(await h.controller.suppress(OPP, { idempotencyKey: KEY }, HR)).toBeUndefined()
    expect(h.actions.suppress).toHaveBeenCalledWith(HR, OPP, { idempotencyKey: KEY })
  })

  const MANUAL = {
    title: 'Go Developer',
    companyName: 'Acme',
    descriptionMd: 'We need a Go developer.',
    idempotencyKey: KEY,
    submission: { teamId: TEAM, seniorId: SENIOR, resumeId: RUN },
  }

  it('manual card: parses the body and answers the submission for the caller', async () => {
    const h = harness()
    expect(await h.controller.createManualCard(MANUAL, HR)).toEqual(SUBMISSION)
    // CR-M-1: an unconfirmed request reaches the service as `confirmPossibleDuplicate: false`.
    expect(h.actions.createManualCard).toHaveBeenCalledWith(HR, {
      ...MANUAL,
      confirmPossibleDuplicate: false,
    })
  })

  it('manual card: an explicit confirmation reaches the service', async () => {
    const h = harness()
    await h.controller.createManualCard({ ...MANUAL, confirmPossibleDuplicate: true }, HR)
    expect(h.actions.createManualCard).toHaveBeenCalledWith(HR, {
      ...MANUAL,
      confirmPossibleDuplicate: true,
    })
  })

  it.each([
    ['no submission', { ...MANUAL, submission: undefined }],
    [
      'a submission without a resume',
      { ...MANUAL, submission: { teamId: TEAM, seniorId: SENIOR } },
    ],
    ['an extra submission key', { ...MANUAL, submission: { ...MANUAL.submission, x: 1 } }],
    ['an empty title', { ...MANUAL, title: '   ' }],
    ['an over-long company', { ...MANUAL, companyName: 'x'.repeat(256) }],
    ['a plain-http link', { ...MANUAL, applicationUrl: 'http://acme.test/1' }],
    ['an unknown key', { ...MANUAL, source: 'DOU' }],
  ])('manual card: refuses %s before the service is called', async (_name, body) => {
    const h = harness()
    await expect(h.controller.createManualCard(body, HR)).rejects.toThrow(ZodError)
    expect(h.actions.createManualCard).not.toHaveBeenCalled()
  })

  it('manual parse: passes the trimmed text and the caller to the service', async () => {
    const h = harness()
    expect(await h.controller.parseManual({ text: '  Go dev wanted  ' }, HR)).toEqual({
      isVacancy: true,
      title: 'Go Developer',
    })
    expect(h.parses.parse).toHaveBeenCalledWith(HR, 'Go dev wanted')
  })

  it.each([
    ['a blank text', { text: '   ' }],
    ['no text', {}],
    ['an extra key', { text: 'Go dev', url: 'https://acme.test' }],
  ])('manual parse: refuses %s before the service is called', async (_name, body) => {
    const h = harness()
    await expect(h.controller.parseManual(body, HR)).rejects.toThrow(ZodError)
    expect(h.parses.parse).not.toHaveBeenCalled()
  })

  it('manual parse: an off-contract service answer never reaches the wire', async () => {
    const h = harness()
    h.parses.parse.mockResolvedValueOnce({ isVacancy: true, applyUrl: 'x' })
    await expect(h.controller.parseManual({ text: 'Go dev' }, HR)).rejects.toThrow(ZodError)
  })

  const PICK_BLOCK = { t: 'Go dev', k: 'h1', fs: 32, fw: 700, x: 0, y: 0, w: 800, r: 'main' }

  it('manual pick: passes the parsed request and the caller to the service', async () => {
    const h = harness()
    const body = { url: 'https://jobs.example.com/1', tabTitle: 'Go dev', blocks: [PICK_BLOCK] }
    expect(await h.controller.pickManual(body, HR)).toEqual({
      isVacancy: true,
      title: 'Go Developer',
    })
    expect(h.picks.pick).toHaveBeenCalledWith(HR, body)
  })

  it.each([
    ['no blocks', { tabTitle: 'x', blocks: [] }],
    ['no tab title', { blocks: [PICK_BLOCK] }],
    ['an extra key', { tabTitle: 'x', blocks: [PICK_BLOCK], text: 'Go dev' }],
    ['a plain-http url', { url: 'http://jobs.example.com/1', tabTitle: 'x', blocks: [PICK_BLOCK] }],
  ])('manual pick: refuses %s before the service is called', async (_name, body) => {
    const h = harness()
    await expect(h.controller.pickManual(body, HR)).rejects.toThrow(ZodError)
    expect(h.picks.pick).not.toHaveBeenCalled()
  })

  it('manual pick: an off-contract service answer never reaches the wire', async () => {
    const h = harness()
    h.picks.pick.mockResolvedValueOnce({ isVacancy: false, title: 'x' })
    await expect(
      h.controller.pickManual({ tabTitle: 'x', blocks: [PICK_BLOCK] }, HR),
    ).rejects.toThrow(ZodError)
  })

  it('recompute: answers the run id the service enqueued, for the caller', async () => {
    const h = harness()
    expect(await h.controller.recompute(ADMIN)).toEqual({ runId: RUN })
    expect(h.recomputes.enqueue).toHaveBeenCalledWith(ADMIN)
  })

  it('recompute: a service answer that is not a run id is refused on the way out', async () => {
    const h = harness()
    h.recomputes.enqueue.mockResolvedValueOnce({ runId: 'not-a-uuid' })
    await expect(h.controller.recompute(ADMIN)).rejects.toThrow(ZodError)
  })

  it.each([
    ['submit', undefined],
    ['submit', { seniorId: SENIOR, idempotencyKey: 'k', expectedOpportunityRevision: 1 }],
    ['submit', { seniorId: SENIOR, idempotencyKey: KEY, expectedOpportunityRevision: 0 }],
    ['submit', { seniorId: SENIOR, idempotencyKey: KEY, expectedOpportunityRevision: 1, x: 1 }],
    ['cancel', { idempotencyKey: KEY }],
    ['dismiss', { scope: 'TEAM', reason: 'free text', idempotencyKey: KEY }],
    ['undo', { scope: 'TEAM', idempotencyKey: KEY }],
    ['opened', {}],
    ['suppress', {}],
    ['suppress', { idempotencyKey: 'not-a-uuid' }],
    ['suppress', { idempotencyKey: KEY, teamId: TEAM }],
  ] as const)('%s: refuses body %j before the service is called', async (name, body) => {
    const h = harness()
    const call =
      name === 'cancel'
        ? h.controller.cancel(OPP, SUB, body, HR)
        : h.controller[name](OPP, body, HR)
    await expect(call).rejects.toThrow(ZodError)
    const service = name === 'cancel' ? h.actions.cancelSubmission : h.actions[name]
    expect(service).not.toHaveBeenCalled()
  })
})

describe('JobQueueController — triage writes (r5 Task 6.4b)', () => {
  it('grant: parses the body and answers the grant for the caller', async () => {
    const h = harness()
    expect(await h.controller.grantTeamTriage(OPP, GRANT_BODY, ADMIN)).toEqual(GRANT)
    expect(h.actions.grantTeamTriage).toHaveBeenCalledWith(ADMIN, OPP, GRANT_BODY)
  })

  it('revoke: passes both ids and the parsed body', async () => {
    const h = harness()
    const body = { expectedGrantVersion: 1, reason: 'Done', idempotencyKey: KEY }
    expect((await h.controller.revokeTeamTriage(OPP, TEAM, body, ADMIN)).grantVersion).toBe(2)
    expect(h.actions.revokeTeamTriage).toHaveBeenCalledWith(ADMIN, OPP, TEAM, body)
  })

  it('subscribe and unsubscribe: parse the body and answer the subscription', async () => {
    const h = harness()
    expect(await h.controller.subscribeTeamTriage(SUBSCRIBE_BODY, ADMIN)).toEqual(SUBSCRIPTION)
    expect(h.actions.subscribeTeamTriage).toHaveBeenCalledWith(ADMIN, SUBSCRIBE_BODY)
    const body = { expectedSubscriptionVersion: 1, reason: 'Done', idempotencyKey: KEY }
    expect((await h.controller.unsubscribeTeamTriage(SUB, body, ADMIN)).subscriptionVersion).toBe(2)
    expect(h.actions.unsubscribeTeamTriage).toHaveBeenCalledWith(ADMIN, SUB, body)
  })

  it('a grant answer that breaks the response schema is refused on the way out', async () => {
    const h = harness()
    h.actions.grantTeamTriage.mockResolvedValueOnce({ ...GRANT, teamId: 'not-a-uuid' })
    await expect(h.controller.grantTeamTriage(OPP, GRANT_BODY, ADMIN)).rejects.toThrow(ZodError)
  })

  it.each([
    ['grant', { ...GRANT_BODY, idempotencyKey: undefined }],
    ['grant', { ...GRANT_BODY, expectedOpportunityRevision: 0 }],
    ['grant', { ...GRANT_BODY, opportunityId: OPP }],
    ['revoke', { expectedGrantVersion: 0, reason: 'Done', idempotencyKey: KEY }],
    ['subscribe', { ...SUBSCRIBE_BODY, roleFamily: 'UNKNOWN' }],
    ['subscribe', { ...SUBSCRIBE_BODY, roleFamily: 'software' }],
    ['unsubscribe', { expectedSubscriptionVersion: 1, reason: 'Done' }],
  ] as const)('%s: refuses body %j before the service is called', async (name, body) => {
    const h = harness()
    const calls = {
      grant: () => h.controller.grantTeamTriage(OPP, body, ADMIN),
      revoke: () => h.controller.revokeTeamTriage(OPP, TEAM, body, ADMIN),
      subscribe: () => h.controller.subscribeTeamTriage(body, ADMIN),
      unsubscribe: () => h.controller.unsubscribeTeamTriage(SUB, body, ADMIN),
    }
    await expect(calls[name]()).rejects.toThrow(ZodError)
    expect(h.actions.grantTeamTriage).not.toHaveBeenCalled()
    expect(h.actions.revokeTeamTriage).not.toHaveBeenCalled()
    expect(h.actions.subscribeTeamTriage).not.toHaveBeenCalled()
    expect(h.actions.unsubscribeTeamTriage).not.toHaveBeenCalled()
  })
})
