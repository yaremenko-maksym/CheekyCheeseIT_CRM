import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'
import { HR_CONTRACT } from '../database/seed-templates/contract-hr'
import { MANAGER_CONTRACT } from '../database/seed-templates/contract-manager'
import type { ContractPdfService } from '../contracts/contract-pdf.service'
import { requireCompiled } from '../test/__test-helpers__/compiled-api'

/**
 * The MANAGER onboarding path over the real app (manager-role plan, contract PR): ADMIN publishes
 * the MANAGER template, prepares his personal contract from it, the MANAGER signs and accepts the
 * ToS, and only then does `OnboardingGuard` stop answering `ONBOARDING_REQUIRED`.
 *
 * The harness seeds an onboarded MANAGER (a SIGNED `employee_contracts` row and a ToS
 * acceptance, no `signed_contracts` row); this spec deletes both first and gives him a legal
 * name, which signing needs.
 */

const NS = 'b2a1000c-000c'
const LEGAL_NAME = 'Тестовий Менеджер Онбордингович'
/** A gated route he may use once onboarded: his own signed contracts. */
const PROBE = '/api/contracts/me'

/** The ADMIN-facing label the template declares for a custom variable. */
const labelOf = (key: string) => MANAGER_CONTRACT.customVariables.find((v) => v.key === key)!.label

const isOnboardingBlock = (body: unknown) =>
  JSON.stringify(body ?? '').includes('ONBOARDING_REQUIRED')

describe.skipIf(!hasDatabaseUrl())('MANAGER onboarding: contract from the MANAGER template', () => {
  let app: ManagerDenyApp
  let publishedTemplateId: string | null = null
  let previousActiveTemplateId: string | null = null
  let insertedTosId: string | null = null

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
    // Not onboarded: delete the harness's ToS acceptance and SIGNED employee contract.
    await app.pool.query(`DELETE FROM tos_acceptances WHERE user_id = $1`, [app.manager.id])
    await app.pool.query(`DELETE FROM employee_contracts WHERE user_id = $1`, [app.manager.id])
    await app.pool.query(`UPDATE users SET legal_full_name = $2 WHERE id = $1`, [
      app.manager.id,
      LEGAL_NAME,
    ])
    const active = await app.pool.query<{ id: string }>(
      `SELECT id FROM contract_templates WHERE target_role = 'MANAGER' AND is_active`,
    )
    previousActiveTemplateId = active.rows[0]?.id ?? null
    const tos = await app.pool.query(`SELECT 1 FROM tos_versions WHERE is_active`)
    if (tos.rowCount === 0) {
      const inserted = await app.pool.query<{ id: string }>(
        `INSERT INTO tos_versions (version, body_markdown, is_active, created_by_user_id)
         VALUES (900000 + (random() * 99999)::int, 'manager onboarding spec ToS', true, $1)
         RETURNING id`,
        [app.admin.id],
      )
      insertedTosId = inserted.rows[0]!.id
    }
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('without a signed contract a gated route answers 403 ONBOARDING_REQUIRED', async () => {
    const res = await app.call(app.manager, 'GET', PROBE)
    expect(res.status).toBe(403)
    expect(isOnboardingBlock(res.body)).toBe(true)
    const status = await app.call(app.manager, 'GET', '/api/onboarding/status')
    expect(status.status).toBe(200)
    expect(status.body).toMatchObject({ requiresContract: true, contractReady: false })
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

  it('ADMIN prepares his personal contract from the MANAGER template and marks it ready', async () => {
    const draft = await app.call(app.admin, 'GET', `/api/users/${app.manager.id}/contract`)
    expect(draft.status).toBe(200)
    expect(draft.body).toMatchObject({
      sourceTemplateId: publishedTemplateId,
      status: 'DRAFT',
      bodyMarkdown: MANAGER_CONTRACT.bodyMarkdown,
    })
    // the admin fill form saves the effective value of every variable (default unless edited)
    const defaults = Object.fromEntries(
      MANAGER_CONTRACT.customVariables.map((v) => [v.key, v.defaultValue ?? '']),
    )
    const saveValues = (customValues: Record<string, string>) =>
      app.call(app.admin, 'PATCH', `/api/users/${app.manager.id}/contract/custom-values`, {
        customValues,
      })

    const markReady = () =>
      app.call(app.admin, 'POST', `/api/users/${app.manager.id}/contract/ready`)

    // QA-HIGH-1: the toolbar path — mark-ready with no custom value saved — is refused, every
    // declared field named by its label (the preview leaves these tokens unresolved too).
    const toolbar = await markReady()
    expect(toolbar.status).toBe(400)
    expect(toolbar.body).toMatchObject({
      code: 'CONTRACT_UNFILLED_PLACEHOLDER',
    })
    // QA-LOW-1: nothing saved — "save the fill form first", 5 labels listed, the other 13 of
    // the 18 declared fields counted, so the toast stays small.
    const toolbarParams = (toolbar.body as { params: { fields: string; more: number } }).params
    expect(toolbar.body).toMatchObject({ params: { unsaved: 'yes', more: 13 } })
    expect(toolbarParams.fields.split('», «')).toHaveLength(5)
    expect(toolbarParams.fields).toContain(`«${labelOf('confidentialityTermYears')}»`)
    expect(toolbarParams.fields).not.toContain('{{')

    // CR-M-1 / SO-1: with the template defaults the `[ВПИШИ` stubs are still there — refused,
    // CR2-M-1: by label, never by internal key.
    expect((await saveValues(defaults)).status).toBe(200)
    const refused = await markReady()
    expect(refused.status).toBe(400)
    expect(refused.body).toMatchObject({
      code: 'CONTRACT_UNFILLED_PLACEHOLDER',
      params: {
        fields: ['companyEmail', 'managerSharePercent', 'privacyNoticeRef']
          .map((key) => `«${labelOf(key)}»`)
          .join(', '),
        more: 0,
        // the defaults were saved; these three hold `[ВПИШИ` stubs — saving again would not help
        unsaved: 'no',
      },
    })
    const stillDraft = await app.call(app.admin, 'GET', `/api/users/${app.manager.id}/contract`)
    expect((stillDraft.body as { status: string }).status).toBe('DRAFT')

    const filled = await saveValues({
      ...defaults,
      managerSharePercent: '17',
      companyEmail: 'notices@company.test',
      privacyNoticeRef: 'https://company.test/privacy',
    })
    expect(filled.status).toBe(200)
    const ready = await app.call(app.admin, 'POST', `/api/users/${app.manager.id}/contract/ready`)
    expect([200, 201]).toContain(ready.status)
    const status = await app.call(app.manager, 'GET', '/api/onboarding/status')
    expect(status.body).toMatchObject({ requiresContract: true, contractReady: true })

    // CR-L-4 (owner 2026-11-30): the signer's pre-sign PDF is the text sign will snapshot —
    // saved custom values in, no literal `{{key}}` left.
    // The app runs from the compiled API, so the provider class comes from there too.
    const { ContractPdfService: CompiledPdf } = requireCompiled<{
      ContractPdfService: abstract new (...args: never[]) => ContractPdfService
    }>('contracts/contract-pdf.service')
    // The PDF bytes are not under test (fonts live outside the compiled cache): capture the text.
    const pdf = vi
      .spyOn(app.get(CompiledPdf), 'generateContractPdf')
      .mockResolvedValue({ pdfBuffer: Buffer.from('%PDF-1.4'), sha256Hash: 'x' })
    try {
      const preview = await app.call(app.manager, 'GET', '/api/onboarding/contract/pdf')
      expect(preview.status).toBe(200)
      const text = pdf.mock.calls[0]![0].bodyMarkdown
      expect(text).toContain('notices@company.test')
      expect(text).toContain('https://company.test/privacy')
      expect(text).not.toContain('{{')
    } finally {
      pdf.mockRestore()
    }
  })

  it('the MANAGER signs and accepts the ToS; the gated route then answers him', async () => {
    // SO2-M-1 / SO2-L: a READY contract whose values were lost (e.g. one made ready before this
    // guard) is refused at sign with 409, and nothing is written.
    const saved = await app.pool.query<{ custom_values: unknown }>(
      `SELECT custom_values FROM employee_contracts WHERE user_id = $1 AND status = 'READY_TO_SIGN'`,
      [app.manager.id],
    )
    expect(saved.rows).toHaveLength(1)
    await app.pool.query(
      `UPDATE employee_contracts SET custom_values = '{}'::jsonb WHERE user_id = $1`,
      [app.manager.id],
    )
    const refusedSign = await app.call(app.manager, 'POST', '/api/contracts/sign', {})
    expect(refusedSign.status).toBe(409)
    expect(refusedSign.body).toMatchObject({ code: 'CONTRACT_NOT_READY' })
    const none = await app.pool.query(`SELECT 1 FROM signed_contracts WHERE user_id = $1`, [
      app.manager.id,
    ])
    expect(none.rowCount).toBe(0)
    await app.pool.query(`UPDATE employee_contracts SET custom_values = $2 WHERE user_id = $1`, [
      app.manager.id,
      JSON.stringify(saved.rows[0]!.custom_values),
    ])

    const sign = await app.call(app.manager, 'POST', '/api/contracts/sign', {})
    expect([200, 201]).toContain(sign.status)
    const signed = await app.pool.query<{ body_markdown_snapshot: string; template_id: string }>(
      `SELECT body_markdown_snapshot, template_id FROM signed_contracts WHERE user_id = $1`,
      [app.manager.id],
    )
    expect(signed.rows).toHaveLength(1)
    expect(signed.rows[0]!.template_id).toBe(publishedTemplateId)
    const snapshot = signed.rows[0]!.body_markdown_snapshot
    expect(snapshot).toContain('Роль / Role: Manager')
    expect(snapshot).toContain(LEGAL_NAME)
    expect(snapshot).toContain('notices@company.test')
    expect(snapshot).toContain('https://company.test/privacy')
    expect(snapshot).not.toContain('[ВПИШИ')
    expect([...new Set(snapshot.match(/\{\{\w+\}\}/g) ?? [])]).toEqual([])

    // still blocked until the ToS is accepted
    const between = await app.call(app.manager, 'GET', PROBE)
    expect(between.status).toBe(403)
    expect(isOnboardingBlock(between.body)).toBe(true)

    const tos = await app.call(app.manager, 'POST', '/api/tos/accept')
    expect(tos.status).toBe(200)

    const status = await app.call(app.manager, 'GET', '/api/onboarding/status')
    expect(status.body).toMatchObject({ requiresContract: false, requiresTos: false })
    const after = await app.call(app.manager, 'GET', PROBE)
    expect(after.status).toBe(200)
    expect(JSON.stringify(after.body)).toContain(LEGAL_NAME)
    // onboarded, his own employee contract answers him; another user's is refused by the handler
    const own = await app.call(app.manager, 'GET', `/api/users/${app.manager.id}/contract`)
    expect(own.status).toBe(200)
    expect((own.body as { status: string }).status).toBe('SIGNED')
    const foreign = await app.call(app.manager, 'GET', `/api/users/${app.admin.id}/contract`)
    expect(foreign.status).toBe(403)
    expect(isOnboardingBlock(foreign.body)).toBe(false)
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
    try {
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
    }
  })
})
