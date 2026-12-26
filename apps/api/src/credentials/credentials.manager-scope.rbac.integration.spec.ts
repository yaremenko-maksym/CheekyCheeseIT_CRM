import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 3, part 2a over the real app: project credentials (design §5 "Projects:
 * create, edit, credentials — in scope"). A MANAGER works the credentials of his live projects
 * (`projects.managerId = me`, not archived; his DRAFT included, owner Q2), from the project page
 * and from a junior's profile. Another manager's project, or his own archived one, is refused and
 * nothing is written.
 *
 * Fixtures (manager A = `app.manager`, manager B = `app.otherManager`):
 * - PROJ_A: A's ACTIVE project, JUNIOR_X a member; PROJ_AD: A's DRAFT; PROJ_AX: A's, archived;
 * - PROJ_B: B's ACTIVE project, JUNIOR_X a member too (so the profile view must split per project).
 */

const NS = 'b2a10010-0010'
const SENIOR = nsId(NS, 10)
const JUNIOR_X = nsId(NS, 11)
const PROJ_A = nsId(NS, 30)
const PROJ_AD = nsId(NS, 31)
const PROJ_AX = nsId(NS, 32)
const PROJ_B = nsId(NS, 33)
const PROJECTS = [PROJ_A, PROJ_AD, PROJ_AX, PROJ_B]
const DOMAIN = '@mcreds.spec'

describe.skipIf(!hasDatabaseUrl())('credentials — MANAGER in scope over HTTP (PR 3 p2a)', () => {
  let app: ManagerDenyApp
  let mgrA: Session
  let mgrB: Session
  const cred: Record<string, string> = {}

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const labels = async (projectId: string) =>
    (
      await q(`SELECT label FROM project_credentials WHERE project_id = $1 ORDER BY label`, [
        projectId,
      ])
    ).rows.map((r: { label: string }) => r.label)
  const base = (p: string) => `/api/projects/${p}/credentials`

  async function cleanup(): Promise<void> {
    await q(`DELETE FROM project_credentials WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[SENIOR, JUNIOR_X]])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    mgrA = app.manager
    mgrB = app.otherManager
    await cleanup()
    for (const [id, role] of [
      [SENIOR, 'SENIOR'],
      [JUNIOR_X, 'JUNIOR'],
    ]) {
      await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        id,
        `${id}${DOMAIN}`,
        `Mcreds ${role}`,
        role,
      ])
    }
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id, archived_at)
       VALUES ($1, 'Mcreds A', 'Mcreds Co', 'Other', now(), $5, 1000, 'ACTIVE', $6, NULL),
              ($2, 'Mcreds AD', 'Mcreds Co', 'Other', now(), $5, 1000, 'DRAFT', $6, NULL),
              ($3, 'Mcreds AX', 'Mcreds Co', 'Other', now(), $5, 1000, 'ACTIVE', $6, now()),
              ($4, 'Mcreds B', 'Mcreds Co', 'Other', now(), $5, 1000, 'ACTIVE', $7, NULL)`,
      [PROJ_A, PROJ_AD, PROJ_AX, PROJ_B, SENIOR, mgrA.id, mgrB.id],
    )
    for (const p of [PROJ_A, PROJ_B]) {
      await q(`INSERT INTO project_members (project_id, user_id) VALUES ($1, $2)`, [p, JUNIOR_X])
    }
    for (const p of PROJECTS) {
      const res = await app.call(app.admin, 'POST', base(p), { label: 'seed', password: `pw-${p}` })
      if (res.status !== 201) throw new Error(`ADMIN credential create on ${p}: ${res.status}`)
      cred[p] = (res.body as { id: string }).id
    }
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  describe('project page', () => {
    it('his ACTIVE project: list, reveal, create, update, delete all succeed', async () => {
      const list = await app.call(mgrA, 'GET', base(PROJ_A))
      expect(list.status).toBe(200)
      expect((list.body as { label: string }[]).map((c) => c.label)).toEqual(['seed'])

      const reveal = await app.call(mgrA, 'GET', `${base(PROJ_A)}/${cred[PROJ_A]}/reveal`)
      expect(reveal.status).toBe(200)
      expect(reveal.body).toEqual({ password: `pw-${PROJ_A}` })

      const created = await app.call(mgrA, 'POST', base(PROJ_A), { label: 'mine', password: 'x1' })
      expect(created.status).toBe(201)
      const id = (created.body as { id: string }).id
      expect(
        (await app.call(mgrA, 'PATCH', `${base(PROJ_A)}/${id}`, { label: 'mine2' })).status,
      ).toBe(200)
      expect(await labels(PROJ_A)).toEqual(['mine2', 'seed'])
      expect((await app.call(mgrA, 'DELETE', `${base(PROJ_A)}/${id}`)).status).toBe(204)
      expect(await labels(PROJ_A)).toEqual(['seed'])
    })

    it('his DRAFT project (owner Q2): list 200', async () => {
      const res = await app.call(mgrA, 'GET', base(PROJ_AD))
      expect(res.status).toBe(200)
      expect((res.body as unknown[]).length).toBe(1)
    })

    it("another manager's ACTIVE project: every handler 403, nothing written", async () => {
      const cid = cred[PROJ_A]
      const calls: [Parameters<ManagerDenyApp['call']>[1], string, unknown?][] = [
        ['GET', base(PROJ_A)],
        ['GET', `${base(PROJ_A)}/${cid}/reveal`],
        ['POST', base(PROJ_A), { label: 'evil', password: 'x' }],
        ['PATCH', `${base(PROJ_A)}/${cid}`, { label: 'evil' }],
        ['DELETE', `${base(PROJ_A)}/${cid}`],
      ]
      for (const [method, url, body] of calls) {
        const res = await app.call(mgrB, method, url, body)
        expect(res.status, `${method} ${url}`).toBe(403)
        expect((res.body as { code?: string }).code).toBe('CREDENTIALS_PROJECT_FORBIDDEN')
      }
      expect(await labels(PROJ_A)).toEqual(['seed'])
    })

    it("another manager's DRAFT project: hidden (404), as before", async () => {
      const res = await app.call(mgrB, 'GET', base(PROJ_AD))
      expect(res.status).toBe(404)
      expect((res.body as { code?: string }).code).toBe('PROJECT_NOT_FOUND')
    })

    it('his archived project is out of scope (owner Q1): reveal and create 403, nothing written', async () => {
      const reveal = await app.call(mgrA, 'GET', `${base(PROJ_AX)}/${cred[PROJ_AX]}/reveal`)
      expect(reveal.status).toBe(403)
      const create = await app.call(mgrA, 'POST', base(PROJ_AX), { label: 'late', password: 'x' })
      expect(create.status).toBe(403)
      expect(await labels(PROJ_AX)).toEqual(['seed'])
    })
  })

  describe("a junior's profile", () => {
    const userBase = `/api/users/${JUNIOR_X}/credentials`

    it('lists only the credentials of his own projects', async () => {
      const a = await app.call(mgrA, 'GET', userBase)
      expect(a.status).toBe(200)
      expect((a.body as { projectId: string }[]).map((c) => c.projectId)).toEqual([PROJ_A])
      const b = await app.call(mgrB, 'GET', userBase)
      expect(b.status).toBe(200)
      expect((b.body as { projectId: string }[]).map((c) => c.projectId)).toEqual([PROJ_B])
    })

    it("reveal and update of the other manager's project credential: 404, nothing changed", async () => {
      const reveal = await app.call(mgrA, 'GET', `${userBase}/${cred[PROJ_B]}/reveal`)
      expect(reveal.status).toBe(404)
      const upd = await app.call(mgrA, 'PATCH', `${userBase}/${cred[PROJ_B]}`, { label: 'evil' })
      expect(upd.status).toBe(404)
      expect(await labels(PROJ_B)).toEqual(['seed'])
      const own = await app.call(mgrA, 'GET', `${userBase}/${cred[PROJ_A]}/reveal`)
      expect(own.body).toEqual({ password: `pw-${PROJ_A}` })
    })

    it('a user with none of his projects: 403', async () => {
      const res = await app.call(mgrA, 'GET', `/api/users/${SENIOR}/credentials`)
      expect(res.status).toBe(403)
      expect((res.body as { code?: string }).code).toBe('CREDENTIALS_USER_FORBIDDEN')
    })
  })
})
