import {
  ForbiddenException,
  type HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common'
import { and, desc, eq, ilike, isNull, ne, or, sql } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import { DatabaseService } from '../database/database.service'
import { payoutRequests, transactionAuditLog, transactions } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import {
  consumeTxHash,
  describeTxHashClaim,
  findConsumedTxHash,
  namedTransferHash,
  normalizeOnChainTxHash,
  releaseConsumedTxHash,
  settlementConsumesTransfer,
  txHashOrRefuse,
} from './onchain-tx'
import { COMPANY_ACCOUNT_FUNDING_SOURCE } from './company-account-balance'

const PAYOUT_TO_COMPANY_ACCOUNT = COMPANY_ACCOUNT_FUNDING_SOURCE

/** What the record behind a claim is now (`describeReferent`). */
export interface ClaimReferent {
  exists: boolean
  /** The referent represents a real settlement (money moved somewhere); false once deleted. */
  settled: boolean
  status: string | null
  fundingSource: string | null
  currency: string | null
  creditsCompanyAccount: boolean
  /** When the record was soft-deleted (ISO); null while it is live. */
  deletedAt: string | null
  /** The transaction type; null when no transaction exists (a request-only claim, or none). */
  type: string | null
}

/** A claim that follows an ADMIN release: journalled with the claim, logged after the commit. */
export interface ReclaimRecord {
  path: string
  txHash: string
  referenceId: string | null
  actorId: string
}

/** The referent columns every branch of `describeReferent` reads from a ledger row. */
const REFERENT_COLUMNS = {
  status: true,
  fundingSource: true,
  currency: true,
  deletedAt: true,
} as const

/**
 * On-chain transfer claim registry: resolving a receipt's hash transition,
 * ADMIN release of a mis-claimed hash, read-only inspection, and the audit
 * journal helpers for reclaim / divergence / unclaimed credits. Depends on the
 * database only, never on TransactionsService.
 */
/** A PAYOUT ledger row as a claim referent (request-linked stub or request-less row). */
function describePayoutRow(row: {
  status: string
  fundingSource: string | null
  currency: string
  deletedAt: Date | null
}): ClaimReferent {
  const settled = row.status === 'PAID' && !row.deletedAt
  return {
    exists: true,
    settled,
    status: row.status,
    fundingSource: row.fundingSource,
    currency: row.currency,
    // A payout credits the pool only through the COMPANY_ACCOUNT marker;
    // CASH / ADMIN_USDT settlements are `settled` but not crediting.
    creditsCompanyAccount:
      settled && row.fundingSource === PAYOUT_TO_COMPANY_ACCOUNT && row.currency === 'USDT',
    deletedAt: row.deletedAt?.toISOString() ?? null,
    type: 'PAYOUT',
  }
}

@Injectable()
export class OnChainClaimService {
  private readonly logger = new Logger(OnChainClaimService.name)

  constructor(private readonly db: DatabaseService) {}

  /**
   * MED-F (security-review round 4) — ONE rule for every receipt change on a
   * crediting row, shared by `attachOrReplaceReceipt` AND
   * `adminUpdateTransaction`.
   *
   * Round 3 guarded only the first entrance; `PATCH /transactions/:id/admin-edit`
   * could still re-point a credited admin income at a transfer another
   * settlement had already consumed — two crediting rows, one transfer. A guard
   * with a known bypass is worse than no guard: the next reader trusts it.
   * Both entrances now call this, so a third one has a single thing to reuse.
   *
   * Returns what the caller must apply:
   *   • `txHashPatch` — the recorded-hash column change (may be empty),
   *   • `claimHash`   — a hash to claim inside the caller's transaction,
   *   • `staleClaim`  — the old receipt link named the recorded hash and the new
   *                     evidence dropped it while the claim stands; the claim is
   *                     KEPT (the transfer really was consumed by this credit) and
   *                     the divergence is recorded. False when the hash was typed
   *                     separately from the old receipt: that receipt never named it.
   *
   * Throws 400 when the new evidence points at a transfer owned by a DIFFERENT
   * row, unless both are incomes (`consumeTxHash`). Ownership, not value: re-attaching this row's
   * own receipt is fine (MED-G — the value-only comparison rejected honest users on their own data).
   *
   * Throws 400 FINANCE_TX_HASH_INVALID when a NEW link names a malformed hash: read as "no hash"
   * it would be stored with no claim. The link the row already stores is no new evidence.
   */
  async resolveReceiptHashTransition(
    tx: typeof transactions.$inferSelect,
    nextExternalUrl: string | null,
    currentUser: SessionUser,
  ): Promise<{
    txHashPatch: { txHash?: string | null }
    claimHash: string | null
    staleClaim: boolean
  }> {
    if (tx.type === 'SENIOR_INCOME' || tx.type === 'DROP_INCOME') {
      await this.assertIncomeLinkFree(nextExternalUrl, currentUser, tx)
    }
    if (tx.type !== 'ADMIN_INCOME' && tx.type !== 'SALARY') {
      return { txHashPatch: {}, claimHash: null, staleClaim: false }
    }

    const currentHash = normalizeOnChainTxHash(tx.txHash)
    const nextHash =
      nextExternalUrl === tx.receiptExternalUrl
        ? normalizeOnChainTxHash(nextExternalUrl)
        : txHashOrRefuse(nextExternalUrl)

    const rowConsumesTransfer = settlementConsumesTransfer(
      tx.type === 'SALARY'
        ? { kind: 'SALARY', paid: tx.status === 'PAID' }
        : { kind: 'ADMIN_INCOME' },
    )
    if (!rowConsumesTransfer) {
      return { txHashPatch: {}, claimHash: null, staleClaim: false }
    }

    if (nextHash === currentHash) {
      // Unchanged evidence (including re-attaching the same link) — no-op.
      return { txHashPatch: {}, claimHash: null, staleClaim: false }
    }

    if (!nextHash) {
      // LOW (round 4): the new receipt carries no hash. The old claim STAYS —
      // that transfer really did fund this credit and must not become
      // re-spendable — so the recorded hash stays too (column and registry
      // agree). The evidence/hash divergence is what gets recorded, if the old link carried
      // the hash. currentHash is non-null here: the equal-hash case returned above.
      const staleClaim = normalizeOnChainTxHash(tx.receiptExternalUrl) === currentHash
      return { txHashPatch: {}, claimHash: null, staleClaim }
    }

    const consumed = await findConsumedTxHash(this.db.db, nextHash)
    const own = consumed?.referenceId === tx.id
    const sharedIncome = tx.type === 'ADMIN_INCOME' && consumed?.purpose === 'ADMIN_INCOME'
    if (consumed && !own && !sharedIncome) {
      throw await this.consumedRefusal(nextHash, currentUser)
    }

    return {
      txHashPatch: { txHash: nextHash },
      // Already ours (referenceId === tx.id) → nothing to claim again.
      claimHash: own ? null : nextHash,
      staleClaim: false,
    }
  }

  /**
   * Issue #1721: a SENIOR or DROP income names the client's transfer but never claims it, because
   * the payout of that same income may be paid with it. So a NEW link is refused when its hash is
   * malformed, or when a payout, a salary or a deposit holds the transfer. The income's own payout
   * does not count, and neither does another income (owner decision 2026-12-27): the ADMIN sees a
   * warning instead (`sharedTransferIncomeIds`). The link `row` already stores is no new evidence;
   * `validateTransaction` checks it.
   */
  async assertIncomeLinkFree(
    nextExternalUrl: string | null | undefined,
    currentUser: SessionUser,
    row?: Pick<typeof transactions.$inferSelect, 'receiptExternalUrl' | 'payoutRequestId'>,
  ): Promise<void> {
    if (row && nextExternalUrl === row.receiptExternalUrl) return
    const txHash = txHashOrRefuse(nextExternalUrl)
    const holder = await findConsumedTxHash(this.db.db, txHash)
    if (!holder || holder.purpose === 'ADMIN_INCOME') return
    if (row?.payoutRequestId && holder.referenceId === row.payoutRequestId) return
    throw await this.consumedRefusal(txHash, currentUser)
  }

  /**
   * The refusal for a transfer another record holds. An ADMIN whose blocker is a soft-deleted
   * record is told so, because only an ADMIN can release that claim; every other role gets the
   * generic code and no lookup, so nothing tells it that a deleted record exists.
   *
   * Reads on the base connection by default: after the 23505 of a lost claim the caller's
   * transaction is aborted, so call this once that transaction has ended. A caller still inside a
   * healthy transaction passes it as `conn`.
   */
  async consumedRefusal(
    txHash: string | null,
    currentUser: SessionUser,
    conn: DrizzleTx = this.db.db as unknown as DrizzleTx,
  ): Promise<HttpException> {
    if (txHash && currentUser.role === 'ADMIN') {
      const claim = await findConsumedTxHash(conn, txHash)
      if (claim) {
        const holder = await this.describeReferent(conn, claim.purpose, claim.referenceId)
        if (holder.deletedAt) {
          return apiError('FINANCE_TX_HASH_HELD_BY_DELETED', HttpStatus.BAD_REQUEST)
        }
      }
    }
    return apiError('FINANCE_TX_HASH_ALREADY_CONSUMED', HttpStatus.BAD_REQUEST)
  }

  /**
   * MED-G (security-review round 4) — ADMIN releases a mis-claimed hash.
   *
   * The escape hatch for the lock-outs a permanent claim creates: a typo'd hash
   * burning a stranger's transfer, or a deposit that can never be credited
   * because its hash collided. Deleting the row does not help — the registry
   * outlives its referent by design.
   *
   * Two conditions make the release safe to have:
   *   • ADMIN only (not the SENIOR/DROP who submitted the hash — otherwise
   *     "release then re-spend" becomes the new double-spend), and
   *   • it is JOURNALED: who, when, which hash, which claim, and why. A silent
   *     un-spend would trade one problem for a worse one.
   */
  async releaseOnChainHash(
    txHash: string,
    reason: string,
    currentUser: SessionUser,
  ): Promise<{
    txHash: string
    purpose: string
    referenceId: string | null
    /**
     * MED-P: `creditsCompanyAccount === false` does NOT mean "safe to release".
     * A CASH / ADMIN_USDT payout is `settled: true` with
     * `creditsCompanyAccount: false` — the transfer was really spent, it just
     * never entered the pool. Read both fields.
     */
    referent: ClaimReferent
    /** The other live income that names this transfer and holds the claim now; null = free. */
    heldBy: string | null
  }> {
    if (currentUser.role !== 'ADMIN') throw new ForbiddenException()

    const normalized = normalizeOnChainTxHash(txHash)
    if (!normalized) {
      throw apiError('FINANCE_TX_HASH_INVALID', HttpStatus.BAD_REQUEST)
    }
    const trimmedReason = reason.trim()
    if (trimmedReason.length === 0) {
      throw apiError('FINANCE_TX_HASH_RELEASE_REASON_REQUIRED', HttpStatus.BAD_REQUEST)
    }

    const result = await this.db.db.transaction(async (dbtx) => {
      const released = await releaseConsumedTxHash(dbtx, normalized, currentUser.id, trimmedReason)
      if (!released) {
        throw apiError('FINANCE_TX_HASH_NOT_CONSUMED', HttpStatus.NOT_FOUND)
      }

      // MED-K (round 5): report what the row that held the claim still is.
      // Releasing does not un-credit anything, so an admin who releases a live
      // settlement has just made that transfer spendable a second time — they
      // must see that consequence in the response, not discover it at
      // reconciliation. MED-P (round 6): `settled` is reported alongside
      // `creditsCompanyAccount`, because a CASH/ADMIN_USDT payout is spent
      // without ever crediting the pool.
      const referent = await this.describeReferent(dbtx, released.purpose, released.referenceId)

      const heldBy = await this.findOtherIncome(dbtx, normalized, released.referenceId)
      if (heldBy) {
        await consumeTxHash(dbtx, {
          txHash: normalized,
          purpose: 'ADMIN_INCOME',
          referenceId: heldBy,
          consumedByUserId: currentUser.id,
        })
      }

      // Journal INSIDE the same transaction — a release without its record must
      // be impossible. `targetId` points at the row that held the claim when
      // known, else at the actor (the audit table takes a bare uuid, no FK).
      await dbtx.insert(transactionAuditLog).values({
        actorId: currentUser.impersonatorId ?? currentUser.id,
        targetId: released.referenceId ?? currentUser.id,
        action: 'ONCHAIN_HASH_RELEASED',
        metadata: {
          txHash: released.txHash,
          purpose: released.purpose,
          referenceId: released.referenceId,
          reason: trimmedReason,
          referent,
          heldBy,
        },
      })

      return { ...released, referent, heldBy }
    })

    // LOW (round 5): log AFTER the commit. Logging inside the transaction
    // announced a release that a later failure would have rolled back — a log
    // that says "released" for something that never happened is worse than no
    // log on the one path whose whole point is traceability.
    this.logger.warn(
      `[onchain-registry] hash RELEASED by admin ${currentUser.id} — ` +
        `purpose=${result.purpose} referenceId=${result.referenceId ?? 'none'} ` +
        `referentSettled=${result.referent.settled} ` +
        `referentCreditsCompanyAccount=${result.referent.creditsCompanyAccount}. ` +
        (result.heldBy
          ? `The claim moved to income ${result.heldBy}.`
          : `The transfer can be settled again.`),
    )

    return result
  }

  /** Another live income that names the transfer: it credits the same money, so it keeps the claim. */
  private async findOtherIncome(
    dbtx: DrizzleTx,
    txHash: string,
    exceptId: string | null,
  ): Promise<string | null> {
    const rows = await dbtx.query.transactions.findMany({
      where: and(
        eq(transactions.type, 'ADMIN_INCOME'),
        isNull(transactions.deletedAt),
        exceptId ? ne(transactions.id, exceptId) : undefined,
        or(
          ilike(transactions.txHash, `%${txHash}%`),
          ilike(transactions.receiptExternalUrl, `%${txHash}%`),
        ),
      ),
      orderBy: [transactions.createdAt],
      columns: { id: true, txHash: true, receiptExternalUrl: true },
    })
    return rows.find((row) => namedTransferHash(row) === txHash)?.id ?? null
  }

  /**
   * MED-K (round 5) — read-only view of a hash's registry state.
   *
   * Before this, a release was blind: the only way to learn who owned a claim
   * was to call the release, which destroyed it. A typo therefore silently
   * freed somebody ELSE's legitimate claim — the same "act without seeing"
   * failure this whole PR is about. ADMIN (the roles that already
   * see the finance ledger) can now look first.
   */
  async inspectOnChainHash(txHash: string, currentUser: SessionUser) {
    if (currentUser.role !== 'ADMIN') {
      throw new ForbiddenException()
    }
    const normalized = normalizeOnChainTxHash(txHash)
    if (!normalized) {
      throw apiError('FINANCE_TX_HASH_INVALID', HttpStatus.BAD_REQUEST)
    }

    const claim = await describeTxHashClaim(this.db.db, normalized)
    if (!claim) {
      return { txHash: normalized, claimed: false as const }
    }

    const referent = await this.describeReferent(
      this.db.db as unknown as DrizzleTx,
      claim.purpose,
      claim.referenceId,
    )

    return {
      txHash: claim.txHash,
      claimed: claim.releasedAt === null,
      purpose: claim.purpose,
      referenceId: claim.referenceId,
      consumedByUserId: claim.consumedByUserId,
      consumedAt: claim.createdAt.toISOString(),
      releasedAt: claim.releasedAt ? claim.releasedAt.toISOString() : null,
      releasedBy: claim.releasedBy,
      releasedReason: claim.releasedReason,
      // What releasing this claim would mean. MED-P: read `settled` TOGETHER
      // with `creditsCompanyAccount` — a CASH/ADMIN_USDT payout is settled
      // without crediting the pool, so `creditsCompanyAccount: false` is not a
      // green light.
      referent,
    }
  }

  /**
   * Describe the row that holds/held a claim: does it still CREDIT the company
   * account, and — if not — why not.
   *
   * MED-P (security-review round 6): `creditsCompanyAccount: false` is NOT a
   * "safe to release" verdict, and presenting the bare boolean as the decisive
   * fact invited exactly that reading. A payout confirmed manually as CASH or
   * ADMIN_USDT legitimately has `fundingSource: null` and never touches the
   * company balance — yet it consumed a REAL transfer, so releasing its claim
   * still makes that transfer spendable again. The extra fields say which case
   * you are looking at: `settled: true` with `creditsCompanyAccount: false`
   * means "spent, just not into the pool".
   *
   * The crediting predicates mirror `computeCompanyAccountBalanceFromLedger`
   * term-for-term, so "credits" here means exactly what the balance means.
   *
   * Issue #1697: the balance skips soft-deleted rows, so a deleted referent is neither settled
   * nor crediting; `deletedAt` says why.
   */
  async describeReferent(
    dbtx: DrizzleTx,
    purpose: string,
    referenceId: string | null,
  ): Promise<ClaimReferent> {
    const missing: ClaimReferent = {
      exists: false,
      settled: false,
      status: null,
      fundingSource: null,
      currency: null,
      creditsCompanyAccount: false,
      deletedAt: null,
      type: null,
    }
    if (!referenceId) return missing

    if (purpose === 'PAYOUT') {
      const row = await dbtx.query.transactions.findFirst({
        where: and(eq(transactions.payoutRequestId, referenceId), eq(transactions.type, 'PAYOUT')),
        // LOW-1 (round 7): deterministic pick. Several PAYOUT rows for one
        // request should not exist, but an unordered read would leave WHICH one
        // answers a money-path question up to chance. A live row answers before a deleted one.
        orderBy: [sql`${transactions.deletedAt} IS NOT NULL`, desc(transactions.createdAt)],
        columns: REFERENT_COLUMNS,
      })

      if (!row) {
        // LOW-1 (round 7) — and this one is real for us: the accounting import
        // brought over payouts settled WITHOUT the placeholder PAYOUT row this
        // branch reads. Answering `missing` for those says "no settlement
        // found", which an admin reads as "safe to release" — precisely the
        // misreading MED-P set out to prevent, now on imported data. Fall back
        // to the payout_request itself: its own status and hash prove the
        // settlement happened even when the ledger stub does not exist.
        const request = await dbtx.query.payoutRequests.findFirst({
          where: eq(payoutRequests.id, referenceId),
          columns: { status: true, txHash: true },
        })
        if (!request) {
          // OD-HASH: `confirmPayout` on a request-less PAYOUT claims with the PAYOUT row's own id,
          // so such a claim is described from that row, not reported as missing.
          const own = await dbtx.query.transactions.findFirst({
            where: and(eq(transactions.id, referenceId), eq(transactions.type, 'PAYOUT')),
            columns: REFERENT_COLUMNS,
          })
          if (!own) return missing
          return describePayoutRow(own)
        }
        return {
          exists: true,
          settled: request.status === 'PAID',
          status: request.status,
          // No stub row → no funding marker exists to read (unknown, not "did
          // not credit"); `settled` carries the load here.
          fundingSource: null,
          currency: null,
          // The balance formula sums PAYOUT ledger rows, so without one this
          // payout contributes nothing to the pool — but it IS settled.
          creditsCompanyAccount: false,
          deletedAt: null,
          type: null,
        }
      }

      return describePayoutRow(row)
    }

    const row = await dbtx.query.transactions.findFirst({
      where: eq(transactions.id, referenceId),
      columns: { ...REFERENT_COLUMNS, type: true },
    })
    if (!row) return missing

    const settled = row.status === 'PAID' && !row.deletedAt
    const creditsCompanyAccount =
      settled &&
      row.currency === 'USDT' &&
      (row.type === 'COMPANY_DEPOSIT' ||
        // OD-HASH: every ADMIN_INCOME claims its transfer now, but only a historical pool-funded
        // one ever credited the company balance, so the balance predicate stays the marker.
        (row.type === 'ADMIN_INCOME' && row.fundingSource === PAYOUT_TO_COMPANY_ACCOUNT))

    return {
      exists: true,
      settled,
      status: row.status,
      fundingSource: row.fundingSource,
      // LOW (round 7): currency is part of the crediting predicate, so without
      // it a non-USDT income shows `settled: true, credits: false` with nothing
      // explaining why.
      currency: row.currency,
      creditsCompanyAccount,
      deletedAt: row.deletedAt?.toISOString() ?? null,
      type: row.type,
    }
  }

  /**
   * MED-J (round 5) — a released transfer is being spent again.
   *
   * Legitimate by construction (that is what a release is FOR), but the PAIR of
   * events — released by X for reason R, then consumed again by Y — is what an
   * investigation reconstructs, and only the second half is visible from the
   * ledger. Recorded in the same transaction as the new claim; the caller passes the returned
   * record to `logReclaimAfterRelease` once that transaction has committed.
   */
  async recordReclaimAfterRelease(dbtx: DrizzleTx, params: ReclaimRecord): Promise<ReclaimRecord> {
    await dbtx.insert(transactionAuditLog).values({
      actorId: params.actorId,
      targetId: params.referenceId ?? params.actorId,
      action: 'ONCHAIN_HASH_RECLAIMED_AFTER_RELEASE',
      metadata: {
        path: params.path,
        txHash: normalizeOnChainTxHash(params.txHash),
        referenceId: params.referenceId,
      },
    })
    return params
  }

  /**
   * Issue #1697: the WARN line of a reclaim, AFTER the commit and once. Inside the transaction it
   * was also written for a claim that rolled back, and again for every deadlock retry. `null`
   * (the claim followed no release) logs nothing.
   */
  logReclaimAfterRelease(record: ReclaimRecord | null): void {
    if (!record) return
    this.logger.warn(
      `[onchain-registry] previously RELEASED hash consumed again — ` +
        `path=${record.path} referenceId=${record.referenceId ?? 'none'} actorId=${record.actorId}.`,
    )
  }

  /**
   * LOW (security-review round 4) — the receipt on a crediting row lost its
   * hash while the old claim stands.
   *
   * The claim is deliberately KEPT (that transfer really did fund this credit;
   * releasing it automatically would make it re-spendable), so evidence and
   * registry now describe different things. Silent divergence is what an
   * auditor must never meet — record it. An ADMIN who decides the old claim was
   * wrong has `releaseOnChainHash` for that, and it journals the decision.
   */
  async recordReceiptClaimDivergence(
    dbtx: DrizzleTx,
    params: { path: string; transactionId: string; actorId: string },
  ): Promise<void> {
    await dbtx.insert(transactionAuditLog).values({
      actorId: params.actorId,
      targetId: params.transactionId,
      action: 'RECEIPT_DROPPED_ONCHAIN_HASH',
      metadata: {
        path: params.path,
        reason: 'new-receipt-carries-no-tx-hash-existing-claim-kept',
      },
    })
    this.logger.warn(
      `[onchain-registry] receipt replaced with one carrying NO tx hash on a crediting row — ` +
        `path=${params.path} transactionId=${params.transactionId} actorId=${params.actorId}. ` +
        `The previous claim is kept; use releaseOnChainHash if it was wrong.`,
    )
  }

  /**
   * MED-1 (security-review PR #438) — make an UNCLAIMED credit observable.
   *
   * A company-account credit whose on-chain evidence carries no usable hash
   * (an `…/address/0x…` explorer link, a non-Ethereum explorer) is legitimate
   * legacy behaviour, so it is allowed — but it has the exact SHAPE of the
   * HIGH-1 bug ("money moved, registry untouched"). Silent tolerance means an
   * auditor cannot tell a legacy link from a bypass, so every occurrence is
   * recorded in `transaction_audit_log` (and logged at WARN) with the row id.
   */
  async recordUnclaimedCredit(
    dbtx: DrizzleTx,
    params: { path: string; transactionId: string; actorId: string },
  ): Promise<void> {
    // LOW (round 3): a WARN line drowns in a busy log and cannot be queried, so
    // the fact is ALSO persisted — in the SAME transaction as the credit, so
    // the trail can never disagree with the ledger.
    await dbtx.insert(transactionAuditLog).values({
      actorId: params.actorId,
      targetId: params.transactionId,
      action: 'CREDIT_WITHOUT_ONCHAIN_CLAIM',
      metadata: {
        path: params.path,
        reason: 'receipt-link-carries-no-tx-hash',
      },
    })
    this.logger.warn(
      `[onchain-registry] company-account credit WITHOUT an on-chain claim — ` +
        `path=${params.path} transactionId=${params.transactionId} actorId=${params.actorId}. ` +
        `The receipt link carries no 0x+64hex tx hash, so the transfer stays spendable ` +
        `by another settlement path. Verify the receipt.`,
    )
  }
}
