import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import { requireCompiled } from '../test/__test-helpers__/compiled-api'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
  sweepManagerDeny,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Projects: the MANAGER grants of manager-role plan PR 3 (design §5) over the real app.
 *
 * Two onboarded managers and the ADMIN. Manager A has a team (with an HR and himself in it) and
 * an ACTIVE project; manager B has an ACTIVE project; the owner has an ACTIVE project with no
 * manager. Each grant is proved twice: in scope it answers 2xx and writes the row, out of scope
 * it is refused and writes nothing.
 */

const NS = 'b2a10005-0005'
const SENIOR_A = nsId(NS, 10) // in team A, senior of project A
const HR_A = nsId(NS, 11) // HR in team A
const JUNIOR_NEW = nsId(NS, 12) // no ties, created by manager A
const SENIOR_B = nsId(NS, 13) // senior of project B, created by manager B
const JUNIOR_B = nsId(NS, 14) // active member of project B
const SENIOR_OWNER = nsId(NS, 15) // senior of the owner's project
const SENIOR_TWO = nsId(NS, 16) // in team A and in team B: two team managers
const JUNIOR_ARCHIVED = nsId(NS, 17) // archived user, no ties, created by manager A
const HR_B = nsId(NS, 18) // HR in team B only
const SENIOR_X = nsId(NS, 19) // in team B only, senior of manager A's project PROJ_A_X
const TEAM_A = nsId(NS, 20)
const TEAM_B = nsId(NS, 21)
const PROJ_A = nsId(NS, 30)
const PROJ_B = nsId(NS, 31)
const PROJ_OWNER = nsId(NS, 32)
const PROJ_A_ARCHIVED = nsId(NS, 33) // manager A's archived project
const PROJ_A_X = nsId(NS, 34) // manager A's project whose senior is in team B
const TX_A_INCOME = nsId(NS, 40) // SENIOR_INCOME on project A
const TX_A_SALARY = nsId(NS, 41) // SALARY to HR_A, tagged to project A
const TX_B_INCOME = nsId(NS, 42) // SENIOR_INCOME on project B
const TX_A_ARCH_INCOME = nsId(NS, 43) // SENIOR_INCOME on manager A's archived project
const TXS = [TX_A_INCOME, TX_A_SALARY, TX_B_INCOME, TX_A_ARCH_INCOME]
const EXTRA_PROJECTS = [PROJ_A_ARCHIVED, PROJ_A_X]
const USERS = [
  SENIOR_A,
  HR_A,
  JUNIOR_NEW,
  SENIOR_B,
  JUNIOR_B,
  SENIOR_OWNER,
  SENIOR_TWO,
  JUNIOR_ARCHIVED,
  HR_B,
  SENIOR_X,
]
const TEAMS = [TEAM_A, TEAM_B]
const PROJECTS = [PROJ_A, PROJ_B, PROJ_OWNER]
const CREATED_NAME = 'Manager scope spec — created'

/** A real 1x1 image: the upload checks and compresses the content. */
const PNG = {
  name: 'logo.png',
  mimeType: 'image/png',
  content: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  ),
}

const createBody = (seniorId: string) => ({
  name: CREATED_NAME,
  companyName: 'Scope Co',
  domain: 'Other',
  startDate: '2026-11-01T00:00:00.000Z',
  seniorId,
  rate: 1000,
  currency: 'USD',
})

describe.skipIf(!hasDatabaseUrl())('projects — MANAGER scope over HTTP (PR 3)', () => {
  let app: ManagerDenyApp
  let mgrA: ManagerDenyApp['manager']
  let mgrB: ManagerDenyApp['manager']

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const createdIds = async () =>
    (await q(`SELECT id FROM projects WHERE name = $1`, [CREATED_NAME])).rows.map(
      (r: { id: string }) => r.id,
    )

  async function cleanup(): Promise<void> {
    const ids = [...PROJECTS, ...EXTRA_PROJECTS, ...(await createdIds())]
    await q(`DELETE FROM transactions WHERE id = ANY($1::uuid[])`, [TXS])
    await q(`DELETE FROM approvals WHERE subject_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    mgrA = app.manager
    mgrB = app.otherManager
    await cleanup()
    const user = (id: string, role: string, createdById: string | null) =>
      q(
        `INSERT INTO users (id, email, display_name, role, created_by_id)
         VALUES ($1, $2, $3, $4::role, $5)`,
        [id, `${id}@scope.spec`, `Scope spec ${role}`, role, createdById],
      )
    await user(SENIOR_A, 'SENIOR', null)
    await user(HR_A, 'HR', null)
    await user(JUNIOR_NEW, 'JUNIOR', mgrA.id)
    await user(SENIOR_B, 'SENIOR', mgrB.id)
    await user(JUNIOR_B, 'JUNIOR', mgrB.id)
    await user(SENIOR_OWNER, 'SENIOR', null)
    await user(SENIOR_TWO, 'SENIOR', null)
    await user(JUNIOR_ARCHIVED, 'JUNIOR', mgrA.id)
    await q(`UPDATE users SET archived_at = now() WHERE id = $1`, [JUNIOR_ARCHIVED])
    await user(HR_B, 'HR', null)
    await user(SENIOR_X, 'SENIOR', null)
    await q(
      `INSERT INTO teams (id, name, manager_id) VALUES ($1, 'Scope spec team A', $2), ($3, 'Scope spec team B', $4)`,
      [TEAM_A, mgrA.id, TEAM_B, mgrB.id],
    )
    for (const [team, u] of [
      [TEAM_A, SENIOR_A],
      [TEAM_A, HR_A],
      [TEAM_A, mgrA.id],
      [TEAM_A, SENIOR_TWO],
      [TEAM_B, SENIOR_TWO],
      [TEAM_B, HR_B],
      [TEAM_B, SENIOR_X],
    ]) {
      await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [team, u])
    }
    const project = (id: string, seniorId: string, managerId: string | null) =>
      q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
         VALUES ($1, $2, 'Scope Co', 'Other', now(), $3, 1000, 'ACTIVE', $4)`,
        [id, `Scope spec ${id.slice(-2)}`, seniorId, managerId],
      )
    await project(PROJ_A, SENIOR_A, mgrA.id)
    await project(PROJ_B, SENIOR_B, mgrB.id)
    await project(PROJ_OWNER, SENIOR_OWNER, null)
    await q(`INSERT INTO project_members (project_id, user_id) VALUES ($1, $2)`, [PROJ_B, JUNIOR_B])
    await project(PROJ_A_ARCHIVED, SENIOR_A, mgrA.id)
    await q(`UPDATE projects SET archived_at = now() WHERE id = $1`, [PROJ_A_ARCHIVED])
    await project(PROJ_A_X, SENIOR_X, mgrA.id)
    // PR 7a: a MANAGER reads money by the row's manager snapshot, so the incomes carry it.
    const tx = (
      id: string,
      type: string,
      projectId: string,
      party: string,
      managerId: string | null,
    ) =>
      q(
        `INSERT INTO transactions (id, type, status, amount, currency, tx_date, period_month, created_by, project_id, sender_id, notes, tx_hash, manager_id)
         VALUES ($1, $2::transaction_type, 'VALIDATED', 100, 'USD', now(), to_char(now() AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM'), $3, $4, $5, 'private note', '0xspec', $6)`,
        [id, type, app.admin.id, projectId, party, managerId],
      )
    await tx(TX_A_INCOME, 'SENIOR_INCOME', PROJ_A, SENIOR_A, mgrA.id)
    await tx(TX_A_SALARY, 'SALARY', PROJ_A, HR_A, null)
    await tx(TX_B_INCOME, 'SENIOR_INCOME', PROJ_B, SENIOR_B, mgrB.id)
    await tx(TX_A_ARCH_INCOME, 'SENIOR_INCOME', PROJ_A_ARCHIVED, SENIOR_A, mgrA.id)
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  const listIds = async (who: ManagerDenyApp['manager']) => {
    const res = await app.call(who, 'GET', '/api/projects')
    expect(res.status).toBe(200)
    return (res.body as { id: string }[]).map((p) => p.id).filter((id) => PROJECTS.includes(id))
  }

  it('list: each manager sees his own project only; the ADMIN sees all three', async () => {
    expect(await listIds(mgrA)).toEqual([PROJ_A])
    expect(await listIds(mgrB)).toEqual([PROJ_B])
    expect((await listIds(app.admin)).sort()).toEqual([...PROJECTS].sort())
  })

  it('read: his project 200; the other manager project and the owner project → 403', async () => {
    expect((await app.call(mgrA, 'GET', `/api/projects/${PROJ_A}`)).status).toBe(200)
    for (const id of [PROJ_B, PROJ_OWNER]) {
      expect(deniedReason(await app.call(mgrA, 'GET', `/api/projects/${id}`))).toBeNull()
      expect((await app.call(app.admin, 'GET', `/api/projects/${id}`)).status).toBe(200)
    }
  })

  it('#1615 g3 (owner 2026-12-10): HIS archived project opens read-only and lists under the archived filter', async () => {
    const res = await app.call(mgrA, 'GET', `/api/projects/${PROJ_A_ARCHIVED}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body).toMatchObject({ id: PROJ_A_ARCHIVED })
    for (const archived of ['true', 'all']) {
      const list = await app.call(mgrA, 'GET', `/api/projects?archived=${archived}`)
      expect(list.status).toBe(200)
      expect((list.body as { id: string }[]).map((p) => p.id)).toContain(PROJ_A_ARCHIVED)
    }
    // the default list stays the active one
    const active = await app.call(mgrA, 'GET', '/api/projects')
    expect((active.body as { id: string }[]).map((p) => p.id)).not.toContain(PROJ_A_ARCHIVED)
    // read-only: an edit of his archived project is refused, nothing written
    const edit = await app.call(mgrA, 'PATCH', `/api/projects/${PROJ_A_ARCHIVED}`, { name: 'x' })
    expect(edit.status).toBe(400)
    const row = await q(`SELECT name FROM projects WHERE id = $1`, [PROJ_A_ARCHIVED])
    expect(row.rows[0].name).not.toBe('x')
    // the other manager never sees it
    expect(
      deniedReason(await app.call(app.otherManager, 'GET', `/api/projects/${PROJ_A_ARCHIVED}`)),
    ).toBeNull()
    const other = await app.call(app.otherManager, 'GET', '/api/projects?archived=all')
    expect((other.body as { id: string }[]).map((p) => p.id)).not.toContain(PROJ_A_ARCHIVED)
    const adminList = await app.call(app.admin, 'GET', '/api/projects?archived=true')
    expect((adminList.body as { id: string }[]).map((p) => p.id)).toContain(PROJ_A_ARCHIVED)
  })

  it('add member: an exclusively-mine junior onto my project 2xx; then removed 2xx', async () => {
    const add = await app.call(mgrA, 'POST', `/api/projects/${PROJ_A}/members`, {
      userId: JUNIOR_NEW,
    })
    expect(add.status, JSON.stringify(add.body)).toBeLessThan(300)
    const live = `SELECT count(*)::int AS n FROM project_members WHERE project_id = $1 AND user_id = $2 AND left_at IS NULL`
    expect((await q(live, [PROJ_A, JUNIOR_NEW])).rows[0].n).toBe(1)

    const remove = await app.call(mgrA, 'DELETE', `/api/projects/${PROJ_A}/members/${JUNIOR_NEW}`)
    expect(remove.status, JSON.stringify(remove.body)).toBeLessThan(300)
    expect((await q(live, [PROJ_A, JUNIOR_NEW])).rows[0].n).toBe(0)
  })

  it('add member: onto the other manager project → 403, nothing written', async () => {
    const res = await app.call(mgrA, 'POST', `/api/projects/${PROJ_B}/members`, {
      userId: JUNIOR_NEW,
    })
    expect(deniedReason(res)).toBeNull()
    expect(JSON.stringify(res.body)).toContain('MANAGER_PROJECT_OUT_OF_SCOPE')
    const rows = await q(`SELECT 1 FROM project_members WHERE user_id = $1 AND left_at IS NULL`, [
      JUNIOR_NEW,
    ])
    expect(rows.rowCount).toBe(0)
  })

  it('add member: a user who is not exclusively mine onto my project → 403', async () => {
    for (const userId of [JUNIOR_B, SENIOR_OWNER]) {
      const res = await app.call(mgrA, 'POST', `/api/projects/${PROJ_A}/members`, { userId })
      expect(deniedReason(res)).toBeNull()
      expect(JSON.stringify(res.body)).toContain('MANAGER_USER_NOT_EXCLUSIVE')
    }
    const rows = await q(
      `SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = ANY($2::uuid[])`,
      [PROJ_A, [JUNIOR_B, SENIOR_OWNER]],
    )
    expect(rows.rowCount).toBe(0)
  })

  it('remove member: from the other manager project → 403, the member stays', async () => {
    const res = await app.call(mgrA, 'DELETE', `/api/projects/${PROJ_B}/members/${JUNIOR_B}`)
    expect(deniedReason(res)).toBeNull()
    expect(JSON.stringify(res.body)).toContain('MANAGER_PROJECT_OUT_OF_SCOPE')
    const rows = await q(
      `SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2 AND left_at IS NULL`,
      [PROJ_B, JUNIOR_B],
    )
    expect(rows.rowCount).toBe(1)
  })

  it('create: with my senior → 201 and managerId = me', async () => {
    const res = await app.call(mgrA, 'POST', '/api/projects', createBody(SENIOR_A))
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const id = (res.body as { id: string }).id
    const row = await q(`SELECT manager_id FROM projects WHERE id = $1`, [id])
    expect(row.rows).toEqual([{ manager_id: mgrA.id }])
    await q(`DELETE FROM approvals WHERE subject_id = $1`, [id])
    await q(`DELETE FROM projects WHERE id = $1`, [id])
  })

  it('logo: the MANAGER who uploads a file puts it on a new project and on an edited one; another MANAGER cannot', async () => {
    // Only the object storage is replaced: the routes, the rules and the rows are real.
    const { S3Service } = requireCompiled<{
      S3Service: abstract new (...a: never[]) => { upload: (...a: unknown[]) => Promise<void> }
    }>('documents/s3.service')
    const s3 = vi.spyOn(app.get(S3Service), 'upload').mockResolvedValue(undefined)
    const upload = async (who: ManagerDenyApp['manager'], fields: Record<string, string> = {}) => {
      const res = await app.upload(who, '/api/documents', { category: 'LOGO', ...fields }, PNG)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      return (res.body as { id: string }).id
    }
    const projectOf = async (documentId: string) =>
      (await q(`SELECT project_id FROM documents WHERE id = $1`, [documentId])).rows[0].project_id
    const logoOf = async (projectId: string) =>
      (await q(`SELECT logo_document_id FROM projects WHERE id = $1`, [projectId])).rows[0]
        .logo_document_id
    try {
      const foreign = await upload(mgrB)
      const refused = await app.call(mgrA, 'POST', '/api/projects', {
        ...createBody(SENIOR_A),
        logoDocumentId: foreign,
      })
      expect(refused.status).toBe(400)
      expect(JSON.stringify(refused.body)).toContain('LOGO_DOCUMENT_NOT_FOUND')
      expect(await createdIds()).toEqual([])

      const first = await upload(mgrA)
      const created = await app.call(mgrA, 'POST', '/api/projects', {
        ...createBody(SENIOR_A),
        logoDocumentId: first,
      })
      expect(created.status, JSON.stringify(created.body)).toBe(201)
      const id = (created.body as { id: string }).id
      expect(await logoOf(id)).toBe(first)
      expect(await projectOf(first)).toBe(id)

      for (const fields of [{}, { projectId: PROJ_A }]) {
        const next = await upload(mgrA, fields)
        const edited = await app.call(mgrA, 'PATCH', `/api/projects/${PROJ_A}`, {
          logoDocumentId: next,
        })
        expect(edited.status, JSON.stringify(edited.body)).toBe(200)
        expect(await logoOf(PROJ_A)).toBe(next)
        expect(await projectOf(next)).toBe(PROJ_A)
      }

      const edit = await app.call(mgrA, 'PATCH', `/api/projects/${PROJ_A}`, {
        logoDocumentId: foreign,
      })
      expect(edit.status).toBe(400)
      expect(JSON.stringify(edit.body)).toContain('LOGO_DOCUMENT_NOT_FOUND')
      expect(await projectOf(foreign)).toBeNull()
    } finally {
      s3.mockRestore()
      const ids = await createdIds()
      await q(`UPDATE projects SET logo_document_id = NULL WHERE id = $1`, [PROJ_A])
      await q(`DELETE FROM documents WHERE category = 'LOGO' AND uploaded_by = ANY($1::uuid[])`, [
        [mgrA.id, mgrB.id],
      ])
      await q(`DELETE FROM approvals WHERE subject_id = ANY($1::uuid[])`, [ids])
      await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [ids])
    }
  })

  it('create: with a senior who is not exclusively mine → 403, no project', async () => {
    for (const seniorId of [SENIOR_B, SENIOR_OWNER]) {
      const res = await app.call(mgrA, 'POST', '/api/projects', createBody(seniorId))
      expect(deniedReason(res)).toBeNull()
      expect(JSON.stringify(res.body)).toContain('MANAGER_USER_NOT_EXCLUSIVE')
    }
    expect(await createdIds()).toEqual([])
  })

  it('create by the ADMIN: a new project of a team senior gets that team manager', async () => {
    const res = await app.call(app.admin, 'POST', '/api/projects', createBody(SENIOR_A))
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const id = (res.body as { id: string }).id
    const row = await q(`SELECT manager_id FROM projects WHERE id = $1`, [id])
    expect(row.rows).toEqual([{ manager_id: mgrA.id }])
    await q(`DELETE FROM approvals WHERE subject_id = $1`, [id])
    await q(`DELETE FROM projects WHERE id = $1`, [id])
  })

  it.each([
    ['in no managed team', SENIOR_OWNER],
    ['in the teams of two different managers', SENIOR_TWO],
  ])('create by the ADMIN: a senior %s gets no manager', async (_l, seniorId) => {
    const res = await app.call(app.admin, 'POST', '/api/projects', createBody(seniorId))
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const id = (res.body as { id: string }).id
    const row = await q(`SELECT manager_id FROM projects WHERE id = $1`, [id])
    expect(row.rows).toEqual([{ manager_id: null }])
    await q(`DELETE FROM approvals WHERE subject_id = $1`, [id])
    await q(`DELETE FROM projects WHERE id = $1`, [id])
  })

  it('SR-M-1: add member onto HIS archived project → 400, nothing written', async () => {
    const res = await app.call(mgrA, 'POST', `/api/projects/${PROJ_A_ARCHIVED}/members`, {
      userId: JUNIOR_NEW,
    })
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(JSON.stringify(res.body)).toContain('PROJECT_ALREADY_ARCHIVED')
    const rows = await q(`SELECT 1 FROM project_members WHERE project_id = $1`, [PROJ_A_ARCHIVED])
    expect(rows.rowCount).toBe(0)
  })

  it('QA-MED-1: remove member from HIS archived project → 400, the member stays', async () => {
    await q(`INSERT INTO project_members (project_id, user_id) VALUES ($1, $2)`, [
      PROJ_A_ARCHIVED,
      JUNIOR_NEW,
    ])
    try {
      const res = await app.call(
        mgrA,
        'DELETE',
        `/api/projects/${PROJ_A_ARCHIVED}/members/${JUNIOR_NEW}`,
      )
      expect(res.status, JSON.stringify(res.body)).toBe(400)
      expect(JSON.stringify(res.body)).toContain('PROJECT_ALREADY_ARCHIVED')
      const rows = await q(
        `SELECT left_at FROM project_members WHERE project_id = $1 AND user_id = $2`,
        [PROJ_A_ARCHIVED, JUNIOR_NEW],
      )
      expect(rows.rows).toEqual([{ left_at: null }])
    } finally {
      await q(`DELETE FROM project_members WHERE project_id = $1`, [PROJ_A_ARCHIVED])
    }
  })

  it('SO-M-1: an archived user, even one he created, cannot join his project', async () => {
    const res = await app.call(mgrA, 'POST', `/api/projects/${PROJ_A}/members`, {
      userId: JUNIOR_ARCHIVED,
    })
    expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400)
    expect(JSON.stringify(res.body)).toContain('ARCHIVED_USER_CANNOT_JOIN_PROJECT')
    const rows = await q(`SELECT 1 FROM project_members WHERE user_id = $1`, [JUNIOR_ARCHIVED])
    expect(rows.rowCount).toBe(0)
  })

  it('SR-M-2: the effective team of his project carries no HR outside his people scope', async () => {
    const hrIds = (body: unknown) =>
      ((body as { effectiveTeam?: { hrs: { userId: string }[] } }).effectiveTeam?.hrs ?? []).map(
        (h) => h.userId,
      )
    const asAdmin = await app.call(app.admin, 'GET', `/api/projects/${PROJ_A_X}`)
    expect(hrIds(asAdmin.body)).toContain(HR_B)
    const asMgr = await app.call(mgrA, 'GET', `/api/projects/${PROJ_A_X}`)
    expect(asMgr.status).toBe(200)
    expect(hrIds(asMgr.body)).not.toContain(HR_B)
    expect(JSON.stringify(asMgr.body)).not.toContain(`${HR_B}@scope.spec`)
  })

  it('Q3 / item 11: his project income is listed stripped; salary and foreign rows never', async () => {
    const res = await app.call(mgrA, 'GET', `/api/transactions?projectId=${PROJ_A}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const rows = (res.body as Record<string, unknown>[]).filter((t) => TXS.includes(t.id as string))
    expect(rows.map((t) => t.id)).toEqual([TX_A_INCOME])
    expect(rows[0]).toMatchObject({ senderId: null, senderName: null, notes: null, txHash: null })
    const all = await app.call(mgrA, 'GET', '/api/transactions')
    const allIds = (all.body as { id: string }[]).map((t) => t.id)
    expect(allIds).not.toContain(TX_A_SALARY)
    expect(allIds).not.toContain(TX_B_INCOME)
    // #1615 g3 (owner 2026-12-10): an income row of HIS archived project is readable, stripped
    expect(allIds).toContain(TX_A_ARCH_INCOME)
    const archived = await app.call(mgrA, 'GET', `/api/transactions?projectId=${PROJ_A_ARCHIVED}`)
    const archRows = archived.body as Record<string, unknown>[]
    expect(archRows.map((t) => t.id)).toContain(TX_A_ARCH_INCOME)
    expect(archRows.find((t) => t.id === TX_A_ARCH_INCOME)).toMatchObject({
      senderId: null,
      notes: null,
    })
    // ...and never to the other manager
    const otherAll = await app.call(app.otherManager, 'GET', '/api/transactions')
    expect((otherAll.body as { id: string }[]).map((t) => t.id)).not.toContain(TX_A_ARCH_INCOME)
    // item 12: a seniorId filter does not reveal the hidden counterparty
    const probe = await app.call(mgrA, 'GET', `/api/transactions?seniorId=${SENIOR_B}`)
    expect((probe.body as { id: string }[]).map((t) => t.id)).toContain(TX_A_INCOME)
    // the ADMIN still sees all three, unstripped
    const admin = await app.call(app.admin, 'GET', `/api/transactions?projectId=${PROJ_A}`)
    const adminRow = (admin.body as Record<string, unknown>[]).find((t) => t.id === TX_A_INCOME)
    expect(adminRow?.notes).toBe('private note')
  })

  it('Q3 / item 11: detail — his income row 200 stripped; salary and foreign rows 403', async () => {
    const mine = await app.call(mgrA, 'GET', `/api/transactions/${TX_A_INCOME}`)
    expect(mine.status, JSON.stringify(mine.body)).toBe(200)
    expect(mine.body).toMatchObject({ id: TX_A_INCOME, notes: null, senderId: null })
    for (const id of [TX_A_SALARY, TX_B_INCOME]) {
      expect((await app.call(mgrA, 'GET', `/api/transactions/${id}`)).status).toBe(403)
    }
    // #1615 g3: his archived project's income row reads 200 stripped; the other manager 403
    const arch = await app.call(mgrA, 'GET', `/api/transactions/${TX_A_ARCH_INCOME}`)
    expect(arch.status, JSON.stringify(arch.body)).toBe(200)
    expect(arch.body).toMatchObject({ id: TX_A_ARCH_INCOME, notes: null, senderId: null })
    const otherArch = await app.call(
      app.otherManager,
      'GET',
      `/api/transactions/${TX_A_ARCH_INCOME}`,
    )
    expect(otherArch.status).toBe(403)
    expect((await app.call(app.admin, 'GET', `/api/transactions/${TX_A_ARCH_INCOME}`)).status).toBe(
      200,
    )
  })

  it('sweep on HIS OWN active project: every handler outside the PR 3 grants still refuses', async () => {
    const r = await sweepManagerDeny(
      app,
      // CredentialsController: granted on his project in PR 3 p2a item 3, proved in
      // credentials.manager-scope.rbac.integration.spec.ts
      ['ProjectsController', 'LegendsController'],
      {
        except: { ...GRANTED, ...LEGENDS_GRANTED },
        bodies: {
          'ProjectsController.update': { name: 'Manager renamed' },
        },
        params: { id: PROJ_A, projectId: PROJ_A, userId: SENIOR_A },
        afterManager: async () => {
          const row = await q(`SELECT name, archived_at FROM projects WHERE id = $1`, [PROJ_A])
          expect(row.rows).toEqual([{ name: `Scope spec ${PROJ_A.slice(-2)}`, archived_at: null }])
        },
      },
    )
    expect(r.unknownKeys).toEqual([])
    expect(r.failures).toEqual([])
    expect(r.swept.length).toBe(3)
  })

  it('approvals on HIS OWN project stay with their approver: live ADMIN approvals → 404, still PENDING', async () => {
    const DRAFT_APPROVAL = nsId(NS, 40)
    const SHARE_APPROVAL = nsId(NS, 41)
    await q(
      `INSERT INTO approvals (id, subject_type, subject_id, approver_user_id, proposed_by_user_id)
       VALUES ($1, 'PROJECT', $3, $4, $5), ($2, 'PROJECT_SENIOR_SHARE', $3, $4, $5)`,
      [DRAFT_APPROVAL, SHARE_APPROVAL, PROJ_A, app.admin.id, SENIOR_A],
    )
    for (const [path, body] of APPROVER_ROUTES) {
      const res = await app.call(mgrA, 'POST', `/api/projects/${PROJ_A}/${path}`, body)
      expect(res.status, path).toBe(404)
      expect(JSON.stringify(res.body), path).toContain('APPROVAL_NOT_FOUND_OR_CLOSED')
    }
    const live = await q(
      `SELECT status::text AS status FROM approvals WHERE id = ANY($1::uuid[])`,
      [[DRAFT_APPROVAL, SHARE_APPROVAL]],
    )
    expect(live.rows).toEqual([{ status: 'PENDING' }, { status: 'PENDING' }])
  })
})

/** Approver-only routes: the refusal is "not your approval", independent of the project scope. */
const APPROVER_ROUTES: [string, unknown][] = [
  ['approve', {}],
  ['reject', { reason: 'scope spec' }],
  ['senior-share/approve', {}],
  ['senior-share/reject', { reason: 'scope spec' }],
]

/** PR 3b part 3 grants a MANAGER his project's legend (service-gated `canAccess`). */
const LEGEND_GRANT = 'PR 3b-3 grant — legends.manager-scope.rbac.integration.spec.ts'
const LEGENDS_GRANTED = {
  'LegendsController.getLegend': LEGEND_GRANT,
  'LegendsController.upsertLegend': LEGEND_GRANT,
  'LegendsController.addEntry': LEGEND_GRANT,
}

/** The project handlers PR 3 grants a MANAGER; each is proved in scope and out of scope above. */
const GRANTED = {
  'ProjectsController.findAll': 'list — scoped to his projects (test "list")',
  'ProjectsController.findOne': 'read — his project 200, others refused (test "read")',
  'ProjectsController.create': 'create — managerId = me (tests "create")',
  'ProjectsController.update':
    'edit — PR 3 p2a, projects.manager-writes.rbac.integration.spec.ts "MANAGER project edit"',
  'ProjectsController.addMember': 'staffing — in scope 201, out of scope 403',
  'ProjectsController.removeMember': 'staffing — in scope 200, out of scope 403',
  'ProjectsController.approveDraft': 'approver-only — test "approvals on HIS OWN project"',
  'ProjectsController.rejectDraft': 'approver-only — test "approvals on HIS OWN project"',
  'ProjectsController.approveSeniorShareChange':
    'approver-only — test "approvals on HIS OWN project"',
  'ProjectsController.rejectSeniorShareChange':
    'approver-only — test "approvals on HIS OWN project"',
  'ProjectsController.cancelSeniorShareChange':
    'withdraw — PR 3 p2a item 4, projects.manager-writes.rbac.integration.spec.ts',
  'ProjectsController.archive': '#1615 g3 — manager-archive.rbac.integration.spec.ts',
  'ProjectsController.unarchive': '#1615 g3 — manager-archive.rbac.integration.spec.ts',
  'ProjectsController.archiveImpact': '#1615 g3 — manager-archive.rbac.integration.spec.ts',
}
