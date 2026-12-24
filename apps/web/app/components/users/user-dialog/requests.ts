import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { z } from 'zod'
import type { AdminUpdateUserDto, CreateDropDto, CreateUserDto, UserProfileDto } from '@crm/shared'
import {
  MAX_TRANSACTION_AMOUNT,
  adminUpdateUserSchema,
  createDropSchema,
  createUserSchema,
  managerCreateDropSchema,
  managerCreateUserSchema,
} from '@crm/shared'
import { translateZodCode, translateZodIssue } from '@/lib/axios-utils'
import type { FormIssues } from '../form-issues'
import { isStored } from './edit-outcome'
import type { buildUserDialogDefaults } from './form-defaults'
import {
  buildCreateDropPayload,
  buildCreateUserPayload,
  buildEditUpdatePayload,
  computeMonthlySalaryUsd,
  isSalaryChanged,
  managerShareChange,
  salaryLimit,
  type CreateUserPayloadDeps,
  type EditUserPayloadDeps,
} from './payloads'
import {
  displayNameError,
  emailError,
  managerShareError,
  monthlySalaryError,
  phoneError,
  seniorRolesError,
} from './validation'

export type UserFormValue = ReturnType<typeof buildUserDialogDefaults>

export type CreateRequest =
  | { kind: 'drop'; body: CreateDropDto | z.output<typeof managerCreateDropSchema> }
  | { kind: 'user'; body: CreateUserDto | z.output<typeof managerCreateUserSchema> }

/** The edit submit: the PATCH body plus a changed manager share (`managerShareChange`). */
export type EditRequest = AdminUpdateUserDto & { managerSharePercent?: number | undefined }

/** What blocks the form, by field, or the request it sends. */
export type Checked<T> = {
  issues: FormIssues
  request: T | null
  /** The salary has no USD amount yet: its exchange rate is missing. */
  rateMissing: boolean
}

/** The first issue of every field, in the viewer's language. */
function schemaIssues(error: z.ZodError | undefined): FormIssues {
  const issues: FormIssues = {}
  for (const issue of error?.issues ?? []) {
    const field = String(issue.path[0])
    issues[field] ??= translateZodIssue(issue)
  }
  return issues
}

/** Drops the rules that passed, so an empty object means "nothing blocks". */
function broken(rules: Record<string, string | undefined | false>): FormIssues {
  return Object.fromEntries(
    Object.entries(rules).filter((rule): rule is [string, string] => Boolean(rule[1])),
  )
}

/** What the schema accepts or names only in general: the rules the fields check on blur. */
const personRules = (value: UserFormValue) => ({
  email: emailError(value.email),
  displayName: displayNameError(value.displayName),
  phone: phoneError(value.phone),
})

/** The rate query ended without rates: the message then says to try again, not to wait. */
type RateDeps = { ratesFailed?: boolean }
type SalaryDeps = RateDeps & Pick<CreateUserPayloadDeps, 'exchangeRates'>

/** H-2: an amount in UAH or EUR has no value to save until its rate is there. */
const rateError = (ratesFailed: boolean | undefined) =>
  i18n._(
    ratesFailed
      ? msg`Не вдалося завантажити курс валют. Спробуйте ще раз або вкажіть суму в USD.`
      : msg`Курс валют ще завантажується. Зачекайте або вкажіть суму в USD.`,
  )

/** The amount to save, or why there is none: no rate, or more than the server takes. */
function salaryIssue(value: UserFormValue, { exchangeRates, ratesFailed }: SalaryDeps) {
  const usd = computeMonthlySalaryUsd({ ...value, exchangeRates })
  if (usd === undefined) return { rateMissing: true, issue: rateError(ratesFailed) }
  if ((usd ?? 0) <= MAX_TRANSACTION_AMOUNT) return undefined
  const limit = Math.floor(salaryLimit(value.salaryCurrency, exchangeRates))
  return {
    rateMissing: false,
    issue: i18n._(msg`Сума не може перевищувати ${i18n.number(limit)}`),
  }
}

function checked<T>(issues: FormIssues, request: T | undefined, rateMissing: boolean): Checked<T> {
  const blocked = Object.keys(issues).length > 0
  return { issues, request: blocked ? null : (request ?? null), rateMissing }
}

/** The create request, checked by the schema the API uses for the same viewer. */
export function createRequest(
  value: UserFormValue,
  { managerViewer, ...deps }: CreateUserPayloadDeps & RateDeps & { managerViewer: boolean },
): Checked<CreateRequest> {
  const { role } = value
  // Paid by a share: a salary typed under another role is neither on the screen nor sent.
  const salaried = role !== 'SENIOR' && role !== 'DROP' && role !== 'MANAGER'
  const salaryError = salaried ? monthlySalaryError(role, value.monthlySalary) : undefined
  const unsendable = salaried && !salaryError ? salaryIssue(value, deps) : undefined
  const rateMissing = unsendable?.rateMissing ?? false
  const joinsDropTeam = role === 'SENIOR' && value.teamMode === 'JOIN_DROP_TEAM'
  const rules = broken({
    ...personRules(value),
    hrIds:
      role === 'SENIOR' &&
      !joinsDropTeam &&
      deps.hrIds.length === 0 &&
      translateZodCode('HR_REQUIRED_MIN'),
    dropTeamId: joinsDropTeam && !value.dropTeamId && translateZodCode('DROP_TEAM_ID_REQUIRED'),
    technicalRoles: seniorRolesError(role, value.technicalRoles),
    monthlySalary: salaryError ?? unsendable?.issue,
    managerSharePercent: role === 'MANAGER' && managerShareError(value.managerSharePercent),
  })
  if (role === 'DROP') {
    const result = (managerViewer ? managerCreateDropSchema : createDropSchema).safeParse(
      buildCreateDropPayload(value, deps),
    )
    return checked<CreateRequest>(
      { ...schemaIssues(result.error), ...rules },
      result.data && { kind: 'drop', body: result.data },
      rateMissing,
    )
  }
  // The MANAGER schema strips what he may not set (requisites, personal email).
  const result = (managerViewer ? managerCreateUserSchema : createUserSchema).safeParse(
    buildCreateUserPayload(value, deps),
  )
  return checked<CreateRequest>(
    { ...schemaIssues(result.error), ...rules },
    result.data && { kind: 'user', body: result.data },
    rateMissing,
  )
}

/**
 * The payload has these changed or not. Unchanged they are not sent: an old value would go over a
 * newer one. The money is in the payload only when it changed (`payloads.ts`).
 */
const ALWAYS_IN_PAYLOAD = new Set([
  'displayName',
  'telegram',
  'phone',
  'techStack',
  'technicalRoles',
  'legalFullName',
  'registrationAddress',
])

/** The edit request. Rules a legacy row already breaks are judged against the stored `user`. */
export function editRequest(
  value: UserFormValue,
  {
    canSetManagerShare,
    ...deps
  }: EditUserPayloadDeps &
    RateDeps & {
      /** The user the form was filled from: only what differs from it is sent. */
      editingUser: UserProfileDto
      canSetManagerShare: boolean
    },
): Checked<EditRequest> {
  const user = deps.editingUser
  // The PATCH sends no role, so the stored role decides the salary and the manager share; the role
  // picked in the form only decides which of the money fields is on the screen.
  const paidByShare = value.role === 'SENIOR' || value.role === 'DROP'
  const salaryError = paidByShare
    ? undefined
    : monthlySalaryError(user.role, value.monthlySalary, user)
  const unsendable =
    !paidByShare && !salaryError && isSalaryChanged(value, user)
      ? salaryIssue(value, deps)
      : undefined
  const rateMissing = unsendable?.rateMissing ?? false
  const rules = broken({
    ...personRules(value),
    technicalRoles: seniorRolesError(value.role, value.technicalRoles, {
      role: user.role,
      technicalRoles: user.technicalRoles ?? [],
    }),
    monthlySalary: salaryError ?? unsendable?.issue,
    // The API cannot clear it, so the payload leaves an empty one out: that must not pass for a save.
    legalFullName:
      value.role !== 'ADMIN' &&
      value.role !== 'MANAGER' &&
      Boolean(user.legalFullName) &&
      !value.legalFullName.trim() &&
      translateZodCode('LEGAL_FULL_NAME_REQUIRED_FOR_CONTRACT'),
    managerSharePercent:
      !paidByShare &&
      user.role === 'MANAGER' &&
      canSetManagerShare &&
      managerShareError(value.managerSharePercent),
  })
  const result = adminUpdateUserSchema.safeParse(buildEditUpdatePayload(value, deps))
  const sent = Object.entries(result.data ?? {}).filter(
    ([field, one]) => !(ALWAYS_IN_PAYLOAD.has(field) && isStored(user, field, one)),
  )
  return checked<EditRequest>(
    { ...schemaIssues(result.error), ...rules },
    // The manager share has its own ADMIN-only endpoint; only a changed value is sent.
    result.data && {
      ...Object.fromEntries(sent),
      managerSharePercent: managerShareChange(value, user),
    },
    rateMissing,
  )
}

/**
 * The request over every state the server may be in: a write without an answer may have landed, so
 * a field put back to its old value is a change against that write and must be sent too.
 */
export function mergeEdits(
  first: Checked<EditRequest>,
  ...others: Checked<EditRequest>[]
): Checked<EditRequest> {
  const all = [first, ...others]
  const blocked = all.find(({ request }) => !request)
  if (blocked) return blocked
  const sent = all.flatMap(({ request }) => Object.entries(request ?? {}))
  return {
    ...first,
    request: Object.fromEntries(sent.filter(([, value]) => value !== undefined)),
  }
}
