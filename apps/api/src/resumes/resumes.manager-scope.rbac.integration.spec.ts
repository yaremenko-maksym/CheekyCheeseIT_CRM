import { RESUME_TEMPLATE_NAMES } from '@crm/shared'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 3b, part 1 over the real app: senior resumes (design §5, owner Q-E). A
 * MANAGER reads the resume of a senior he reads and writes / confirms it only when the senior is
 * exclusively his. Another manager's senior, or the owner's, is refused and nothing is written.
 *
 * Fixtures (manager A = `app.manager`, manager B = `app.otherManager`), each senior with a resume:
 * - SEN_A: member of A's team — readable and exclusively A's;
 * - SEN_B: member of B's team — B's only;
 * - SEN_SHARED: member of B's team and senior of A's project — both read it, neither owns it;
 * - SEN_OWNER: no tie — nobody's scope.
 */

const NS = 'b3b10002-0002'
const SEN_A = nsId(NS, 10)
const SEN_B = nsId(NS, 11)
const SEN_SHARED = nsId(NS, 12)
const SEN_OWNER = nsId(NS, 13)
const SENIORS = [SEN_A, SEN_B, SEN_SHARED, SEN_OWNER]
const TEAM_A = nsId(NS, 20)
const TEAM_B = nsId(NS, 21)
const PROJ_A = nsId(NS, 30)
const RUN_ID = '00000000-0000-4000-8000-0000000000a1'
const TEMPLATE = RESUME_TEMPLATE_NAMES[0]
const DOMAIN = '@mresumes.spec'

describe.skipIf(!hasDatabaseUrl())('resumes — MANAGER in scope over HTTP (PR 3b-1)', () => {
  let app: ManagerDenyApp
  let mgrA: Session
  let mgrB: Session

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const base = (seniorId: string) => `/api/users/${seniorId}/resume`
  const codeOf = (body: unknown) => (body as { code?: string } | undefined)?.code
  const templateOf = async (seniorId: string) =>
    (await q(`SELECT template_name FROM senior_resumes WHERE user_id = $1`, [seniorId])).rows[0]
      ?.template_name as string | null | undefined

  async function cleanup(): Promise<void> {
    await q(`DELETE FROM senior_resumes WHERE user_id = ANY($1::uuid[])`, [SENIORS])
    await q(`DELETE FROM project_members WHERE project_id = $1`, [PROJ_A])
    await q(`DELETE FROM projects WHERE id = $1`, [PROJ_A])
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
        `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'Mresumes senior', 'SENIOR')`,
        [id, `${id}${DOMAIN}`],
      )
      await q(
        `INSERT INTO senior_resumes (user_id, staged_pdf_s3_key) VALUES ($1, 'mresumes-spec/none.pdf')`,
        [id],
      )
    }
    await q(
      `INSERT INTO teams (id, name, manager_id) VALUES ($1, 'Mresumes A', $2), ($3, 'Mresumes B', $4)`,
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
       VALUES ($1, 'Mresumes A', 'Mresumes Co', 'Other', now(), $2, 1000, 'ACTIVE', $3)`,
      [PROJ_A, SEN_SHARED, mgrA.id],
    )
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('read: his exclusive senior is editable, a shared one read-only, foreign and owner seniors 403', async () => {
    const get = (who: Session, seniorId: string) => app.call(who, 'GET', base(seniorId))

    const mine = await get(mgrA, SEN_A)
    expect(mine.status).toBe(200)
    expect(mine.body).toMatchObject({ canEdit: true, canConfirm: true })
    const shared = await get(mgrA, SEN_SHARED)
    expect(shared.status).toBe(200)
    expect(shared.body).toMatchObject({ canEdit: false, canConfirm: false })
    for (const seniorId of [SEN_B, SEN_OWNER]) {
      const res = await get(mgrA, seniorId)
      expect(res.status).toBe(403)
      expect(codeOf(res.body)).toBe('RESUME_NO_ACCESS')
    }
    expect((await get(mgrB, SEN_A)).status).toBe(403)
    expect((await get(mgrB, SEN_SHARED)).status).toBe(200)
  })

  it('write: only his exclusive senior’s resume changes; shared, foreign and owner resumes are 403 and untouched', async () => {
    const put = (who: Session, seniorId: string) =>
      app.call(who, 'PUT', `${base(seniorId)}/template`, { templateName: TEMPLATE })

    expect((await put(mgrA, SEN_A)).status).toBe(200)
    expect(await templateOf(SEN_A)).toBe(TEMPLATE)
    for (const seniorId of [SEN_SHARED, SEN_B, SEN_OWNER]) {
      const res = await put(mgrA, seniorId)
      expect(res.status).toBe(403)
      expect(codeOf(res.body)).toBe('RESUME_NO_ACCESS')
    }
    expect((await put(mgrB, SEN_SHARED)).status).toBe(403)
    for (const seniorId of [SEN_SHARED, SEN_B, SEN_OWNER]) {
      expect(await templateOf(seniorId)).toBeNull()
    }
  })

  it('upload: refused before the body is read unless the senior is exclusively his', async () => {
    const upload = (who: Session, seniorId: string) =>
      app.call(who, 'POST', `${base(seniorId)}/source`, { not: 'multipart' })

    // Past the write gate, the JSON body fails the multipart check.
    expect(codeOf((await upload(mgrA, SEN_A)).body)).toBe('RESUME_UPLOAD_NOT_MULTIPART')
    for (const seniorId of [SEN_SHARED, SEN_B, SEN_OWNER]) {
      const res = await upload(mgrA, seniorId)
      expect(res.status).toBe(403)
      expect(codeOf(res.body)).toBe('RESUME_NO_ACCESS')
    }
  })

  it('confirm: a shared, foreign or owner senior is 403 before the run is looked up', async () => {
    for (const seniorId of [SEN_SHARED, SEN_B, SEN_OWNER]) {
      const res = await app.call(mgrA, 'POST', `${base(seniorId)}/confirm`, {
        runId: RUN_ID,
        version: 0,
      })
      expect(res.status).toBe(403)
      expect(codeOf(res.body)).toBe('RESUME_NO_ACCESS')
    }
  })

  it('staged PDF outside his scope answers the hiding 404', async () => {
    for (const seniorId of [SEN_B, SEN_OWNER]) {
      expect((await app.call(mgrA, 'GET', `${base(seniorId)}/staged-pdf`)).status).toBe(404)
    }
  })

  it('delete: shared, foreign and owner resumes are 403 and kept', async () => {
    for (const seniorId of [SEN_SHARED, SEN_B, SEN_OWNER]) {
      const res = await app.call(mgrA, 'DELETE', base(seniorId))
      expect(res.status).toBe(403)
      expect(await templateOf(seniorId)).toBeNull()
    }
  })
})
