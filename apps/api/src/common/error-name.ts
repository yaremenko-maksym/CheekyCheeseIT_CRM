import { HttpException } from '@nestjs/common'
import { API_ERROR_CODES } from '@crm/shared'
import { findPgError } from '../database/pg-errors'

/**
 * What a log may say about a caught value: its class, and the API error code or the SQLSTATE when
 * it has one. The message, detail and params can quote row data, so they never get here.
 */
export function errorName(err: unknown): string {
  if (!(err instanceof Error)) return 'unknown'
  const code = err instanceof HttpException ? apiErrorCode(err) : findPgError(err)?.['code']
  return code === undefined ? err.name : `${err.name} ${String(code)}`
}

function apiErrorCode(err: HttpException): string | undefined {
  const { code } = err.getResponse() as { code?: unknown }
  return API_ERROR_CODES.find((known) => known === code)
}
