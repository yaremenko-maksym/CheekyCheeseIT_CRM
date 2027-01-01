import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * QA-M-40 of #1724 over the real app: one hire makes exactly one project, holding what the user
 * entered in the hire dialog.
 *
 * The dialog opens BEFORE the move and its values travel in the move itself
 * (`PATCH /interviews/:id/move` with `project`), so the project the move creates (BIZ-07) is born
 * with the real name, rate and currency, and the web sends no `POST /projects` of its own.
 * `project` carries the gates of `POST /projects`: the roles that may create a project, the HR's
 * own team, a real LOGO document. A re-hire keeps the project and what it holds.
 *
 * Projects are counted in SQL, never through an HR read (HR does not see drafts).
 */

const NS = 'b3b16016-0016'
const SENIOR = nsId(NS, 10)
const SENIOR_B = nsId(NS, 11)
const HR_A = nsId(NS, 12)
const HR_B = nsId(NS, 13)
// SR-L-1: archived, created by the MANAGER of the helper, so exclusively his.
const SENIOR_ARCH = nsId(NS, 14)
const JUNIOR = nsId(NS, 15)
const DROP = nsId(NS, 16)
const USERS = [SENIOR, SENIOR_B, HR_A, HR_B, SENIOR_ARCH, JUNIOR, DROP]
const SENIORS = [SENIOR, SENIOR_B, SENIOR_ARCH]
const TEAM_A = nsId(NS, 20)
const TEAM_B = nsId(NS, 21)
const TEAM_ARCH = nsId(NS, 22)
const TEAMS = [TEAM_A, TEAM_B, TEAM_ARCH]
const INT_FLOW = nsId(NS, 40)
const INT_RACE = nsId(NS, 41)
const INT_SENIOR = nsId(NS, 42)
const INT_LOGO = nsId(NS, 43)
const INT_STAGE = nsId(NS, 44)
const INT_ADMIN = nsId(NS, 45)
const INT_ARCH = nsId(NS, 46)
const SCAN_DOC = nsId(NS, 50)
const LOGO_DOC = nsId(NS, 51)
const DOMAIN = '@hired-move.spec'

const hr: Session = { id: HR_A, email: `${HR_A}${DOMAIN}`, role: 'HR' }
const hrOther: Session = { id: HR_B, email: `${HR_B}${DOMAIN}`, role: 'HR' }
const senior: Session = { id: SENIOR, email: `${SENIOR}${DOMAIN}`, role: 'SENIOR' }
const junior: Session = { id: JUNIOR, email: `${JUNIOR}${DOMAIN}`, role: 'JUNIOR' }
const drop: Session = { id: DROP, email: `${DROP}${DOMAIN}`, role: 'DROP' }

const PROJECT = {
  name: 'Hired move project',
  companyName: 'Hired move client',
  domain: 'AI / ML',
  logoDocumentId: null,
  logoExternalUrl: null,
  rate: 1500,
  currency: 'USD',
  startDate: '2026-12-01T00:00:00.000Z',
}

describe.skipIf(!hasDatabaseUrl())('interviews — the hire creates one project (QA-M-40)', () => {
  let app: ManagerDenyApp

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const codeOf = (body: unknown) => (body as { code?: string } | undefined)?.code
  const projectsOf = async (seniorId: string) =>
    (
      await q(
        `SELECT id, name, company_name, domain, rate, currency, status FROM projects
         WHERE senior_id = $1`,
        [seniorId],
      )
    ).rows as {
      id: string
      name: string
      company_name: string
      domain: string
      rate: string
      currency: string
      status: string
    }[]
  const cardOf = async (interviewId: string) =>
    (
      await q(`SELECT stage, created_project_id AS project FROM interviews WHERE id = $1`, [
        interviewId,
      ])
    ).rows[0] as { stage: string; project: string | null }
  const membersOf = async (projectId: string | null) =>
    (
      await q(`SELECT user_id FROM project_members WHERE project_id = $1 ORDER BY user_id`, [
        projectId,
      ])
    ).rows.map((r: { user_id: string }) => r.user_id)
  const move = (who: Session, interviewId: string, stage: string, project?: unknown) =>
    app.call(who, 'PATCH', `/api/interviews/${interviewId}/move`, {
      stage,
      position: 0,
      ...(project === undefined ? {} : { project }),
    })

  async function cleanup(): Promise<void> {
    const ids = (
      await q(`SELECT id FROM projects WHERE senior_id = ANY($1::uuid[])`, [SENIORS])
    ).rows.map((r: { id: string }) => r.id)
    await q(`DELETE FROM interviews WHERE senior_id = ANY($1::uuid[])`, [SENIORS])
    await q(`DELETE FROM approvals WHERE subject_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM project_audit_log WHERE target_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [USERS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM documents WHERE id = ANY($1::uuid[])`, [[SCAN_DOC, LOGO_DOC]])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [USERS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    for (const [id, role] of [
      [SENIOR, 'SENIOR'],
      [SENIOR_B, 'SENIOR'],
      [HR_A, 'HR'],
      [HR_B, 'HR'],
      [JUNIOR, 'JUNIOR'],
      [DROP, 'DROP'],
    ] as const) {
      await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        id,
        `${id}${DOMAIN}`,
        `Hired move ${role}`,
        role,
      ])
    }
    await q(
      `INSERT INTO users (id, email, display_name, role, created_by_id, archived_at)
       VALUES ($1, $2, 'Hired move archived SENIOR', 'SENIOR', $3, now())`,
      [SENIOR_ARCH, `${SENIOR_ARCH}${DOMAIN}`, app.manager.id],
    )
    // Every session must pass the onboarding guard, or a 403 would prove nothing about the move.
    await app.signContracts(USERS)
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT u, t.id FROM tos_versions t, unnest($1::uuid[]) AS u WHERE t.is_active
       ON CONFLICT DO NOTHING`,
      [USERS],
    )
    await q(`INSERT INTO teams (id, name) VALUES ($1, 'Hired move A'), ($2, 'Hired move B')`, [
      TEAM_A,
      TEAM_B,
    ])
    await q(`INSERT INTO teams (id, name, manager_id) VALUES ($1, 'Hired move archived', $2)`, [
      TEAM_ARCH,
      app.manager.id,
    ])
    for (const [teamId, userId] of [
      [TEAM_A, SENIOR],
      [TEAM_A, HR_A],
      [TEAM_B, SENIOR_B],
      [TEAM_B, HR_B],
      // An archived senior whose seat is still open: his card is in the scope of this HR.
      [TEAM_ARCH, SENIOR_ARCH],
      [TEAM_ARCH, HR_B],
    ]) {
      await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [teamId, userId])
    }
    await q(`INSERT INTO interviews (id, senior_id, company_name) VALUES ($1, $2, 'Seed Co')`, [
      INT_ARCH,
      SENIOR_ARCH,
    ])
    for (const id of [INT_FLOW, INT_RACE, INT_SENIOR, INT_LOGO, INT_STAGE, INT_ADMIN]) {
      await q(`INSERT INTO interviews (id, senior_id, company_name) VALUES ($1, $2, 'Seed Co')`, [
        id,
        id === INT_RACE || id === INT_ADMIN ? SENIOR_B : SENIOR,
      ])
    }
    await q(
      `INSERT INTO documents (id, owner_id, category, name, s3_key, size_bytes, mime_type, uploaded_by)
       VALUES ($1, $3, 'SCAN', 'scan.png', 'spec/scan.png', 1, 'image/png', $3),
              ($2, $3, 'LOGO', 'logo.png', 'spec/hired-logo.png', 1, 'image/png', $3)`,
      [SCAN_DOC, LOGO_DOC, HR_A],
    )
  }, 120_000)

  afterAll(async () => {
    if (!app) return
    await cleanup()
    await app.close()
  })

  it('HR: the whole hire leaves exactly one project, linked, born with the dialog values', async () => {
    const moved = await move(hr, INT_FLOW, 'HIRED', PROJECT)
    expect(moved.status).toBe(200)
    const projectId = (moved.body as { createdProjectId: string | null }).createdProjectId

    const rows = await projectsOf(SENIOR)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: projectId,
      name: PROJECT.name,
      company_name: PROJECT.companyName,
      domain: 'AI / ML',
      currency: 'USD',
      status: 'DRAFT',
    })
    expect(Number(rows[0]?.rate)).toBe(1500)
    expect((await cardOf(INT_FLOW)).project).toBe(projectId)
    // The senior is asked to approve the real project, not a rate of 0.
    const asked = await q(`SELECT approver_user_id AS a FROM approvals WHERE subject_id = $1`, [
      projectId,
    ])
    expect(asked.rows.map((r: { a: string }) => r.a)).toEqual([SENIOR])
  })

  it('CR-M-2: a stale re-hire with a project is a 409; nothing moves, the project keeps its values', async () => {
    const before = (await cardOf(INT_FLOW)).project
    const membersBefore = await membersOf(before)
    expect((await move(hr, INT_FLOW, 'REJECTED')).status).toBe(200)
    const rehired = await move(hr, INT_FLOW, 'HIRED', { ...PROJECT, rate: 9999, name: 'Other' })
    expect([rehired.status, codeOf(rehired.body)]).toEqual([
      409,
      'INTERVIEW_PROJECT_ALREADY_EXISTS',
    ])
    expect(await cardOf(INT_FLOW)).toEqual({ stage: 'REJECTED', project: before })
    const rows = await projectsOf(SENIOR)
    expect(rows).toHaveLength(1)
    expect([Number(rows[0]?.rate), rows[0]?.name]).toEqual([1500, PROJECT.name])
    expect(await membersOf(before)).toEqual(membersBefore)

    // A re-hire without `project` stays as it was: the card goes back to the one project.
    const plain = await move(hr, INT_FLOW, 'HIRED')
    expect(plain.status).toBe(200)
    expect((plain.body as { createdProjectId: string }).createdProjectId).toBe(before)
    expect(await projectsOf(SENIOR)).toHaveLength(1)
  })

  it('CR-M-2: of two parallel hires with a project, one wins and the other is a 409', async () => {
    const second = { ...PROJECT, name: 'Second hire', rate: 7777 }
    const [a, b] = await Promise.all([
      move(app.admin, INT_RACE, 'HIRED', PROJECT),
      move(app.admin, INT_RACE, 'HIRED', second),
    ])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    const [won, lost] = a.status === 200 ? [PROJECT, b] : [second, a]
    expect(codeOf(lost.body)).toBe('INTERVIEW_PROJECT_ALREADY_EXISTS')
    const rows = await projectsOf(SENIOR_B)
    expect(rows).toHaveLength(1)
    expect([rows[0]?.name, Number(rows[0]?.rate)]).toEqual([won.name, won.rate])
    expect(await cardOf(INT_RACE)).toEqual({ stage: 'HIRED', project: rows[0]?.id })
    // The members are the winner's seed only: the refused hire added nobody.
    const members = await membersOf(rows[0]?.id ?? null)
    expect(new Set(members).size).toBe(members.length)
  })

  it('backlog 569: no role hires with a project for an archived senior, as POST /projects', async () => {
    for (const who of [app.manager, app.admin, hrOther]) {
      const res = await move(who, INT_ARCH, 'HIRED', PROJECT)
      expect([who.role, res.status, codeOf(res.body)]).toEqual([
        who.role,
        400,
        'ARCHIVED_USER_CANNOT_JOIN_PROJECT',
      ])
      const post = await app.call(who, 'POST', '/api/projects', {
        ...PROJECT,
        seniorId: SENIOR_ARCH,
      })
      expect([who.role, post.status, codeOf(post.body)]).toEqual([
        who.role,
        400,
        'ARCHIVED_USER_CANNOT_JOIN_PROJECT',
      ])
    }
    expect(await cardOf(INT_ARCH)).toEqual({ stage: 'HR_SCREEN', project: null })
    expect(await projectsOf(SENIOR_ARCH)).toHaveLength(0)
  })

  it('backlog 569: a first hire without the project and its rate is refused to every role', async () => {
    for (const who of [app.admin, hr, senior]) {
      const res = await move(who, INT_SENIOR, 'HIRED')
      expect([who.role, res.status, codeOf(res.body)]).toEqual([
        who.role,
        400,
        'INTERVIEW_HIRE_PROJECT_REQUIRED',
      ])
    }
    const zero = await move(senior, INT_SENIOR, 'HIRED', { ...PROJECT, rate: 0 })
    expect(zero.status).toBe(400)
    expect(await cardOf(INT_SENIOR)).toEqual({ stage: 'HR_SCREEN', project: null })
  })

  it('backlog 569: a SENIOR hires from his own card with the rate he entered', async () => {
    const res = await move(senior, INT_SENIOR, 'HIRED', PROJECT)
    expect(res.status).toBe(200)
    const created = (await projectsOf(SENIOR)).find(
      (p) => p.id === (res.body as { createdProjectId: string }).createdProjectId,
    )
    expect([Number(created?.rate), created?.currency, created?.status]).toEqual([
      1500,
      'USD',
      'DRAFT',
    ])
    // Only the hire is open to him: `POST /projects` is not.
    const post = await app.call(senior, 'POST', '/api/projects', { ...PROJECT, seniorId: SENIOR })
    expect(post.status).toBe(403)
  })

  it('JUNIOR, DROP and a SENIOR on the card of another senior cannot hire', async () => {
    for (const who of [junior, drop, senior]) {
      const res = await move(who, INT_ADMIN, 'HIRED', PROJECT)
      expect([who.role, res.status]).toEqual([who.role, 403])
    }
    expect(await cardOf(INT_ADMIN)).toEqual({ stage: 'HR_SCREEN', project: null })
  })

  it('an HR of another team cannot hire with a project', async () => {
    const res = await move(hrOther, INT_STAGE, 'HIRED', PROJECT)
    expect(res.status).toBe(403)
    expect((await cardOf(INT_STAGE)).stage).not.toBe('HIRED')
  })

  it('a document that is not a logo is refused and the card is not hired', async () => {
    const res = await move(hr, INT_LOGO, 'HIRED', { ...PROJECT, logoDocumentId: SCAN_DOC })
    expect([res.status, codeOf(res.body)]).toEqual([400, 'LOGO_DOCUMENT_WRONG_CATEGORY'])
    expect(await cardOf(INT_LOGO)).toEqual({ stage: 'HR_SCREEN', project: null })
  })

  it('a project with any stage other than HIRED is a 400', async () => {
    const res = await move(hr, INT_STAGE, 'OFFER_RECEIVED', PROJECT)
    expect(res.status).toBe(400)
    expect((await cardOf(INT_STAGE)).stage).toBe('HR_SCREEN')
  })

  it('ADMIN hires another team with a project the same way', async () => {
    const res = await move(app.admin, INT_ADMIN, 'HIRED', { ...PROJECT, currency: 'EUR' })
    expect(res.status).toBe(200)
    const created = (await projectsOf(SENIOR_B)).find(
      (p) => p.id === (res.body as { createdProjectId: string }).createdProjectId,
    )
    expect(created?.currency).toBe('EUR')
  })

  it('backlog 570: the uploaded logo goes to the hired project; a second hire cannot take it', async () => {
    const withLogo = { ...PROJECT, logoDocumentId: LOGO_DOC }
    const res = await move(hr, INT_LOGO, 'HIRED', withLogo)
    expect(res.status).toBe(200)
    const { rows } = await q(`SELECT project_id FROM documents WHERE id = $1`, [LOGO_DOC])
    expect(rows).toEqual([
      { project_id: (res.body as { createdProjectId: string }).createdProjectId },
    ])
    const again = await move(hr, INT_STAGE, 'HIRED', withLogo)
    expect([again.status, codeOf(again.body)]).toEqual([400, 'LOGO_DOCUMENT_WRONG_PROJECT'])
    expect(await cardOf(INT_STAGE)).toEqual({ stage: 'HR_SCREEN', project: null })
  })
})
