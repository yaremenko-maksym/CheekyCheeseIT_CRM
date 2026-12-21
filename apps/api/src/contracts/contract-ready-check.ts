import { HttpStatus } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { CustomVariable, Locale } from '@crm/shared'
import { CONTRACT_VARIABLE_DESCRIPTIONS, createI18n, isUnfilledContractValue } from '@crm/shared'
import { apiError } from '../common/api-error'
import { contractTemplates } from '../database/schema'
import type { EmployeeContract, User } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import type { ContractCompanyDetails } from './company-details.store'
import { renderContractSnapshot } from './contract-rendering'

/** QA-LOW-1: how many unfilled field labels a mark-ready refusal lists before "and N more". */
const UNFILLED_FIELDS_SHOWN = 5

/**
 * CR-M-1 / SO2-M-1 / QA-HIGH-1: render exactly what `sign` would snapshot (same inputs, same
 * resolution as the preview) and refuse while it still holds an unfilled custom variable, a
 * leftover `{{key}}` or a `[ВПИШИ` stub. Reads `contract` as passed — the caller's locked row.
 * `company` must be the details the caller freezes in the contract. A blank one that the text uses
 * is refused last, named in the language of the viewer.
 */
export async function assertReadyToOffer(
  tx: DrizzleTx,
  contract: EmployeeContract,
  user: User,
  company: ContractCompanyDetails,
  viewerLocale: Locale,
): Promise<void> {
  const customValues = (contract.customValues as Record<string, string> | null) ?? {}
  const { unfilledKeys, gapSource, emptyCompanyKeys } = renderContractSnapshot(
    contract.bodyMarkdown,
    user,
    company,
    new Date(),
    customValues,
  )
  if (unfilledKeys.length > 0) {
    // CR2-M-1: the ADMIN or MANAGER sees field labels, never internal keys; labels and keys only, never values.
    const [templateRow] = await tx
      .select({ customVariables: contractTemplates.customVariables })
      .from(contractTemplates)
      .where(eq(contractTemplates.id, contract.sourceTemplateId))
      .limit(1)
    // Stryker disable next-line ArrayDeclaration: a fallback holding a non-object never matches `cv.key`, so every field still falls back to its key — equivalent to `[]` (the missing-row test pins that outcome)
    const definitions = (templateRow?.customVariables as CustomVariable[] | null) ?? []
    const byKey = new Map(definitions.map((cv) => [cv.key, cv]))
    // Copy LOW: `|| key` — a definition without a label is a template defect, not user text.
    const labels = unfilledKeys.map((key) => byKey.get(key)?.label?.trim() || key)
    // QA-LOW-1 / SO4-L-1: defaults are shown in the form but saved only on submit — nothing
    // saved, or a refused field never saved whose form shows a default, means "save the form".
    // A field saved blank on purpose is not "unsaved", whatever its default.
    const unsaved =
      Object.keys(customValues).length === 0 ||
      unfilledKeys.some(
        (key) =>
          !Object.hasOwn(customValues, key) &&
          !isUnfilledContractValue(byKey.get(key)?.defaultValue),
      )
    throw apiError('CONTRACT_UNFILLED_PLACEHOLDER', HttpStatus.BAD_REQUEST, {
      // CR-L-1: labels contain `,` and `;`, so each one is quoted; capped so the toast stays small.
      fields: labels
        .slice(0, UNFILLED_FIELDS_SHOWN)
        .map((label) => `«${label}»`)
        .join(', '),
      more: Math.max(labels.length - UNFILLED_FIELDS_SHOWN, 0),
      unsaved: unsaved ? 'yes' : 'no',
    })
  }
  if (gapSource) {
    // SO3-L / CR-L-2: say where the stub is, never its value.
    throw apiError('CONTRACT_BODY_UNFILLED_PLACEHOLDER', HttpStatus.BAD_REQUEST, {
      source: gapSource,
    })
  }
  if (emptyCompanyKeys.length > 0) {
    const i18n = createI18n(viewerLocale)
    throw apiError('CONTRACT_COMPANY_DETAILS_MISSING', HttpStatus.BAD_REQUEST, {
      fields: emptyCompanyKeys
        .map((key) => `«${i18n._(CONTRACT_VARIABLE_DESCRIPTIONS[key])}»`)
        .join(', '),
    })
  }
}
