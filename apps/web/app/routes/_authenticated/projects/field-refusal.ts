import type { ApiErrorCode } from '@crm/shared'
import { getApiErrorCode, getApiErrorMessage } from '@/lib/axios-utils'

export type RefusedField = 'seniorId' | 'dropId' | 'logoDocumentId'

/** The refusals of a project write that are about the value of one field. */
const FIELD_OF: Partial<Record<ApiErrorCode, RefusedField>> = {
  SENIOR_NOT_FOUND: 'seniorId',
  USER_NOT_SENIOR_OR_ADMIN: 'seniorId',
  ARCHIVED_USER_CANNOT_JOIN_PROJECT: 'seniorId',
  DROP_NOT_FOUND: 'dropId',
  USER_NOT_DROP: 'dropId',
  DROP_ARCHIVED: 'dropId',
  LOGO_DOCUMENT_NOT_FOUND: 'logoDocumentId',
  LOGO_DOCUMENT_DELETED: 'logoDocumentId',
  LOGO_DOCUMENT_WRONG_CATEGORY: 'logoDocumentId',
  LOGO_DOCUMENT_WRONG_PROJECT: 'logoDocumentId',
}

export type FieldRefusal = { field: RefusedField; text: string }

/** Which field a refusal is about, and the text that stands at it; null for any other refusal. */
export function fieldRefusal(error: unknown): FieldRefusal | null {
  const code = getApiErrorCode(error)
  const field = code && FIELD_OF[code]
  return field ? { field, text: getApiErrorMessage(error) } : null
}
