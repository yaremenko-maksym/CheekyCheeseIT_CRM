import type { z } from 'zod'
import type { AdminUpdateUserDto, CreateDropDto, CreateUserDto, UserProfileDto } from '@crm/shared'
import {
  adminUpdateUserSchema,
  createDropSchema,
  createUserSchema,
  managerCreateDropSchema,
  managerCreateUserSchema,
} from '@crm/shared'
import { translateZodCode, translateZodIssue } from '@/lib/axios-utils'
import type { FormIssues } from '../form-issues'
import type { buildUserDialogDefaults } from './form-defaults'
import {
  buildCreateDropPayload,
  buildCreateUserPayload,
  buildEditUpdatePayload,
  managerShareChange,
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
export type Checked<T> = { issues: FormIssues; request: T | null }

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

function checked<T>(issues: FormIssues, request: T | undefined): Checked<T> {
  return { issues, request: Object.keys(issues).length > 0 ? null : (request ?? null) }
}

/** The create request, checked by the schema the API uses for the same viewer. */
export function createRequest(
  value: UserFormValue,
  { managerViewer, ...deps }: CreateUserPayloadDeps & { managerViewer: boolean },
): Checked<CreateRequest> {
  const { role } = value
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
    monthlySalary: monthlySalaryError(role, value.monthlySalary),
    managerSharePercent: role === 'MANAGER' && managerShareError(value.managerSharePercent),
  })
  if (role === 'DROP') {
    const result = (managerViewer ? managerCreateDropSchema : createDropSchema).safeParse(
      buildCreateDropPayload(value, deps),
    )
    return checked<CreateRequest>(
      { ...schemaIssues(result.error), ...rules },
      result.data && { kind: 'drop', body: result.data },
    )
  }
  // The MANAGER schema strips what he may not set (requisites, personal email).
  const result = (managerViewer ? managerCreateUserSchema : createUserSchema).safeParse(
    buildCreateUserPayload(value, deps),
  )
  return checked<CreateRequest>(
    { ...schemaIssues(result.error), ...rules },
    result.data && { kind: 'user', body: result.data },
  )
}

/** The edit request. Rules a legacy row already breaks are judged against the stored `user`. */
export function editRequest(
  value: UserFormValue,
  {
    canSetManagerShare,
    ...deps
  }: EditUserPayloadDeps & { editingUser: UserProfileDto; canSetManagerShare: boolean },
): Checked<EditRequest> {
  const user = deps.editingUser
  // The PATCH sends no role, so the stored role decides the salary and the manager share; the role
  // picked in the form only decides which of the money fields is on the screen.
  const paidByShare = value.role === 'SENIOR' || value.role === 'DROP'
  const rules = broken({
    ...personRules(value),
    technicalRoles: seniorRolesError(value.role, value.technicalRoles, {
      role: user.role,
      technicalRoles: user.technicalRoles ?? [],
    }),
    monthlySalary: !paidByShare && monthlySalaryError(user.role, value.monthlySalary, user),
    managerSharePercent:
      !paidByShare &&
      user.role === 'MANAGER' &&
      canSetManagerShare &&
      managerShareError(value.managerSharePercent),
  })
  const result = adminUpdateUserSchema.safeParse(buildEditUpdatePayload(value, deps))
  return checked<EditRequest>(
    { ...schemaIssues(result.error), ...rules },
    // The manager share has its own ADMIN-only endpoint; only a changed value is sent.
    result.data && { ...result.data, managerSharePercent: managerShareChange(value, user) },
  )
}
