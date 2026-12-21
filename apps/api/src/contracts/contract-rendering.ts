import {
  type InterpolatableVariableKey,
  isUnfilledContractValue,
  UNFILLED_PLACEHOLDER_MARKER,
} from '@crm/shared'
import type { User } from '../database/schema'
import { CONTRACT_COMPANY } from '../common/pdf/pdf.constants'

/** A `{{key}}` token — the one regex the renderer substitutes and the guard scans. */
const TOKEN_REGEX = /\{\{([a-zA-Z0-9_]+)\}\}/g

/**
 * Onboarding Phase 6A — pure rendering helpers for MSA contract templates.
 *
 * Extracted from SignedContractsService so the same substitution logic can be
 * used both at sign-time (immutable snapshot) and at preview-time
 * (GET /api/contracts/preview-rendered/:templateId).
 *
 * Security invariant: substitution runs in a SINGLE regex pass so that
 * user-controlled values containing `{{...}}` tokens cannot trigger a second
 * round of substitution. See the replacer function comment below.
 */

export type ContractRenderUserContext = Pick<
  User,
  | 'displayName'
  | 'legalFullName'
  | 'email'
  | 'role'
  | 'walletUsdtErc20'
  | 'walletUsdtLabel'
  | 'bankUahRecipient'
  | 'bankUahIban'
  | 'bankUahRnokpp'
  | 'bankUahBankName'
  | 'paymentMethod'
  | 'monthlySalary'
  | 'salaryCurrency'
  | 'seniorSharePercent'
  | 'dropSharePercent'
  | 'phone'
  | 'registrationAddress'
>

const ROLE_LABELS: Record<string, string> = {
  HR: 'HR',
  SENIOR: 'Senior',
  JUNIOR: 'Junior',
  DROP: 'Drop',
  MANAGER: 'Manager',
  ADMIN: 'Admin',
}

const METHOD_LABELS: Record<string, string> = {
  USDT_ERC20: 'USDT (ERC-20)',
  BANK_UAH_FOP: 'ФОП (UAH)',
}

/**
 * Build the complete key→resolvedValue map for all standard contract variables.
 *
 * This is a pure data-building step extracted from `renderContractTemplate` so
 * that `getContractVariables` (the variables-list endpoint) can reuse the exact
 * same resolution logic as the PDF renderer — keeping the list and the document
 * byte-for-byte consistent.
 *
 * Security note: this function only BUILDS the map — it does NOT perform any
 * string substitution. The single-pass substitution that preserves the security
 * invariant happens inside `renderContractTemplate`, which calls this function
 * and then runs ONE regex replace over the body.
 *
 * @param user       User row (pick of relevant fields).
 * @param signedAt   Timestamp used for `{{onboardingDate}}`.
 *                   When called from the variables-list endpoint (no sign time
 *                   available), pass `new Date()` — the value is shown as a
 *                   preview and is NOT baked into any stored record.
 */
export function buildContractVariableMap(
  user: ContractRenderUserContext,
  signedAt: Date,
): Record<InterpolatableVariableKey, string> {
  const walletUsdt = user.walletUsdtErc20?.trim() || 'не вказано'

  const fopParts = [
    user.bankUahRecipient,
    user.bankUahIban,
    user.bankUahRnokpp,
    user.bankUahBankName,
  ].filter((p): p is string => Boolean(p && p.trim()))
  const bankUahFop = fopParts.length > 0 ? fopParts.join(', ') : 'не вказано'

  const preferredMethod = user.paymentMethod
    ? (METHOD_LABELS[user.paymentMethod] ?? user.paymentMethod)
    : 'не вказано'

  /**
   * Salary: "<amount> <currency>" where amount has trailing ".00" stripped.
   * Examples: "800.00" → "800 USD"; "1234.50" → "1234.50 USD".
   * Falls back to 'не вказано' when monthlySalary is null/empty.
   */
  let salary: string
  if (user.monthlySalary != null && String(user.monthlySalary).trim() !== '') {
    const raw = String(user.monthlySalary)
    // Strip trailing ".00" but keep e.g. "1234.50" intact.
    const amount = raw.replace(/\.00$/, '')
    const currency = user.salaryCurrency ?? 'USD'
    salary = `${amount} ${currency}`
  } else {
    salary = 'не вказано'
  }

  /**
   * Smart composite requisites: select the relevant value based on paymentMethod
   * so templates using {{requisites}} never produce "не вказаноне вказано".
   *
   *   USDT_ERC20  → wallet address (or 'не вказано' if blank)
   *   BANK_UAH_FOP → ФОП fields joined (or 'не вказано' if all blank)
   *   null/other  → 'не вказано' (single occurrence)
   */
  let requisites: string
  if (user.paymentMethod === 'USDT_ERC20') {
    requisites = walletUsdt
  } else if (user.paymentMethod === 'BANK_UAH_FOP') {
    requisites = bankUahFop
  } else {
    requisites = 'не вказано'
  }

  /**
   * sharePercent / companySharePercent — role-dependent split percentages.
   *
   * SENIOR → uses seniorSharePercent (int 0-100; app default 40 for new users, DB column default 26).
   * DROP   → uses dropSharePercent (int 0-100, default 5; nullable for other roles).
   * Other  → '' (empty string so frontend can detect "not applicable").
   *
   * companySharePercent = 100 − sharePercent (computed, no direct DB field).
   */
  let sharePercent: string
  let companySharePercent: string
  if (user.role === 'SENIOR') {
    sharePercent = String(user.seniorSharePercent)
    companySharePercent = String(100 - user.seniorSharePercent)
  } else if (user.role === 'DROP' && user.dropSharePercent != null) {
    sharePercent = String(user.dropSharePercent)
    companySharePercent = String(100 - user.dropSharePercent)
  } else {
    sharePercent = ''
    companySharePercent = ''
  }

  return {
    // Fallback chain: legal ФИО → platform displayName → 'не вказано' (AC1).
    // legalFullName is set by ADMIN (Cyrillic ФИО for the contract).
    // Fallback through displayName preserves backward compat for users
    // created before this field was introduced.
    employeeName: user.legalFullName?.trim() || user.displayName || 'не вказано',
    employeeEmail: user.email ?? 'не вказано',
    role: ROLE_LABELS[user.role] ?? user.role,
    onboardingDate: signedAt.toISOString().slice(0, 10),
    companyName: 'Cheeky Cheese IT',
    // Legal entity data for «Сторони / Компанія» section (T3).
    companyLegalName: CONTRACT_COMPANY.legalName,
    companyAddress: CONTRACT_COMPANY.address,
    companyCountry: CONTRACT_COMPANY.country,
    // New standard variable from the company-details contract; stays empty until the API leaf reads stored details.
    companyContactEmail: '',
    walletUsdt,
    bankUahFop,
    preferredMethod,
    requisites,
    salary,
    // New in contract-variables v2 (PR #147 backend extension).
    // Empty string '' = not set → frontend shows "не заполнено" indicator.
    rnokpp: user.bankUahRnokpp?.trim() ?? '',
    phone: user.phone?.trim() ?? '',
    salaryCurrency: user.salaryCurrency ?? '',
    registrationAddress: user.registrationAddress?.trim() ?? '',
    sharePercent,
    companySharePercent,
    companyRegNumber: CONTRACT_COMPANY.regNumber,
    companyVat: CONTRACT_COMPANY.vat,
    companyBank: CONTRACT_COMPANY.bank,
    companyAuthorityBasis: CONTRACT_COMPANY.authorityBasis,
  }
}

/**
 * Resolve all `{{placeholder}}` tokens in a contract template body.
 *
 * @param bodyMarkdown   Raw template body from `contract_templates.body_markdown`.
 * @param user           User row (or pick of relevant fields).
 * @param signedAt       Timestamp used for `{{onboardingDate}}`.
 * @param customValues   Optional map of custom variable key → value supplied by the
 *                       client (e.g. from the "fill variables" form before signing).
 *                       Resolution order: standard variables → customValues → leave
 *                       `{{key}}` as-is (unknown token, visible to admin).
 *                       Single-pass substitution is preserved — customValues are
 *                       inserted in the same regex pass, so values containing
 *                       `{{...}}` tokens are NOT re-interpolated.
 * @returns              `body` — rendered markdown; `variables` — frozen
 *                       key→value map for audit trail storage.
 */
export function renderContractTemplate(
  bodyMarkdown: string,
  user: ContractRenderUserContext,
  signedAt: Date,
  customValues?: Record<string, string>,
): { body: string; variables: Record<InterpolatableVariableKey, string> } {
  // Build the full variable map using the shared helper.
  // renderContractTemplate is the ONLY place that runs string substitution.
  const variables = buildContractVariableMap(user, signedAt)

  // SECURITY: single-pass substitution via one regex so user-controlled values
  // (e.g. `displayName = '{{walletUsdt}}'`) CANNOT trigger a second round.
  // Resolution order within the replacer:
  //   1. Standard variables (from `variables` map above).
  //   2. Custom values (from `customValues` param — admin-defined template vars).
  //   3. Unknown token → left as-is for ADMIN auditing of template authoring mistakes.
  const body = bodyMarkdown.replace(TOKEN_REGEX, (match, key: string) => {
    if (Object.prototype.hasOwnProperty.call(variables, key)) {
      return variables[key as InterpolatableVariableKey]!
    }
    if (customValues && Object.prototype.hasOwnProperty.call(customValues, key)) {
      return customValues[key]!
    }
    return match
  })

  return { body, variables }
}

/**
 * The exact text `sign` writes into the snapshot — the rendered body (no company requisites
 * section since OD-7) — and whether it is complete enough to sign.
 *
 * Resolution is `renderContractTemplate`'s, the same the ADMIN preview / PDF uses: standard
 * variables, then SAVED custom values; a template `defaultValue` is never applied here (the fill
 * form saves it). Mark-ready and sign both call this, so ADMIN is refused with the same inputs
 * the signer would be.
 *
 *   - `unfilledKeys` — body tokens with no standard variable whose saved custom value is
 *     missing, blank or still a `[ВПИШИ` stub (sorted, unique).
 *   - `gapSource` — where a leftover `{{word}}` token or `[ВПИШИ` stub sits: a profile value
 *     the body uses, or the body text; `null` when there is none.
 *   - `complete` — no `unfilledKeys` and no `gapSource`.
 */
/** Where a leftover `{{key}}` or `[ВПИШИ` stub sits in the snapshot (never its value). */
export type ContractGapSource = 'body' | 'profile'

export function renderContractSnapshot(
  bodyMarkdown: string,
  user: ContractRenderUserContext,
  signedAt: Date,
  customValues: Record<string, string>,
): {
  snapshot: string
  variables: Record<InterpolatableVariableKey, string>
  unfilledKeys: string[]
  gapSource: ContractGapSource | null
  complete: boolean
} {
  const { body: snapshot, variables } = renderContractTemplate(
    bodyMarkdown,
    user,
    signedAt,
    customValues,
  )
  const tokenKeys = new Set(Array.from(bodyMarkdown.matchAll(TOKEN_REGEX), (m) => m[1]!))
  const unfilledKeys = [...tokenKeys]
    .filter(
      (key) =>
        !Object.prototype.hasOwnProperty.call(variables, key) &&
        isUnfilledContractValue(
          Object.prototype.hasOwnProperty.call(customValues, key) ? customValues[key] : undefined,
        ),
    )
    .sort()
  const hasGap = (text: string) =>
    new RegExp(TOKEN_REGEX.source).test(text) || text.includes(UNFILLED_PLACEHOLDER_MARKER)
  // SO3-L / CR-L-2: where the gap sits — a profile value the body uses, the body itself
  // (template text or a substituted custom value).
  const gapSource: ContractGapSource | null = [...tokenKeys].some(
    (key) =>
      Object.prototype.hasOwnProperty.call(variables, key) &&
      hasGap(variables[key as InterpolatableVariableKey]),
  )
    ? 'profile'
    : hasGap(snapshot)
      ? 'body'
      : null
  const complete = unfilledKeys.length === 0 && gapSource === null
  return { snapshot, variables, unfilledKeys, gapSource, complete }
}
