import { useCallback } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { withLocalizedCompanyLabels } from '../counterparty-label'

interface ShownParty {
  id: string | null
  name: string | null
  label: string | null
}

const alias = (label: string | null): ShownParty => ({ id: null, name: null, label })

// `CheekyCheeseIT` is the product's own brand name, not a translatable phrase
// (`russian-language.md` proper-noun carve-out): a literal on both locales.
const BRAND = 'CheekyCheeseIT'

// Marker the API books as senderLabel on a PAYOUT_CONFIRMED credit (S2).
const PAYOUT_METHOD_PREFIX = 'PAYOUT_METHOD:'

/**
 * Who a row names as sender and receiver, in the viewer's language; null for a type
 * without parties. `FromTo` prints it and `useShownPartyNames` searches it.
 */
export function useShownParties() {
  const { t } = useLingui()
  return useCallback(
    (rawTx: TransactionDto): { from: ShownParty; to: ShownParty } | null => {
      const companyLabel = t`Рахунок компанії`
      const tx = withLocalizedCompanyLabels(rawTx, companyLabel)
      const from = { id: tx.senderId, name: tx.senderName, label: tx.senderLabel }
      const to = { id: tx.receiverId, name: tx.receiverName, label: tx.receiverLabel }

      const payoutMethodLabel = (label: string | null): string | null => {
        if (!label?.startsWith(PAYOUT_METHOD_PREFIX)) return label
        switch (label.slice(PAYOUT_METHOD_PREFIX.length)) {
          case 'CRYPTO':
            return t`Виплата в USDT`
          case 'ADMIN_USDT':
            return t`Виплата в USDT (підтверджено вручну)`
          case 'CASH':
            return t`Виплата готівкою`
          default:
            return t`Виплата`
        }
      }

      switch (tx.type) {
        // Company (client) → the user who created the transaction.
        case 'ADMIN_INCOME':
        case 'SENIOR_INCOME':
          return { from: alias(tx.senderLabel ?? tx.projectName), to }

        case 'EXPENSE':
          return { from, to: alias(tx.receiverLabel) }

        case 'SALARY':
        // The company pays a drop their share: the sender is the masked brand.
        case 'PAYOUT_DROP':
          return { from: { ...from, label: tx.senderLabel ?? BRAND }, to }

        case 'ADMIN_TRANSFER':
        // Drop registers project income: client company (senderLabel, no senderId) → drop.
        case 'DROP_INCOME':
          return { from, to }

        case 'PAYOUT':
          return { from, to: alias(tx.receiverLabel ?? BRAND) }

        // Drop role - phase 3 (spec §8.4). Sender mirrors the original PAYOUT (drop / senior);
        // receiver is the admin partner chosen during manual confirmation.
        // S2 company-account removal: a new credit row has senderId = null and
        // senderLabel = `PAYOUT_METHOD:<method>` (the DTO carries no requester name). Rows with
        // a senderId (historical) keep the user party.
        case 'PAYOUT_ADMIN':
        case 'PAYOUT_CONFIRMED':
          return {
            from: {
              ...from,
              label: tx.senderId ? tx.senderLabel : payoutMethodLabel(tx.senderLabel),
            },
            to,
          }

        // The company owes a senior or a drop their share: senderLabel='COMPANY', no senderId.
        case 'SENIOR_PENDING_PAYOUT':
        case 'DROP_PENDING_PAYOUT':
        // Owner 2026-12-12: the company pays a manager their earned share (createManagerPayout:
        // senderId = the paying ADMIN, no senderLabel). The sender reads as the company alias,
        // not the admin who pressed the button.
        case 'MANAGER_PAYOUT':
          return { from: alias(tx.senderLabel ?? BRAND), to }

        // A user pays into the company account; the DTO may carry no receiverLabel.
        case 'COMPANY_DEPOSIT':
          return { from, to: alias(tx.receiverLabel ?? companyLabel) }

        case 'DIVIDEND_TO_ADMIN':
          return { from: alias(tx.senderLabel ?? companyLabel), to }
      }
      return null
    },
    [t],
  )
}

/**
 * PR #1629 QA-MED-1: the API strips the receiver of a MANAGER's own payout and returns them no
 * other, so the row names the viewer.
 */
export function withOwnPayoutName(
  tx: TransactionDto,
  role: string,
  user: { id: string; displayName: string } | null,
): TransactionDto {
  if (role !== 'MANAGER' || tx.type !== 'MANAGER_PAYOUT' || !user) return tx
  return {
    ...tx,
    receiverId: tx.receiverId ?? user.id,
    receiverName: tx.receiverName ?? user.displayName,
  }
}

/**
 * Whether the row prints the sender and the receiver. The API strips the parties of a MANAGER's
 * rows, except on their own payout and on an ADMIN-period row (spec §5.1). Elsewhere their row
 * names at most the receiver.
 */
export function showsPartyPair(tx: TransactionDto, role: string): boolean {
  return role !== 'MANAGER' || tx.type === 'MANAGER_PAYOUT' || !!tx.adminPeriod
}

/** The names a row prints, for the search fields of the transaction tables. */
export function useShownPartyNames(role: string) {
  const { user } = useAuth()
  const shownParties = useShownParties()
  return useCallback(
    (tx: TransactionDto): (string | null | undefined)[] => {
      if (!showsPartyPair(tx, role)) return [tx.receiverName]
      const parties = shownParties(withOwnPayoutName(tx, role, user))
      return [parties?.from, parties?.to].map((p) => p?.name ?? p?.label)
    },
    [shownParties, role, user],
  )
}
