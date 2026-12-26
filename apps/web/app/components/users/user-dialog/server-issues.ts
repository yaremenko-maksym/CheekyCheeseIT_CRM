import { ZOD_ERROR_CODES, type ZodErrorCode } from '@crm/shared'
import { getAxiosStatus, translateZodCode } from '@/lib/axios-utils'
import type { FormIssues } from '../form-issues'
import type { UserFormValue } from './requests'

interface Refusals {
  issues: FormIssues
  /** Every refused field has its message in the form, so no general alert is needed. */
  all: boolean
}

const isCode = (code: unknown): code is ZodErrorCode =>
  (ZOD_ERROR_CODES as readonly unknown[]).includes(code)

/**
 * The fields a 400 names (`ZodExceptionFilter`: `errors: [{ path, code }]`), as issues of the form.
 * Each stands until its field is changed; `null` when the answer names none that is still as sent.
 */
export function fieldRefusals(
  error: unknown,
  sent: { values: UserFormValue; hrIds: string[] },
  value: UserFormValue,
  hrIds: string[],
): Refusals | null {
  if (getAxiosStatus(error) !== 400) return null
  const { errors } = (error as { response: { data?: { errors?: unknown } } }).response.data ?? {}
  if (!Array.isArray(errors)) return null
  const issues: FormIssues = {}
  let all = true
  for (const { path, code } of errors as { path?: unknown; code?: unknown }[]) {
    const field = String(path).split('.')[0] as string
    const known = field === 'hrIds' || field in value
    const asSent =
      field === 'hrIds'
        ? hrIds === sent.hrIds
        : value[field as keyof UserFormValue] === sent.values[field as keyof UserFormValue]
    if (!known) all = false
    else if (asSent) {
      issues[field] ??= translateZodCode(isCode(code) ? code : 'VALIDATION_FAILED_FORM')
    }
  }
  return Object.keys(issues).length > 0 ? { issues, all } : null
}
