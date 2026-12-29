import { randomBytes, randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/node-postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { transactions } from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { requireFromApi } from '../test/__test-helpers__/compiled-api'
import {
  bootManagerDenyApp,
  nsId,
  type HttpResult,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'
import { waitUntilBlockedBy } from './__test-helpers__/real-locks'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import { namedTransferHash, namesTransferIn } from './onchain-tx'

/**
 * Issue #1697 over the real app and a real DB: a settled money row that stores an on-chain hash
 * holds exactly one active claim for it, never loses it silently, and a refusal says why — in
 * full to an ADMIN only.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_claims \
 *     pnpm --filter @crm/api exec vitest run src/finance/onchain-claim-integrity.integration.spec.ts
 */

const NS = 'b2a11697-0e01'
const JUNIOR = nsId(NS, 0x10)
const SENIOR = nsId(NS, 0x11)
const PROJECT = nsId(NS, 0x20)
const USDT_PROJECT = nsId(NS, 0x21)
const ADMIN_PROJECT = nsId(NS, 0x22)
const SENIOR_PROJECT = nsId(NS, 0x23)
const PROJECTS = [PROJECT, USDT_PROJECT, ADMIN_PROJECT, SENIOR_PROJECT]
const PLAIN_LINK = 'https://example.com/claim-integrity-receipt'

const newHash = () => `0x${randomBytes(32).toString('hex')}`
const linkOf = (hash: string) => `https://etherscan.io/tx/${hash}`
const malformedLink = () => linkOf(newHash().slice(0, -1))
const refusalOf = ({ status, body }: HttpResult) => ({
  status,
  code: (body as { code?: string }).code,
})
const INVALID = { status: 400, code: 'FINANCE_TX_HASH_INVALID' }
const CONSUMED = { status: 400, code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' }
const HELD_BY_DELETED = { status: 400, code: 'FINANCE_TX_HASH_HELD_BY_DELETED' }
const RESTORE_CONSUMED = { status: 400, code: 'FINANCE_RESTORE_TX_HASH_ALREADY_CONSUMED' }

describe.skipIf(!hasDatabaseUrl())('#1697 — on-chain hash claims over HTTP', () => {
  let app: ManagerDenyApp
  let restoreSoleAdmin: (() => Promise<void>) | undefined

  const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await app.pool.query(text, params)).rows as T[]

  async function cleanup() {
    const owners = [JUNIOR, SENIOR, app.admin.id, app.manager.id]
    const txs = `SELECT id FROM transactions WHERE receiver_id = ANY($1::uuid[])
       OR sender_id = ANY($1::uuid[]) OR created_by = ANY($1::uuid[])`
    await q(
      `DELETE FROM consumed_tx_hashes
       WHERE reference_id IN (${txs}) OR consumed_by_user_id = ANY($1::uuid[])
          OR reference_id IN (SELECT id FROM payout_requests WHERE senior_id = ANY($1::uuid[]))`,
      [owners],
    )
    await q(
      `DELETE FROM pending_obligations WHERE source_transaction_id IN (${txs})
         OR closing_transaction_id IN (${txs})`,
      [owners],
    )
    await q(`DELETE FROM invoice_signatures WHERE transaction_id IN (${txs})`, [owners])
    await q(`DELETE FROM transaction_audit_log WHERE target_id IN (${txs})`, [owners])
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION' AND subject_id IN (${txs})`,
      [owners],
    )
    await q(`DELETE FROM transactions WHERE id IN (${txs})`, [owners])
    await q(`DELETE FROM payout_requests WHERE senior_id = ANY($1::uuid[])`, [owners])
    await q(`DELETE FROM documents WHERE owner_id = ANY($1::uuid[])`, [owners])
  }
  async function cleanupPeople() {
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM tos_acceptances WHERE user_id = $1`, [SENIOR])
    await q(`DELETE FROM employee_contracts WHERE user_id = $1`, [SENIOR])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[JUNIOR, SENIOR]])
  }

  beforeAll(async () => {
    // The cases release more hashes in a minute than one ADMIN may in production.
    process.env['THROTTLE_RELAXED'] = 'true'
    app = await bootManagerDenyApp(NS)
    await cleanup()
    await cleanupPeople()
    await q(
      `INSERT INTO users (id, email, display_name, role, monthly_salary, senior_share_percent)
       VALUES ($1, $2, 'Claim junior', 'JUNIOR', 500, 0), ($3, $4, 'Claim senior', 'SENIOR', 0, 30)`,
      [JUNIOR, `junior-${NS}@claims.spec`, SENIOR, `senior-${NS}@claims.spec`],
    )
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id, payment_type)
       VALUES ($1, 'Claims fop', 'Claims Co', 'Other', now(), $3, 1000, 'ACTIVE', $3, 'FOP'),
              ($2, 'Claims usdt', 'Claims Co', 'Other', now(), $4, 1000, 'ACTIVE', $3, 'USDT'),
              ($5, 'Claims admin', 'Claims Co', 'Other', now(), $6, 1000, 'ACTIVE', NULL, 'FOP'),
              ($7, 'Claims senior', 'Claims Co', 'Other', now(), $4, 1000, 'ACTIVE', $3, 'FOP')`,
      [PROJECT, USDT_PROJECT, app.manager.id, SENIOR, ADMIN_PROJECT, app.admin.id, SENIOR_PROJECT],
    )
    await app.signContracts([SENIOR])
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT $1, id FROM tos_versions WHERE is_active ON CONFLICT DO NOTHING`,
      [SENIOR],
    )
    await q(
      `INSERT INTO project_members (project_id, user_id, joined_at) VALUES ($1, $2, '2026-01-01')`,
      [PROJECT, JUNIOR],
    )
  }, 300_000)

  beforeEach(async () => {
    restoreSoleAdmin = await isolateSoleAdmin(drizzle(app.pool), app.admin.id)
  })
  afterEach(async () => {
    await restoreSoleAdmin?.()
    restoreSoleAdmin = undefined
    await cleanup()
  })
  afterAll(async () => {
    delete process.env['THROTTLE_RELAXED']
    if (app) {
      await cleanup()
      await cleanupPeople()
    }
    await app?.close()
  })

  /** A PENDING salary the MANAGER may pay (his snapshot, after the cutoff). */
  async function seedSalary() {
    const id = randomUUID()
    await q(
      `INSERT INTO transactions (id, type, status, amount, currency, receiver_id, salary_month, period_month,
         salary_origin, salary_creation_intent, idempotency_key, tx_date, created_by, manager_id,
         manager_share_percent, manager_share_percent_source)
       VALUES ($1, 'SALARY', 'PENDING', 500, 'USD', $2, '2026-12', '2026-12', 'MANUAL', '{}'::jsonb, $1,
         now(), $3, $4, 10, 'USER_DEFAULT')`,
      [id, JUNIOR, app.admin.id, app.manager.id],
    )
    return id
  }
  /** A bare PAYOUT waiting for its confirmation. */
  async function seedPayout() {
    const id = randomUUID()
    await q(
      `INSERT INTO transactions (id, type, status, amount, currency, sender_id, period_month, tx_date, created_by)
       VALUES ($1, 'PAYOUT', 'PENDING_PAYMENT', 500, 'USDT', $2, '2026-12', now(), $2)`,
      [id, SENIOR],
    )
    return id
  }

  const url = (id: string, action = '') => `/api/transactions/${id}${action}`
  const pay = (who: Session, id: string, extra: Record<string, unknown>) =>
    app.call(who, 'PATCH', url(id, '/pay'), {
      fundingSource: 'ADMIN_PERSONAL',
      currency: 'USD',
      receiptExternalUrl: PLAIN_LINK,
      ...extra,
    })
  const confirm = (id: string, txHash: string) =>
    app.call(app.admin, 'POST', url(id, '/confirm-payout'), {
      recipientAdminId: app.admin.id,
      method: 'CRYPTO',
      txHash,
    })
  const attach = (who: Session, id: string, receiptExternalUrl: string) =>
    app.call(who, 'PATCH', url(id, '/receipt'), { receiptExternalUrl })
  const adminEdit = (id: string, receiptExternalUrl: string) =>
    app.call(app.admin, 'PATCH', url(id, '/admin-edit'), { receiptExternalUrl })
  const remove = (id: string) =>
    app.call(app.admin, 'DELETE', url(id), { reason: 'entered twice by mistake' })
  const restore = (id: string) =>
    app.call(app.admin, 'PATCH', url(id, '/restore'), { reason: 'deleted by mistake' })
  const release = (txHash: string) =>
    app.call(app.admin, 'POST', '/api/transactions/onchain-hash/release', {
      txHash,
      reason: 'the record was deleted',
    })
  const inspect = (txHash: string) =>
    app.call(app.admin, 'GET', `/api/transactions/onchain-hash?txHash=${txHash}`)
  const adminIncome = (who: Session, receiptExternalUrl: string, notes = randomUUID()) =>
    app
      .call(who, 'POST', '/api/transactions/admin-income', {
        idempotencyKey: randomUUID(),
        projectId: who === app.admin ? ADMIN_PROJECT : PROJECT,
        amount: 100,
        currency: 'USD',
        receiptExternalUrl,
        notes,
      })
      .then((res) => ({ res, notes }))

  const okay = (res: HttpResult) => {
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300)
    return res
  }
  const rowOf = async (id: string) =>
    (
      await q<{ status: string; tx_hash: string | null; receipt_external_url: string | null }>(
        `SELECT status, tx_hash, receipt_external_url FROM transactions WHERE id = $1`,
        [id],
      )
    )[0]!
  const activeClaims = (hash: string) =>
    q<{ purpose: string; reference_id: string }>(
      `SELECT purpose, reference_id FROM consumed_tx_hashes WHERE tx_hash = $1 AND released_at IS NULL`,
      [hash],
    )
  const claimOf = (id: string, purpose = 'SALARY') => [{ purpose, reference_id: id }]
  const droppedEntries = async (id: string) =>
    (
      await q(
        `SELECT 1 FROM transaction_audit_log
         WHERE target_id = $1 AND action = 'RECEIPT_DROPPED_ONCHAIN_HASH'`,
        [id],
      )
    ).length
  const incomeId = async (notes: string) =>
    (await q<{ id: string }>(`SELECT id FROM transactions WHERE notes = $1`, [notes]))[0]?.id
  async function seedIncome(link: string) {
    const { res, notes } = await adminIncome(app.admin, link)
    okay(res)
    return (await incomeId(notes))!
  }
  async function paidSalary(hash: string) {
    const id = await seedSalary()
    okay(await pay(app.admin, id, { receiptExternalUrl: linkOf(hash) }))
    return id
  }

  /**
   * The requests start together, and at least one waits at the registry insert while a rival holds
   * the hash. The other may still be on its way there.
   */
  async function race(hash: string, runs: Array<() => Promise<HttpResult>>) {
    const rival = await app.pool.connect()
    try {
      await rival.query('BEGIN')
      await rival.query(
        `INSERT INTO consumed_tx_hashes (tx_hash, purpose, reference_id) VALUES ($1, 'PAYOUT', $2)`,
        [hash, randomUUID()],
      )
      const running = runs.map((run) => run())
      await waitUntilBlockedBy(app.pool, rival)
      await rival.query('ROLLBACK')
      return await Promise.all(running)
    } finally {
      rival.release(true)
    }
  }

  describe('a malformed hash is refused with nothing written (criterion 9)', () => {
    it('createAdminIncome and declareUsdtProjectIncome', async () => {
      for (const who of [app.admin, app.manager]) {
        const { res, notes } = await adminIncome(who, malformedLink())
        expect(refusalOf(res)).toEqual(INVALID)
        expect(await incomeId(notes)).toBeUndefined()
      }
      const notes = randomUUID()
      const res = await app.call(app.admin, 'POST', '/api/finance/usdt-income', {
        projectId: USDT_PROJECT,
        amount: 100,
        currency: 'USDT',
        receiverId: app.admin.id,
        idempotencyKey: randomUUID(),
        receiptExternalUrl: malformedLink(),
        notes,
      })
      expect(refusalOf(res)).toEqual(INVALID)
      expect(await incomeId(notes)).toBeUndefined()
    })

    it('a receipt change on an income or a paid salary, at both entrances', async () => {
      const hash = newHash()
      const salaryHash = newHash()
      for (const [id, kept] of [
        [await seedIncome(linkOf(hash)), hash],
        [await paidSalary(salaryHash), salaryHash],
      ] as const) {
        expect(refusalOf(await attach(app.admin, id, malformedLink()))).toEqual(INVALID)
        expect(refusalOf(await adminEdit(id, malformedLink()))).toEqual(INVALID)
        expect(await rowOf(id)).toMatchObject({
          tx_hash: kept,
          receipt_external_url: linkOf(kept),
        })
        expect(await activeClaims(kept)).toHaveLength(1)
      }
    })

    it('a salary payment, typed or inside its link', async () => {
      const id = await seedSalary()
      const typed = await pay(app.admin, id, { txHash: newHash().slice(0, -1) })
      expect(typed.status).toBe(400)
      const linked = await pay(app.admin, id, { receiptExternalUrl: malformedLink() })
      expect(refusalOf(linked)).toEqual(INVALID)
      expect(await rowOf(id)).toMatchObject({ status: 'PENDING', tx_hash: null })
    })
  })

  describe('salary claim (criterion 8)', () => {
    it('ADMIN and MANAGER pays claim the hash, typed or taken from the link', async () => {
      for (const who of [app.admin, app.manager]) {
        for (const asLink of [true, false]) {
          const hash = newHash()
          const id = await seedSalary()
          okay(await pay(who, id, asLink ? { receiptExternalUrl: linkOf(hash) } : { txHash: hash }))
          expect(await rowOf(id)).toMatchObject({ status: 'PAID', tx_hash: hash })
          expect(await activeClaims(hash)).toEqual(claimOf(id))
        }
      }
    })

    it('no hash anywhere: paid, nothing stored, nothing claimed', async () => {
      const id = await seedSalary()
      okay(await pay(app.admin, id, {}))
      expect(await rowOf(id)).toMatchObject({ status: 'PAID', tx_hash: null })
      expect(await q(`SELECT 1 FROM consumed_tx_hashes WHERE reference_id = $1`, [id])).toEqual([])
    })

    it('a spent hash refuses the payment and rolls it back whole; a retry of a paid one keeps its answer', async () => {
      const hash = newHash()
      const first = await paidSalary(hash)
      for (const who of [app.admin, app.manager]) {
        const id = await seedSalary()
        expect(refusalOf(await pay(who, id, { txHash: hash }))).toEqual(CONSUMED)
        expect(await rowOf(id)).toMatchObject({ status: 'PENDING', tx_hash: null })
        expect(await q(`SELECT 1 FROM transaction_audit_log WHERE target_id = $1`, [id])).toEqual(
          [],
        )
      }
      expect(await activeClaims(hash)).toEqual(claimOf(first))
      const retry = await pay(app.admin, first, { receiptExternalUrl: linkOf(hash) })
      expect(refusalOf(retry)).toEqual({ status: 400, code: 'FINANCE_TRANSACTION_NOT_PENDING' })
    })

    it('two salaries race for one hash: one is paid, the other stays PENDING', async () => {
      const hash = newHash()
      const ids = [await seedSalary(), await seedSalary()]
      const results = await race(
        hash,
        ids.map((id) => () => pay(app.admin, id, { txHash: hash })),
      )
      const winner = results.findIndex((r) => r.status === 200)
      expect(refusalOf(results[1 - winner]!)).toEqual(CONSUMED)
      expect(await rowOf(ids[winner]!)).toMatchObject({ status: 'PAID', tx_hash: hash })
      expect(await rowOf(ids[1 - winner]!)).toMatchObject({ status: 'PENDING', tx_hash: null })
      expect(await activeClaims(hash)).toEqual(claimOf(ids[winner]!))
    })

    it('a salary and a payout race for one hash: exactly one settles', async () => {
      const hash = newHash()
      const salary = await seedSalary()
      const payout = await seedPayout()
      const [paid, confirmed] = await race(hash, [
        () => pay(app.admin, salary, { txHash: hash }),
        () => confirm(payout, hash),
      ])
      const salaryWon = paid!.status < 300
      expect(confirmed!.status < 300).toBe(!salaryWon)
      expect(refusalOf(salaryWon ? confirmed! : paid!)).toEqual(CONSUMED)
      expect((await rowOf(salary)).status).toBe(salaryWon ? 'PAID' : 'PENDING')
      expect((await rowOf(payout)).status === 'PENDING_PAYMENT').toBe(salaryWon)
      expect(await activeClaims(hash)).toEqual(
        salaryWon ? claimOf(salary) : claimOf(payout, 'PAYOUT'),
      )
    })
  })

  describe('a paid salary keeps its claim in step (item 3)', () => {
    it('a receipt change claims the new hash at both entrances, and refuses a spent one', async () => {
      const spent = newHash()
      await paidSalary(spent)
      const id = await paidSalary(newHash())
      for (const change of [
        (link: string) => attach(app.admin, id, link),
        (link: string) => adminEdit(id, link),
      ]) {
        const next = newHash()
        okay(await change(linkOf(next)))
        expect((await rowOf(id)).tx_hash).toBe(next)
        expect(await activeClaims(next)).toEqual(claimOf(id))
        expect(refusalOf(await change(linkOf(spent)))).toEqual(CONSUMED)
        expect((await rowOf(id)).tx_hash).toBe(next)
      }
    })

    it('a link attached to a PENDING salary claims nothing until the pay', async () => {
      const hash = newHash()
      const id = await seedSalary()
      okay(await attach(app.admin, id, linkOf(hash)))
      expect(await activeClaims(hash)).toEqual([])
      okay(await pay(app.admin, id, { receiptExternalUrl: linkOf(hash) }))
      expect(await activeClaims(hash)).toEqual(claimOf(id))
    })

    it('an attach that loses to a concurrent pay changes nothing', async () => {
      const hash = newHash()
      const id = await seedSalary()
      const rival = await app.pool.connect()
      try {
        // The pay, uncommitted: the attach has read PENDING and waits for this row.
        await rival.query('BEGIN')
        await rival.query(
          `UPDATE transactions SET status = 'PAID', funding_source = 'ADMIN_PERSONAL', sender_id = $2,
             receipt_external_url = $3, tx_hash = $4 WHERE id = $1`,
          [id, app.admin.id, linkOf(hash), hash],
        )
        const running = attach(app.admin, id, linkOf(newHash()))
        await waitUntilBlockedBy(app.pool, rival)
        await rival.query('COMMIT')
        expect(refusalOf(await running)).toEqual({
          status: 400,
          code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
        })
      } finally {
        rival.release(true)
      }
      expect(await rowOf(id)).toMatchObject({ tx_hash: hash, receipt_external_url: linkOf(hash) })
    })

    it('delete keeps the claim, restore keeps it one, a released one is taken back', async () => {
      const hash = newHash()
      const id = await paidSalary(hash)
      okay(await remove(id))
      expect(await activeClaims(hash)).toEqual(claimOf(id))
      okay(await restore(id))
      expect(await activeClaims(hash)).toEqual(claimOf(id))

      okay(await remove(id))
      okay(await release(hash))
      expect(await activeClaims(hash)).toEqual([])
      okay(await restore(id))
      expect(await activeClaims(hash)).toEqual(claimOf(id))
    })

    it('a restore refuses when another settlement holds the hash now', async () => {
      const hash = newHash()
      const id = await paidSalary(hash)
      okay(await remove(id))
      okay(await release(hash))
      const other = await paidSalary(hash)
      expect(refusalOf(await restore(id))).toEqual(RESTORE_CONSUMED)
      expect(await activeClaims(hash)).toEqual(claimOf(other))
    })

    it('a restore of a row with a legacy malformed value still works and claims nothing', async () => {
      const id = await paidSalary(newHash())
      const legacy = newHash().slice(0, -1)
      await q(`UPDATE transactions SET tx_hash = $2 WHERE id = $1`, [id, legacy])
      okay(await remove(id))
      okay(await restore(id))
      expect(await activeClaims(legacy)).toEqual([])
    })
  })

  describe('a senior income link (#1721)', () => {
    const senior: Session = { id: SENIOR, email: `senior-${NS}@claims.spec`, role: 'SENIOR' }
    const declare = async (receiptExternalUrl: string) => {
      const notes = randomUUID()
      const res = await app.call(senior, 'POST', '/api/transactions/senior-income', {
        projectId: SENIOR_PROJECT,
        amount: 100,
        currency: 'USDT',
        idempotencyKey: randomUUID(),
        receiptExternalUrl,
        notes,
      })
      return { res, id: await incomeId(notes) }
    }
    const declared = async (hash: string) => {
      const { res, id } = await declare(linkOf(hash))
      okay(res)
      return id!
    }
    const decide = (id: string, action: 'validate' | 'reject') =>
      app.call(app.admin, 'PATCH', url(id, '/validate'), { action, rejectionReason: 'spent' })

    it('a malformed or spent transfer is refused on creation, with nothing written', async () => {
      const spent = newHash()
      await paidSalary(spent)
      const bad = await declare(malformedLink())
      expect(refusalOf(bad.res)).toEqual(INVALID)
      expect(bad.id).toBeUndefined()
      const held = await declare(linkOf(spent))
      expect(refusalOf(held.res)).toEqual(CONSUMED)
      expect(held.id).toBeUndefined()
    })

    it('a transfer that a project income holds is accepted and validated, with the mark', async () => {
      const hash = newHash()
      const held = await seedIncome(linkOf(hash))
      const id = await declared(hash)
      okay(await decide(id, 'validate'))
      expect((await rowOf(id)).status).toBe('VALIDATED')
      expect(await activeClaims(hash)).toEqual(claimOf(held, 'ADMIN_INCOME'))
      const seen = okay(await app.call(app.admin, 'GET', url(id))).body
      expect(seen).toMatchObject({ isTransferShared: true })
    })

    it('a change to a spent transfer is refused at every entrance', async () => {
      const spent = newHash()
      await paidSalary(spent)
      const own = newHash()
      const id = await declared(own)
      expect(refusalOf(await attach(app.admin, id, linkOf(spent)))).toEqual(CONSUMED)
      expect(refusalOf(await adminEdit(id, linkOf(spent)))).toEqual(CONSUMED)
      okay(await decide(id, 'reject'))
      const resubmit = (hash: string) =>
        app.call(senior, 'PATCH', `/api/transactions/senior-income/${id}`, {
          receiptExternalUrl: linkOf(hash),
        })
      expect(refusalOf(await resubmit(spent))).toEqual(CONSUMED)
      expect(await rowOf(id)).toMatchObject({
        status: 'REJECTED',
        receipt_external_url: linkOf(own),
      })
      okay(await resubmit(newHash()))
    })

    it('a free transfer validates and stays unclaimed; one spent meanwhile does not validate', async () => {
      const free = newHash()
      const first = await declared(free)
      okay(await decide(first, 'validate'))
      expect(await activeClaims(free)).toEqual([])

      const hash = newHash()
      const id = await declared(hash)
      await paidSalary(hash)
      expect(refusalOf(await decide(id, 'validate'))).toEqual(CONSUMED)
      expect((await rowOf(id)).status).toBe('PENDING')
      expect(
        await q(`SELECT action FROM transaction_audit_log WHERE target_id = $1`, [id]),
      ).toEqual([{ action: 'CREATE' }])
      okay(await decide(id, 'reject'))
    })

    it('a validation that waits for a link change judges the link it finds', async () => {
      const spent = newHash()
      await paidSalary(spent)
      const id = await declared(newHash())
      const rival = await app.pool.connect()
      try {
        await rival.query('BEGIN')
        await rival.query(`UPDATE transactions SET receipt_external_url = $2 WHERE id = $1`, [
          id,
          linkOf(spent),
        ])
        const running = decide(id, 'validate')
        await waitUntilBlockedBy(app.pool, rival)
        await rival.query('COMMIT')
        expect(refusalOf(await running)).toEqual(CONSUMED)
      } finally {
        rival.release(true)
      }
      expect((await rowOf(id)).status).toBe('PENDING')
    })
  })

  /** Owner decision 2026-12-27: accepted, never refused; the ADMIN sees it on both rows. */
  describe('a second income on one transfer (#1721)', () => {
    const sharedMark = async (who: Session, id: string) =>
      (okay(await app.call(who, 'GET', url(id))).body as { isTransferShared?: boolean })
        .isTransferShared

    it('two incomes race for one hash: both are recorded, one claims it, the ADMIN is warned', async () => {
      const hash = newHash()
      const notes = [randomUUID(), randomUUID()]
      const answers = await race(
        hash,
        notes.map((n) => async () => (await adminIncome(app.admin, linkOf(hash), n)).res),
      )
      answers.forEach(okay)
      const ids = (await Promise.all(notes.map(incomeId))) as string[]
      const claims = await activeClaims(hash)
      expect(claims).toHaveLength(1)
      expect(claims[0]!.purpose).toBe('ADMIN_INCOME')
      expect(ids).toContain(claims[0]!.reference_id)
      for (const id of ids) {
        expect((await rowOf(id)).tx_hash).toBe(hash)
        expect(await sharedMark(app.admin, id)).toBe(true)
      }
    })

    it('an income of the manager on the transfer of the admin: only the ADMIN sees the mark', async () => {
      const hash = newHash()
      const first = await seedIncome(linkOf(hash))
      expect(await sharedMark(app.admin, first)).toBe(false)
      const { res, notes } = await adminIncome(app.manager, linkOf(hash))
      okay(res)
      const second = (await incomeId(notes))!
      expect(await activeClaims(hash)).toEqual(claimOf(first, 'ADMIN_INCOME'))
      expect(await sharedMark(app.admin, first)).toBe(true)
      expect(await sharedMark(app.admin, second)).toBe(true)
      expect(await sharedMark(app.manager, second)).toBeUndefined()
    })

    it('a salary and a payout are still refused while an income holds the transfer', async () => {
      const hash = newHash()
      const id = await seedIncome(linkOf(hash))
      expect(refusalOf(await pay(app.admin, await seedSalary(), { txHash: hash }))).toEqual(
        CONSUMED,
      )
      expect(refusalOf(await confirm(await seedPayout(), hash))).toEqual(CONSUMED)
      expect(await activeClaims(hash)).toEqual(claimOf(id, 'ADMIN_INCOME'))
    })

    it('a release passes the claim to the other income, so the transfer never becomes free', async () => {
      const hash = newHash()
      const first = await seedIncome(linkOf(hash))
      const second = await seedIncome(linkOf(hash))
      okay(await remove(first))
      expect(okay(await release(hash)).body).toMatchObject({ heldBy: second })
      expect(await activeClaims(hash)).toEqual(claimOf(second, 'ADMIN_INCOME'))
      expect(refusalOf(await pay(app.admin, await seedSalary(), { txHash: hash }))).toEqual(
        CONSUMED,
      )
      okay(await restore(first))
      expect(await activeClaims(hash)).toEqual(claimOf(second, 'ADMIN_INCOME'))

      const alone = newHash()
      okay(await remove(await seedIncome(linkOf(alone))))
      expect(okay(await release(alone)).body).toMatchObject({ heldBy: null })
      expect(await activeClaims(alone)).toEqual([])
    })

    it('dropping a link is journalled only for the income that holds the transfer, at both entrances', async () => {
      for (const drop of [adminEdit, (id: string, link: string) => attach(app.admin, id, link)]) {
        const hash = newHash()
        const [holder, second] = [await seedIncome(linkOf(hash)), await seedIncome(linkOf(hash))]
        okay(await drop(second, PLAIN_LINK))
        expect((await rowOf(second)).tx_hash).toBe(hash)
        expect(await droppedEntries(second)).toBe(0)
        okay(await drop(holder, PLAIN_LINK))
        expect(await droppedEntries(holder)).toBe(1)
        expect(await activeClaims(hash)).toEqual(claimOf(holder, 'ADMIN_INCOME'))

        const freed = newHash()
        const released = await seedIncome(linkOf(freed))
        okay(await release(freed))
        okay(await drop(released, PLAIN_LINK))
        expect(await droppedEntries(released)).toBe(0)
      }
    })

    /** A validated income of the SENIOR, which claims nothing by design. */
    async function seniorIncome(hash: string, payoutRequestId: string | null = null) {
      const id = randomUUID()
      await q(
        `INSERT INTO transactions (id, type, status, amount, currency, receiver_id, project_id, period_month,
           tx_date, created_by, receipt_external_url, payout_request_id)
         VALUES ($1, 'SENIOR_INCOME', 'VALIDATED', 500, 'USDT', $2, $3, '2026-12', now(), $2, $4, $5)`,
        [id, SENIOR, SENIOR_PROJECT, linkOf(hash), payoutRequestId],
      )
      return id
    }

    it('a salary on the transfer of a senior income is paid, both rows carry the mark, also after a restore', async () => {
      const hash = newHash()
      const income = await seniorIncome(hash)
      expect(await sharedMark(app.admin, income)).toBe(false)
      const salary = await paidSalary(hash)
      for (const id of [income, salary]) expect(await sharedMark(app.admin, id)).toBe(true)
      const list = okay(await app.call(app.admin, 'GET', `/api/transactions?type=SALARY`)).body as {
        id: string
        isTransferShared?: boolean
      }[]
      expect(list.find((row) => row.id === salary)).toMatchObject({ isTransferShared: true })

      okay(await remove(income))
      expect(await sharedMark(app.admin, salary)).toBe(false)
      okay(await restore(income))
      for (const id of [income, salary]) expect(await sharedMark(app.admin, id)).toBe(true)
    })

    it('an expense on the transfer of a payout: both carry the mark', async () => {
      const hash = newHash()
      const payout = await seedPayout()
      okay(await confirm(payout, hash))
      const expense = randomUUID()
      await q(
        `INSERT INTO transactions (id, type, status, amount, currency, sender_id, period_month, tx_date, created_by, receipt_external_url)
         VALUES ($1, 'EXPENSE', 'PAID', 500, 'USDT', $2, '2026-12', now(), $2, $3)`,
        [expense, SENIOR, linkOf(hash)],
      )
      for (const id of [payout, expense]) expect(await sharedMark(app.admin, id)).toBe(true)
    })

    it('two owed senior shares paid with one transfer carry no mark, a client income on it does', async () => {
      const hash = newHash()
      const shares = [await seniorIncome(hash), await seniorIncome(hash)]
      for (const id of shares) expect(await sharedMark(app.admin, id)).toBe(true)
      await q(`UPDATE transactions SET funding_source = 'ADMIN_PERSONAL' WHERE id = ANY($1)`, [
        shares,
      ])
      for (const id of shares) expect(await sharedMark(app.admin, id)).toBe(false)
      const income = await seedIncome(linkOf(hash))
      for (const id of [...shares, income]) expect(await sharedMark(app.admin, id)).toBe(true)
    })

    it('a share settled with the transfer of its own income or of a salary: accepted, never claimed, both rows carry the mark', async () => {
      const settledShare = async (incomeHash: string, shareHash: string) => {
        const notes = randomUUID()
        okay(
          await app.call(app.admin, 'POST', '/api/finance/usdt-income', {
            projectId: USDT_PROJECT,
            amount: 100,
            currency: 'USDT',
            receiverId: app.admin.id,
            idempotencyKey: randomUUID(),
            receiptExternalUrl: linkOf(incomeHash),
            notes,
          }),
        )
        const income = (await incomeId(notes))!
        const [share] = await q<{ id: string }>(
          `SELECT id FROM transactions
           WHERE type = 'SENIOR_PENDING_PAYOUT' AND status = 'PENDING_PAYMENT' AND receiver_id = $1`,
          [SENIOR],
        )
        okay(
          await app.call(
            app.admin,
            'POST',
            `/api/pending-settlements/by-source-transaction/${share!.id}/settle-admin`,
            {
              fundingSource: 'ADMIN_PERSONAL',
              currency: 'USDT',
              receiptExternalUrl: linkOf(shareHash),
            },
          ),
        )
        expect((await rowOf(share!.id)).status).toBe('PAID')
        return { income, share: share!.id }
      }

      const hash = newHash()
      const own = await settledShare(hash, hash)
      expect(await activeClaims(hash)).toEqual(claimOf(own.income, 'ADMIN_INCOME'))
      for (const id of [own.income, own.share]) expect(await sharedMark(app.admin, id)).toBe(true)

      const salaryHash = newHash()
      const salary = await paidSalary(salaryHash)
      const { income, share } = await settledShare(newHash(), salaryHash)
      expect(await activeClaims(salaryHash)).toEqual(claimOf(salary))
      for (const id of [salary, share]) expect(await sharedMark(app.admin, id)).toBe(true)
      expect(await sharedMark(app.admin, income)).toBe(false)
    })

    it('the payout of a senior income on the same transfer carries no mark, a foreign one does', async () => {
      const hash = newHash()
      const [request] = await q<{ id: string }>(
        `INSERT INTO payout_requests (senior_id, income_amount, payable_amount, contract_address)
         VALUES ($1, 500, 300, '0xclaims') RETURNING id`,
        [SENIOR],
      )
      const income = await seniorIncome(hash, request!.id)
      const own = await seedPayout()
      await q(`UPDATE transactions SET payout_request_id = $2, tx_hash = $3 WHERE id = $1`, [
        own,
        request!.id,
        hash,
      ])
      for (const id of [income, own]) expect(await sharedMark(app.admin, id)).toBe(false)

      const foreign = await seedPayout()
      await q(`UPDATE transactions SET receipt_external_url = $2 WHERE id = $1`, [
        foreign,
        linkOf(hash),
      ])
      for (const id of [income, foreign]) expect(await sharedMark(app.admin, id)).toBe(true)
    })

    it('the SQL condition finds a transfer exactly where the code reads one', async () => {
      const hash = newHash()
      const other = newHash()
      const shapes: [string | null, string | null][] = [
        [null, linkOf(hash)],
        [null, linkOf(hash.toUpperCase().replace('0X', '0x'))],
        [hash.toUpperCase().replace('0X', '0x'), null],
        [null, `https://example.com/?u=https%3A%2F%2Fetherscan.io%2Ftx%2F${hash}`],
        [null, `https://example.com/?ref=${hash}#log`],
        [null, `${linkOf(hash)}?next=${other}`],
        [null, `${linkOf(other)}?next=${hash}`],
        [other, linkOf(hash)],
        ['0xSIM-1', linkOf(hash)],
        [null, linkOf(`${hash}0`)],
        [null, linkOf(hash.slice(0, -1))],
        [null, `https://example.com/a${hash}`],
        [null, `https://example.com/x${hash}`],
        [null, null],
      ]
      const db = drizzle(app.pool, { schema: { transactions } })
      const named: string[] = []
      for (const [txHash, link] of shapes) {
        const id = await seedPayout()
        await q(`UPDATE transactions SET tx_hash = $2, receipt_external_url = $3 WHERE id = $1`, [
          id,
          txHash,
          link,
        ])
        if (namedTransferHash({ txHash, receiptExternalUrl: link }) === hash) named.push(id)
      }
      const found = await db
        .select({ id: transactions.id })
        .from(transactions)
        .where(namesTransferIn([hash]))
      expect(found.map((row) => row.id).sort()).toEqual(named.sort())
      expect(named).toHaveLength(8)
    })

    it('an income moves onto a transfer another income holds', async () => {
      const hash = newHash()
      const first = await seedIncome(linkOf(hash))
      const second = await seedIncome(linkOf(newHash()))
      okay(await attach(app.admin, second, linkOf(hash)))
      expect((await rowOf(second)).tx_hash).toBe(hash)
      expect(await activeClaims(hash)).toEqual(claimOf(first, 'ADMIN_INCOME'))
    })
  })

  describe('a Tron transfer', () => {
    const newTron = () => randomBytes(32).toString('hex')
    const tronLink = (hash: string) => `https://tronscan.org/#/transaction/${hash}`
    const isMarked = async (id: string) =>
      (okay(await app.call(app.admin, 'GET', url(id))).body as { isTransferShared?: boolean })
        .isTransferShared

    it('a paid salary claims it under the hash without 0x, once, until a release', async () => {
      const hash = newTron()
      const first = await seedSalary()
      const second = await seedSalary()
      const upper = tronLink(hash.toUpperCase())
      okay(await pay(app.manager, first, { receiptExternalUrl: upper }))
      expect(await rowOf(first)).toMatchObject({ status: 'PAID', tx_hash: hash })
      expect(await activeClaims(hash)).toEqual(claimOf(first))

      const other = { receiptExternalUrl: `https://www.tronscan.org/transaction/${hash}?lang=en` }
      expect(refusalOf(await pay(app.admin, second, other))).toEqual(CONSUMED)
      expect(await rowOf(second)).toMatchObject({ status: 'PENDING', tx_hash: null })

      okay(await remove(first))
      okay(await release(hash))
      okay(await pay(app.admin, second, other))
      expect(await activeClaims(hash)).toEqual(claimOf(second))
      expect(refusalOf(await restore(first))).toEqual({
        status: 400,
        code: 'FINANCE_RESTORE_TX_HASH_ALREADY_CONSUMED',
      })
    })

    it('two salaries race for it: one is paid, the other is refused', async () => {
      const hash = newTron()
      const ids = [await seedSalary(), await seedSalary()]
      const answers = await race(
        hash,
        ids.map((id) => () => pay(app.admin, id, { receiptExternalUrl: tronLink(hash) })),
      )
      expect(answers.filter((res) => res.status < 300)).toHaveLength(1)
      expect(await activeClaims(hash)).toHaveLength(1)
    })

    it('an income claims it, a second income and an expense get the mark', async () => {
      const hash = newTron()
      const income = await seedIncome(tronLink(hash))
      expect(await activeClaims(hash)).toEqual(claimOf(income, 'ADMIN_INCOME'))
      expect(await isMarked(income)).toBe(false)
      const { res, notes } = await adminIncome(app.manager, tronLink(hash))
      okay(res)
      const expense = randomUUID()
      await q(
        `INSERT INTO transactions (id, type, status, amount, currency, sender_id, period_month, tx_date, created_by, receipt_external_url)
         VALUES ($1, 'EXPENSE', 'PAID', 500, 'USDT', $2, '2026-12', now(), $2, $3)`,
        [expense, SENIOR, tronLink(hash)],
      )
      for (const id of [income, await incomeId(notes), expense]) {
        expect(await isMarked(id!)).toBe(true)
      }
      const paid = await pay(app.admin, await seedSalary(), { receiptExternalUrl: tronLink(hash) })
      expect(refusalOf(paid)).toEqual(CONSUMED)
    })

    it('a link with a cut hash is refused with nothing written', async () => {
      const cut = tronLink(newTron().slice(1))
      const { res, notes } = await adminIncome(app.admin, cut)
      expect(refusalOf(res)).toEqual(INVALID)
      expect(await incomeId(notes)).toBeUndefined()
      const salary = await seedSalary()
      expect(refusalOf(await pay(app.admin, salary, { receiptExternalUrl: cut }))).toEqual(INVALID)
      expect((await rowOf(salary)).status).toBe('PENDING')
    })

    it('a deleted row that never claimed it claims it on restore', async () => {
      const hash = newTron()
      const id = await seedIncome(PLAIN_LINK)
      await q(`UPDATE transactions SET receipt_external_url = $2, tx_hash = NULL WHERE id = $1`, [
        id,
        tronLink(hash),
      ])
      okay(await remove(id))
      okay(await restore(id))
      expect(await activeClaims(hash)).toEqual(claimOf(id, 'ADMIN_INCOME'))
    })

    it('the SQL condition finds it exactly where the code reads it', async () => {
      const hash = newTron()
      const shapes: [string | null, string | null][] = [
        [null, tronLink(hash)],
        [null, `HTTPS://WWW.TRONSCAN.ORG/#/TRANSACTION/${hash.toUpperCase()}`],
        [null, `https://me@tronscan.org:443/transaction/${hash}?lang=en`],
        [null, `https://tronscan.org/?u=%23%2Ftransaction%2F${hash}`],
        [null, tronLink(`0x${hash}`)],
        [null, `https://tronscan.org/${hash}`],
        [hash.toUpperCase(), null],
        [hash, PLAIN_LINK],
        // None of these names the Tron transfer.
        [null, tronLink(`${hash}a`)],
        [null, tronLink(`a${hash}`)],
        [null, `https://files.example.com/${hash}`],
        [null, `https://nottronscan.org/${hash}`],
        [null, `https://evil.example\\@tronscan.org/${hash}`],
        [null, `https://tronscan.org:x@evil.example/${hash}`],
        [null, linkOf(`0x${hash}`)],
        [`0x${hash}`, null],
      ]
      const named: string[] = []
      for (const [txHash, link] of shapes) {
        const id = await seedPayout()
        await q(`UPDATE transactions SET tx_hash = $2, receipt_external_url = $3 WHERE id = $1`, [
          id,
          txHash,
          link,
        ])
        if (namedTransferHash({ txHash, receiptExternalUrl: link }) === hash) named.push(id)
      }
      const found = await drizzle(app.pool, { schema: { transactions } })
        .select({ id: transactions.id })
        .from(transactions)
        .where(namesTransferIn([hash]))
      expect(found.map((row) => row.id).sort()).toEqual(named.sort())
      expect(named).toHaveLength(8)
    })
  })

  describe('a restore of a row that never claimed its transfer (#1688)', () => {
    /** Deleted rows as old code left them: a settled row with no claim. */
    async function deletedIncome(hash: string) {
      const id = await seedIncome(PLAIN_LINK)
      await q(`UPDATE transactions SET receipt_external_url = $2, tx_hash = NULL WHERE id = $1`, [
        id,
        linkOf(hash),
      ])
      okay(await remove(id))
      return id
    }
    async function deletedDeposit(hash: string) {
      const id = randomUUID()
      await q(
        `INSERT INTO transactions (id, type, status, amount, currency, sender_id, period_month, tx_date,
           created_by, tx_hash, idempotency_key, deleted_at)
         VALUES ($1, 'COMPANY_DEPOSIT', 'PAID', 100, 'USDT', $2, '2026-12', now(), $2, $3, $1, now())`,
        [id, SENIOR, hash],
      )
      return id
    }
    const SHAPES = [
      ['ADMIN_INCOME', deletedIncome],
      ['COMPANY_DEPOSIT', deletedDeposit],
    ] as const
    const isDeleted = async (id: string) =>
      (await q(`SELECT 1 FROM transactions WHERE id = $1 AND deleted_at IS NOT NULL`, [id]))
        .length === 1

    it.each(SHAPES)(
      '%s claims its transfer, or stays deleted if it is spent',
      async (type, seed) => {
        const hash = newHash()
        const id = await seed(hash)
        expect(await activeClaims(hash)).toEqual([])
        okay(await restore(id))
        expect(await activeClaims(hash)).toEqual(claimOf(id, type))

        const spent = newHash()
        const salary = await paidSalary(spent)
        const late = await seed(spent)
        expect(refusalOf(await restore(late))).toEqual(RESTORE_CONSUMED)
        expect(await isDeleted(late)).toBe(true)
        expect(await activeClaims(spent)).toEqual(claimOf(salary))
      },
    )

    it('a row that still holds its claim is restored by an upper-case id', async () => {
      const hash = newHash()
      const id = await seedIncome(linkOf(hash))
      okay(await remove(id))
      okay(await restore(id.toUpperCase()))
      expect(await activeClaims(hash)).toEqual(claimOf(id, 'ADMIN_INCOME'))
    })

    /** Old rows (#1688) carry the hash only in the receipt link. */
    const linkOnlySalary = async (hash: string): Promise<string> => {
      const id = await seedSalary()
      okay(await pay(app.admin, id, {}))
      await q(`UPDATE transactions SET receipt_external_url = $2 WHERE id = $1`, [id, linkOf(hash)])
      return id
    }

    it('of two paid salaries that share one unclaimed transfer, the first restored takes it', async () => {
      const hash = newHash()
      const [first, second] = [await linkOnlySalary(hash), await linkOnlySalary(hash)]
      for (const id of [first, second]) {
        okay(await app.call(app.admin, 'PATCH', url(id, '/admin-edit'), { notes: 'checked' }))
        okay(await remove(id))
      }
      okay(await restore(first))
      expect(await activeClaims(hash)).toEqual(claimOf(first))
      expect(refusalOf(await restore(second))).toEqual(RESTORE_CONSUMED)
      expect(await isDeleted(second)).toBe(true)
    })

    it('a link-only salary restored after a release holds its transfer again, whatever is in the trash', async () => {
      const hash = newHash()
      const [id, trashed] = [await linkOnlySalary(hash), await linkOnlySalary(hash)]
      okay(await remove(trashed))
      okay(await remove(id))
      okay(await restore(id))
      okay(await remove(id))
      okay(await release(hash))

      okay(await restore(id))

      expect(await activeClaims(hash)).toEqual(claimOf(id))
      expect(refusalOf(await confirm(await seedPayout(), hash))).toEqual(CONSUMED)
    })

    it('dropping the link of a salary that holds its transfer only by the link is journalled', async () => {
      const hash = newHash()
      const id = await linkOnlySalary(hash)
      const drop = () =>
        app.call(app.admin, 'PATCH', url(id, '/admin-edit'), {
          receiptExternalUrl: 'https://drive.example/receipt',
        })
      // Nobody claimed the transfer: nothing to journal.
      okay(await drop())
      expect(await droppedEntries(id)).toBe(0)

      await q(`UPDATE transactions SET receipt_external_url = $2 WHERE id = $1`, [id, linkOf(hash)])
      okay(await remove(id))
      okay(await restore(id))
      okay(await drop())
      expect(await droppedEntries(id)).toBe(1)
      expect(await activeClaims(hash)).toEqual(claimOf(id))
    })

    it.each([
      ['only by the link', false],
      ['by its recorded hash', true],
    ])(
      'a link to another transfer is journalled: the salary held the first one %s',
      async (_, recorded) => {
        const [first, second] = [newHash(), newHash()]
        const id = await linkOnlySalary(first)
        const pointAt = (hash: string) =>
          app.call(app.admin, 'PATCH', url(id, '/admin-edit'), { receiptExternalUrl: linkOf(hash) })
        if (recorded) await q(`UPDATE transactions SET tx_hash = $2 WHERE id = $1`, [id, first])
        okay(await remove(id))
        okay(await restore(id))
        expect(await activeClaims(first)).toEqual(claimOf(id))

        okay(await pointAt(second))

        expect(await activeClaims(first)).toEqual(claimOf(id))
        expect(await activeClaims(second)).toEqual(claimOf(id))
        const log = await q(
          `SELECT 1 FROM transaction_audit_log
         WHERE target_id = $1 AND action = 'RECEIPT_DROPPED_ONCHAIN_HASH'`,
          [id],
        )
        expect(log).toHaveLength(1)
      },
    )

    /** How one of those two gets its own link back: an ordinary admin edit is enough. */
    it('a corrected link claims its own transfer and leaves the shared one unclaimed', async () => {
      const shared = newHash()
      const own = newHash()
      const [right, wrong] = [await seedSalary(), await seedSalary()]
      for (const id of [right, wrong]) {
        okay(await pay(app.admin, id, {}))
        await q(`UPDATE transactions SET receipt_external_url = $2 WHERE id = $1`, [
          id,
          linkOf(shared),
        ])
      }
      // The whole request of the edit window, unchanged fields included.
      okay(
        await app.call(app.admin, 'PATCH', url(wrong, '/admin-edit'), {
          amount: 500,
          currency: 'USD',
          notes: null,
          receiptDocumentId: null,
          receiptExternalUrl: linkOf(own),
        }),
      )
      expect(await rowOf(wrong)).toEqual({
        status: 'PAID',
        tx_hash: own,
        receipt_external_url: linkOf(own),
      })
      expect(await activeClaims(own)).toEqual(claimOf(wrong))
      expect(await q(`SELECT 1 FROM consumed_tx_hashes WHERE tx_hash = $1`, [shared])).toEqual([])
      expect(await rowOf(right)).toMatchObject({ receipt_external_url: linkOf(shared) })
    })

    it('a link-only salary stays deleted once a payout has spent its transfer', async () => {
      const hash = newHash()
      const id = await linkOnlySalary(hash)
      okay(await remove(id))
      const payout = await seedPayout()
      okay(await confirm(payout, hash))
      expect(refusalOf(await restore(id))).toEqual(RESTORE_CONSUMED)
      expect(await isDeleted(id)).toBe(true)
      expect(await activeClaims(hash)).toEqual(claimOf(payout, 'PAYOUT'))
    })

    it('an income with a recorded but unclaimed hash is edited, deleted and restored', async () => {
      const hash = newHash()
      const id = await seedIncome(linkOf(hash))
      await q(`DELETE FROM consumed_tx_hashes WHERE reference_id = $1`, [id])
      okay(await app.call(app.admin, 'PATCH', url(id, '/admin-edit'), { notes: 'checked' }))
      okay(await remove(id))
      okay(await restore(id))
      expect(await activeClaims(hash)).toEqual(claimOf(id, 'ADMIN_INCOME'))
    })

    it.each(SHAPES)(
      '%s races a payout for one transfer: exactly one takes it',
      async (type, seed) => {
        const hash = newHash()
        const id = await seed(hash)
        const payout = await seedPayout()
        const [restored, confirmed] = await race(hash, [
          () => restore(id),
          () => confirm(payout, hash),
        ])
        const restoreWon = restored!.status < 300
        expect(confirmed!.status < 300).toBe(!restoreWon)
        expect(refusalOf(restoreWon ? confirmed! : restored!)).toEqual(
          restoreWon ? CONSUMED : RESTORE_CONSUMED,
        )
        expect(await isDeleted(id)).toBe(!restoreWon)
        expect(await activeClaims(hash)).toEqual(
          restoreWon ? claimOf(id, type) : claimOf(payout, 'PAYOUT'),
        )
      },
    )
  })

  describe('who holds the hash (criteria 7 and 18)', () => {
    it('inspect reports a deleted salary as deleted, not settled, crediting nothing', async () => {
      const hash = newHash()
      const id = await paidSalary(hash)
      const live = okay(await inspect(hash)).body
      expect(live).toMatchObject({
        claimed: true,
        purpose: 'SALARY',
        referent: { exists: true, settled: true, deletedAt: null, type: 'SALARY' },
      })
      okay(await remove(id))
      expect(okay(await inspect(hash)).body).toMatchObject({
        claimed: true,
        referent: {
          exists: true,
          settled: false,
          creditsCompanyAccount: false,
          deletedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
          type: 'SALARY',
        },
      })
    })

    it('a claim is found by its value after the income moved to another receipt', async () => {
      const [old, next] = [newHash(), newHash()]
      const id = await seedIncome(linkOf(old))
      okay(await attach(app.admin, id, linkOf(next)))
      expect((await rowOf(id)).tx_hash).toBe(next)
      expect(okay(await inspect(old)).body).toMatchObject({
        claimed: true,
        purpose: 'ADMIN_INCOME',
        referenceId: id,
        referent: { exists: true, type: 'ADMIN_INCOME', deletedAt: null },
      })
      // Another income may name it (#1721); the claim stays where it is.
      await seedIncome(linkOf(old))
      expect(await activeClaims(old)).toEqual(claimOf(id, 'ADMIN_INCOME'))
    })

    it('a deleted holder is named to an ADMIN; a MANAGER gets the generic answer, same shape', async () => {
      const [live, deleted] = [newHash(), newHash()]
      await paidSalary(live)
      okay(await remove(await paidSalary(deleted)))

      const viaSalary = async (who: Session, hash: string) =>
        pay(who, await seedSalary(), { receiptExternalUrl: linkOf(hash) })
      const viaIncome = async (who: Session, hash: string) =>
        (await adminIncome(who, linkOf(hash))).res
      for (const act of [viaSalary, viaIncome]) {
        expect(refusalOf(await act(app.admin, live))).toEqual(CONSUMED)
        expect(refusalOf(await act(app.admin, deleted))).toEqual(HELD_BY_DELETED)
        const [aboutLive, aboutDeleted] = [
          await act(app.manager, live),
          await act(app.manager, deleted),
        ]
        expect(refusalOf(aboutDeleted)).toEqual(CONSUMED)
        expect(aboutDeleted).toEqual(aboutLive)
      }
      expect(refusalOf(await confirm(await seedPayout(), deleted))).toEqual(HELD_BY_DELETED)
    })
  })

  it('a reclaim after a release is logged once, and a refused one is not logged (criterion 19)', async () => {
    const { Logger } = requireFromApi<{ Logger: { prototype: { warn(m: string): void } } }>(
      '@nestjs/common',
    )
    const warn = vi.spyOn(Logger.prototype, 'warn')
    try {
      const hash = newHash()
      const logged = () =>
        warn.mock.calls.filter(([m]) => String(m).includes('previously RELEASED hash')).length
      const id = await paidSalary(hash)
      okay(await remove(id))
      okay(await release(hash))
      const before = logged()

      const next = await paidSalary(hash)
      expect(logged() - before).toBe(1)
      const journal = await q(
        `SELECT 1 FROM transaction_audit_log
         WHERE target_id = $1 AND action = 'ONCHAIN_HASH_RECLAIMED_AFTER_RELEASE'`,
        [next],
      )
      expect(journal).toHaveLength(1)

      expect(refusalOf(await pay(app.admin, await seedSalary(), { txHash: hash }))).toEqual(
        CONSUMED,
      )
      expect(logged() - before).toBe(1)
    } finally {
      warn.mockRestore()
    }
  })
})
