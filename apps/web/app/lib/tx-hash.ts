import { useState } from 'react'
import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { extractOnChainTxHash, looksLikeMalformedTxHash } from '@crm/shared'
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
 * A receipt link: refused only when it was meant to carry a transaction hash and does not, or
 * carries one outside an https link (a bare hash), which the API does not store as a link.
 */
export function txLinkError(value: string | null): string | null {
  const refused = extractOnChainTxHash(value)
    ? !/^https:\/\//i.test(String(value))
    : looksLikeMalformedTxHash(value)
  return refused
    ? i18n._(msg`Вкажіть повне посилання на транзакцію, наприклад https://etherscan.io/tx/0x…`)
    : null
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
