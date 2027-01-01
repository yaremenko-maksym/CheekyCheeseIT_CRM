import type { TransactionDto } from '@crm/shared'
import { withLocalizedCompanyLabels } from '../counterparty-label'

/** The product's own brand name, not a translatable phrase: the same literal in both locales. */
const BRAND = 'CheekyCheeseIT'

export interface TxParty {
  /** Set only for a known user: the party links to the profile. */
  id: string | null
  name: string | null
  label: string | null
}

export interface TxParties {
  from: TxParty
  to: TxParty
}

/** A party that is never a link: a client, an expense category, the company alias. */
const alias = (label: string | null | undefined): TxParty => ({
  id: null,
  name: null,
  label: label ?? null,
})

/** What a party reads as; `null` when the row names nobody on that side. */
export const partyText = (party: TxParty): string | null => party.name ?? party.label

export interface PartyViewer {
  id: string | null | undefined
  displayName: string | null | undefined
  role: string
}

/**
 * PR #1629 QA-MED-1: the API strips the receiver of a MANAGER's own payout and returns them no
 * other, so the row names the viewer.
 */
export function withOwnPayoutName(
  tx: TransactionDto,
  role: string,
  user: Omit<PartyViewer, 'role'> | null,
): TransactionDto {
  if (role !== 'MANAGER' || tx.type !== 'MANAGER_PAYOUT' || !user) return tx
  return {
    ...tx,
    receiverId: tx.receiverId ?? user.id ?? null,
    receiverName: tx.receiverName ?? user.displayName ?? null,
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

/**
 * The pair a viewer may read in the detail and hear in the list. A MANAGER's rows arrive masked:
 * only the payee the API names is left, with no paying side. His own payout (the API returns him
 * no other) names him as the receiver (PR #1629 QA-MED-1). An admin-period row carries both.
 */
export function partiesFor(
  tx: TransactionDto,
  viewer: PartyViewer,
  companyLabel: string,
): TxParties | null {
  if (showsPartyPair(tx, viewer.role))
    return txParties(withOwnPayoutName(tx, viewer.role, viewer), companyLabel)
  return { from: alias(null), to: { id: tx.receiverId, name: tx.receiverName, label: null } }
}

/**
 * Who paid whom: the one source of the visible `FromTo` pair and of the spoken row name
 * (SOL-RB-M-2). `companyLabel` is the localized company-account name; the stored code is replaced
 * by it once, up front. `null` for the kinds no flow ever books.
 */
export function txParties(rawTx: TransactionDto, companyLabel: string): TxParties | null {
  const tx = withLocalizedCompanyLabels(rawTx, companyLabel)
  const sender: TxParty = { id: tx.senderId, name: tx.senderName, label: tx.senderLabel }
  const receiver: TxParty = { id: tx.receiverId, name: tx.receiverName, label: tx.receiverLabel }

  switch (tx.type) {
    // Company (client) → Senior who created the transaction
    // sender_label = client company name, receiver_id = senior user
    case 'ADMIN_INCOME':
    case 'SENIOR_INCOME':
      return { from: alias(tx.senderLabel ?? tx.projectName), to: receiver }

    // `receiverLabel` is the expense category.
    case 'EXPENSE':
      return { from: sender, to: alias(tx.receiverLabel) }

    case 'PAYOUT':
      return { from: sender, to: alias(tx.receiverLabel ?? BRAND) }

    // ADMIN_TRANSFER names both admins.
    case 'ADMIN_TRANSFER':
    // Drop registers project income: client company → drop. The row is booked
    // with senderLabel = client company name (no senderId) and receiverId = the
    // drop, so the sender is the client alias and the receiver the clickable drop.
    case 'DROP_INCOME':
    // PAYOUT_ADMIN shares the PAYOUT_CONFIRMED pair.
    case 'PAYOUT_ADMIN':
    // Drop role - phase 3 (spec §8.4). Sender mirrors the original PAYOUT
    // (drop / senior). Receiver is the admin partner chosen during manual
    // confirmation — surfaced through receiverId/receiverName.
    // S2 company-account removal: a new credit row has senderId = null and
    // senderLabel = `PAYOUT_METHOD:<method>` (the DTO carries no requester name);
    // it reads as a localized method label instead of the raw marker. Rows with a
    // senderId (historical) name the user as before.
    case 'PAYOUT_CONFIRMED':
      return { from: sender, to: receiver }

    case 'SALARY':
    // fix/payout-drop-from-to: the auto-created drop share credited after
    // payPayoutRequest on a drop-project settles (see
    // PendingSettlementService.settleByAdmin). Sender mirrors the funding
    // source: legacy company rows carry senderId=null + senderLabel='COMPANY'
    // (non-clickable alias), ADMIN_PERSONAL rows carry a real senderId/senderName
    // (the admin who personally funded it). Receiver is always the drop.
    case 'PAYOUT_DROP':
      return { from: { ...sender, label: tx.senderLabel ?? BRAND }, to: receiver }

    // The company owes a senior (SENIOR_PENDING_PAYOUT) or a drop (DROP_PENDING_PAYOUT,
    // booked by bookAdminObligations) their share: senderLabel='COMPANY' (no senderId),
    // receiverId = the person.
    case 'SENIOR_PENDING_PAYOUT':
    case 'DROP_PENDING_PAYOUT':
    // Owner 2026-12-12: the company pays a manager his earned share
    // (createManagerPayout: senderId = the paying ADMIN, no senderLabel,
    // receiverId = the manager). The sender reads as the company alias, not
    // the admin who pressed the button.
    case 'MANAGER_PAYOUT':
      return { from: alias(tx.senderLabel ?? BRAND), to: receiver }

    // COMPANY_DEPOSIT (historical): a SENIOR/DROP paid a verified USDT deposit onto the
    // shared company wallet. receiverId=null + receiverLabel=COMPANY code.
    case 'COMPANY_DEPOSIT':
      return { from: sender, to: alias(tx.receiverLabel ?? companyLabel) }

    // DIVIDEND_TO_ADMIN (historical): an ADMIN withdrew dividends from the company account.
    // senderId=null + senderLabel=COMPANY code, receiverId = the admin.
    case 'DIVIDEND_TO_ADMIN':
      return { from: alias(tx.senderLabel ?? companyLabel), to: receiver }

    // Phase 4-B placeholder types (TOV_INCOME, SENIOR_PAID,
    // ADMIN_INCOME_CASH, ADMIN_INCOME_CRYPTO, SENIOR_INCOME_CRYPTO,
    // DIVIDEND_TAX) exist only to satisfy the exhaustive TYPE_LABEL_MESSAGES/
    // TYPE_COLORS Record<> contracts — no current flow ever inserts a row
    // with these types (verified against every `.insert(transactions)` call
    // site), so naming nobody here is correct, not a bug.
    default:
      return null
  }
}
