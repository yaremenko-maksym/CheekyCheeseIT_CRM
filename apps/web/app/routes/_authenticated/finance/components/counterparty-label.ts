import { msg } from '@lingui/core/macro'
import { COMPANY_ACCOUNT_LABEL, type TransactionDto } from '@crm/shared'
import { i18n } from '@/lib/i18n'

/** Marker the API books as senderLabel on a PAYOUT_CONFIRMED credit (`PAYOUT_METHOD:<method>`). */
const PAYOUT_METHOD_PREFIX = 'PAYOUT_METHOD:'

function payoutMethodLabel(method: string): string {
  switch (method) {
    case 'CRYPTO':
      return i18n._(msg`Виплата в USDT`)
    case 'ADMIN_USDT':
      return i18n._(msg`Виплата в USDT (підтверджено вручну)`)
    case 'CASH':
      return i18n._(msg`Виплата готівкою`)
    default:
      return i18n._(msg`Виплата`)
  }
}

/**
 * server-text PR3 — the server stores the company account as the CODE
 * `COMPANY_ACCOUNT_LABEL` in `senderLabel` / `receiverLabel` (it used to store
 * Russian prose). Every place that prints a counterparty label routes it through
 * here so the code becomes the viewer-locale text, never the raw token. The payout-method marker
 * of a PAYOUT_CONFIRMED credit (company-account removal S2) is localized here too.
 *
 * `companyLabel` is passed in (not read from a module-level constant) because
 * the localized text comes from `useLingui()`, which only a component may call.
 * Any other label (an admin's displayName, the masked `CheekyCheeseIT` brand, a
 * client company name) passes through unchanged; null stays null so callers keep
 * their own fallback.
 */
export function displayCounterpartyLabel(
  label: string | null | undefined,
  companyLabel: string,
): string | null {
  if (label === COMPANY_ACCOUNT_LABEL) return companyLabel
  if (label?.startsWith(PAYOUT_METHOD_PREFIX))
    return payoutMethodLabel(label.slice(PAYOUT_METHOD_PREFIX.length))
  return label ?? null
}

/**
 * Returns the DTO with both counterparty labels localized.
 *
 * An EXPENSE row's `receiverLabel` is the user-typed CATEGORY (free text), not a
 * counterparty — it is left untouched even if it happens to equal the code.
 */
export function withLocalizedCompanyLabels(
  tx: TransactionDto,
  companyLabel: string,
): TransactionDto {
  return {
    ...tx,
    // The method marker stands in for a missing sender; a historical row with one keeps its label.
    senderLabel:
      tx.senderId && tx.senderLabel?.startsWith(PAYOUT_METHOD_PREFIX)
        ? tx.senderLabel
        : displayCounterpartyLabel(tx.senderLabel, companyLabel),
    receiverLabel:
      tx.type === 'EXPENSE'
        ? tx.receiverLabel
        : displayCounterpartyLabel(tx.receiverLabel, companyLabel),
  }
}
