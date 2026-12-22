import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Contracts: the MANAGER grant of manager-role plan PR 3b, part 3 (plan AC 1, AC 3, AC 4) over the
 * real app. Manager A created junior A (untied, so exclusively his); manager B created junior B.
 * Shared senior is the senior of A's live project and a member of B's team: A reads him, writes
 * nothing of his. Every refusal leaves the row as it was.
 */

const NS = 'b3b30003-0003'
const JUN_A = nsId(NS, 10)
const JUN_B = nsId(NS, 11)
const SEN_SHARED = nsId(NS, 12)
const TEAM_B = nsId(NS, 20)
const PROJ_A = nsId(NS, 30)
const TEMPLATE = nsId(NS, 40)
const SIGNED = { JUN_A: nsId(NS, 50), JUN_B: nsId(NS, 51), SEN_SHARED: nsId(NS, 52) }
const USERS = [JUN_A, JUN_B, SEN_SHARED]
const BODY =
  'Contract spec body. Wallet: {{walletUsdt}}. FOP: {{bankUahFop}}. Method: {{preferredMethod}}. ' +
  'Requisites: {{requisites}}. Salary: {{salary}}. RNOKPP: {{rnokpp}}.'
const WALLET = `0x${'b3'.repeat(20)}`
/** SR-L-1: every field `contractUserFor` withholds, each with a sentinel nothing else contains. */
const MASKED = {
  wallet: WALLET,
  walletLabel: 'B3SPEC-LABEL-4411',
  recipient: 'B3SPEC-RECIPIENT-4412',
  iban: 'UA903052992990004149123456789',
  rnokpp: '2718281828',
  bankName: 'B3SPEC-BANK-4413',
  salary: '98765.43',
}
/** Keys whose rendered value carries a masked field (the payment method renders as a label). */
const MASKED_KEYS = [
  'walletUsdt',
  'bankUahFop',
  'preferredMethod',
  'requisites',
  'salary',
  'rnokpp',
]

describe.skipIf(!hasDatabaseUrl())('contracts — MANAGER scope over HTTP (PR 3b)', () => {
  let app: ManagerDenyApp
  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const contractOf = async (userId: string) =>
    (await q(`SELECT status, body_markdown FROM employee_contracts WHERE user_id = $1`, [userId]))
      .rows as { status: string; body_markdown: string }[]

  async function cleanup(): Promise<void> {
    await q(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [USERS])
    await q(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [USERS])
    await q(`DELETE FROM signed_contracts WHERE user_id = ANY($1::uuid[])`, [USERS])
    await q(`DELETE FROM contract_templates WHERE id = $1`, [TEMPLATE])
    await q(`DELETE FROM projects WHERE id = $1`, [PROJ_A])
    await q(`DELETE FROM team_members WHERE team_id = $1`, [TEAM_B])
    await q(`DELETE FROM teams WHERE id = $1`, [TEAM_B])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
  }

  // The PDF render answers 500 in this harness for the ADMIN too (the compiled app has no font
  // assets), so the MANAGER proof is: past the gate, the same answer as the ADMIN control.
  async function expectPdfLikeAdmin(path: string): Promise<void> {
    const admin = await app.call(app.admin, 'GET', path)
    const mine = await app.call(app.manager, 'GET', path)
    expect(mine.status, path).not.toBe(403)
    expect(mine.status, path).toBe(admin.status)
  }

  async function seedDrafts(): Promise<void> {
    await q(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [USERS])
    for (const userId of USERS) {
      await q(
        `INSERT INTO employee_contracts (user_id, source_template_id, body_markdown, status, created_by_user_id)
         VALUES ($1, $2, $3, 'DRAFT', $4)`,
        [userId, TEMPLATE, BODY, app.admin.id],
      )
    }
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    await q(
      `INSERT INTO users (id, email, display_name, role, created_by_id, wallet_usdt_erc20, monthly_salary,
         wallet_usdt_label, bank_uah_recipient, bank_uah_iban, bank_uah_rnokpp, bank_uah_bank_name, payment_method)
       VALUES
         ($1::uuid, $1::text || '@contracts.spec', 'Contracts spec junior A', 'JUNIOR', $4, $6, $7, $8, $9, $10, $11, $12, 'BANK_UAH_FOP'),
         ($2::uuid, $2::text || '@contracts.spec', 'Contracts spec junior B', 'JUNIOR', $5, $6, $7, $8, $9, $10, $11, $12, 'BANK_UAH_FOP'),
         ($3::uuid, $3::text || '@contracts.spec', 'Contracts spec shared senior', 'SENIOR', NULL, $6, $7, $8, $9, $10, $11, $12, 'BANK_UAH_FOP')`,
      [
        JUN_A,
        JUN_B,
        SEN_SHARED,
        app.manager.id,
        app.otherManager.id,
        MASKED.wallet,
        MASKED.salary,
        MASKED.walletLabel,
        MASKED.recipient,
        MASKED.iban,
        MASKED.rnokpp,
        MASKED.bankName,
      ],
    )
    await q(`INSERT INTO teams (id, name, manager_id) VALUES ($1, 'Contracts team B', $2)`, [
      TEAM_B,
      app.otherManager.id,
    ])
    await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [TEAM_B, SEN_SHARED])
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
       VALUES ($1, 'Contracts A', 'Scope Co', 'Other', now(), $2, 1000, 'ACTIVE', $3)`,
      [PROJ_A, SEN_SHARED, app.manager.id],
    )
    // inactive: no other spec's active template changes (one active template per role)
    await q(
      `INSERT INTO contract_templates (id, target_role, version, body_markdown, is_active, created_by_user_id)
       VALUES ($1, 'JUNIOR', 900000 + (random() * 99999)::int, $2, false, $3)`,
      [TEMPLATE, BODY, app.admin.id],
    )
    for (const [key, userId] of [
      ['JUN_A', JUN_A],
      ['JUN_B', JUN_B],
      ['SEN_SHARED', SEN_SHARED],
    ] as const) {
      await q(
        `INSERT INTO signed_contracts (id, user_id, template_id, body_markdown_snapshot, signed_typed_name, contract_number)
         VALUES ($1, $2, $3, $4, 'Typed Name', $5)`,
        [SIGNED[key], userId, TEMPLATE, BODY, `SPEC-${SIGNED[key]}`],
      )
    }
    await seedDrafts()
  }, 120_000)

  afterAll(async () => {
    if (!app) return
    await cleanup()
    await app.close()
  })

  it('A reads, edits, readies, reverts and resets the contract of the junior he created (AC 4)', async () => {
    await seedDrafts()
    const base = `/api/users/${JUN_A}/contract`
    const read = await app.call(app.manager, 'GET', base)
    expect(read.status, JSON.stringify(read.body)).toBe(200)
    expect(read.body).toMatchObject({ userId: JUN_A, status: 'DRAFT' })

    const vars = await app.call(app.manager, 'GET', `${base}/variables`)
    expect(vars.status, JSON.stringify(vars.body)).toBe(200)

    const edited = await app.call(app.manager, 'PATCH', base, { bodyMarkdown: `${BODY} Edited.` })
    expect(edited.status, JSON.stringify(edited.body)).toBe(200)
    const values = await app.call(app.manager, 'PATCH', `${base}/custom-values`, {
      customValues: {},
    })
    expect(values.status, JSON.stringify(values.body)).toBe(200)

    const ready = await app.call(app.manager, 'POST', `${base}/ready`)
    expect([200, 201], JSON.stringify(ready.body)).toContain(ready.status)
    expect((await contractOf(JUN_A))[0]?.status).toBe('READY_TO_SIGN')

    await expectPdfLikeAdmin(`${base}/pdf`)

    const reverted = await app.call(app.manager, 'POST', `${base}/revert`, {
      expectedStatus: 'READY_TO_SIGN',
    })
    expect([200, 201], JSON.stringify(reverted.body)).toContain(reverted.status)
    // reset reads the ACTIVE template of the role; a DB without one answers 404 from the service,
    // which still proves the gate let him through
    const reset = await app.call(app.manager, 'POST', `${base}/reset`)
    expect(reset.status === 404 ? JSON.stringify(reset.body) : String(reset.status)).toMatch(
      /^20[01]$|CONTRACT_TEMPLATE_MISSING/,
    )
    expect((await contractOf(JUN_A))[0]?.status).toBe('DRAFT')
  })

  it('A reads the contract of the shared senior, and every write of it is a 403', async () => {
    await seedDrafts()
    const base = `/api/users/${SEN_SHARED}/contract`
    for (const path of [base, `${base}/variables`]) {
      const res = await app.call(app.manager, 'GET', path)
      expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(200)
    }
    await expectPdfLikeAdmin(`${base}/pdf`)
    const writes: [string, string, unknown][] = [
      ['PATCH', base, { bodyMarkdown: 'Leaked edit' }],
      ['PATCH', `${base}/custom-values`, { customValues: {} }],
      ['POST', `${base}/ready`, undefined],
      ['POST', `${base}/revert`, { expectedStatus: 'READY_TO_SIGN' }],
      ['POST', `${base}/reset`, undefined],
    ]
    for (const [method, path, body] of writes) {
      const res = await app.call(app.manager, method as 'POST', path, body)
      expect(res.status, `${method} ${path}`).toBe(403)
      expect(JSON.stringify(res.body)).toContain('MANAGER_USER_NOT_EXCLUSIVE')
    }
    expect(await contractOf(SEN_SHARED)).toEqual([{ status: 'DRAFT', body_markdown: BODY }])
  })

  it('A gets 403 on every read and write of the junior B created; nothing changes', async () => {
    await seedDrafts()
    const base = `/api/users/${JUN_B}/contract`
    for (const path of [base, `${base}/variables`, `${base}/pdf`]) {
      const res = await app.call(app.manager, 'GET', path)
      expect(deniedReason(res), path).toBeNull()
      expect(JSON.stringify(res.body)).toContain('CONTRACT_VIEW_SELF_ONLY')
    }
    for (const [method, path, body] of [
      ['PATCH', base, { bodyMarkdown: 'Leaked edit' }],
      ['POST', `${base}/ready`, undefined],
      ['POST', `${base}/reset`, undefined],
    ] as const) {
      const res = await app.call(app.manager, method, path, body)
      expect(deniedReason(res), `${method} ${path}`).toBeNull()
    }
    expect(await contractOf(JUN_B)).toEqual([{ status: 'DRAFT', body_markdown: BODY }])
  })

  it('B gets 403 on the junior A created, and his GET creates no contract row', async () => {
    await q(`DELETE FROM employee_contracts WHERE user_id = $1`, [JUN_A])
    const res = await app.call(app.otherManager, 'GET', `/api/users/${JUN_A}/contract`)
    expect(deniedReason(res)).toBeNull()
    expect(await contractOf(JUN_A)).toEqual([])
  })

  it('an ADMIN target: A gets 403 on read and write', async () => {
    const base = `/api/users/${app.admin.id}/contract`
    const read = await app.call(app.manager, 'GET', base)
    expect(deniedReason(read)).toBeNull()
    const write = await app.call(app.manager, 'POST', `${base}/reset`)
    expect(deniedReason(write)).toBeNull()
    expect(JSON.stringify(write.body)).toContain('MANAGER_USER_NOT_EXCLUSIVE')
  })

  it('variables: A never receives a requisite, the payment method or the salary; the ADMIN control does', async () => {
    await seedDrafts()
    type Vars = { variables: { key: string; value: string }[] }
    const valuesOf = (body: unknown) =>
      Object.fromEntries(
        (body as Vars).variables
          .filter((v) => MASKED_KEYS.includes(v.key))
          .map((v) => [v.key, v.value]),
      )
    const leaked = (body: unknown) =>
      Object.values(MASKED).filter((secret) => JSON.stringify(body).includes(secret))
    for (const userId of [JUN_A, SEN_SHARED]) {
      const path = `/api/users/${userId}/contract/variables`
      const admin = await app.call(app.admin, 'GET', path)
      expect(admin.status).toBe(200)
      expect(leaked(admin.body)).toEqual([
        MASKED.wallet,
        MASKED.recipient,
        MASKED.iban,
        MASKED.rnokpp,
        MASKED.bankName,
        MASKED.salary,
      ])
      expect(valuesOf(admin.body).preferredMethod).not.toBe('')
      const mine = await app.call(app.manager, 'GET', path)
      expect(mine.status).toBe(200)
      expect(leaked(mine.body)).toEqual([])
      const masked = valuesOf(mine.body)
      expect(Object.keys(masked).sort()).toEqual([...MASKED_KEYS].sort())
      expect(Object.values(masked).every((value) => value === '')).toBe(true)
    }
  })

  it('variables: A learns only filled or not filled for company fields; the ADMIN control gets values', async () => {
    await seedDrafts()
    await q(
      `UPDATE employee_contracts SET body_markdown = '{{companyLegalName}} {{companyVat}}' WHERE user_id = $1`,
      [JUN_A],
    )
    type Vars = { variables: { key: string; source: string; value: string; isEmpty: boolean }[] }
    const path = `/api/users/${JUN_A}/contract/variables`
    const admin = await app.call(app.admin, 'GET', path)
    expect(admin.status).toBe(200)
    const full = (admin.body as Vars).variables
    expect(full.map((v) => [v.key, v.source])).toEqual([
      ['companyLegalName', 'company'],
      ['companyVat', 'company'],
    ])
    expect(full[0]?.value).not.toBe('')
    const mine = await app.call(app.manager, 'GET', path)
    expect(mine.status).toBe(200)
    expect((mine.body as Vars).variables).toEqual(full.map((v) => ({ ...v, value: '' })))
  })

  it('signed snapshots stay closed to a MANAGER, in scope or not; the ADMIN control reads them', async () => {
    for (const id of Object.values(SIGNED)) {
      for (const path of [`/api/contracts/${id}`, `/api/contracts/${id}/pdf`]) {
        const res = await app.call(app.manager, 'GET', path)
        expect(deniedReason(res), path).toBeNull()
      }
      const admin = await app.call(app.admin, 'GET', `/api/contracts/${id}`)
      expect(admin.status).toBe(200)
    }
    // a SIGNED employee contract renders its snapshot: refused to him as well
    await q(
      `UPDATE employee_contracts SET status = 'SIGNED', signed_contract_id = $2 WHERE user_id = $1`,
      [JUN_A, SIGNED.JUN_A],
    )
    try {
      const res = await app.call(app.manager, 'GET', `/api/users/${JUN_A}/contract/pdf`)
      expect(deniedReason(res)).toBeNull()
      expect(JSON.stringify(res.body)).toContain('CONTRACT_VIEW_SELF_ONLY')
    } finally {
      await seedDrafts()
    }
  })
})
