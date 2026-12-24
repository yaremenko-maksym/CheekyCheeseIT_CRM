/**
 * The variables list of a contract (`GET /api/users/:id/contract/variables`): every {{token}}
 * of the body with its source, label, resolved value and empty flag.
 * `EmployeeContractsService.getContractVariables` finds the contract and documents the response.
 */

import { HttpStatus } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type {
  ContractVariableInfo,
  ContractVariableSource,
  ContractVariablesResponse,
  CustomVariable,
  Locale,
  SessionUser,
} from '@crm/shared'
import { COMPANY_DETAIL_KEYS, CONTRACT_VARIABLE_DESCRIPTIONS, createI18n } from '@crm/shared'
import { apiError } from '../common/api-error'
import type { DatabaseService } from '../database/database.service'
import { contractTemplates } from '../database/schema'
import type { EmployeeContract } from '../database/schema'
import { companyDetailsForContract } from './company-details.store'
import { HARD_LINE_BREAK, buildContractVariableMap } from './contract-rendering'
import { contractUserFor } from './manager-contract-access'

/** `viewer` decides which requisites and company values are shown, `viewerLocale` the labels. */
export async function readContractVariables(
  db: DatabaseService['db'],
  contract: EmployeeContract,
  userId: string,
  viewer: Pick<SessionUser, 'id' | 'role'>,
  viewerLocale: Locale,
): Promise<ContractVariablesResponse> {
  // Load user row for value resolution
  const row = await db.query.users.findFirst({
    where: (tbl, { eq: eqOp }) => eqOp(tbl.id, userId),
  })
  if (!row) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
  const user = contractUserFor(row, viewer) // manager-role plan PR 3b: requisites withheld

  // Load template for customVariables definition
  const [templateRow] = await db
    .select({ customVariables: contractTemplates.customVariables })
    .from(contractTemplates)
    .where(eq(contractTemplates.id, contract.sourceTemplateId))
    .limit(1)

  const templateCustomVars: CustomVariable[] =
    (templateRow?.customVariables as CustomVariable[] | null) ?? []

  // Build a set of known custom keys from the template
  const customKeySet = new Set(templateCustomVars.map((cv) => cv.key))

  // Classify each known system variable's source
  const USER_KEYS = new Set<string>([
    'employeeName',
    'employeeEmail',
    'role',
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
  ])
  const COMPANY_KEYS = new Set<string>(COMPANY_DETAIL_KEYS)
  const AUTO_KEYS = new Set<string>(['onboardingDate'])

  // Helper: determine whether a user-sourced variable value is empty
  const resolveUserFieldEmpty = (key: string): boolean => {
    switch (key) {
      case 'employeeName':
        return !(user.legalFullName?.trim() || user.displayName)
      case 'employeeEmail':
        return !user.email
      case 'role':
        return !user.role
      case 'walletUsdt':
        return !user.walletUsdtErc20?.trim()
      case 'bankUahFop':
        return !(
          user.bankUahRecipient?.trim() ||
          user.bankUahIban?.trim() ||
          user.bankUahRnokpp?.trim() ||
          user.bankUahBankName?.trim()
        )
      case 'preferredMethod':
        return !user.paymentMethod
      case 'requisites': {
        if (user.paymentMethod === 'USDT_ERC20') return !user.walletUsdtErc20?.trim()
        if (user.paymentMethod === 'BANK_UAH_FOP')
          return !(
            user.bankUahRecipient?.trim() ||
            user.bankUahIban?.trim() ||
            user.bankUahRnokpp?.trim() ||
            user.bankUahBankName?.trim()
          )
        return true
      }
      case 'salary':
        return user.monthlySalary == null || String(user.monthlySalary).trim() === ''
      case 'salaryCurrency':
        return !user.salaryCurrency
      case 'sharePercent':
      case 'companySharePercent':
        // For SENIOR/DROP: empty only when the share value is missing.
        // For other roles (HR, JUNIOR): sharePercent is not
        // applicable — it should never block the "mark ready" gate even if
        // the token was accidentally inserted in a template for that role.
        // Stryker disable next-line ConditionalExpression,StringLiteral: without this line a SENIOR gets the same false from the last return
        if (user.role === 'SENIOR') return false
        if (user.role === 'DROP') return user.dropSharePercent == null
        return false
      case 'rnokpp':
        return !user.bankUahRnokpp?.trim()
      case 'phone':
        return !user.phone?.trim()
      case 'registrationAddress':
        return !user.registrationAddress?.trim()
      // Stryker disable next-line ConditionalExpression: every key of USER_KEYS has its own case above
      default:
        // Stryker disable next-line BooleanLiteral: every key of USER_KEYS has its own case above
        return false
    }
  }

  // Extract all {{token}} keys from the contract body (deduplicated, order of first appearance)
  const tokenRegex = /\{\{([a-zA-Z0-9_]+)\}\}/g
  const seenKeys = new Set<string>()
  const orderedKeys: string[] = []
  let match: RegExpExecArray | null
  while ((match = tokenRegex.exec(contract.bodyMarkdown)) !== null) {
    const k = match[1]
    if (k && !seenKeys.has(k)) {
      seenKeys.add(k)
      orderedKeys.push(k)
    }
  }

  const savedCustomValues = (contract.customValues as Record<string, string> | null) ?? {}

  // Build the full resolved variable map using the shared helper — this is the
  // same logic used by renderContractTemplate / PDF generation, so the values
  // shown in the list are byte-for-byte identical to what ends up in the PDF.
  // We pass `new Date()` for onboardingDate because the contract hasn't been
  // signed yet; the value is shown as a preview (not stored).
  const company = await companyDetailsForContract(db, contract)
  const resolvedMap = buildContractVariableMap(user, company, new Date())

  // task-i18n-stage4-task5, fix-round 1 (COPY-H-3/CR-H-1): `CONTRACT_-
  // VARIABLE_DESCRIPTIONS` values are `MessageDescriptor`s. The reader is
  // the ADMIN, or a MANAGER with the user in his read scope, never the
  // employee themselves — so the labels render on the VIEWER's locale
  // (`viewerLocale`, resolved by `@RequestLocale()` in the controller),
  // not `user.locale` (the employee whose contract this is).
  const labelsI18n = createI18n(viewerLocale)

  const variables: ContractVariableInfo[] = orderedKeys.map((key) => {
    let source: ContractVariableSource
    if (USER_KEYS.has(key)) source = 'user'
    else if (COMPANY_KEYS.has(key)) source = 'company'
    else if (AUTO_KEYS.has(key)) source = 'auto'
    else if (customKeySet.has(key)) source = 'custom'
    else source = 'unknown'

    const label =
      key in CONTRACT_VARIABLE_DESCRIPTIONS
        ? labelsI18n._(
            CONTRACT_VARIABLE_DESCRIPTIONS[key as keyof typeof CONTRACT_VARIABLE_DESCRIPTIONS],
          )
        : (templateCustomVars.find((cv) => cv.key === key)?.label ?? key)

    // Stryker disable next-line StringLiteral: every source below assigns the value
    let value = ''
    // Stryker disable next-line BooleanLiteral: every source below assigns the flag
    let isEmpty = false

    if (source === 'user') {
      isEmpty = resolveUserFieldEmpty(key)
      // Use the real resolved value from the shared map (same as PDF).
      // Empty when the source profile field is not filled.
      // Stryker disable next-line StringLiteral: the map holds every user key, so the fallback never runs
      value = isEmpty ? '' : (resolvedMap[key as keyof typeof resolvedMap] ?? '')
    } else if (source === 'company') {
      const resolved = resolvedMap[key as keyof typeof resolvedMap] ?? ''
      isEmpty = !resolved.trim()
      // Only ADMIN gets the values; other readers learn filled or not filled.
      value = viewer.role === 'ADMIN' ? resolved.replaceAll(HARD_LINE_BREAK, '\n') : ''
    } else if (source === 'auto') {
      // Auto-computed values (e.g. onboardingDate) from the shared map.
      // Stryker disable next-line LogicalOperator,MethodExpression: the map holds this key with today's date, so the fallback never runs
      value = resolvedMap[key as keyof typeof resolvedMap] ?? new Date().toISOString().slice(0, 10)
      isEmpty = false
    } else if (
      // Stryker disable next-line ConditionalExpression: these two are the only sources left here
      source === 'custom' ||
      // Stryker disable next-line ConditionalExpression: a source that is not 'custom' is 'unknown' here
      source === 'unknown'
    ) {
      const saved = savedCustomValues[key] ?? ''
      value = saved
      isEmpty = !saved.trim()
    }

    return { key, label, source, value, isEmpty }
  })

  return { variables, customVariables: templateCustomVars }
}
