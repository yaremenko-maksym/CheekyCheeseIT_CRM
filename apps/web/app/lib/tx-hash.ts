import { useState } from 'react'
import { extractOnChainTxHash, isExplorerUrl } from '@crm/shared'
import { translateApiError } from '@/lib/axios-utils'

/** The text that the server's own refusal of the same input gets. */
function malformedText(): string {
  return translateApiError('FINANCE_TX_HASH_INVALID', undefined)
}

/** A field for a transaction hash: a bare hash, a link that carries one, or nothing. */
export function txHashError(value: string): string | null {
  return value.trim() && !extractOnChainTxHash(value) ? malformedText() : null
}

/**
 * A receipt link: refused only when it was meant to carry a transaction hash and does not.
 * Mirrors `looksLikeMalformedTxHash` of the API, so the form refuses what the server refuses.
 */
export function txLinkError(value: string | null): string | null {
  if (!value) return null
  const link = value.trim()
  if (extractOnChainTxHash(link)) return null
  const meantAsHash =
    /^0x/i.test(link) ||
    // Longer than an address, so it was meant to be a hash.
    /0x[0-9a-f]{41}/i.test(link) ||
    /\/tx\/0x/i.test(link) ||
    (isExplorerUrl(link) && /\/tx(?:[/?#]|$)/i.test(link))
  return meantAsHash ? malformedText() : null
}

/**
 * The error of a typed value, shown only for the value that was checked (on blur or on submit):
 * typing further, or a reset of the field, hides it.
 */
export function useCheckedError(
  value: string,
  errorOf: (value: string) => string | null,
): { error: string | null; check: () => string | null } {
  const [checked, setChecked] = useState<string | null>(null)
  return {
    error: checked === value ? errorOf(value) : null,
    check: () => {
      setChecked(value)
      return errorOf(value)
    },
  }
}
