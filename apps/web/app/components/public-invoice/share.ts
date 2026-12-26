/**
 * Share helpers for the public invoice verification page.
 *
 * The shared payload is the canonical verification URL and nothing else: no
 * title, no text, no invoice fields, no query or fragment from the current
 * address.
 */

export type ShareOutcome = 'shared' | 'copied' | 'cancelled' | 'failed'

interface ShareTarget {
  share?: (data: ShareData) => Promise<void>
  clipboard?: { writeText: (text: string) => Promise<void> }
}

export function canonicalVerifyUrl(origin: string, transactionId: string): string {
  return `${origin}/invoice/v/${encodeURIComponent(transactionId)}`
}

/** Native picker when present; otherwise (or on a non-cancel failure) copy the same URL. */
export async function shareVerifyUrl(url: string, target: ShareTarget): Promise<ShareOutcome> {
  // Stryker disable next-line ConditionalExpression: calling a missing share() throws a non-abort error, which also falls through to copy.
  if (typeof target.share === 'function') {
    try {
      await target.share({ url })
      return 'shared'
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'
    }
  }
  try {
    // Stryker disable next-line ConditionalExpression: without the guard the missing clipboard throws and the catch also returns 'failed'.
    if (!target.clipboard) return 'failed'
    await target.clipboard.writeText(url)
    return 'copied'
  } catch {
    return 'failed'
  }
}
