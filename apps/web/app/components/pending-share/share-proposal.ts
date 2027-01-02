import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { hasNoAnswer } from '@/lib/axios-utils'

/** The approval was not sent. */
class ShareNotSentError extends Error {
  /** An answer, as a refusal of the server is one: the write is not in doubt. */
  readonly response = { status: 409 }
}
export class ShareProposalChangedError extends ShareNotSentError {}
export class ShareProposalUnreadError extends ShareNotSentError {}

/**
 * The approval endpoint takes no id and no percent, so the proposal is read again right before the
 * request: the approval sends only the proposal the approver sees.
 */
export async function assertShownProposal<T>(
  read: () => Promise<T>,
  isShown: (now: T) => boolean,
): Promise<void> {
  const now = await read().catch((error: unknown) => {
    throw hasNoAnswer(error)
      ? new ShareProposalUnreadError(
          // Two lines in a block; a toast shows the line break as a space.
          `${i18n._(msg`Не вдалося перевірити пропозицію. Підтвердження не надіслано.`)}\n${i18n._(msg`Спробуйте ще раз трохи пізніше.`)}`,
        )
      : error
  })
  if (!isShown(now)) {
    throw new ShareProposalChangedError(
      i18n._(
        msg`Пропозиція щодо частки змінилася. Підтвердження не надіслано. Перегляньте поточні дані.`,
      ),
    )
  }
}

/** The text of an approval that was not sent; null for any other error. */
export const notSentText = (error: unknown): string | null =>
  error instanceof ShareNotSentError ? error.message : null
