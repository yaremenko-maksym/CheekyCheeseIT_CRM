import { isValidPhoneNumber } from 'react-phone-number-input'
import { z } from 'zod'
import type { PaymentMethod, UserProfileDto } from '@crm/shared'
import {
  isMonthlySalaryMissing,
  SALARY_AMOUNT_DECIMAL_PLACES,
  salaryAmountFloorError,
  seniorRolesSchema,
  updateProfileSchema,
} from '@crm/shared'
import { i18n } from '@lingui/core'
import { amountTextError } from '@/lib/amount-text-error'
import { translateZodCode, translateZodIssue, translateZodMessage } from '@/lib/axios-utils'
import { parseStrictAmount } from '@/lib/utils'
import { api } from '@/lib/axios'
import type { Role } from '../constants'

/**
 * Inline SENIOR role floor — the shared `seniorRolesSchema`, so the form and the API refuse the same
 * thing (`SENIOR_MIN_ROLES`). `undefined` = valid. `original` is the stored user on edit: like the
 * API, a SENIOR whose roles are unchanged is not checked, so a legacy SENIOR with no roles can still
 * save unrelated edits (plan Review Focus 4).
 */
export function seniorRolesError(
  role: string,
  roles: readonly string[],
  original?: { role: string; technicalRoles: readonly string[] },
): string | undefined {
  if (role !== 'SENIOR') return undefined
  // A legacy SENIOR saved with no roles passes: any roles it now has are valid, and none is no change.
  if (original?.role === 'SENIOR' && original.technicalRoles.length === 0) return undefined
  const r = seniorRolesSchema.safeParse([...roles])
  return r.success
    ? undefined
    : r.error.issues.map((issue) => translateZodMessage(issue.message))[0]
}

/**
 * Inline salary rule — the shared `isMonthlySalaryMissing`, so the form and the API refuse the same
 * thing (`MONTHLY_SALARY_REQUIRED`): every JUNIOR / HR has a monthly salary above zero. `raw` is the
 * form value as typed (any currency: only its sign matters). `original` is the stored user on edit:
 * like the API, a legacy JUNIOR / HR saved without a salary can still save unrelated edits.
 *
 * Any role: text that is not a clear number, or an amount the payload would round, is refused first.
 */
export function monthlySalaryError(
  role: string,
  raw: unknown,
  original?: { role: string; monthlySalary: unknown },
): string | undefined {
  // An empty field is sent as null (`payloads.ts`), so it is null here too: the shared rule tells a
  // legacy NULL resubmitted as is from NULL -> 0 (QA-L-2).
  const text = String(raw ?? '').trim()
  const textError = amountTextError(text, SALARY_AMOUNT_DECIMAL_PLACES)
  if (textError) return i18n._(textError)
  const amount = text === '' ? null : parseStrictAmount(text)
  if (isMonthlySalaryMissing(role, amount, original)) {
    return translateZodCode('MONTHLY_SALARY_REQUIRED')
  }
  return translateZodMessage(salaryAmountFloorError(amount ?? 0))
}

export const telegramFieldSchema = updateProfileSchema.shape.telegram.unwrap().unwrap()

/** The first thing the schema of one field has against its value. */
export function fieldError(schema: z.ZodType, value: unknown): string | undefined {
  const r = schema.safeParse(value)
  return r.success ? undefined : translateZodIssue(r.error.issues[0])
}

export const emailSchema = z.string().email('zod.EMAIL_INVALID').max(255, 'zod.EMAIL_TOO_LONG')

export function emailError(raw: string): string | undefined {
  const email = raw.trim()
  if (!email) return translateZodCode('EMAIL_REQUIRED')
  return fieldError(emailSchema, email)
}

export function displayNameError(raw: string): string | undefined {
  return fieldError(z.string().min(2, 'zod.DISPLAY_NAME_MIN').max(255), raw.trim())
}

/** Fewer than five digits is the country code the input fills in by itself: no number yet. */
export const isPhoneEmpty = (phone: string): boolean => phone.replace(/\D/g, '').length < 5

export function phoneError(phone: string): string | undefined {
  if (isPhoneEmpty(phone)) return undefined
  return isValidPhoneNumber(phone) ? undefined : translateZodCode('PHONE_INVALID')
}

// USDT/Bank requisite validators — mirror the shared schema patterns so the
// inline field errors match what the backend would return.
export const usdtWalletPattern = /^0x[a-fA-F0-9]{40}$/
export const ibanPattern = /^UA\d{27}$/
export const rnokppPattern = /^\d{10}$/

/** The form shows these roles the wallet only, whatever method an earlier role left stored. */
export const isUsdtOnly = (role: string): boolean => role === 'SENIOR' || role === 'ADMIN'

/** The method the form shows and sends. */
export const payoutMethod = (role: string, picked: PaymentMethod): PaymentMethod =>
  isUsdtOnly(role) ? 'USDT_ERC20' : picked

/**
 * Default payment method per role. SENIOR / ADMIN are USDT-only (enforced both
 * frontend & backend). Other roles default to BANK_UAH_FOP since most internal
 * payouts (HR, JUNIOR) go through ФОП in UAH.
 */
export function defaultPaymentMethod(role: Role): PaymentMethod {
  return payoutMethod(role, 'BANK_UAH_FOP')
}

export async function fetchUsersForDialog(): Promise<UserProfileDto[]> {
  const res = await api.get<UserProfileDto[]>('/users')
  return res.data
}

export type ExchangeRates = { usdUah: string; usdtUah: string; eurUah: string; date: string }

/**
 * task-manager-share-slider (AC 1, 3): a MANAGER's share of net profit must be 1-100. The slider
 * starts at 0, so an untouched value is refused here before anything is sent.
 */
export function managerShareError(value: number | undefined): string | undefined {
  const pct = value ?? Number.NaN
  if (!Number.isInteger(pct) || pct < 1 || pct > 100) {
    return translateZodCode('MANAGER_SHARE_REQUIRED')
  }
  return undefined
}
