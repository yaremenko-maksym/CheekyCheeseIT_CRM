import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * `notes` and `seniorSharePercentOverride` come with the edit form of the team: the list and the page
 * of one team, asked by every role over HTTP. The fixture is one DROP team with a DROP, a SENIOR, an
 * HR and a JUNIOR on it, managed by the MANAGER of the harness.
 */
const NS = 'b2a10812-0812'
const DOMAIN = '@teamform.spec'
const TEAM = nsId(NS, 20)
const MEMBERS = {
  DROP: nsId(NS, 10),
  SENIOR: nsId(NS, 11),
  HR: nsId(NS, 12),
  JUNIOR: nsId(NS, 13),
}
const IDS = Object.values(MEMBERS)
const FORM = { notes: 'Teamform note', seniorSharePercentOverride: 26 }

describe.skipIf(!hasDatabaseUrl())('the fields of the team edit form, by role', () => {
  let app: ManagerDenyApp
  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)

  async function cleanup(): Promise<void> {
    await q(`DELETE FROM team_members WHERE team_id = $1`, [TEAM])
    await q(`DELETE FROM teams WHERE id = $1`, [TEAM])
    for (const table of ['tos_acceptances', 'employee_contracts', 'user_emails']) {
      await q(`DELETE FROM ${table} WHERE user_id = ANY($1::uuid[])`, [IDS])
    }
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [IDS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    for (const [role, id] of Object.entries(MEMBERS)) {
      await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        id,
        `${id}${DOMAIN}`,
        `Teamform ${role}`,
        role,
      ])
    }
    await q(
      `INSERT INTO teams (id, name, type, manager_id, notes, senior_share_percent_override)
       VALUES ($1, 'Teamform', 'DROP', $2, $3, $4)`,
      [TEAM, app.manager.id, FORM.notes, FORM.seniorSharePercentOverride],
    )
    await q(`INSERT INTO team_members (team_id, user_id) SELECT $1, unnest($2::uuid[])`, [
      TEAM,
      IDS,
    ])
    await app.signContracts(IDS)
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT u, v.id FROM unnest($1::uuid[]) u, tos_versions v WHERE v.is_active
       ON CONFLICT DO NOTHING`,
      [IDS],
    )
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  const member = (role: keyof typeof MEMBERS) => (): Session => ({
    id: MEMBERS[role],
    email: `${MEMBERS[role]}${DOMAIN}`,
    role,
  })
  const VIEWERS: [string, () => Session, Partial<typeof FORM>][] = [
    ['ADMIN', () => app.admin, FORM],
    ['HR', member('HR'), FORM],
    ['MANAGER', () => app.manager, {}],
    ['SENIOR', member('SENIOR'), {}],
    ['DROP', member('DROP'), {}],
    ['JUNIOR', member('JUNIOR'), {}],
  ]
  const formOf = (team: Record<string, unknown> | undefined) =>
    Object.fromEntries(Object.entries(team ?? {}).filter(([key]) => key in FORM))

  it.each(VIEWERS)('%s: the list and the page of the team', async (_role, viewer, expected) => {
    const list = await app.call(viewer(), 'GET', '/api/teams')
    const page = await app.call(viewer(), 'GET', `/api/teams/${TEAM}`)
    const listed = (list.body as Record<string, unknown>[]).find((team) => team['id'] === TEAM)

    expect(listed, JSON.stringify(list.body)).toMatchObject({ id: TEAM, name: 'Teamform' })
    expect(page.body).toMatchObject({ id: TEAM, name: 'Teamform' })
    expect(formOf(listed)).toEqual(expected)
    expect(formOf(page.body as Record<string, unknown>)).toEqual(expected)
  })
})
