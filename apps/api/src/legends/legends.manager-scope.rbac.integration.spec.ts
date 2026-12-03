import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 3b, part 3 over the real app: project legends (design §5 "Projects — in
 * scope"). A MANAGER reads and writes the legend of his live project (`projects.managerId = me`,
 * not archived; his DRAFT included, owner Q2) and gets the subject's legal name as a default.
 * Another manager's project, the owner's (no manager) and his own archived one are refused, and
 * nothing is written.
 *
 * Fixtures (manager A = `app.manager`, manager B = `app.otherManager`):
 * - PROJ_A: A's ACTIVE; PROJ_AD: A's DRAFT; PROJ_AX: A's, archived;
 * - PROJ_B: B's ACTIVE; PROJ_O: the owner's ACTIVE (no manager). Every one has a legend seeded by ADMIN.
 */

const NS = 'b3b30002-0002'
const SENIOR = nsId(NS, 10)
const PROJ_A = nsId(NS, 30)
const PROJ_AD = nsId(NS, 31)
const PROJ_AX = nsId(NS, 32)
const PROJ_B = nsId(NS, 33)
const PROJ_O = nsId(NS, 34)
const PROJECTS = [PROJ_A, PROJ_AD, PROJ_AX, PROJ_B, PROJ_O]
const DOMAIN = '@mlegend.spec'

describe.skipIf(!hasDatabaseUrl())('legends — MANAGER in scope over HTTP (PR 3b p3)', () => {
  let app: ManagerDenyApp
  let mgrA: Session
  let mgrB: Session

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const legendName = async (projectId: string) =>
    (await q(`SELECT full_name FROM legends WHERE project_id = $1`, [projectId])).rows[0]
      ?.full_name as string | undefined
  const entryCount = async (projectId: string) =>
    Number(
      (
        await q(
          `SELECT count(*)::int AS n FROM legend_entries e JOIN legends l ON l.id = e.legend_id
           WHERE l.project_id = $1`,
          [projectId],
        )
      ).rows[0].n,
    )
  const base = (p: string) => `/api/projects/${p}/legend`

  async function cleanup(): Promise<void> {
    await q(
      `DELETE FROM legend_entries WHERE legend_id IN (SELECT id FROM legends WHERE project_id = ANY($1::uuid[]))`,
      [PROJECTS],
    )
    await q(`DELETE FROM legends WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM users WHERE id = $1`, [SENIOR])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    mgrA = app.manager
    mgrB = app.otherManager
    await cleanup()
    await q(
      `INSERT INTO users (id, email, display_name, role, legal_full_name) VALUES ($1, $2, 'Mlegend Senior', 'SENIOR'::role, 'Real Senior Name')`,
      [SENIOR, `${SENIOR}${DOMAIN}`],
    )
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id, archived_at)
       VALUES ($1, 'Mlegend A', 'Mlegend Co', 'Other', now(), $6, 1000, 'ACTIVE', $7, NULL),
              ($2, 'Mlegend AD', 'Mlegend Co', 'Other', now(), $6, 1000, 'DRAFT', $7, NULL),
              ($3, 'Mlegend AX', 'Mlegend Co', 'Other', now(), $6, 1000, 'ACTIVE', $7, now()),
              ($4, 'Mlegend B', 'Mlegend Co', 'Other', now(), $6, 1000, 'ACTIVE', $8, NULL),
              ($5, 'Mlegend O', 'Mlegend Co', 'Other', now(), $6, 1000, 'ACTIVE', NULL, NULL)`,
      [PROJ_A, PROJ_AD, PROJ_AX, PROJ_B, PROJ_O, SENIOR, mgrA.id, mgrB.id],
    )
    for (const p of PROJECTS) {
      const res = await app.call(app.admin, 'PUT', base(p), { fullName: 'Seed persona' })
      if (res.status !== 200) throw new Error(`ADMIN legend seed on ${p}: ${res.status}`)
    }
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('A reads his ACTIVE project legend, with the subject legal name as a default', async () => {
    const res = await app.call(mgrA, 'GET', base(PROJ_A))
    expect(res.status).toBe(200)
    const body = res.body as { fullName: string; defaults: { fullName: string | null } | null }
    expect(body.fullName).toBe('Seed persona')
    expect(body.defaults?.fullName).toBe('Real Senior Name')
  })

  it('A reads his DRAFT project legend (owner Q2)', async () => {
    const res = await app.call(mgrA, 'GET', base(PROJ_AD))
    expect(res.status).toBe(200)
  })

  it('A writes the legend and an entry on his project', async () => {
    const put = await app.call(mgrA, 'PUT', base(PROJ_A), { fullName: 'Manager A persona' })
    expect(put.status).toBe(200)
    expect(await legendName(PROJ_A)).toBe('Manager A persona')
    const entry = await app.call(mgrA, 'POST', `${base(PROJ_A)}/entries`, { text: 'A entry' })
    expect(entry.status).toBe(201)
    expect(await entryCount(PROJ_A)).toBe(1)
  })

  // S8-6: a project outside his scope answers exactly like a missing one (existence hidden).
  it.each([
    ["B's project", PROJ_B],
    ["the owner's project", PROJ_O],
    ['his archived project', PROJ_AX],
  ])('A cannot read %s: the same 404 as a missing project', async (_label, projectId) => {
    const missing = await app.call(mgrA, 'GET', base(nsId(NS, 99)))
    expect(missing.status).toBe(404)
    expect(missing.body).toMatchObject({ code: 'PROJECT_NOT_FOUND' })
    const res = await app.call(mgrA, 'GET', base(projectId))
    expect({ status: res.status, body: res.body }).toEqual({
      status: missing.status,
      body: missing.body,
    })
  })

  it.each([
    ["B's project", PROJ_B],
    ["the owner's project", PROJ_O],
    ['his archived project', PROJ_AX],
  ])('A cannot write the legend or an entry of %s; nothing is written', async (_l, projectId) => {
    // S8-6/S11-7: the same full response as a missing project, for PUT and POST alike.
    const missingPut = await app.call(mgrA, 'PUT', base(nsId(NS, 99)), { fullName: 'Leak' })
    const missingEntry = await app.call(mgrA, 'POST', `${base(nsId(NS, 99))}/entries`, {
      text: 'Leak',
    })
    expect(missingPut.status).toBe(404)
    expect(missingEntry.status).toBe(404)
    expect(missingPut.body).toMatchObject({ code: 'PROJECT_NOT_FOUND' })
    expect(missingEntry.body).toMatchObject({ code: 'PROJECT_NOT_FOUND' })
    const put = await app.call(mgrA, 'PUT', base(projectId), { fullName: 'Leak' })
    expect({ status: put.status, body: put.body }).toEqual({
      status: missingPut.status,
      body: missingPut.body,
    })
    const entry = await app.call(mgrA, 'POST', `${base(projectId)}/entries`, { text: 'Leak' })
    expect({ status: entry.status, body: entry.body }).toEqual({
      status: missingEntry.status,
      body: missingEntry.body,
    })
    expect(await legendName(projectId)).toBe('Seed persona')
    expect(await entryCount(projectId)).toBe(0)
  })

  it("B cannot read or write A's project", async () => {
    expect((await app.call(mgrB, 'GET', base(PROJ_A))).status).toBe(404)
    expect((await app.call(mgrB, 'GET', base(PROJ_AD))).status).toBe(404)
    expect((await app.call(mgrB, 'PUT', base(PROJ_AD), { fullName: 'Leak' })).status).toBe(404)
    expect(await legendName(PROJ_AD)).toBe('Seed persona')
  })
})
