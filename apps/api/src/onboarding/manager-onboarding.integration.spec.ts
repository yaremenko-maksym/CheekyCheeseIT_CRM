import { drizzle } from 'drizzle-orm/node-postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  keepCompanyDetails,
  storeCompanyDetails,
  TEST_COMPANY_DETAILS,
} from '../contracts/__test-helpers__/company-details-row'
import * as schema from '../database/schema'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'
import { HR_CONTRACT } from '../database/seed-templates/contract-hr'
import { MANAGER_CONTRACT } from '../database/seed-templates/contract-manager'

/**
 * The MANAGER onboarding path over the real app. Owner decision 2026-12-09: a MANAGER needs no
 * employee contract. He only accepts the ToS, and then `OnboardingGuard` stops answering
 * `ONBOARDING_REQUIRED`; the ADMIN cannot create a personal contract for him (400).
 *
 * The harness seeds an onboarded MANAGER (a ToS acceptance, no contract of any kind); this spec
 * deletes the acceptance first.
 */

const NS = 'b2a1000c-000c'
/** A gated route he may use once onboarded: his own signed contracts. */
const PROBE = '/api/contracts/me'

const isOnboardingBlock = (body: unknown) =>
  JSON.stringify(body ?? '').includes('ONBOARDING_REQUIRED')

describe.skipIf(!hasDatabaseUrl())('MANAGER onboarding: ToS only, no employee contract', () => {
  let app: ManagerDenyApp
  let publishedTemplateId: string | null = null
  let previousActiveTemplateId: string | null = null
  let insertedTosId: string | null = null
  let activeTosId: string

  async function cleanup() {
    await app.pool.query(`DELETE FROM signed_contracts WHERE user_id = $1`, [app.manager.id])
    await app.pool.query(`DELETE FROM tos_acceptances WHERE user_id = $1`, [app.manager.id])
    await app.pool.query(`DELETE FROM employee_contracts WHERE user_id = $1`, [app.manager.id])
    if (publishedTemplateId) {
      await app.pool.query(`DELETE FROM contract_templates WHERE id = $1`, [publishedTemplateId])
    }
    if (previousActiveTemplateId) {
      await app.pool.query(`UPDATE contract_templates SET is_active = true WHERE id = $1`, [
        previousActiveTemplateId,
      ])
    }
    if (insertedTosId) {
      await app.pool.query(`DELETE FROM tos_versions WHERE id = $1`, [insertedTosId])
    }
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    // Not onboarded: delete the harness's ToS acceptance (it seeds no employee contract).
    await app.pool.query(`DELETE FROM tos_acceptances WHERE user_id = $1`, [app.manager.id])
    const active = await app.pool.query<{ id: string }>(
      `SELECT id FROM contract_templates WHERE target_role = 'MANAGER' AND is_active`,
    )
    previousActiveTemplateId = active.rows[0]?.id ?? null
    const tos = await app.pool.query<{ id: string }>(`SELECT id FROM tos_versions WHERE is_active`)
    if (tos.rowCount === 0) {
      const inserted = await app.pool.query<{ id: string }>(
        `INSERT INTO tos_versions (version, body_markdown, is_active, created_by_user_id)
         VALUES (900000 + (random() * 99999)::int, 'manager onboarding spec ToS', true, $1)
         RETURNING id`,
        [app.admin.id],
      )
      insertedTosId = inserted.rows[0]!.id
    }
    activeTosId = insertedTosId ?? tos.rows[0]!.id
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('without the ToS a gated route answers 403 ONBOARDING_REQUIRED for the ToS only', async () => {
    const res = await app.call(app.manager, 'GET', PROBE)
    expect(res.status).toBe(403)
    // SO-4 / CR-L-2: the real body shape, not a substring: the ToS is the only missing step.
    expect(res.body).toMatchObject({ error: 'ONBOARDING_REQUIRED' })
    expect((res.body as { missing?: unknown }).missing).toEqual(['tos'])
    const status = await app.call(app.manager, 'GET', '/api/onboarding/status')
    expect(status.status).toBe(200)
    expect(status.body).toMatchObject({
      requiresContract: false,
      contractReady: false,
      contractTemplate: null,
      requiresTos: true,
    })
  })

  it('ADMIN publishes the MANAGER template; the MANAGER reads his own role template only', async () => {
    const published = await app.call(app.admin, 'POST', '/api/contracts/templates', {
      targetRole: 'MANAGER',
      bodyMarkdown: MANAGER_CONTRACT.bodyMarkdown,
      customVariables: MANAGER_CONTRACT.customVariables,
    })
    expect(published.status).toBe(201)
    const row = published.body as { id: string; targetRole: string; isActive: boolean }
    expect(row).toMatchObject({ targetRole: 'MANAGER', isActive: true })
    publishedTemplateId = row.id

    const own = await app.call(app.manager, 'GET', '/api/contracts/templates/current/MANAGER')
    expect(own.status).toBe(200)
    expect((own.body as { id: string }).id).toBe(publishedTemplateId)
    // foreign role refused by the handler (the path is onboarding-exempt, so not the guard)
    const foreign = await app.call(app.manager, 'GET', '/api/contracts/templates/current/SENIOR')
    expect(foreign.status).toBe(403)
    expect(isOnboardingBlock(foreign.body)).toBe(false)
  })

  // Owner decision 2026-12-09: a MANAGER needs no employee contract. Even with an active
  // MANAGER template (published above) the ADMIN cannot create or prepare one for him.
  it('ADMIN cannot create a personal contract for a MANAGER: 400 CONTRACT_MANAGER_NOT_ALLOWED', async () => {
    const created = await app.call(app.admin, 'GET', `/api/users/${app.manager.id}/contract`)
    expect(created.status).toBe(400)
    expect(created.body).toMatchObject({ code: 'CONTRACT_MANAGER_NOT_ALLOWED' })
    const rows = await app.pool.query(`SELECT 1 FROM employee_contracts WHERE user_id = $1`, [
      app.manager.id,
    ])
    expect(rows.rowCount).toBe(0)
  })

  it('the MANAGER accepts the ToS with no contract; the gated route then answers him', async () => {
    const tos = await app.call(app.manager, 'POST', '/api/tos/accept', {
      userId: app.manager.id,
      tosVersionId: activeTosId,
    })
    expect(tos.status).toBe(200)
    const status = await app.call(app.manager, 'GET', '/api/onboarding/status')
    expect(status.body).toMatchObject({ requiresContract: false, requiresTos: false })
    const after = await app.call(app.manager, 'GET', PROBE)
    expect(after.status).toBe(200)
    expect(isOnboardingBlock(after.body)).toBe(false)
  })

  // Control: the exemption is MANAGER-only. A JUNIOR with the ToS accepted and no contract
  // is still blocked for the contract.
  it('a JUNIOR with the ToS accepted and no contract still gets 403 ONBOARDING_REQUIRED', async () => {
    const junior = {
      id: nsId(NS, 0x51),
      email: `${nsId(NS, 0x51)}@deny.test`,
      role: 'JUNIOR' as const,
    }
    try {
      await app.pool.query(
        `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'Onboarding spec JUNIOR', 'JUNIOR')`,
        [junior.id, junior.email],
      )
      const tos = await app.call(junior, 'POST', '/api/tos/accept', {
        userId: junior.id,
        tosVersionId: activeTosId,
      })
      expect(tos.status).toBe(200)
      const res = await app.call(junior, 'GET', PROBE)
      expect(res.status).toBe(403)
      expect(isOnboardingBlock(res.body)).toBe(true)
      expect(JSON.stringify(res.body)).toContain('contract')
      const status = await app.call(junior, 'GET', '/api/onboarding/status')
      expect(status.body).toMatchObject({ requiresContract: true, requiresTos: false })
    } finally {
      await app.pool.query(`DELETE FROM tos_acceptances WHERE user_id = $1`, [junior.id])
      await app.pool.query(`DELETE FROM users WHERE id = $1`, [junior.id])
    }
  })

  // SO-3: onboarded, so a refusal here is the ADMIN-only role gate, not the onboarding block.
  it('an onboarded MANAGER cannot publish a MANAGER template', async () => {
    const res = await app.call(app.manager, 'POST', '/api/contracts/templates', {
      targetRole: 'MANAGER',
      bodyMarkdown: MANAGER_CONTRACT.bodyMarkdown,
      customVariables: MANAGER_CONTRACT.customVariables,
    })
    expect(res.status).toBe(403)
    expect(res.body).toMatchObject({ code: 'FORBIDDEN_INSUFFICIENT_ROLE' })
    const active = await app.pool.query<{ id: string }>(
      `SELECT id FROM contract_templates WHERE target_role = 'MANAGER' AND is_active`,
    )
    expect(active.rows.map((r) => r.id)).toEqual([publishedTemplateId])
  })

  // QA-HIGH-1 applies to every role: an HR draft with no custom value saved is refused too.
  // The HR template row is inserted INACTIVE, so no other spec's active template changes.
  it('the toolbar path is refused for an HR contract, and allowed once the fill form saves', async () => {
    const hrId = nsId(NS, 0x50)
    let hrTemplateId: string | null = null
    // The HR text uses company fields that are blank until an ADMIN fills them.
    const db = drizzle(app.pool, { schema })
    const restoreCompanyDetails = await keepCompanyDetails(db)
    try {
      await storeCompanyDetails(db, TEST_COMPANY_DETAILS)
      await app.pool.query(
        `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'Onboarding spec HR', 'HR')`,
        [hrId, `${hrId}@deny.test`],
      )
      const tmpl = await app.pool.query<{ id: string }>(
        `INSERT INTO contract_templates
           (target_role, version, body_markdown, is_active, created_by_user_id, custom_variables)
         VALUES ('HR', 900000 + (random() * 99999)::int, $1, false, $2, $3::jsonb)
         RETURNING id`,
        [HR_CONTRACT.bodyMarkdown, app.admin.id, JSON.stringify(HR_CONTRACT.customVariables)],
      )
      hrTemplateId = tmpl.rows[0]!.id
      await app.pool.query(
        `INSERT INTO employee_contracts (user_id, source_template_id, body_markdown, status, created_by_user_id)
         VALUES ($1, $2, $3, 'DRAFT', $4)`,
        [hrId, hrTemplateId, HR_CONTRACT.bodyMarkdown, app.admin.id],
      )

      const toolbar = await app.call(app.admin, 'POST', `/api/users/${hrId}/contract/ready`)
      expect(toolbar.status).toBe(400)
      const hrLabel = (key: string) => HR_CONTRACT.customVariables.find((v) => v.key === key)!.label
      expect(toolbar.body).toMatchObject({
        code: 'CONTRACT_UNFILLED_PLACEHOLDER',
        params: { fields: expect.stringContaining(hrLabel('governingLaw')) },
      })

      const defaults = Object.fromEntries(
        HR_CONTRACT.customVariables.map((v) => [v.key, v.defaultValue]),
      )
      const saved = await app.call(
        app.admin,
        'PATCH',
        `/api/users/${hrId}/contract/custom-values`,
        {
          customValues: defaults,
        },
      )
      expect(saved.status).toBe(200)
      const ready = await app.call(app.admin, 'POST', `/api/users/${hrId}/contract/ready`)
      expect([200, 201]).toContain(ready.status)
    } finally {
      await app.pool.query(`DELETE FROM notifications WHERE user_id = $1`, [hrId])
      await app.pool.query(`DELETE FROM employee_contracts WHERE user_id = $1`, [hrId])
      if (hrTemplateId) {
        await app.pool.query(`DELETE FROM contract_templates WHERE id = $1`, [hrTemplateId])
      }
      await app.pool.query(`DELETE FROM users WHERE id = $1`, [hrId])
      await restoreCompanyDetails()
    }
  })
})
