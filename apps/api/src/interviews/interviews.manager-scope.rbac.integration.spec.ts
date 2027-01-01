import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/node-postgres'
import type { PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createSubmittedInterviewCard } from '../job-sourcing/queue/senior-interview-card'
import { HIRED_PROJECT } from '../projects/__test-helpers__/hired-project'
import { hasDatabaseUrl } from '../test/require-real-db'
import type { InterviewAccessPolicyService } from './interview-access-policy.service'
import { requireCompiled } from '../test/__test-helpers__/compiled-api'
import {
  ABSENT_ID,
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 3b, part 1 over the real app: interview boards (design §5, owner Q-E). A
 * MANAGER reads the boards of the SENIOR users he reads (`getManagerScope().readableUserIds`) and
 * writes only the boards of seniors who are exclusively his (`isExclusivelyMine`). Another
 * manager's senior, or the owner's, is refused with 403 and nothing is written.
 *
 * Fixtures (manager A = `app.manager`, manager B = `app.otherManager`):
 * - SEN_A: member of A's team TEAM_A — readable and exclusively A's;
 * - SEN_B: member of B's team TEAM_B — B's only;
 * - SEN_SHARED: member of TEAM_B and senior of A's project PROJ_A — both read it, neither owns it;
 * - SEN_OWNER: no tie, not created by a manager — the owner's, nobody's scope.
 */

const NS = 'b3b10001-0001'
const SEN_A = nsId(NS, 10)
const SEN_B = nsId(NS, 11)
const SEN_SHARED = nsId(NS, 12)
const SEN_OWNER = nsId(NS, 13)
const SENIORS = [SEN_A, SEN_B, SEN_SHARED, SEN_OWNER]
const TEAM_A = nsId(NS, 20)
const TEAM_B = nsId(NS, 21)
const PROJ_A = nsId(NS, 30)
const INT_A = nsId(NS, 40)
const INT_B = nsId(NS, 41)
const INT_SHARED = nsId(NS, 42)
const INT_OWNER = nsId(NS, 43)
const DOMAIN = '@minterviews.spec'
/** Opportunities the queue-path race rows submit, one per row (the card is unique per pair). */
const OPPORTUNITIES: string[] = []

describe.skipIf(!hasDatabaseUrl())('interviews — MANAGER in scope over HTTP (PR 3b-1)', () => {
  let app: ManagerDenyApp
  let mgrA: Session
  let mgrB: Session

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const companyOf = async (id: string) =>
    (await q(`SELECT company_name FROM interviews WHERE id = $1`, [id])).rows[0]?.company_name as
      string | undefined
  const interviewCount = async (seniorId: string) =>
    Number(
      (await q(`SELECT count(*)::int AS n FROM interviews WHERE senior_id = $1`, [seniorId]))
        .rows[0].n,
    )
  const codeOf = (body: unknown) => (body as { code?: string } | undefined)?.code
  /** S7-3: a card whose senior he does not read answers exactly what a missing id answers. */
  async function expectHiddenLikeMissing(
    call: (who: Session, id: string) => Promise<{ status: number; body: unknown }>,
    cases: [Session, string][],
  ): Promise<void> {
    for (const [who, id] of cases) {
      const missing = await call(who, ABSENT_ID)
      expect(missing.status).toBe(404)
      const hidden = await call(who, id)
      expect([hidden.status, codeOf(hidden.body)]).toEqual([missing.status, codeOf(missing.body)])
    }
  }

  async function cleanup(): Promise<void> {
    const created = (
      await q(
        `SELECT created_project_id AS id FROM interviews
         WHERE senior_id = ANY($1::uuid[]) AND created_project_id IS NOT NULL`,
        [SENIORS],
      )
    ).rows.map((r: { id: string }) => r.id)
    await q(`DELETE FROM interviews WHERE senior_id = ANY($1::uuid[])`, [SENIORS])
    await q(`DELETE FROM job_opportunities WHERE id = ANY($1::uuid[])`, [OPPORTUNITIES])
    // The HIRED project waits for its senior's approval (approver = the senior).
    await q(`DELETE FROM approvals WHERE approver_user_id = ANY($1::uuid[])`, [SENIORS])
    const projects = [PROJ_A, ...created]
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [projects])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[]) OR senior_id = ANY($2::uuid[])`, [
      projects,
      SENIORS,
    ])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [[TEAM_A, TEAM_B]])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [[TEAM_A, TEAM_B]])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [SENIORS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    mgrA = app.manager
    mgrB = app.otherManager
    await cleanup()
    for (const id of SENIORS) {
      await q(
        `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'Minterviews senior', 'SENIOR')`,
        [id, `${id}${DOMAIN}`],
      )
    }
    await q(
      `INSERT INTO teams (id, name, manager_id) VALUES ($1, 'Minterviews A', $2), ($3, 'Minterviews B', $4)`,
      [TEAM_A, mgrA.id, TEAM_B, mgrB.id],
    )
    for (const [teamId, userId] of [
      [TEAM_A, SEN_A],
      [TEAM_B, SEN_B],
      [TEAM_B, SEN_SHARED],
    ]) {
      await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [teamId, userId])
    }
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
       VALUES ($1, 'Minterviews A', 'Minterviews Co', 'Other', now(), $2, 1000, 'ACTIVE', $3)`,
      [PROJ_A, SEN_SHARED, mgrA.id],
    )
    for (const [id, seniorId] of [
      [INT_A, SEN_A],
      [INT_B, SEN_B],
      [INT_SHARED, SEN_SHARED],
      [INT_OWNER, SEN_OWNER],
    ]) {
      await q(`INSERT INTO interviews (id, senior_id, company_name) VALUES ($1, $2, 'Seed Co')`, [
        id,
        seniorId,
      ])
    }
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('board seniors: each manager sees the seniors he reads, never the other manager’s or the owner’s', async () => {
    const ids = async (who: Session) => {
      const res = await app.call(who, 'GET', '/api/interviews/seniors')
      expect(res.status).toBe(200)
      return (res.body as { id: string }[]).map((s) => s.id).sort()
    }
    expect(await ids(mgrA)).toEqual([SEN_A, SEN_SHARED].sort())
    expect(await ids(mgrB)).toEqual([SEN_B, SEN_SHARED].sort())
  })

  it('board seniors: canWrite is true only on his exclusive senior, false on the shared one', async () => {
    const res = await app.call(mgrA, 'GET', '/api/interviews/seniors')
    expect(res.status).toBe(200)
    const flags = Object.fromEntries(
      (res.body as { id: string; canWrite: boolean }[]).map((s) => [s.id, s.canWrite]),
    )
    expect(flags).toEqual({ [SEN_A]: true, [SEN_SHARED]: false })
  })

  it('board read: his seniors answer 200, another manager’s and the owner’s 403', async () => {
    const list = (who: Session, seniorId: string) =>
      app.call(who, 'GET', `/api/interviews?seniorId=${seniorId}`)

    const own = await list(mgrA, SEN_A)
    expect(own.status).toBe(200)
    expect((own.body as { id: string }[]).map((i) => i.id)).toEqual([INT_A])
    expect((await list(mgrA, SEN_SHARED)).status).toBe(200)
    for (const seniorId of [SEN_B, SEN_OWNER]) {
      expect((await list(mgrA, seniorId)).status).toBe(403)
    }
    expect((await list(mgrB, SEN_A)).status).toBe(403)
    // A missing senior id is a malformed request, refused before any scope lookup.
    expect((await list(mgrA, '')).status).toBe(400)
  })

  it('hr summary counts his seniors’ open cards and only his own projects', async () => {
    const res = await app.call(mgrA, 'GET', '/api/interviews/hr-summary')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ openInterviews: 2, activeProjects: 1 })
    const resB = await app.call(mgrB, 'GET', '/api/interviews/hr-summary')
    expect(resB.status).toBe(200)
    expect(resB.body).toMatchObject({ openInterviews: 2, activeProjects: 0 })
  })

  it('CR-H-2: his senior made shared after the pre-check → 403 under the write lock, nothing written', async () => {
    // The app runs the compiled build, so the provider token is the compiled class.
    const { InterviewAccessPolicyService: PolicyToken } = requireCompiled<{
      InterviewAccessPolicyService: abstract new (...a: never[]) => InterviewAccessPolicyService
    }>('interviews/interview-access-policy.service')
    const policy = app.get(PolicyToken)
    const stageOf = async (id: string) =>
      (await q(`SELECT stage FROM interviews WHERE id = $1`, [id])).rows[0].stage as string
    const shareSenA = () =>
      q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [TEAM_B, SEN_A])
    const unshareSenA = () =>
      q(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [TEAM_B, SEN_A])
    // The pre-check passes on the exclusive senior; a concurrent tie lands right after it.
    const raceAfter = (method: 'assertUpdateAccess' | 'assertManagerOwnsBoard') => {
      const original = policy[method].bind(policy) as (...a: unknown[]) => Promise<void>
      vi.spyOn(policy, method).mockImplementationOnce((async (...args: unknown[]) => {
        await original(...args)
        await shareSenA()
      }) as never)
    }
    const writes: [
      string,
      'assertUpdateAccess' | 'assertManagerOwnsBoard',
      () => Promise<unknown>,
    ][] = [
      [
        'create',
        'assertManagerOwnsBoard',
        () =>
          app.call(mgrA, 'POST', '/api/interviews', { seniorId: SEN_A, companyName: 'Race Co' }),
      ],
      [
        'update',
        'assertUpdateAccess',
        () => app.call(mgrA, 'PATCH', `/api/interviews/${INT_A}`, { companyName: 'Race Co' }),
      ],
      [
        'move HIRED',
        'assertUpdateAccess',
        () =>
          app.call(mgrA, 'PATCH', `/api/interviews/${INT_A}/move`, { stage: 'HIRED', position: 0 }),
      ],
    ]
    try {
      for (const [name, method, write] of writes) {
        raceAfter(method)
        const res = (await write()) as { status: number; body: unknown }
        expect(res.status, name).toBe(403)
        expect(codeOf(res.body), name).toBe('MANAGER_USER_NOT_EXCLUSIVE')
        await unshareSenA()
        expect(await interviewCount(SEN_A), name).toBe(1)
        expect(await companyOf(INT_A), name).toBe('Seed Co')
        expect(await stageOf(INT_A), name).toBe('HR_SCREEN')
      }
    } finally {
      vi.restoreAllMocks()
      await unshareSenA()
    }
  })

  it('create: only on an exclusively-his senior; shared, foreign and owner seniors are 403, nothing written', async () => {
    const create = (who: Session, seniorId: string) =>
      app.call(who, 'POST', '/api/interviews', { seniorId, companyName: 'Created Co' })

    const ok = await create(mgrA, SEN_A)
    expect(ok.status).toBe(201)
    expect(await interviewCount(SEN_A)).toBe(2)

    const shared = await create(mgrA, SEN_SHARED)
    expect(shared.status).toBe(403)
    expect(codeOf(shared.body)).toBe('MANAGER_USER_NOT_EXCLUSIVE')
    for (const seniorId of [SEN_B, SEN_OWNER]) {
      expect((await create(mgrA, seniorId)).status).toBe(403)
    }
    expect((await create(mgrB, SEN_A)).status).toBe(403)
    for (const seniorId of [SEN_B, SEN_SHARED, SEN_OWNER]) {
      expect(await interviewCount(seniorId)).toBe(1)
    }
  })

  it('update: his card is edited; a shared card is 403, a card he cannot read is the missing-id 404 (S7-3)', async () => {
    const patch = (who: Session, id: string) =>
      app.call(who, 'PATCH', `/api/interviews/${id}`, { companyName: 'Edited Co' })

    expect((await patch(mgrA, INT_A)).status).toBe(200)
    expect(await companyOf(INT_A)).toBe('Edited Co')

    const shared = await patch(mgrA, INT_SHARED)
    expect(shared.status).toBe(403)
    expect(codeOf(shared.body)).toBe('MANAGER_USER_NOT_EXCLUSIVE')
    expect((await patch(mgrB, INT_SHARED)).status).toBe(403)
    await expectHiddenLikeMissing(
      (who, id) => patch(who, id),
      [
        [mgrA, INT_B],
        [mgrA, INT_OWNER],
        [mgrB, INT_A],
      ],
    )
    for (const id of [INT_B, INT_SHARED, INT_OWNER]) {
      expect(await companyOf(id)).toBe('Seed Co')
    }
  })

  it('move: a shared card is 403, a card he cannot read is the missing-id 404, both stay put; his HIRED move seeds a project he manages', async () => {
    const move = (who: Session, id: string, stage: string) =>
      app.call(who, 'PATCH', `/api/interviews/${id}/move`, {
        stage,
        position: 0,
        ...(stage === 'HIRED' ? { project: HIRED_PROJECT } : {}),
      })
    const stageOf = async (id: string) =>
      (await q(`SELECT stage FROM interviews WHERE id = $1`, [id])).rows[0].stage as string

    expect((await move(mgrA, INT_SHARED, 'HIRED')).status).toBe(403)
    await expectHiddenLikeMissing(
      (who, id) => move(who, id, 'HIRED'),
      [
        [mgrA, INT_B],
        [mgrA, INT_OWNER],
        [mgrB, INT_A],
      ],
    )
    for (const id of [INT_B, INT_SHARED, INT_OWNER]) {
      expect(await stageOf(id)).toBe('HR_SCREEN')
    }

    const hired = await move(mgrA, INT_A, 'HIRED')
    expect(hired.status).toBe(200)
    const projectId = (hired.body as { createdProjectId: string | null }).createdProjectId
    expect(projectId).toBeTruthy()
    const project = (await q(`SELECT manager_id FROM projects WHERE id = $1`, [projectId])).rows[0]
    expect(project.manager_id).toBe(mgrA.id)
  })

  // Owner 2026-12-05 (decision (c) on #1593): interview delete is not a MANAGER write. Every id —
  // his own card, a shared one, one he cannot read, a missing one — answers the same 403, and
  // nothing is deleted.
  it('remove: a MANAGER is refused on every card with the same 403, nothing deleted', async () => {
    const del = (who: Session, id: string) => app.call(who, 'DELETE', `/api/interviews/${id}`)
    const cards = [INT_A, INT_SHARED, INT_B, INT_OWNER]

    for (const [who, id] of [
      ...cards.map((id) => [mgrA, id] as const),
      [mgrB, INT_A] as const,
      [mgrA, randomUUID()] as const,
    ]) {
      const res = (await del(who, id)) as { status: number; body: unknown }
      expect(res.status, id).toBe(403)
      expect(codeOf(res.body), id).toBe('FORBIDDEN_INSUFFICIENT_ROLE')
    }
    // Still there (an earlier test may have renamed one, so only existence is asserted).
    for (const id of cards) {
      expect(await companyOf(id), id).toBeDefined()
    }
  })

  /** The card a race write targets: any card of his senior, read before the write is sent. */
  const anyCardOf = async (seniorId: string) =>
    (await q(`SELECT id FROM interviews WHERE senior_id = $1 ORDER BY id LIMIT 1`, [seniorId]))
      .rows[0].id as string
  // S19-2: every MANAGER board write, with the card-count change it makes.
  const RACE_WRITES = [
    [
      'create',
      () => app.call(mgrA, 'POST', '/api/interviews', { seniorId: SEN_A, companyName: 'Race Co' }),
      1,
    ],
    [
      'update',
      async () =>
        app.call(mgrA, 'PATCH', `/api/interviews/${await anyCardOf(SEN_A)}`, {
          companyName: 'Race Edited Co',
        }),
      0,
    ],
    [
      'move',
      async () =>
        app.call(mgrA, 'PATCH', `/api/interviews/${await anyCardOf(SEN_A)}/move`, {
          stage: 'TECH_INTERVIEW',
          position: 0,
        }),
      0,
    ],
    // Owner 2026-12-05 (decision (c)): no MANAGER remove, so no remove row here.
  ] as const

  /**
   * Runs one MANAGER write while `held` (an open transaction that has already taken `first`) sits
   * in his way, waits until his request is seen blocked on `held`, then lets `held` take the
   * board, insert a card and commit. Both must land: a lock-order inversion shows as 40P01 on
   * `held` or a 500 on his request. `rest` is that second step; the default drives it with raw SQL.
   */
  async function assertBothCommitAgainstHeld(
    first: string,
    write: () => Promise<{ status: number; body: unknown }>,
    delta: number,
    rest: (held: PoolClient) => Promise<void> = async (held) => {
      await held.query(
        `SELECT id FROM interviews WHERE senior_id = $1 ORDER BY id FOR NO KEY UPDATE`,
        [SEN_A],
      )
      await held.query(`INSERT INTO interviews (senior_id, company_name) VALUES ($1, 'Held Co')`, [
        SEN_A,
      ])
    },
  ): Promise<void> {
    const before = await interviewCount(SEN_A)
    const held = await app.pool.connect()
    try {
      await held.query('BEGIN')
      const heldPid = (await held.query(`SELECT pg_backend_pid() AS pid`)).rows[0].pid as number
      await held.query(first, [SEN_A])
      const pending = write()
      // Existence before absence: his request must be seen blocked on a lock before we go on.
      let blocked = false
      for (let i = 0; i < 200 && !blocked; i++) {
        const { rows } = await q(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))`,
          [heldPid],
        )
        blocked = rows[0].n > 0
        if (!blocked) await new Promise((r) => setTimeout(r, 25))
      }
      expect(blocked, 'his write never reached a lock held by the other writer').toBe(true)
      // The other writer goes on: the senior's whole board, then its card insert.
      await rest(held)
      await held.query('COMMIT')
      const res = await pending
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300)
      expect(await interviewCount(SEN_A)).toBe(before + 1 + delta)
    } finally {
      await held.query('ROLLBACK').catch(() => undefined)
      held.release()
    }
  }

  /**
   * PR #1580 round 2 (CR-M-R2-1 / SR-M-R2-1 / S18-1), re-ordered in round 3 (SR-M-R3-1): an
   * HR-side create takes the senior's `users` row `FOR KEY SHARE` (`lockSeniorBoard`), then the
   * board, then inserts, while his write waits on the row. Every writer takes the row before the
   * board, so the two never cross and both land.
   */
  it.each(RACE_WRITES)(
    'deadlock: his %s waits behind an HR create holding the senior row and the board, and both commit',
    async (_name, write, delta) => {
      await assertBothCommitAgainstHeld(
        `SELECT 1 FROM users WHERE id = $1 FOR KEY SHARE`,
        write,
        delta,
      )
    },
  )

  /**
   * PR #1580 round 3, SR-M-R3-1: the sourcing queue's `submit` / `createManualCard` take the
   * senior's `users` row `FOR SHARE` (`assertSeniorEligible`) and only then the board
   * (`createSubmittedInterviewCard`). His write took the board first and then waited on that row,
   * so the two crossed: 40P01 on one side, a 500 on his (red on 6b6a5216c). With the row first,
   * his write waits on the row and both land.
   */
  it.each(RACE_WRITES)(
    'deadlock: his %s waits behind a queue submit holding the senior row FOR SHARE, and both commit',
    async (_name, write, delta) => {
      await assertBothCommitAgainstHeld(
        `SELECT 1 FROM users WHERE id = $1 AND archived_at IS NULL FOR SHARE`,
        write,
        delta,
      )
    },
  )

  /**
   * PR #1580 round 4, S20-2: the same race with the queue's own code on the other side. After the
   * `FOR SHARE` row lock `assertSeniorEligible` takes (its query; the function itself needs the
   * queue's scope service), the held transaction runs the real `createSubmittedInterviewCard`,
   * which takes the board through the real `lockSeniorBoard` and inserts the SUBMITTED card. The
   * rows above drive that step with raw SQL; this one pins that the production code keeps the order.
   */
  it.each(RACE_WRITES)(
    'deadlock: his %s waits behind the real queue card path (createSubmittedInterviewCard), and both commit',
    async (_name, write, delta) => {
      const opportunityId = randomUUID()
      OPPORTUNITIES.push(opportunityId)
      await q(
        `INSERT INTO job_opportunities (id, title, title_key) VALUES ($1, 'Race role', 'race role')`,
        [opportunityId],
      )
      await assertBothCommitAgainstHeld(
        `SELECT 1 FROM users WHERE id = $1 AND archived_at IS NULL FOR SHARE`,
        write,
        delta,
        async (held) => {
          const cardId = await createSubmittedInterviewCard(drizzle(held), {
            opportunityId,
            seniorId: SEN_A,
            actorId: mgrA.id,
            actorIsHr: false,
          })
          expect(cardId).not.toBeNull()
        },
      )
    },
  )
})
