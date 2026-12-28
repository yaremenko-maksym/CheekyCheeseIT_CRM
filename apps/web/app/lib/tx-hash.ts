import { useState } from 'react'
import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import {
  attachReceiptSchema,
  extractOnChainTxHash,
  extractTransferHash,
  isExplorerUrl,
  looksLikeMalformedTxHash,
  namesTwoTransfers,
} from '@crm/shared'
import { translateApiError, translateZodMessage } from '@/lib/axios-utils'

/** The text that the server's own refusal of a value that names two transfers gets. */
function twoTransfersText(): string {
  return translateApiError('FINANCE_TX_LINK_TWO_TRANSFERS', undefined)
}

/** A field for an Ethereum transaction hash: a bare hash, a link that carries one, or nothing. */
export function txHashError(value: string): string | null {
  if (!value.trim() || extractOnChainTxHash(value)) return null
  // The text that the server's own refusal of the same input gets.
  return namesTwoTransfers(value)
    ? twoTransfersText()
    : translateApiError('FINANCE_ETHEREUM_TX_HASH_INVALID', undefined)
}

/**
 * A receipt link: refused only when it was meant to carry a transaction hash and does not, or
 * carries one outside an https link (a bare hash), which the API does not store as a link. Any
 * other value the API refuses as a link gets the API's own text here. `explorerOnly` (USDT): a link
 * to another site is named as that first.
 */
export function txLinkError(value: string | null, explorerOnly = false): string | null {
  if (explorerOnly && /^https:\/\/./i.test(String(value)) && !isExplorerUrl(String(value))) {
    return translateZodMessage('zod.RECEIPT_USDT_LINK_REQUIRED')!
  }
  if (namesTwoTransfers(value)) return twoTransfersText()
  const refused =
    looksLikeMalformedTxHash(value) ||
    (extractTransferHash(value) && !/^https:\/\//i.test(String(value)))
  if (refused) {
    return i18n._(msg`Вкажіть повне посилання на транзакцію, наприклад https://etherscan.io/tx/0x…`)
  }
  if (!value?.trim()) return null
  const link = attachReceiptSchema.shape.receiptExternalUrl.safeParse(value)
  return translateZodMessage(link.error?.issues[0]!.message) ?? null
}

/** The explorer page of a recorded hash: the receipt's own link if it names the hash (any chain). */
export function transferUrl(hash: string, receiptLink: string | null): string {
  const named = receiptLink && isExplorerUrl(receiptLink) && extractTransferHash(receiptLink)
  if (named && named === hash.toLowerCase()) return receiptLink
  return hash.startsWith('0x')
    ? `https://etherscan.io/tx/${hash}`
    : `https://tronscan.org/#/transaction/${hash}`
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
