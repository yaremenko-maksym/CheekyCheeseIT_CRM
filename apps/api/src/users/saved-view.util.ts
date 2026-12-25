import { HttpException, HttpStatus, Logger } from '@nestjs/common'
import type { ApiErrorCode } from '@crm/shared'
import { apiError } from '../common/api-error'
import { dbErrorLogSuffix, strictErrorStack } from '../database/pg-errors'

const logger = new Logger('UserWriteAnswer')
const CODE = 'USER_SAVED_VIEW_UNAVAILABLE' satisfies ApiErrorCode

/**
 * Builds the answer of a user write that has COMMITTED (issue #1880). Whatever fails in `read`, the
 * caller gets the code that says the change is saved. Pass only the read, never the write: an error
 * of the write keeps its own code.
 */
export async function readAfterUserWrite<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (err) {
    // Name and frames only: the message of a failed query carries its parameter values.
    logger.error(
      `User write saved, but its answer could not be read.${dbErrorLogSuffix(err)}`,
      strictErrorStack(err),
    )
    throw apiError(CODE, HttpStatus.INTERNAL_SERVER_ERROR)
  }
}

/** True for the error `readAfterUserWrite` throws: the write behind it is committed. */
export function isUserSavedViewUnavailable(err: unknown): boolean {
  return err instanceof HttpException && (err.getResponse() as { code?: unknown }).code === CODE
}
