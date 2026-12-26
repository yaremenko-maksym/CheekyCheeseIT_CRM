import { describe, expect, it } from 'vitest'
import { createContractTemplateSchema } from '@crm/shared'
import { MANAGER_CONTRACT } from './contract-manager'

// The variables `buildContractVariableMap` fills from the user, the company and the date
// (contract-rendering.ts). Written out by hand so the check does not reuse the code it guards.
const RENDERER_KEYS = [
  'employeeName',
  'employeeEmail',
  'role',
  'onboardingDate',
  'walletUsdt',
  'bankUahFop',
  'preferredMethod',
  'requisites',
  'salary',
  'salaryCurrency',
  'sharePercent',
  'companySharePercent',
  'rnokpp',
  'phone',
  'registrationAddress',
  'companyName',
  'companyLegalName',
  'companyAddress',
  'companyCountry',
  'companyRegNumber',
  'companyVat',
  'companyBank',
  'companyAuthorityBasis',
]

const placeholders = (body: string) =>
  [...new Set([...body.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!))].sort()

describe('MANAGER_CONTRACT seed template', () => {
  it('every placeholder is a renderer variable or one of its custom variables', () => {
    const custom = MANAGER_CONTRACT.customVariables.map((v) => v.key)
    const unknown = placeholders(MANAGER_CONTRACT.bodyMarkdown).filter(
      (k) => !RENDERER_KEYS.includes(k) && !custom.includes(k),
    )
    expect(unknown).toEqual([])
  })

  it('declares the 19 custom variables of the draft, each used in the body', () => {
    const custom = MANAGER_CONTRACT.customVariables.map((v) => v.key).sort()
    expect(custom).toEqual([
      'companyEmail',
      'confidentialityTermYears',
      'disputeForum',
      'finalSettlementDays',
      'forceMajeureDays',
      'fundsReturnDays',
      'governingLaw',
      'handoverDays',
      'incidentNoticeHours',
      'languagePriority',
      'liabilityPeriodMonths',
      'managerSharePercent',
      'nonSolicitMonths',
      'paymentDays',
      'privacyNoticeRef',
      'returnDays',
      'salaryCurrency',
      'statementObjectionDays',
      'terminationNoticeDays',
    ])
    const used = placeholders(MANAGER_CONTRACT.bodyMarkdown)
    expect(custom.filter((k) => !used.includes(k))).toEqual([])
  })

  it('keeps the stub defaults, inventing no share, e-mail or privacy link', () => {
    const byKey = Object.fromEntries(
      MANAGER_CONTRACT.customVariables.map((v) => [v.key, v.defaultValue]),
    )
    // Started from the variable list of docs/legal/contract-drafts/contract-manager.md; review round 1 (PR #1549) added privacyNoticeRef and confidentialityTermYears, so the draft lags (follow-up).
    expect(byKey).toEqual({
      managerSharePercent: '[ВПИШИ: число]',
      statementObjectionDays: '10',
      paymentDays: '10',
      incidentNoticeHours: '24',
      fundsReturnDays: '3',
      returnDays: '5',
      terminationNoticeDays: '30',
      handoverDays: '14',
      finalSettlementDays: '30',
      confidentialityTermYears: '3',
      nonSolicitMonths: '6',
      forceMajeureDays: '5',
      liabilityPeriodMonths: '6',
      salaryCurrency: 'USD',
      companyEmail: '[ВПИШИ: e-mail]',
      languagePriority: 'українська',
      governingLaw: 'право України',
      disputeForum: 'суд за місцезнаходженням Виконавця',
      privacyNoticeRef: '[ВПИШИ: посилання на повідомлення про приватність / Угоду користувача]',
    })
  })

  it('carries no review markers, no AI-draft banner and no review notes', () => {
    const body = MANAGER_CONTRACT.bodyMarkdown
    expect(body).not.toMatch(/\[R\d+\]/)
    expect(body).not.toContain('REVIEW NOTES')
    expect(body).not.toContain('AI-черновик')
    // Every `[ВПИШИ` stub is a custom variable ADMIN fills, never literal body text.
    expect(body).not.toContain('[ВПИШИ')
    expect(body.startsWith('# ДОГОВІР ПРО НАДАННЯ ПОСЛУГ З УПРАВЛІННЯ КОМАНДАМИ')).toBe(true)
  })

  it('is accepted by the template publish schema with targetRole MANAGER', () => {
    const parsed = createContractTemplateSchema.parse({
      targetRole: 'MANAGER',
      ...MANAGER_CONTRACT,
    })
    expect(parsed.targetRole).toBe('MANAGER')
    expect(parsed.customVariables).toHaveLength(19)
  })
})
