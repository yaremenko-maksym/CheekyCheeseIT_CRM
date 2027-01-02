import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import {
  paymentRequisitesSchema,
  updateProfileSchema,
  type BankUahRequisites,
  type PaymentRequisites,
  type UpdateProfileDto,
  type UsdtRequisites,
  type UserProfileDto,
} from '@crm/shared'
import { normalizeTelegram } from '@/components/users/constants'
import type { FormIssues } from '@/components/users/form-issues'
import type { UserFormValue } from '@/components/users/user-dialog/requests'
import {
  displayNameError,
  payoutMethod,
  phoneError,
  seniorRolesError,
  telegramFieldSchema,
} from '@/components/users/user-dialog/validation'
import { translateZodIssue } from '@/lib/axios-utils'
import { hasRealPhone } from '@/lib/format-phone'

export type SelfEditGroup = 'contacts' | 'work' | 'requisites'

export type SelfRequest =
  | { path: '/users/me'; body: UpdateProfileDto }
  | { path: '/users/me/requisites'; body: PaymentRequisites }

export interface CheckedSelfRequest {
  /** What blocks the save, by field; only a changed field is judged. */
  issues: FormIssues
  /** `null`: nothing to send. With an issue the panel sends nothing either way. */
  request: SelfRequest | null
}

const telegramError = (typed: string): string | undefined => {
  if (typed === '') return undefined
  const issue = telegramFieldSchema.safeParse(typed).error?.issues[0]
  return issue && translateZodIssue(issue)
}

function contacts(value: UserFormValue, user: UserProfileDto): CheckedSelfRequest {
  const issues: FormIssues = {}
  const body: UpdateProfileDto = {}
  const name = value.displayName.trim()
  if (name !== user.displayName.trim()) {
    issues.displayName = displayNameError(name)
    body.displayName = name
  }
  const telegram = value.telegram.trim()
  if (telegram !== (user.telegram ?? '').trim()) {
    issues.telegram = telegramError(telegram)
    body.telegram = normalizeTelegram(telegram) || null
  }
  if (value.phone !== user.phone) {
    issues.phone = phoneError(value.phone)
    // The phone input writes its country code by itself: that is no phone.
    const phone = hasRealPhone(value.phone) ? value.phone : null
    if (phone !== user.phone) body.phone = phone
  }
  return checked(issues, body)
}

function work(value: UserFormValue, user: UserProfileDto): CheckedSelfRequest {
  const field = user.role === 'SENIOR' ? 'technicalRoles' : 'techStack'
  const changed = JSON.stringify(value[field]) !== JSON.stringify(user[field] ?? [])
  if (!changed) return checked({}, {})
  return checked(
    { [field]: seniorRolesError(user.role, value.technicalRoles) },
    { [field]: value[field] },
  )
}

function checked(issues: FormIssues, body: UpdateProfileDto): CheckedSelfRequest {
  const unchanged = Object.keys(body).length === 0
  return { issues, request: unchanged ? null : { path: '/users/me', body } }
}

type RequisiteField = keyof UsdtRequisites | keyof BankUahRequisites

function requisites(value: UserFormValue, user: UserProfileDto): CheckedSelfRequest {
  const paymentMethod = payoutMethod(user.role, value.paymentMethod)
  const body =
    paymentMethod === 'USDT_ERC20'
      ? {
          paymentMethod,
          walletUsdtErc20: value.walletUsdtErc20.trim(),
          walletUsdtLabel: value.walletUsdtLabel.trim() || null,
        }
      : {
          paymentMethod,
          bankUahRecipient: value.bankUahRecipient.trim(),
          bankUahIban: value.bankUahIban.trim(),
          bankUahRnokpp: value.bankUahRnokpp.trim(),
          bankUahBankName: value.bankUahBankName.trim() || null,
        }
  // A bank account stored under an earlier role is no change by itself: only the wallet tells.
  const stored = {
    ...user,
    paymentMethod: user.paymentMethod && payoutMethod(user.role, user.paymentMethod),
  }
  const same = Object.entries(body).every(
    ([field, now]) => (now ?? '') === (stored[field as RequisiteField] ?? '').trim(),
  )
  if (same) return { issues: {}, request: null }
  const result = paymentRequisitesSchema.safeParse(body)
  const issues: FormIssues = {}
  for (const issue of result.error?.issues ?? []) {
    issues[String(issue.path[0])] ??= translateZodIssue(issue)
  }
  return {
    issues,
    request: result.data ? { path: '/users/me/requisites', body: result.data } : null,
  }
}

const GROUPS = { contacts, work, requisites }

/** What a save of this group sends for the person's own profile: only what they changed. */
export const selfRequest = (
  group: SelfEditGroup,
  value: UserFormValue,
  user: UserProfileDto,
): CheckedSelfRequest => GROUPS[group](value, user)

/** Does the profile hold what `body` sent, in the form the API stores (the roles in one order)? */
export const holdsSent = (body: UpdateProfileDto, user: UserProfileDto): boolean =>
  Object.entries(updateProfileSchema.parse(body)).every(
    ([field, sent]) =>
      JSON.stringify(user[field as keyof UserProfileDto] ?? null) === JSON.stringify(sent),
  )

/** The write that brings the previous values back; `null` where the API would refuse them. */
export function previousValues(body: UpdateProfileDto, user: UserProfileDto) {
  const before = Object.fromEntries(
    Object.keys(body).map((field) => [field, user[field as keyof UserProfileDto] ?? null]),
  )
  return updateProfileSchema.safeParse(before).data ?? null
}

const FIELD_SAVED: Record<string, MessageDescriptor> = {
  displayName: msg`Ім’я збережено`,
  telegram: msg`Telegram збережено`,
  phone: msg`Телефон збережено`,
  techStack: msg`Технології збережено`,
  technicalRoles: msg`Технічні ролі збережено`,
}

/** Names what was saved: the field, or the section when several fields went together. */
export function savedMessage({ path, body }: SelfRequest): MessageDescriptor {
  if (path === '/users/me/requisites') return msg`Реквізити збережено`
  const fields = Object.keys(body)
  return (fields.length === 1 && FIELD_SAVED[fields[0]!]) || msg`Контакти збережено`
}
