/**
 * InvoicesService — unit tests.
 *
 * Harness rationale: drizzle predicates are circular so we use a
 * semantic-only stub (same approach as documents.service.spec.ts). External
 * services (PDF, Documents, S3, Notifications, Config) are fully mocked so
 * the assertions focus on the contract between InvoicesService and its
 * collaborators:
 *   - autoCreate triggers the PDF generator + uploadInternal + insert
 *     signature + emit notification, in that order
 *   - sign verifies the hash before accepting the COUNTERPARTY signature
 *   - RBAC denies non-counterparty viewers
 *   - verify only exposes public fields
 *
 * Coverage:
 *  - autoCreate idempotent (re-trigger no-op)
 *  - autoCreate full happy path
 *  - autoCreate skips non-SENIOR_INCOME / non-SALARY
 *  - sign: 403 for non-counterparty
 *  - sign: 409 already signed
 *  - sign: 409 hash mismatch (tampered PDF)
 *  - listInvoices: returns array of items
 *  - verifyInvoice: returns only public fields
 *  - verifyInvoice: 404 when invoice missing
 */
import '../test/__test-helpers__/stub-heavy-packages'
import { Logger } from '@nestjs/common'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { FastifyRequest } from 'fastify'
import { NOTIFICATION_TITLES, type SessionUser } from '@crm/shared'
import { InvoicesService } from './invoices.service'
import { sha256Hex } from '../common/pdf/pdf.utils'
// security-review PR #456 round 2: autoCreateForSeniorPayout/autoCreateForPayout
// /autoCreateForSalary/signInvoice's linked-income lookup now read the
// `nonDeletedTransactions` VIEW via `.select().from(...)` instead of the
// relational-query `transactions.findFirst/findMany` — the harness below
// compares the `.from(...)` argument by reference to route the stub.
import { documents, nonDeletedTransactions } from '../database/schema'

const u = (id: string, role: SessionUser['role'], name = id): SessionUser => ({
  id,
  role,
  displayName: name,
  email: `${id}@x.com`,
  avatarUrl: null,
  locale: 'uk',
  seniorSharePercent: 26,
})

const ADMIN = u('admin-1', 'ADMIN', 'Maksym')
const SENIOR = u('senior-1', 'SENIOR', 'Alice')
const SENIOR2 = u('senior-2', 'SENIOR', 'Bob')
const JUNIOR = u('junior-1', 'JUNIOR', 'Carol')

// security-review round 6 (PR #600, MED-H): the REAL sha256 of the harness's
// default `pdfBuffer` (`Buffer.from('PDFDATA')`, see `buildHarness` below) —
// NOT the `pdfHash = 'b'.repeat(64)` placeholder used elsewhere in this file
// for the CREATE-time mock return value. `signInvoice`'s COMPANY-signature
// hash-equality check runs the ACTUAL `sha256Hex` on the ACTUAL buffer
// `getObject` returns, so a test that wants that check to PASS (to reach
// code past it) must seed the real digest, not the placeholder.
const REAL_PDF_HASH = sha256Hex(Buffer.from('PDFDATA'))

interface TxRow {
  id: string
  type: string
  status: string
  amount: string
  currency: string
  senderId: string | null
  receiverId: string | null
  projectId: string | null
  payoutRequestId?: string | null
  invoiceDocumentId: string | null
  salaryMonth: string | null
  txDate: Date
  createdAt: Date
}

interface SigRow {
  id: string
  transactionId: string
  signerRole: 'COMPANY' | 'COUNTERPARTY'
  signerId: string
  pdfHash: string
  ipAddress: string | null
  userAgent: string | null
  method: 'AUTO_COMPANY' | 'MANUAL_CLICK'
  signedAt: Date
  // security-review round 2 (PR #600, HIGH-1/MED-3 mutation-gate closure):
  // optional so every EXISTING fixture (which never set these) keeps
  // getting `undefined` — same effective "no snapshot" shape as before —
  // while a test that DOES care about the NULL-snapshot fallback branch in
  // verifyInvoice can set `amountSnapshot: null` explicitly.
  amountSnapshot?: string | null
  currencySnapshot?: string | null
}

interface UserRow {
  id: string
  displayName: string
  role: string
  paymentMethod?: string | null
  walletUsdtErc20?: string | null
  walletUsdtLabel?: string | null
  bankUahRecipient?: string | null
  bankUahIban?: string | null
  bankUahRnokpp?: string | null
  bankUahBankName?: string | null
  /** `users.locale` is NOT NULL DEFAULT 'uk' — the harness mirrors that default. */
  locale?: 'uk' | 'en'
  createdAt?: Date
}

interface ProjectRow {
  id: string
  name: string
}

interface SignedContractRow {
  userId: string
  templateId: string
  contractNumber: string
  targetRole: string
  signedAt: Date
}

interface HarnessState {
  txs: TxRow[]
  sigs: SigRow[]
  users: UserRow[]
  projects: ProjectRow[]
  signedContracts?: SignedContractRow[]
}

function buildHarness(state: HarnessState) {
  // Control hints set by tests BEFORE invoking the service:
  //  - findTxId             — pinned transactions.findFirst target id
  //  - lookupProjectId      — pinned projects.findFirst target id
  //  - userFindFirstQueue   — list of ids consumed in order by users.findFirst
  //  - sigQueueRoles        — for sign(), order of signature lookups
  //                           (the service does COUNTERPARTY-lookup then
  //                           COMPANY-lookup; tests pre-seed the queue)
  const ctrl = {
    findTxId: null as string | null,
    lookupProjectId: null as string | null,
    userFindFirstQueue: [] as string[],
    sigQueueRoles: [] as Array<'COMPANY' | 'COUNTERPARTY'>,
    // task-aggregate-invoice-per-payout. When set, transactions.findMany
    // returns the SENIOR_INCOME / DROP_INCOME rows from `state.txs` whose
    // `payoutRequestId` matches this value. Used by autoCreateForPayout
    // happy-path tests.
    linkedPayoutRequestId: null as string | null,
    // The projects lookup id queue: autoCreateForPayout iterates over the
    // linked income rows and calls projects.findFirst once per unique project.
    // The test seeds the queue in the order the service will consume them.
    projectFindQueue: [] as string[],
    // backlog 407: number of batched projects.findMany calls (signInvoice).
    projectFindManyCalls: 0,
    // task-aggregate-invoice-per-payout. When set, the update().set().where()
    // patch targets this specific tx id instead of the `findTxId` (used by
    // aggregated PAYOUT flow which queries the PAYOUT row via findFirst but
    // patches it via a separate update keyed on its id).
    updateTargetTxId: null as string | null,
    // security-review round 6 (PR #600, MED-H mutation-gate closure): models
    // the MED-1 concurrent void→reissue race `signInvoice`'s own `FOR
    // UPDATE` lock guards against — when set, the lock-read inside
    // `signInvoice`'s `db.transaction` returns THIS `invoiceDocumentId`
    // instead of the live `state.txs` value, letting a test simulate "the
    // document moved off from under us between the initial fetch and the
    // lock" without needing real transactional concurrency.
    lockedDocIdOverride: undefined as string | null | undefined,
  }

  // -------- select chains --------
  // We model two distinct chains because the service uses two distinct
  // call shapes that cannot share a builder:
  //   (1) select({field}).from(users).where().orderBy().limit()      ← admin lookup
  //   (2) select().from(invoice_signatures).where().limit()          ← sig role lookup
  //   (3) select({fields...}).from(transactions).leftJoin(users).where().orderBy()
  //                                                                  ← list (no limit)
  //   (4) select({fields...}).from(invoice_signatures).leftJoin(users).where()
  //                                                                  ← awaited array
  //
  // Heuristic to distinguish:
  //   - If the resulting builder's .limit() is called → admin lookup or sig lookup
  //     - if fields contains 'id'-only → admin lookup
  //     - else → sig lookup
  //   - If .orderBy() is awaited (no .limit follow-up) → listInvoices
  //   - If .where() result is awaited directly (no orderBy/limit) → all-sigs

  function buildSelectBuilder(fields: unknown) {
    return {
      from: (t: unknown) => {
        let condition: SQL | undefined
        const chain = {
          where: (p: SQL | undefined) => {
            condition = p
            return chain
          },
          leftJoin: (_t2: unknown, _on: unknown) => chain,
          innerJoin: (_t2: unknown, _on: unknown) => chain,
          // security-review round 6 (PR #600, MED-H mutation-gate closure):
          // `.for('update')` — the row-lock read inside `signInvoice`'s own
          // `db.transaction` (see `resolveLimit`'s new `invoiceDocumentId`-
          // only branch below). A no-op passthrough, same as `where`/
          // `leftJoin` above — this harness does not model row locking.
          for: (_mode: unknown) => chain,
          orderBy: (_o: unknown) => {
            // Make orderBy return a chainable: limit() OR awaited-list.
            const ordered = {
              limit: async (lim: number) => resolveLimit(lim, fields, t, condition),
              then: (resolve: (v: unknown) => void) => {
                // security-review round 4 (PR #600, HIGH-3 mutation-gate
                // closure): route by `fields` — a bare `.select()` (no
                // field map, `fields` undefined) is what
                // `resolvePayoutAggregateAmount`'s linked-income query
                // uses (`.select().from(nonDeletedTransactions).where(...)
                // .orderBy(...)`, awaited directly, no `.limit()`); ordering
                // does not change a row's SHAPE, only its sequence, and
                // this harness does not model sequence — so it belongs on
                // the SAME raw-row path as the no-`orderBy()` bare-select
                // case (`resolveSelectArray`), not the `listInvoices`
                // synthesis. `select({...})` WITH a field map is the one
                // caller that actually wants `resolveOrderByList()`
                // (listInvoices's own `.orderBy()` call, also awaited
                // directly with no `.limit()`).
                resolve(fields ? resolveOrderByList() : resolveSelectArray(t))
              },
            }
            return ordered
          },
          limit: async (lim: number) => resolveLimit(lim, fields, t, condition),
          then: (resolve: (v: unknown) => void) => {
            resolve(resolveSelectArray(t))
          },
        }
        return chain
      },
    }
  }

  function resolveLimit(lim: number, fields: unknown, table?: unknown, condition?: SQL): unknown[] {
    // security-review PR #456 round 2: single-tx-by-id fetch via the
    // `nonDeletedTransactions` VIEW — `.select().from(nonDeletedTransactions)
    // .where(eq(id, X)).limit(1)` (autoCreateForSeniorPayout/
    // autoCreateForPayout/autoCreateForSalary). Routed by comparing the
    // `.from(...)` argument by reference, since `fields` is bare (no
    // column-map) for this call shape, same as the sig-lookup default branch
    // below used to assume.
    if (table === nonDeletedTransactions) {
      const id = ctrl.findTxId
      const t = id ? state.txs.find((x) => x.id === id) : state.txs[0]
      return t ? [t] : []
    }
    // Contract number lookup: select({contractNumber}) + innerJoin + where + orderBy + limit(1)
    if (
      fields &&
      typeof fields === 'object' &&
      Object.keys(fields as object).length === 1 &&
      'contractNumber' in (fields as object)
    ) {
      // The service looks up by userId + role; we return the first match from
      // the harness signedContracts list (tests seed it in desired order).
      const contracts = state.signedContracts ?? []
      return contracts.slice(0, lim).map((c) => ({ contractNumber: c.contractNumber }))
    }
    // Admin lookup: select({id}) + orderBy(asc) + limit(1)
    if (
      fields &&
      typeof fields === 'object' &&
      Object.keys(fields as object).length === 1 &&
      'id' in (fields as object)
    ) {
      return state.users
        .filter((u_) => u_.role === 'ADMIN')
        .sort((a, b) => (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0))
        .slice(0, lim)
        .map((u_) => ({ id: u_.id }))
    }
    // security-review round 6 (PR #600, MED-H mutation-gate closure): the
    // `SELECT … FOR UPDATE` row-lock read INSIDE `signInvoice`'s own
    // `db.transaction` — `select({invoiceDocumentId}).from(transactions)
    // .where(eq(id, tx.id)).for('update').limit(1)`. Same single-field
    // routing heuristic as the two branches above; `ctrl.findTxId` is the id
    // `signInvoice` is currently operating on (pinned by the same tests that
    // already pin it for the initial fetch), so the "locked" row this
    // returns is simply the current state of that tx — enough for a happy-
    // path test to reach past the `!locked || locked.invoiceDocumentId !==
    // doc.id` guard without actually modelling row locking.
    if (
      fields &&
      typeof fields === 'object' &&
      Object.keys(fields as object).length === 1 &&
      'invoiceDocumentId' in (fields as object)
    ) {
      // `lockedDocIdOverride` (see `ctrl` above) wins when set — models the
      // MED-1 concurrent-void race without real transactional concurrency.
      if (ctrl.lockedDocIdOverride !== undefined) {
        return [{ invoiceDocumentId: ctrl.lockedDocIdOverride }]
      }
      const id = ctrl.findTxId
      const t = id ? state.txs.find((x) => x.id === id) : state.txs[0]
      return t ? [{ invoiceDocumentId: t.invoiceDocumentId }] : []
    }
    // Signature lookup: select() + where(transactionId AND role) + limit(1)
    const role = ctrl.sigQueueRoles.shift() ?? null
    const txId = ctrl.findTxId
    // The role comes from the query itself: a lookup for no role finds nothing.
    const asked = condition ? new PgDialect().sqlToQuery(condition).params : []
    return state.sigs
      .filter((s) => asked.includes(s.signerRole))
      .filter((s) => (!role || s.signerRole === role) && (!txId || s.transactionId === txId))
      .slice(0, lim)
  }

  function resolveOrderByList(): unknown[] {
    // listInvoices result — synthesize rows that look like the production
    // select(fields...).from(transactions).leftJoin(users).where(...).orderBy() shape.
    return state.txs
      .filter((t) => t.type === 'SENIOR_INCOME' || t.type === 'SALARY')
      .filter((t) => t.invoiceDocumentId !== null)
      .map((t) => {
        const receiver = state.users.find((u_) => u_.id === t.receiverId)
        const hasCounterpartySig = state.sigs.some(
          (s) => s.transactionId === t.id && s.signerRole === 'COUNTERPARTY',
        )
        return {
          id: t.id,
          type: t.type,
          amount: t.amount,
          currency: t.currency,
          receiverId: t.receiverId,
          receiverName: receiver?.displayName ?? null,
          createdAt: t.createdAt,
          signedFlag: hasCounterpartySig,
        }
      })
  }

  function resolveSelectArray(table?: unknown): unknown[] {
    // security-review PR #456 round 2: linkedIncomes fetch via the
    // `nonDeletedTransactions` VIEW — `.select().from(nonDeletedTransactions)
    // .where(and(...))` awaited directly, no `.limit()` (autoCreateForPayout /
    // signInvoice's PAYOUT branch).
    if (table === nonDeletedTransactions) {
      const reqId = ctrl.linkedPayoutRequestId
      if (!reqId) return []
      return state.txs.filter(
        (t) =>
          t.payoutRequestId === reqId && (t.type === 'SENIOR_INCOME' || t.type === 'DROP_INCOME'),
      )
    }
    // getSignaturesWithSignerNames — select(fields).from(invoiceSignatures).leftJoin(users).where()
    const txId = ctrl.findTxId
    return state.sigs
      .filter((s) => !txId || s.transactionId === txId)
      .map((s) => ({
        ...s,
        signerName: state.users.find((u_) => u_.id === s.signerId)?.displayName ?? null,
      }))
  }

  // `insert(invoiceSignatures).values(...)` — shared by the top-level
  // `db.db.insert` AND the `dbtx.insert` handed to `signInvoice`'s own
  // `db.transaction(...)` callback (see `transaction` on `db.db` below),
  // since both insert the exact same shape of row (COMPANY via
  // `autoCreate*`, COUNTERPARTY via `signInvoice`'s locked transaction).
  // `insert(documents)` is the signed invoice's own row, written by `signInvoice`.
  const docRows: Array<Record<string, unknown>> = []
  function insertHandler(table: unknown) {
    return {
      values: (v: Record<string, unknown>) => {
        if (table === documents) {
          docRows.push(v)
          return Promise.resolve()
        }
        const sig: SigRow = {
          id: `s-new-${state.sigs.length}`,
          transactionId: v['transactionId'] as string,
          signerRole: v['signerRole'] as 'COMPANY' | 'COUNTERPARTY',
          signerId: v['signerId'] as string,
          pdfHash: v['pdfHash'] as string,
          ipAddress: (v['ipAddress'] as string | null) ?? null,
          userAgent: (v['userAgent'] as string | null) ?? null,
          method: v['method'] as 'AUTO_COMPANY' | 'MANUAL_CLICK',
          signedAt: (v['signedAt'] as Date) ?? new Date(),
        }
        state.sigs.push(sig)
        return Object.assign(
          { returning: async () => [sig] },
          { then: (resolve: (v: unknown) => void) => resolve(undefined) },
        )
      },
    }
  }

  const db = {
    db: {
      query: {
        transactions: {
          findFirst: async (args: { where?: unknown; with?: unknown }) => {
            const id = ctrl.findTxId
            const t = id ? state.txs.find((x) => x.id === id) : state.txs[0]
            if (!t) return undefined
            if (args.with) {
              return {
                ...t,
                receiver: t.receiverId
                  ? (() => {
                      const r = state.users.find((u_) => u_.id === t.receiverId)
                      return r ? { id: r.id, displayName: r.displayName } : null
                    })()
                  : null,
                project: t.projectId
                  ? (state.projects.find((p) => p.id === t.projectId) ?? null)
                  : null,
              }
            }
            return t
          },
          // task-aggregate-invoice-per-payout. autoCreateForPayout uses
          // findMany to pull all SENIOR_INCOME / DROP_INCOME rows linked to a
          // PAYOUT row via payoutRequestId. The harness returns the income tx
          // rows pre-seeded in state.txs whose `payoutRequestId` matches the
          // pinned `linkedPayoutRequestId` hint (set by the test before calling
          // the service).
          findMany: async (_args: { where?: unknown }) => {
            const reqId = ctrl.linkedPayoutRequestId
            if (!reqId) return []
            return state.txs.filter(
              (t) =>
                t.payoutRequestId === reqId &&
                (t.type === 'SENIOR_INCOME' || t.type === 'DROP_INCOME'),
            )
          },
        },
        users: {
          findFirst: async (_args: unknown) => {
            const id = ctrl.userFindFirstQueue.shift()
            if (!id) return undefined
            const row = state.users.find((u_) => u_.id === id)
            return row ? { locale: 'uk' as const, ...row } : undefined
          },
        },
        projects: {
          findFirst: async (_args: unknown) => {
            // Aggregated PAYOUT flow consumes the projectFindQueue (one call
            // per linked income's projectId). Falls back to the legacy single
            // `lookupProjectId` hint when the queue is empty — keeps the
            // existing autoCreateForSeniorPayout tests untouched.
            const queued = ctrl.projectFindQueue.shift()
            const id = queued ?? ctrl.lookupProjectId
            if (!id) return undefined
            return state.projects.find((p) => p.id === id)
          },
          // backlog 407: signInvoice's batched project-name lookup. The
          // harness does not parse the `inArray` predicate, so it returns every
          // seeded project in reverse order; the service must map names back by id.
          findMany: async (_args: unknown) => {
            ctrl.projectFindManyCalls += 1
            return [...state.projects].reverse()
          },
        },
      },
      select: (fields?: unknown) => buildSelectBuilder(fields),
      insert: insertHandler,
      update: (_t: unknown) => ({
        set: (v: Record<string, unknown>) => ({
          where: (_p: unknown) => {
            // task-aggregate-invoice-per-payout. When `updateTargetTxId` is
            // set, prefer that as the update target — aggregated PAYOUT
            // flow patches the PAYOUT row, not the row matched by
            // `findTxId` (which is the income tx the test pinned for the
            // primary lookup). Falls back to legacy behavior when unset.
            const id = ctrl.updateTargetTxId ?? ctrl.findTxId
            const target = id ? state.txs.find((t) => t.id === id) : state.txs[0]
            if (target && 'invoiceDocumentId' in v) {
              target.invoiceDocumentId = v['invoiceDocumentId'] as string | null
            }
            const returning = async () => (target ? [{ id: target.id }] : [])
            return Object.assign(Promise.resolve(), { returning })
          },
        }),
      }),
      // security-review round 6 (PR #600, MED-H mutation-gate closure):
      // `signInvoice`'s own `db.transaction(async (dbtx) => {...})` around
      // the FOR-UPDATE lock read + COUNTERPARTY insert (see the file's own
      // comment at that call site — MED-1, serialising against a concurrent
      // void→reissue). Reuses the SAME `buildSelectBuilder`/`insertHandler`
      // the top-level `db.db.select`/`db.db.insert` above use — the mocked
      // `dbtx` inside the callback behaves identically to `db.db` itself,
      // which is accurate here: this harness does not model transactional
      // isolation, only the call SHAPE `signInvoice` depends on.
      transaction: vi.fn(async (cb: (dbtx: unknown) => Promise<unknown>) => {
        const dbtx = {
          select: (fields?: unknown) => buildSelectBuilder(fields),
          insert: insertHandler,
          update: (table: never) => db.db.update(table),
          transaction: (run: (savepoint: unknown) => Promise<unknown>) => run(dbtx),
        }
        return cb(dbtx)
      }),
    },
  } as unknown as ConstructorParameters<typeof InvoicesService>[0]

  // Mocks for external dependencies.
  const pdfBuffer = Buffer.from('PDFDATA')
  const pdfHash = 'b'.repeat(64)
  const pdfService = {
    generateSignableInvoicePdf: vi.fn(async (_p: unknown) => ({ pdfBuffer, sha256Hash: pdfHash })),
  } as unknown as ConstructorParameters<typeof InvoicesService>[1]

  const uploadInternal = vi.fn(async (params: { ownerId: string }) => ({
    id: `doc-new-${Date.now()}`,
    ownerId: params.ownerId,
    projectId: null,
    category: 'INVOICE' as const,
    name: 'invoice.pdf',
    originalName: 'invoice.pdf',
    s3Key: `documents/INVOICE/${params.ownerId}/x.pdf`,
    thumbnailS3Key: null,
    sizeBytes: 100,
    mimeType: 'application/pdf',
    uploadedBy: ADMIN.id,
    uploadedByDisplayName: ADMIN.displayName,
    deletedAt: null,
    deletedBy: null,
    createdAt: new Date().toISOString(),
  }))
  // The invoice each transaction points at when a document is archived, and the handle it runs on.
  const linksAtArchive: Array<string | null> = []
  const softDeleteInternal = vi.fn(async (_id: string, _by: string, _tx?: unknown) => {
    linksAtArchive.push(...state.txs.map((t) => t.invoiceDocumentId))
  })
  const findByIdInternal = vi.fn(async (id: string) => ({
    id,
    s3Key: `documents/INVOICE/x/${id}.pdf`,
  }))
  const documentsService = {
    uploadInternal,
    softDeleteInternal,
    findByIdInternal,
  } as unknown as ConstructorParameters<typeof InvoicesService>[2]

  const getObject = vi.fn(async (_key: string) => pdfBuffer)
  const upload = vi.fn(async (_key: string, _body: Buffer, _mime: string, _category: string) => {})
  const deleteObject = vi.fn(async (_key: string) => {})
  const s3 = { getObject, upload, delete: deleteObject } as unknown as ConstructorParameters<
    typeof InvoicesService
  >[3]

  const notifCreate = vi.fn(async (_input: unknown) => ({
    id: 'notif-1',
    type: 'INVOICE_SIGN_REQUIRED' as const,
    title: 'x',
    body: null,
    link: null,
    readAt: null,
    createdAt: new Date().toISOString(),
  }))
  // The handle each savepoint of `emitInTx` was opened on.
  const emittedOn: unknown[] = []
  const notificationsService = {
    create: notifCreate,
    createInTx: (_sp: unknown, input: unknown) => notifCreate(input),
    // Like the real one: a failure inside the savepoint is swallowed.
    emitInTx: async (dbtx: unknown, produce: (sp: unknown) => Promise<void>) => {
      emittedOn.push(dbtx)
      await produce(dbtx).catch(() => undefined)
    },
  } as unknown as ConstructorParameters<typeof InvoicesService>[4]

  const config = {
    get: (_k: string) => 'http://localhost:3000',
  } as unknown as ConstructorParameters<typeof InvoicesService>[5]

  const svc = new InvoicesService(
    db,
    pdfService,
    documentsService,
    s3,
    notificationsService,
    config,
  )

  return {
    svc,
    ctrl,
    state,
    pdfBuffer,
    pdfHash,
    pdfService,
    documentsService,
    uploadInternal,
    softDeleteInternal,
    linksAtArchive,
    findByIdInternal,
    s3,
    getObject,
    upload,
    deleteObject,
    docRows,
    notifCreate,
    emittedOn,
    transaction: vi.mocked(db.db.transaction),
  }
}

// Helper to build a baseline tx row with only the fields a test cares about
function tx(overrides: Partial<TxRow> = {}): TxRow {
  return {
    id: overrides.id ?? 'tx-1',
    type: overrides.type ?? 'SENIOR_INCOME',
    status: overrides.status ?? 'PAID',
    amount: overrides.amount ?? '1000',
    currency: overrides.currency ?? 'USDT',
    senderId: overrides.senderId ?? null,
    receiverId: overrides.receiverId ?? null,
    projectId: overrides.projectId ?? null,
    payoutRequestId: overrides.payoutRequestId ?? null,
    invoiceDocumentId: overrides.invoiceDocumentId ?? null,
    salaryMonth: overrides.salaryMonth ?? null,
    // tx_date is NOT NULL (backlog 338). A fixed business date that never equals
    // createdAt, so code that uses createdAt instead of txDate is caught (CR-M-1).
    txDate: overrides.txDate ?? new Date('2026-01-15T00:00:00.000Z'),
    createdAt: overrides.createdAt ?? new Date(),
  }
}

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

describe('InvoicesService', () => {
  // security-review round 2 (PR #600, mutation-gate closure): the MED-7
  // tests below spy on `Logger.prototype.warn` — a SHARED prototype, not a
  // per-harness instance — so without a restore it would leak into every
  // test that runs after it in this file and silently swallow real warn
  // output. `restoreAllMocks` also cleans up every `vi.spyOn(h.svc, ...)`
  // call in this file, which previously relied on each harness being
  // freshly constructed per test (true for the mocked methods themselves,
  // but not for spy state on shared prototypes).
  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('autoCreateForSeniorPayout', () => {
    it('idempotent — second trigger with same tx is no-op', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-1',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            invoiceDocumentId: 'doc-existing',
          }),
        ],
        sigs: [],
        users: [],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-1'
      await h.svc.autoCreateForSeniorPayout('tx-1')
      expect(h.pdfService.generateSignableInvoicePdf).not.toHaveBeenCalled()
      expect(h.uploadInternal).not.toHaveBeenCalled()
      expect(h.notifCreate).not.toHaveBeenCalled()
    })

    it('happy path — PDF generated, doc linked, COMPANY signature inserted, notification fired', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-1',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            projectId: 'p-1',
            amount: '1000',
            currency: 'USDT',
          }),
        ],
        sigs: [],
        users: [
          {
            id: SENIOR.id,
            displayName: SENIOR.displayName,
            role: 'SENIOR',
            paymentMethod: 'USDT_ERC20',
            walletUsdtErc20: '0xabc',
            createdAt: new Date('2026-02-01'),
          },
          {
            id: ADMIN.id,
            displayName: ADMIN.displayName,
            role: 'ADMIN',
            createdAt: new Date('2026-01-01'),
          },
        ],
        projects: [{ id: 'p-1', name: 'Acme Corp' }],
      })

      // Flow:
      // 1. tx lookup (findTxId)
      // 2. users.findFirst counterparty (SENIOR)
      // 3. getAdminId → select admin
      // 4. users.findFirst admin
      // 5. projects.findFirst p-1
      h.ctrl.findTxId = 'tx-1'
      h.ctrl.userFindFirstQueue = [SENIOR.id, ADMIN.id]
      h.ctrl.lookupProjectId = 'p-1'

      await h.svc.autoCreateForSeniorPayout('tx-1')

      expect(h.pdfService.generateSignableInvoicePdf).toHaveBeenCalledTimes(1)
      expect(h.uploadInternal).toHaveBeenCalledTimes(1)
      expect(h.uploadInternal).toHaveBeenCalledWith(
        expect.objectContaining({
          category: 'INVOICE',
          ownerId: SENIOR.id,
          mimeType: 'application/pdf',
        }),
      )
      expect(h.state.sigs.length).toBe(1)
      expect(h.state.sigs[0]!.signerRole).toBe('COMPANY')
      expect(h.state.sigs[0]!.method).toBe('AUTO_COMPANY')
      expect(h.state.sigs[0]!.pdfHash).toBe(h.pdfHash)
      expect(h.notifCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: SENIOR.id,
          type: 'INVOICE_SIGN_REQUIRED',
          // task-i18n-stage4-task6: structured `data` replaces the old
          // hand-written Russian `body` — amount/currency travel here now.
          data: expect.objectContaining({
            amount: expect.any(String),
            currency: expect.any(String),
          }),
        }),
      )
    })

    // L5 facade wiring: the creation service reaches getAdminId / buildVerifyUrl through
    // late-bound callbacks on the facade, so a spy installed on the facade AFTER construction
    // must still intercept — this pins the callbacks (a `() => undefined` wiring would not).
    it('routes getAdminId and buildVerifyUrl through the facade (late-bound spies are honoured)', async () => {
      const h = buildHarness({
        txs: [tx({ id: 'tx-1', type: 'SENIOR_INCOME', receiverId: SENIOR.id, projectId: 'p-1' })],
        sigs: [],
        users: [
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
        ],
        projects: [{ id: 'p-1', name: 'Acme Corp' }],
      })
      h.ctrl.findTxId = 'tx-1'
      h.ctrl.userFindFirstQueue = [SENIOR.id, ADMIN.id]
      h.ctrl.lookupProjectId = 'p-1'
      const facade = h.svc as unknown as {
        getAdminId: () => Promise<string>
        buildVerifyUrl: (id: string) => string
      }
      const adminSpy = vi.spyOn(facade, 'getAdminId').mockResolvedValue('admin-spy')
      const verifySpy = vi
        .spyOn(facade, 'buildVerifyUrl')
        .mockReturnValue('https://spy.example/verify/tx-1')

      await h.svc.autoCreateForSeniorPayout('tx-1')

      expect(adminSpy).toHaveBeenCalledTimes(1)
      expect(verifySpy).toHaveBeenCalledWith('tx-1')
      expect(h.pdfService.generateSignableInvoicePdf).toHaveBeenCalledWith(
        expect.objectContaining({ verifyUrl: 'https://spy.example/verify/tx-1' }),
      )
      expect(h.uploadInternal).toHaveBeenCalledWith(
        expect.objectContaining({ uploadedById: 'admin-spy' }),
      )
      expect(h.state.sigs[0]!.signerId).toBe('admin-spy')
    })

    // i18n stage 5: the PDF is rendered in the RECIPIENT's locale — the
    // counterparty's own `users.locale`, never the admin's and never a default.
    it.each([
      {
        locale: 'en' as const,
        expected: ['Recipient: Olena Koval', 'IBAN: UA00', 'Tax ID (RNOKPP): 123', 'Bank: Mono'],
      },
      {
        locale: 'uk' as const,
        expected: ['Отримувач: Olena Koval', 'IBAN: UA00', 'РНОКПП: 123', 'Банк: Mono'],
      },
    ])(
      'passes the counterparty locale ($locale) and renders requisites labels in it',
      async ({ locale, expected }) => {
        const h = buildHarness({
          txs: [
            tx({
              id: 'tx-1',
              type: 'SENIOR_INCOME',
              receiverId: SENIOR.id,
              projectId: 'p-1',
              amount: '1000',
              currency: 'USDT',
            }),
          ],
          sigs: [],
          users: [
            {
              id: SENIOR.id,
              displayName: SENIOR.displayName,
              role: 'SENIOR',
              locale,
              paymentMethod: 'BANK_UAH_FOP',
              walletUsdtErc20: '0xabc',
              bankUahRecipient: 'Olena Koval',
              bankUahIban: 'UA00',
              bankUahRnokpp: '123',
              bankUahBankName: 'Mono',
            },
            // The ADMIN is rendered in 'en' on purpose: the admin's locale
            // must never leak into the recipient's document.
            { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN', locale: 'en' },
          ],
          projects: [{ id: 'p-1', name: 'Acme Corp' }],
        })
        h.ctrl.findTxId = 'tx-1'
        h.ctrl.userFindFirstQueue = [SENIOR.id, ADMIN.id]
        h.ctrl.lookupProjectId = 'p-1'

        await h.svc.autoCreateForSeniorPayout('tx-1')

        const args = (
          h.pdfService.generateSignableInvoicePdf as unknown as { mock: { calls: unknown[][] } }
        ).mock.calls[0]?.[0] as {
          counterparty: { locale: string; paymentDetails: string[] }
        }
        expect(args.counterparty.locale).toBe(locale)
        // BANK_UAH_FOP collects bank lines only (wallet is the USDT branch's).
        expect(args.counterparty.paymentDetails).toEqual(expected)
      },
    )

    it('omits the requisites lines whose profile field is empty (only IBAN filled)', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-1',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            projectId: 'p-1',
            amount: '1000',
            currency: 'USDT',
          }),
        ],
        sigs: [],
        users: [
          {
            id: SENIOR.id,
            displayName: SENIOR.displayName,
            role: 'SENIOR',
            paymentMethod: 'BANK_UAH_FOP',
            bankUahRecipient: null,
            bankUahIban: 'UA00',
            bankUahRnokpp: null,
            bankUahBankName: null,
          },
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
        ],
        projects: [{ id: 'p-1', name: 'Acme Corp' }],
      })
      h.ctrl.findTxId = 'tx-1'
      h.ctrl.userFindFirstQueue = [SENIOR.id, ADMIN.id]
      h.ctrl.lookupProjectId = 'p-1'

      await h.svc.autoCreateForSeniorPayout('tx-1')

      const args = (
        h.pdfService.generateSignableInvoicePdf as unknown as { mock: { calls: unknown[][] } }
      ).mock.calls[0]?.[0] as { counterparty: { paymentDetails: string[] } }
      expect(args.counterparty.paymentDetails).toEqual(['IBAN: UA00'])
    })

    it('returns early for non-SENIOR_INCOME tx', async () => {
      const h = buildHarness({
        txs: [tx({ id: 'tx-1', type: 'EXPENSE' })],
        sigs: [],
        users: [],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-1'
      await h.svc.autoCreateForSeniorPayout('tx-1')
      expect(h.pdfService.generateSignableInvoicePdf).not.toHaveBeenCalled()
    })

    it('returns early for non-SALARY tx via the salary trigger', async () => {
      const h = buildHarness({
        txs: [tx({ id: 'tx-1', type: 'PAYOUT' })],
        sigs: [],
        users: [],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-1'
      await h.svc.autoCreateForSalary('tx-1')
      expect(h.pdfService.generateSignableInvoicePdf).not.toHaveBeenCalled()
    })
  })

  describe('signInvoice', () => {
    const mkReq = (ip = '127.0.0.1', ua = 'Mozilla/5.0'): FastifyRequest =>
      ({ ip, headers: { 'user-agent': ua } }) as unknown as FastifyRequest

    it('RBAC — non-counterparty viewer → ForbiddenException', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-1',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
          }),
        ],
        sigs: [],
        users: [],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-1'
      // SENIOR2 is not the counterparty (receiver is SENIOR.id)
      await expect(h.svc.signInvoice(SENIOR2, 'tx-1', mkReq())).rejects.toMatchObject({
        response: { code: 'INVOICE_NOT_COUNTERPARTY', statusCode: 403 },
      })
    })

    describe('impersonation guard (fix-round 3, task-680 SR-M-4)', () => {
      const impersonated: SessionUser = { ...SENIOR, impersonatorId: ADMIN.id }

      it('refuses to sign under impersonation before the transaction is ever fetched — 403, no write', async () => {
        // Empty harness — NO transaction exists at all. If the guard were
        // missing or ran AFTER fetchWritableTransactionOrThrow, this would
        // throw NotFoundException instead — so a 403 here proves the guard
        // is the first thing signInvoice does. task-i18n-stage2-task5:
        // apiError() returns a plain HttpException, not
        // `instanceof ForbiddenException` — asserted by status instead.
        const h = buildHarness({ txs: [], sigs: [], users: [], projects: [] })

        await expect(
          h.svc.signInvoice(impersonated, 'tx-does-not-exist', mkReq()),
        ).rejects.toMatchObject({ status: 403 })
      })

      it('impersonation refusal carries the INVOICE_SIGN_IMPERSONATION envelope code (task-i18n-stage2-task5)', async () => {
        const h = buildHarness({ txs: [], sigs: [], users: [], projects: [] })

        await expect(
          h.svc.signInvoice(impersonated, 'tx-does-not-exist', mkReq()),
        ).rejects.toMatchObject({
          status: 403,
          response: expect.objectContaining({ code: 'INVOICE_SIGN_IMPERSONATION' }),
        })
      })
    })

    it('throws ConflictException when COUNTERPARTY signature already exists', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-1',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
          }),
        ],
        sigs: [
          {
            id: 's-existing',
            transactionId: 'tx-1',
            signerRole: 'COUNTERPARTY',
            signerId: SENIOR.id,
            pdfHash: 'a'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'MANUAL_CLICK',
            signedAt: new Date(),
          },
        ],
        users: [],
        projects: [],
      })

      h.ctrl.findTxId = 'tx-1'
      // First sig query in signInvoice is the COUNTERPARTY existence check.
      h.ctrl.sigQueueRoles = ['COUNTERPARTY']
      await expect(h.svc.signInvoice(SENIOR, 'tx-1', mkReq())).rejects.toMatchObject({
        response: { code: 'INVOICE_ALREADY_SIGNED', statusCode: 409 },
      })
    })

    it('throws ConflictException when current PDF hash does not match stored COMPANY hash', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-1',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
          }),
        ],
        sigs: [
          // Pre-seeded COMPANY sig with hash 'c'... — our default getObject
          // returns the buffer that hashes to 'b'... (the pdfHash mock), so
          // tampered-detection should fire. We override getObject below.
          {
            id: 's-company',
            transactionId: 'tx-1',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: 'c'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date(),
          },
        ],
        users: [],
        projects: [],
      })

      h.ctrl.findTxId = 'tx-1'
      // Sequence: COUNTERPARTY (0 → ok) then COMPANY (1 → check hash).
      h.ctrl.sigQueueRoles = ['COUNTERPARTY', 'COMPANY']
      // Override getObject to a different buffer so SHA-256 mismatches.
      h.getObject.mockImplementation(async () => Buffer.from('TAMPERED'))

      await expect(h.svc.signInvoice(SENIOR, 'tx-1', mkReq())).rejects.toMatchObject({
        response: { code: 'INVOICE_PDF_MODIFIED_AFTER_SIGNATURE', statusCode: 409 },
      })
      expect(h.state.sigs.filter((s) => s.signerRole === 'COUNTERPARTY').length).toBe(0)
    })

    // Mutation gate (i18n stage 4 Task 2): `findByIdInternal` is a shared
    // module-level mock that every other test in this file lets resolve a
    // real document row, so the `!doc` CONFLICT guard right after the
    // COMPANY-signature check (same setup as the test above, minus the
    // tampered PDF) never saw its FALSE branch.
    it('throws ConflictException when the invoice document row itself is missing', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-1',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
          }),
        ],
        sigs: [
          {
            id: 's-company',
            transactionId: 'tx-1',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: 'c'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date(),
          },
        ],
        users: [],
        projects: [],
      })

      h.ctrl.findTxId = 'tx-1'
      h.ctrl.sigQueueRoles = ['COUNTERPARTY', 'COMPANY']
      h.findByIdInternal.mockResolvedValueOnce(undefined as never)

      await expect(h.svc.signInvoice(SENIOR, 'tx-1', mkReq())).rejects.toMatchObject({
        response: { code: 'INVOICE_DOCUMENT_NOT_FOUND', statusCode: 409 },
      })
    })

    // security-review round 6 (PR #600, MED-H): these two PAYOUT-branch
    // refusals were genuinely UNREACHED by any suite before this round — the
    // three tests above all use SENIOR_INCOME fixtures and throw well
    // before the `tx.type === 'PAYOUT'` block, and the integration spec
    // only ever drives `signInvoice` on the PAYOUT happy path. The
    // equivalent refusals in `verifyInvoice`'s OWN recompute branch (the
    // `mutation-gate closure (round 4, HIGH-3)` tests above, and the
    // integration spec's AC2-bis tests) are a DIFFERENT code path — they do
    // not exercise these two `throw`s at all. Round 5's commit message
    // claimed the resulting Stryker survivors were "integration-only"; that
    // was inaccurate for exactly these two branches (see the round-6 task
    // doc, MED-H) — these two tests close that gap for real, at the unit
    // level, mirroring `verifyInvoice`'s own twin tests above.
    it('mutation-gate closure (round 6, MED-H): a PAYOUT row with payoutRequestId NULL refuses to sign, instead of computing a signable amount out of nothing', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-payout-sign-no-req',
            type: 'PAYOUT',
            senderId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
            amount: '740',
            currency: 'USDT',
            payoutRequestId: null,
          }),
        ],
        sigs: [
          {
            id: 's-c',
            transactionId: 'tx-payout-sign-no-req',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            // REAL sha256 of the harness's default `getObject` buffer (see
            // `REAL_PDF_HASH` above) — the COMPANY hash-equality check must
            // PASS so the PAYOUT branch is actually reached, not short-
            // circuited by an earlier guard.
            pdfHash: REAL_PDF_HASH,
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
        ],
        users: [
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
        ],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-payout-sign-no-req'
      h.ctrl.sigQueueRoles = ['COUNTERPARTY', 'COMPANY']
      h.ctrl.userFindFirstQueue = [ADMIN.id, SENIOR.id]
      const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

      // ONE call, not two: `sigQueueRoles` is a FIFO the COUNTERPARTY/COMPANY
      // sig checks each `.shift()` from — a second `signInvoice` call would
      // find the queue drained (`role` falls back to `null`, matching ANY
      // signature) and misreport "Инвойс уже подписан" instead of re-hitting
      // this branch, which is exactly what a first draft of this test did.
      const err: unknown = await h.svc
        .signInvoice(SENIOR, 'tx-payout-sign-no-req', mkReq())
        .catch((e: unknown) => e)
      expect(err).toMatchObject({
        response: { code: 'INVOICE_AMOUNT_VERIFICATION_FAILED', statusCode: 409 },
      })
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('cannot resolve a signable amount'),
      )
    })

    it('mutation-gate closure (round 6, MED-H): a PAYOUT row with a TRUTHY payoutRequestId but ZERO matching linked incomes refuses to sign, instead of computing a signable amount out of nothing', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-payout-sign-empty',
            type: 'PAYOUT',
            senderId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
            amount: '740',
            currency: 'USDT',
            payoutRequestId: 'req-sign-empty',
          }),
        ],
        sigs: [
          {
            id: 's-c',
            transactionId: 'tx-payout-sign-empty',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: REAL_PDF_HASH,
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
        ],
        users: [
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
        ],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-payout-sign-empty'
      h.ctrl.sigQueueRoles = ['COUNTERPARTY', 'COMPANY']
      h.ctrl.userFindFirstQueue = [ADMIN.id, SENIOR.id]
      // Deliberately NOT set — `resolveSelectArray` returns `[]` when
      // `ctrl.linkedPayoutRequestId` is unset, modelling zero linked
      // incomes for a `payoutRequestId` that IS truthy (past the earlier
      // `!tx.payoutRequestId` guard) — same technique as `verifyInvoice`'s
      // own round-4 twin test above.
      const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

      // ONE call — see the sibling test above for why a second call on the
      // same harness cannot be trusted to re-hit this branch.
      const err: unknown = await h.svc
        .signInvoice(SENIOR, 'tx-payout-sign-empty', mkReq())
        .catch((e: unknown) => e)
      expect(err).toMatchObject({
        response: { code: 'INVOICE_AMOUNT_VERIFICATION_FAILED', statusCode: 409 },
      })
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('aggregate amount could not be resolved (no linked incomes)'),
      )
    })

    // security-review round 6 (PR #600, MED-H mutation-gate closure): the
    // two tests above prove the two PAYOUT-branch REFUSALS; a mutant that
    // forces `if (tx.type === 'PAYOUT')` (or `if (!resolved)`) permanently
    // TRUE still survives them, because both tests already have a genuinely
    // true condition — a forced-true mutant is indistinguishable from the
    // real one when every test's real value already agrees with it. Killing
    // those two conditions needs a case where the REAL condition is FALSE
    // and completes successfully where a forced-true mutant would instead
    // throw. Until this round, `signInvoice` had no unit-level happy-path
    // test AT ALL (only the RBAC/already-signed/hash-mismatch guards above,
    // which all throw before this line) — the true happy path was only ever
    // exercised by the integration spec, invisible to this file's own
    // Stryker run (no DATABASE_URL in the mutation-gate CI job).
    it('mutation-gate closure (round 6, MED-H): SENIOR_INCOME happy path completes without entering the PAYOUT-only branch', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-senior-income-sign-happy',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
            amount: '500',
            currency: 'USDT',
          }),
        ],
        sigs: [
          {
            id: 's-c',
            transactionId: 'tx-senior-income-sign-happy',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: REAL_PDF_HASH,
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
        ],
        users: [
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
        ],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-senior-income-sign-happy'
      h.ctrl.sigQueueRoles = ['COUNTERPARTY', 'COMPANY']
      h.ctrl.userFindFirstQueue = [ADMIN.id, SENIOR.id]

      // A mutant forcing `tx.type === 'PAYOUT'` to `true` would make THIS
      // SENIOR_INCOME row fall into the PAYOUT-only branch, see its own
      // (null, unset here) `payoutRequestId`, and reject — the real branch
      // does not, so a clean resolve is exactly what discriminates it.
      // `signInvoice` returns `this.getInvoice(...)` (the full DTO), not
      // `void` — matching that shape rather than asserting `undefined`.
      await expect(
        h.svc.signInvoice(SENIOR, 'tx-senior-income-sign-happy', mkReq()),
      ).resolves.toMatchObject({
        status: 'SIGNED',
        transactionId: 'tx-senior-income-sign-happy',
      })

      const counterpartySig = h.state.sigs.find(
        (s) => s.transactionId === 'tx-senior-income-sign-happy' && s.signerRole === 'COUNTERPARTY',
      )
      expect(counterpartySig).toBeDefined()
      // StringLiteral mutation-gate closure: the COUNTERPARTY row must be
      // recorded as a click-through consent (`MANUAL_CLICK`), never the
      // `AUTO_COMPANY` method the initial COMPANY row uses.
      expect(counterpartySig!.method).toBe('MANUAL_CLICK')
      expect(h.pdfService.generateSignableInvoicePdf).toHaveBeenCalledTimes(1)
      // One new document: the stored file, its row and the link name the same thing.
      const [newDoc] = h.docRows
      const key = expect.stringMatching(
        new RegExp(
          `^documents/INVOICE/${SENIOR.id}/${String(newDoc!['id'])}-invoice-tx-senio-signed`,
        ),
      )
      expect(h.upload).toHaveBeenCalledExactlyOnceWith(
        newDoc!['s3Key'],
        h.pdfBuffer,
        'application/pdf',
        'INVOICE',
      )
      expect(h.docRows).toEqual([
        {
          id: h.state.txs[0]!.invoiceDocumentId,
          ownerId: SENIOR.id,
          category: 'INVOICE',
          name: 'invoice-tx-senio-signed.pdf',
          originalName: 'invoice-tx-senio-signed.pdf',
          s3Key: key,
          sizeBytes: h.pdfBuffer.length,
          mimeType: 'application/pdf',
          uploadedBy: ADMIN.id,
        },
      ])
      expect(h.deleteObject).not.toHaveBeenCalled()
      // On the transaction's own handle, and only after the link left the old document.
      expect(h.softDeleteInternal).toHaveBeenCalledExactlyOnceWith(
        'doc-1',
        ADMIN.id,
        expect.objectContaining({ update: expect.any(Function) }),
      )
      expect(h.linksAtArchive).toEqual([newDoc!['id']])
      expect(h.notifCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ADMIN.id,
          type: 'INVOICE_SIGNED',
          // task-i18n-stage4-task6: structured `data` replaces the old
          // hand-written Russian `title` interpolation of the counterparty.
          data: expect.objectContaining({ counterpartyName: expect.any(String) }),
        }),
      )

      // ArrowFunction/ObjectLiteral mutation-gate closure: `sigBlocks` (the
      // re-render's `signatures` argument) must be a REAL two-entry array,
      // not `[undefined, undefined]` / `[{}, {}]`. `ipLastOctet` mutation-
      // gate closure: COMPANY never carries the caller's IP (only the
      // COUNTERPARTY click does) — `mkReq()` defaults to `127.0.0.1`, whose
      // last octet is `'1'`.
      const pdfArgs = (
        h.pdfService.generateSignableInvoicePdf as unknown as {
          mock: { calls: unknown[][] }
        }
      ).mock.calls[0]?.[0] as {
        signatures: Array<Record<string, unknown>>
      }
      expect(pdfArgs.signatures).toHaveLength(2)
      const companyBlock = pdfArgs.signatures.find((s) => s.role === 'COMPANY')
      const counterpartyBlock = pdfArgs.signatures.find((s) => s.role === 'COUNTERPARTY')
      expect(companyBlock).toMatchObject({
        role: 'COMPANY',
        method: 'AUTO_COMPANY',
        ipLastOctet: null,
      })
      // What the PDF prints is what the signature row stores.
      expect(counterpartyBlock).toEqual({
        role: 'COUNTERPARTY',
        signerName: SENIOR.displayName,
        signedAt: counterpartySig!.signedAt,
        method: 'MANUAL_CLICK',
        pdfHashFull: counterpartySig!.pdfHash,
        ipLastOctet: '1',
      })
    })

    it('mutation-gate closure (round 6, MED-H): PAYOUT happy path resolves the aggregate and completes, instead of refusing', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-payout-sign-happy',
            type: 'PAYOUT',
            senderId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
            amount: '740',
            currency: 'USDT',
            payoutRequestId: 'req-sign-happy',
            // CR-M-1: a business date distinct from createdAt, so the PDF date
            // assertion below fails if createdAt is used instead of txDate.
            txDate: new Date('2026-05-20T00:00:00.000Z'),
            createdAt: new Date('2026-05-25T09:00:00.000Z'),
          }),
          tx({
            id: 'inc-sign-happy',
            type: 'SENIOR_INCOME',
            status: 'PAID',
            amount: '1000',
            // Deliberately DIFFERENT from the PAYOUT row's own `currency`
            // ('USDT') above — mutation-gate closure: a mutant forcing
            // `tx.type === 'PAYOUT' ? payoutAmount!.currency : tx.currency`
            // to always take the `tx.currency` branch would otherwise
            // survive undetected if both values happened to coincide.
            currency: 'USD',
            receiverId: SENIOR.id,
            payoutRequestId: 'req-sign-happy',
          }),
        ],
        sigs: [
          {
            id: 's-c',
            transactionId: 'tx-payout-sign-happy',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: REAL_PDF_HASH,
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
        ],
        users: [
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
        ],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-payout-sign-happy'
      h.ctrl.linkedPayoutRequestId = 'req-sign-happy'
      h.ctrl.sigQueueRoles = ['COUNTERPARTY', 'COMPANY']
      h.ctrl.userFindFirstQueue = [ADMIN.id, SENIOR.id]

      // A mutant forcing `!resolved` to `true` would refuse even though the
      // aggregate DID resolve (one linked income, one currency) — the real
      // branch proceeds, so a clean resolve is what discriminates it.
      await expect(
        h.svc.signInvoice(SENIOR, 'tx-payout-sign-happy', mkReq()),
      ).resolves.toMatchObject({
        status: 'SIGNED',
        transactionId: 'tx-payout-sign-happy',
      })

      expect(
        h.state.sigs.find(
          (s) => s.transactionId === 'tx-payout-sign-happy' && s.signerRole === 'COUNTERPARTY',
        ),
      ).toBeDefined()
      // Same "sum of linked incomes, .toFixed(6)" source of truth as every
      // other PAYOUT amount in this file (`resolvePayoutAggregateAmount`) —
      // proves the PAYOUT branch actually resolved a real amount, not a
      // vacuous pass.
      const pdfArgs = (
        h.pdfService.generateSignableInvoicePdf as unknown as {
          mock: { calls: unknown[][] }
        }
      ).mock.calls[0]?.[0] as {
        transaction: { amount: string; currency: string; txDate: Date }
      }
      expect(pdfArgs.transaction.amount).toBe('1000.000000')
      expect(pdfArgs.transaction.currency).toBe('USD')
      expect(pdfArgs.transaction.currency).not.toBe('USDT')
      // The PDF prints the row's business date (tx_date is NOT NULL), never createdAt.
      expect(pdfArgs.transaction.txDate.toISOString()).toBe('2026-05-20T00:00:00.000Z')
    })

    // backlog 407: project names for the PAYOUT re-render come from ONE batched
    // projects query, in the first-seen order of the linked incomes' projectIds.
    async function signPayoutWithIncomeProjects(incomeProjectIds: Array<string | null>) {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-payout-407',
            type: 'PAYOUT',
            senderId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
            amount: '740',
            currency: 'USDT',
            payoutRequestId: 'req-407',
          }),
          ...incomeProjectIds.map((projectId, i) =>
            tx({
              id: `inc-407-${i}`,
              type: 'SENIOR_INCOME',
              status: 'PAID',
              amount: '100',
              currency: 'USDT',
              receiverId: SENIOR.id,
              payoutRequestId: 'req-407',
              projectId,
            }),
          ),
        ],
        sigs: [
          {
            id: 's-c',
            transactionId: 'tx-payout-407',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: REAL_PDF_HASH,
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
        ],
        users: [
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
        ],
        projects: [
          { id: 'p-1', name: 'Alpha' },
          { id: 'p-2', name: 'Beta' },
        ],
      })
      h.ctrl.findTxId = 'tx-payout-407'
      h.ctrl.linkedPayoutRequestId = 'req-407'
      h.ctrl.sigQueueRoles = ['COUNTERPARTY', 'COMPANY']
      h.ctrl.userFindFirstQueue = [ADMIN.id, SENIOR.id]
      await h.svc.signInvoice(SENIOR, 'tx-payout-407', mkReq())
      const pdfArgs = (
        h.pdfService.generateSignableInvoicePdf as unknown as {
          mock: { calls: unknown[][] }
        }
      ).mock.calls[0]?.[0] as { transaction: { projectNames: string[] | null } }
      return { projectNames: pdfArgs.transaction.projectNames, calls: h.ctrl.projectFindManyCalls }
    }

    it('backlog 407: PAYOUT sign resolves project names with one projects query, first-seen order, deduplicated', async () => {
      // p-2 is seen first; the duplicate p-2, the null project and the unknown
      // p-missing add nothing. The harness returns rows in reverse seed order,
      // so a name list built from row order (not id order) would fail here.
      const { projectNames, calls } = await signPayoutWithIncomeProjects([
        'p-2',
        null,
        'p-1',
        'p-2',
        'p-missing',
      ])
      expect(calls).toBe(1)
      expect(projectNames).toEqual(['Beta', 'Alpha'])
    })

    it('backlog 407: PAYOUT sign with no linked project ids runs no projects query', async () => {
      const { projectNames, calls } = await signPayoutWithIncomeProjects([null])
      expect(calls).toBe(0)
      expect(projectNames).toEqual([])
    })

    // manager-role plan PR 2: the PAYOUT re-render in `signInvoice` asks for a contract number
    // only for a counterparty a contract template can target. ADMIN and MANAGER get null even
    // when a signed-contract row exists; a SENIOR gets his number.
    async function signPayoutAs(counterpartyRole: 'SENIOR' | 'ADMIN' | 'MANAGER') {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-payout-cn',
            type: 'PAYOUT',
            senderId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
            amount: '740',
            currency: 'USDT',
            payoutRequestId: 'req-cn',
          }),
          tx({
            id: 'inc-cn',
            type: 'SENIOR_INCOME',
            status: 'PAID',
            amount: '1000',
            currency: 'USDT',
            receiverId: SENIOR.id,
            payoutRequestId: 'req-cn',
          }),
        ],
        sigs: [
          {
            id: 's-c',
            transactionId: 'tx-payout-cn',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: REAL_PDF_HASH,
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
        ],
        users: [
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: counterpartyRole },
        ],
        projects: [],
        signedContracts: [
          {
            userId: SENIOR.id,
            templateId: 'tmpl-1',
            contractNumber: 'CHK-CN-2026',
            targetRole: 'SENIOR',
            signedAt: new Date('2026-03-01'),
          },
        ],
      })
      h.ctrl.findTxId = 'tx-payout-cn'
      h.ctrl.linkedPayoutRequestId = 'req-cn'
      h.ctrl.sigQueueRoles = ['COUNTERPARTY', 'COMPANY']
      h.ctrl.userFindFirstQueue = [ADMIN.id, SENIOR.id]
      await h.svc.signInvoice(SENIOR, 'tx-payout-cn', mkReq())
      const pdfArgs = (
        h.pdfService.generateSignableInvoicePdf as unknown as {
          mock: { calls: unknown[][] }
        }
      ).mock.calls[0]?.[0] as { transaction: { contractNumber: string | null } }
      return pdfArgs.transaction.contractNumber
    }

    it('PAYOUT sign: a SENIOR counterparty gets his signed contract number', async () => {
      expect(await signPayoutAs('SENIOR')).toBe('CHK-CN-2026')
    })

    it('PAYOUT sign: an ADMIN counterparty gets no contract number', async () => {
      expect(await signPayoutAs('ADMIN')).toBeNull()
    })

    it('PAYOUT sign: a MANAGER counterparty gets no contract number', async () => {
      expect(await signPayoutAs('MANAGER')).toBeNull()
    })

    // The refusals of the one transaction that writes a signature. The real locking is proven in
    // invoice-signature-integrity.integration.spec.ts.
    describe('the invoice has changed while the signed file was made', () => {
      const signable = () => {
        const h = buildHarness({
          txs: [tx({ id: 'tx-race', receiverId: SENIOR.id, invoiceDocumentId: 'doc-1' })],
          sigs: [
            {
              id: 's-c',
              transactionId: 'tx-race',
              signerRole: 'COMPANY',
              signerId: ADMIN.id,
              pdfHash: REAL_PDF_HASH,
              ipAddress: null,
              userAgent: null,
              method: 'AUTO_COMPANY',
              signedAt: new Date('2026-05-26T10:00:00Z'),
            },
          ],
          users: [
            { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
            { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
          ],
          projects: [],
        })
        h.ctrl.findTxId = 'tx-race'
        h.ctrl.sigQueueRoles = ['COUNTERPARTY', 'COMPANY', 'COUNTERPARTY']
        h.ctrl.userFindFirstQueue = [ADMIN.id, SENIOR.id]
        return h
      }
      const expectNothingWritten = (h: ReturnType<typeof signable>, sigs: number) => {
        expect(h.state.sigs).toHaveLength(sigs)
        expect(h.docRows).toEqual([])
        expect(h.softDeleteInternal).not.toHaveBeenCalled()
        expect(h.notifCreate).not.toHaveBeenCalled()
        expect(h.deleteObject).toHaveBeenCalledExactlyOnceWith(h.upload.mock.calls[0]![0])
      }

      it('another document is linked: INVOICE_VOIDED, nothing written, the stored file is removed', async () => {
        const h = signable()
        h.ctrl.lockedDocIdOverride = 'doc-reissued-elsewhere'

        await expect(h.svc.signInvoice(SENIOR, 'tx-race', mkReq())).rejects.toMatchObject({
          response: { code: 'INVOICE_VOIDED', statusCode: 409 },
        })
        expectNothingWritten(h, 1)
      })

      it('the transaction is deleted: INVOICE_VOIDED, nothing written', async () => {
        const h = signable()
        h.upload.mockImplementationOnce(async () => {
          h.state.txs.length = 0
        })

        await expect(h.svc.signInvoice(SENIOR, 'tx-race', mkReq())).rejects.toMatchObject({
          response: { code: 'INVOICE_VOIDED', statusCode: 409 },
        })
        expectNothingWritten(h, 1)
      })

      it('the same person has signed in another request: INVOICE_ALREADY_SIGNED', async () => {
        const h = signable()
        h.ctrl.lockedDocIdOverride = 'doc-signed-elsewhere'
        h.upload.mockImplementationOnce(async () => {
          h.state.sigs.push({ ...h.state.sigs[0]!, id: 's-other', signerRole: 'COUNTERPARTY' })
        })

        await expect(h.svc.signInvoice(SENIOR, 'tx-race', mkReq())).rejects.toMatchObject({
          response: { code: 'INVOICE_ALREADY_SIGNED', statusCode: 409 },
        })
        expectNothingWritten(h, 2)
      })

      it('the file is stored before the transaction opens, so no connection waits for the network', async () => {
        const h = signable()

        await h.svc.signInvoice(SENIOR, 'tx-race', mkReq())

        expect(h.upload.mock.invocationCallOrder).toHaveLength(1)
        expect(h.transaction.mock.invocationCallOrder).toHaveLength(1)
        expect(h.upload.mock.invocationCallOrder[0]).toBeLessThan(
          h.transaction.mock.invocationCallOrder[0]!,
        )
      })

      it('the notification fails: the invoice is signed and the signer gets no error (backlog 186)', async () => {
        const h = signable()
        h.notifCreate.mockRejectedValueOnce(new Error('value too long'))

        await expect(h.svc.signInvoice(SENIOR, 'tx-race', mkReq())).resolves.toMatchObject({
          status: 'SIGNED',
        })
        expect(h.notifCreate).toHaveBeenCalledExactlyOnceWith({
          userId: ADMIN.id,
          type: 'INVOICE_SIGNED',
          title: NOTIFICATION_TITLES.INVOICE_SIGNED,
          data: { counterpartyName: SENIOR.displayName, amount: '1000', currency: 'USDT' },
          link: '/documents?category=INVOICE&openTx=tx-race',
        })
        // On the signing transaction's own handle: no notification about a signature that rolled back.
        expect(h.emittedOn).toEqual([expect.objectContaining({ update: expect.any(Function) })])
      })

      it('the database fails: the stored file stays, the commit may have gone through', async () => {
        const h = signable()
        h.softDeleteInternal.mockRejectedValueOnce(new Error('connection lost'))

        await expect(h.svc.signInvoice(SENIOR, 'tx-race', mkReq())).rejects.toThrow(
          'connection lost',
        )
        expect(h.upload).toHaveBeenCalledTimes(1)
        expect(h.deleteObject).not.toHaveBeenCalled()
      })
    })
  })

  describe('listInvoices', () => {
    it('ADMIN sees all generated invoices', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-1',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
          }),
          tx({
            id: 'tx-2',
            type: 'SALARY',
            receiverId: JUNIOR.id,
            invoiceDocumentId: 'doc-2',
            amount: '2000',
            currency: 'USD',
          }),
          tx({ id: 'tx-3', type: 'EXPENSE', invoiceDocumentId: null }),
        ],
        sigs: [],
        users: [
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
          { id: JUNIOR.id, displayName: JUNIOR.displayName, role: 'JUNIOR' },
        ],
        projects: [],
      })
      const result = await h.svc.listInvoices(ADMIN, { status: undefined, type: undefined })
      // Only the 2 tx with invoiceDocumentId pass our filter — the EXPENSE
      // row is filtered out by the stub directly (mirrors the production
      // SQL filter on `isNotNull(invoiceDocumentId)`).
      expect(result.length).toBe(2)
      expect(result.every((r) => r.status === 'PENDING' || r.status === 'SIGNED')).toBe(true)
    })
  })

  describe('verifyInvoice', () => {
    it('returns only public fields — no IP, no user-agent, no full hash', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-1',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
            amount: '500',
          }),
        ],
        sigs: [
          {
            id: 's-c',
            transactionId: 'tx-1',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: 'a'.repeat(64),
            ipAddress: '10.0.0.1',
            userAgent: 'Mozilla/5.0 (Mac)',
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
          {
            id: 's-x',
            transactionId: 'tx-1',
            signerRole: 'COUNTERPARTY',
            signerId: SENIOR.id,
            pdfHash: 'a'.repeat(64),
            ipAddress: '203.0.113.5',
            userAgent: 'Mozilla/5.0 (Win)',
            method: 'MANUAL_CLICK',
            signedAt: new Date('2026-05-26T11:00:00Z'),
          },
        ],
        users: [
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
        ],
        projects: [],
      })

      h.ctrl.findTxId = 'tx-1'
      const result = await h.svc.verifyInvoice('tx-1')

      expect(result.transactionId).toBe('tx-1')
      expect(result.status).toBe('SIGNED')
      expect(result.amount).toBe('500')
      expect(result.currency).toBe('USDT')
      expect(result.type).toBe('SENIOR_INCOME')
      expect(result.signatures.length).toBe(2)
      for (const s of result.signatures) {
        expect(s.pdfHashShort.length).toBe(8)
        expect(s).not.toHaveProperty('ipAddress')
        expect(s).not.toHaveProperty('userAgent')
        expect(s).not.toHaveProperty('pdfHash')
      }
    })

    // security-review round 2 (PR #600, HIGH-1/MED-3 mutation-gate closure).
    // Every OTHER verifyInvoice fixture in this file omits amountSnapshot/
    // currencySnapshot entirely (→ `undefined`, not `null`), so the
    // `=== null` branch is technically reached (the harness always returns
    // SOME value for the field) but never in a way any assertion
    // distinguishes — these two tests set the field explicitly on both
    // sides of the check.
    it('HIGH-1/MED-3: NULL amount_snapshot (legacy/bypassed row) falls back to live tx.amount AND logs a warning', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-null-snap',
            type: 'SALARY',
            receiverId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
            amount: '777',
            currency: 'USD',
          }),
        ],
        sigs: [
          {
            id: 's-c',
            transactionId: 'tx-null-snap',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: 'a'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
          {
            id: 's-x',
            transactionId: 'tx-null-snap',
            signerRole: 'COUNTERPARTY',
            signerId: SENIOR.id,
            pdfHash: 'a'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'MANUAL_CLICK',
            signedAt: new Date('2026-05-26T11:00:00Z'),
            amountSnapshot: null,
            currencySnapshot: null,
          },
        ],
        users: [
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
        ],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-null-snap'
      const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

      const result = await h.svc.verifyInvoice('tx-null-snap')

      expect(result.amount).toBe('777')
      expect(result.currency).toBe('USD')
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('tx=tx-null-snap'))
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('NULL amount_snapshot'))
    })

    it('AC3: a POPULATED amount_snapshot is used verbatim (never the live tx.amount) AND does NOT log the NULL-snapshot warning', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-real-snap',
            type: 'SALARY',
            receiverId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
            amount: '999', // LIVE amount — must NOT be what verify returns
            currency: 'USD',
          }),
        ],
        sigs: [
          {
            id: 's-c',
            transactionId: 'tx-real-snap',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: 'a'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
          {
            id: 's-x',
            transactionId: 'tx-real-snap',
            signerRole: 'COUNTERPARTY',
            signerId: SENIOR.id,
            pdfHash: 'a'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'MANUAL_CLICK',
            signedAt: new Date('2026-05-26T11:00:00Z'),
            amountSnapshot: '500.000000',
            currencySnapshot: 'USD',
          },
        ],
        users: [
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
        ],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-real-snap'
      const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

      const result = await h.svc.verifyInvoice('tx-real-snap')

      expect(result.amount).toBe('500.000000')
      expect(result.amount).not.toBe('999')
      expect(warnSpy).not.toHaveBeenCalled()
      // security-review round 6 (PR #600, MED-G): the snapshot-present
      // branch never recomputes through `resolvePayoutAggregateAmount`, so
      // `mixedCurrency` stays at its declared default — pins that default
      // down to `null` ("not determined on this path"), NOT `false`
      // ("confirmed not mixed") — a mutant flipping the initializer to
      // `false` or `true` would otherwise survive, since no OTHER test on
      // this branch reads the field at all.
      expect(result.mixedCurrency).toBe(null)
    })

    it('AC2-bis (round 4, HIGH-3): a NULL-snapshot PAYOUT row with payoutRequestId IS NULL refuses to confirm an amount, instead of falling back to the unrelated live tx.amount', async () => {
      // Defensive-only case per `resolvePayoutAggregateAmount`'s own doc
      // comment — structurally shouldn't happen for a PAYOUT row that
      // reached signInvoice/verifyInvoice, but the helper still has to
      // answer something for it rather than crash. `!payoutRequestId`
      // short-circuits BEFORE any query, so this is exercisable through the
      // mocked harness (unlike the "no linked incomes" / "mixed currency"
      // branches, which run a real `.orderBy()` query and are covered
      // against real Postgres instead — see
      // invoice-signature-integrity.integration.spec.ts's AC2-bis tests).
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-payout-no-req',
            type: 'PAYOUT',
            senderId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
            amount: '740', // the USDT payable — must NEVER be what verify returns
            currency: 'USDT',
            payoutRequestId: null,
          }),
          // mutation-gate closure (round 4): a DECOY linked-income row,
          // deliberately wired to a `ctrl.linkedPayoutRequestId` set below
          // that does NOT match this tx's own (null) payoutRequestId. If
          // the `if (!payoutRequestId) return null` early-return were ever
          // deleted (mutation-gate's own BlockStatement/ConditionalExpression
          // mutants at this line), the helper would fall through to the
          // query — which this harness resolves purely from the CONTROL
          // HINT below, not from the actual (null) argument passed in — and
          // wrongly "resolve" using this decoy row instead of refusing.
          // Asserting refusal STILL happens with a decoy present proves the
          // early-return fires before the query is ever reached.
          tx({
            id: 'tx-decoy-income',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            amount: '999',
            currency: 'EUR',
            payoutRequestId: 'decoy-req',
          }),
        ],
        sigs: [
          {
            id: 's-c',
            transactionId: 'tx-payout-no-req',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: 'a'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
          {
            id: 's-x',
            transactionId: 'tx-payout-no-req',
            signerRole: 'COUNTERPARTY',
            signerId: SENIOR.id,
            pdfHash: 'a'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'MANUAL_CLICK',
            signedAt: new Date('2026-05-26T11:00:00Z'),
            amountSnapshot: null,
            currencySnapshot: null,
          },
        ],
        users: [
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
        ],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-payout-no-req'
      // The decoy hint: if `!payoutRequestId` were ever bypassed, the query
      // would resolve via THIS control hint (matching the decoy row above)
      // instead of the real (null) argument — see the decoy tx's comment.
      h.ctrl.linkedPayoutRequestId = 'decoy-req'
      const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

      await expect(h.svc.verifyInvoice('tx-payout-no-req')).rejects.toMatchObject({
        response: { code: 'INVOICE_AMOUNT_VERIFICATION_FAILED', statusCode: 409 },
      })
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('the linked-income aggregate could not be resolved'),
      )
    })

    it('mutation-gate closure (round 4, HIGH-3): a NULL-snapshot PAYOUT row with a TRUTHY payoutRequestId but ZERO matching linked incomes refuses to confirm an amount', async () => {
      // Distinguishes `if (linkedIncomes.length === 0) return null` from a
      // deleted/always-false mutant — needs `payoutRequestId` truthy (past
      // the earlier `!payoutRequestId` guard) with the query still
      // resolving to an empty array. `ctrl.linkedPayoutRequestId` left
      // unset (defaults to null) makes `resolveSelectArray` return `[]`
      // unconditionally, regardless of what state.txs contains — exactly
      // "the linked income was soft-deleted after signing" from the
      // integration spec's AC2-bis test, reproduced at the unit level.
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-payout-empty',
            type: 'PAYOUT',
            senderId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
            amount: '740',
            currency: 'USDT',
            payoutRequestId: 'req-empty',
          }),
        ],
        sigs: [
          {
            id: 's-c',
            transactionId: 'tx-payout-empty',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: 'a'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
          {
            id: 's-x',
            transactionId: 'tx-payout-empty',
            signerRole: 'COUNTERPARTY',
            signerId: SENIOR.id,
            pdfHash: 'a'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'MANUAL_CLICK',
            signedAt: new Date('2026-05-26T11:00:00Z'),
            amountSnapshot: null,
            currencySnapshot: null,
          },
        ],
        users: [
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
        ],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-payout-empty'
      // Deliberately NOT set — `resolveSelectArray` returns `[]` when
      // `ctrl.linkedPayoutRequestId` is unset, modelling zero linked
      // incomes for a payoutRequestId that IS truthy.

      await expect(h.svc.verifyInvoice('tx-payout-empty')).rejects.toMatchObject({
        response: { code: 'INVOICE_AMOUNT_VERIFICATION_FAILED', statusCode: 409 },
      })
    })

    it('mutation-gate closure (round 5, HIGH-4): a NULL-snapshot PAYOUT row whose linked incomes span more than one currency confirms the blind sum and flags mixedCurrency, instead of refusing (unit-level twin of the integration AC2-bis test)', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-payout-mixed',
            type: 'PAYOUT',
            senderId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
            amount: '740',
            currency: 'USDT',
            payoutRequestId: 'req-mixed',
          }),
          tx({
            id: 'tx-income-mixed-1',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            amount: '1000',
            currency: 'USD',
            payoutRequestId: 'req-mixed',
          }),
          tx({
            id: 'tx-income-mixed-2',
            type: 'DROP_INCOME',
            receiverId: SENIOR.id,
            amount: '500',
            currency: 'EUR',
            payoutRequestId: 'req-mixed',
          }),
        ],
        sigs: [
          {
            id: 's-c',
            transactionId: 'tx-payout-mixed',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: 'a'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
          {
            id: 's-x',
            transactionId: 'tx-payout-mixed',
            signerRole: 'COUNTERPARTY',
            signerId: SENIOR.id,
            pdfHash: 'a'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'MANUAL_CLICK',
            signedAt: new Date('2026-05-26T11:00:00Z'),
            amountSnapshot: null,
            currencySnapshot: null,
          },
        ],
        users: [
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
        ],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-payout-mixed'
      h.ctrl.linkedPayoutRequestId = 'req-mixed'
      const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

      // security-review round 5 (PR #600, HIGH-4): no longer throws — the
      // helper counts the blind sum (1000 USD + 500 EUR = 1500) and settles
      // on the FIRST row's currency (harness declaration order = USD),
      // flagging `mixedCurrency: true` instead of refusing.
      const result = await h.svc.verifyInvoice('tx-payout-mixed')
      expect(result.amount).toBe('1500.000000')
      expect(result.currency).toBe('USD')
      expect(result.mixedCurrency).toBe(true)
      expect(errorSpy).not.toHaveBeenCalled()
      // mutation-gate closure (round 4/5): exact text, not a substring
      // match — pins down the `.sort()` + `.join(', ')` formatting the
      // round-4 fix deliberately added ("an unordered SELECT backing a
      // legal-document amount is worth pinning down explicitly rather than
      // leaving to chance" — this log line is the one place that
      // non-determinism was previously observable). EUR before USD proves
      // the sort, the comma space proves the separator wasn't silently
      // dropped.
      expect(warnSpy).toHaveBeenCalledWith(
        'resolvePayoutAggregateAmount: payoutRequestId=req-mixed has linked incomes in more than one currency (EUR, USD) — printing the blind sum across currencies (mixed-currency batches are a supported configuration, see transactions.service.ts); mixedCurrency=true',
      )
    })

    it('mutation-gate closure (round 4, HIGH-3): a NULL-snapshot PAYOUT row WITH a resolvable single-currency linked-income aggregate recomputes through resolvePayoutAggregateAmount, never falling back to (and never refusing in favour of) the unrelated live tx.amount', async () => {
      // The one branch the two tests above cannot reach: `resolved` truthy.
      // Without this, `resolvePayoutAggregateAmount`'s entire body (and the
      // `!resolved`/`!payoutRequestId` checks that guard it) can be deleted
      // by a mutant and every existing unit test still passes — both
      // surrounding tests only ever observe the "cannot resolve, refuse"
      // outcome, which a no-op function also produces.
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-payout-happy',
            type: 'PAYOUT',
            senderId: SENIOR.id,
            invoiceDocumentId: 'doc-1',
            amount: '740', // the USDT payable — must NEVER be what verify returns
            currency: 'USDT',
            payoutRequestId: 'req-happy',
          }),
          // The linked income `signInvoice` actually signed — a SEPARATE
          // tx row sharing `payoutRequestId`, routed to
          // `resolvePayoutAggregateAmount`'s query via
          // `ctrl.linkedPayoutRequestId` below (same harness mechanism
          // `autoCreateForPayout`'s own tests already use).
          tx({
            id: 'tx-income-happy',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            amount: '1000',
            currency: 'USD',
            payoutRequestId: 'req-happy',
          }),
        ],
        sigs: [
          {
            id: 's-c',
            transactionId: 'tx-payout-happy',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: 'a'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
          {
            id: 's-x',
            transactionId: 'tx-payout-happy',
            signerRole: 'COUNTERPARTY',
            signerId: SENIOR.id,
            pdfHash: 'a'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'MANUAL_CLICK',
            signedAt: new Date('2026-05-26T11:00:00Z'),
            amountSnapshot: null,
            currencySnapshot: null,
          },
        ],
        users: [
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
        ],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-payout-happy'
      h.ctrl.linkedPayoutRequestId = 'req-happy'
      const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

      const result = await h.svc.verifyInvoice('tx-payout-happy')

      // `.toFixed(6)` (round 4 fix) — never the whole-number `.toString()`
      // the pre-fix helper produced, and never the PAYOUT row's own
      // 740/USDT.
      expect(result.amount).toBe('1000.000000')
      expect(result.currency).toBe('USD')
      expect(result.amount).not.toBe('740.000000')
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('recomputed from linked incomes'),
      )
      expect(errorSpy).not.toHaveBeenCalled()
      // security-review round 5 (PR #600, mutation-gate closure): a SINGLE
      // linked income is one distinct currency (`currencies.size === 1`) —
      // pins `mixedCurrency` down to `false` here (a mutant forcing it
      // `true`, or widening `> 1` to `>= 1`, would otherwise survive: the
      // ONLY other test reading this field uses a genuinely mixed batch)
      // and confirms the mixed-currency-specific warning line never fires
      // for a single-currency aggregate (a mutant forcing that `if` to
      // `true` would otherwise survive too).
      expect(result.mixedCurrency).toBe(false)
      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('has linked incomes in more than one currency'),
      )
    })

    it('returns 404 for transactions without an invoice', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-1',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            invoiceDocumentId: null,
          }),
        ],
        sigs: [],
        users: [],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-1'
      await expect(h.svc.verifyInvoice('tx-1')).rejects.toMatchObject({
        response: { code: 'INVOICE_NOT_GENERATED_YET', statusCode: 404 },
      })
    })

    it('returns 404 for non-existing transaction', async () => {
      const h = buildHarness({ txs: [], sigs: [], users: [], projects: [] })
      h.ctrl.findTxId = 'tx-missing'
      await expect(h.svc.verifyInvoice('tx-missing')).rejects.toMatchObject({
        response: { code: 'INVOICE_NOT_FOUND', statusCode: 404 },
      })
    })

    it('returns 404 for a transaction type that is not an invoice anchor, even with a document and a counterparty signature', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-not-anchor',
            type: 'DROP_INCOME',
            receiverId: SENIOR.id,
            invoiceDocumentId: 'doc-not-anchor',
            amount: '800',
          }),
        ],
        sigs: [
          {
            id: 's-counterparty',
            transactionId: 'tx-not-anchor',
            signerRole: 'COUNTERPARTY',
            signerId: SENIOR.id,
            pdfHash: 'c'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'MANUAL_CLICK',
            signedAt: new Date('2026-05-26T11:00:00Z'),
            amountSnapshot: '800.000000',
            currencySnapshot: 'USD',
          },
        ],
        users: [{ id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' }],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-not-anchor'
      await expect(h.svc.verifyInvoice('tx-not-anchor')).rejects.toMatchObject({
        response: { code: 'INVOICE_NOT_FOUND', statusCode: 404 },
      })
    })

    // ── SEC-05: COMPANY signature must not expose admin display name ───────────
    it('SEC-05: COMPANY signature signerName is brand name, not admin display name', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-sec05',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            invoiceDocumentId: 'doc-sec05',
            amount: '800',
          }),
        ],
        sigs: [
          {
            id: 's-company',
            transactionId: 'tx-sec05',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: 'c'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
          {
            id: 's-counterparty',
            transactionId: 'tx-sec05',
            signerRole: 'COUNTERPARTY',
            signerId: SENIOR.id,
            pdfHash: 'c'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'MANUAL_CLICK',
            signedAt: new Date('2026-05-26T11:00:00Z'),
          },
        ],
        users: [
          { id: ADMIN.id, displayName: 'Maksym Real Name', role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
        ],
        projects: [],
      })

      h.ctrl.findTxId = 'tx-sec05'
      const result = await h.svc.verifyInvoice('tx-sec05')

      const companySig = result.signatures.find((s) => s.role === 'COMPANY')
      expect(companySig).toBeDefined()
      // Must be brand name, NOT the real admin display name
      expect(companySig!.signerName).toBe('CheekyCheeseIT')
      expect(companySig!.signerName).not.toBe('Maksym Real Name')

      // Counterparty name is NOT masked — it's the real display name
      const counterpartySig = result.signatures.find((s) => s.role === 'COUNTERPARTY')
      expect(counterpartySig).toBeDefined()
      expect(counterpartySig!.signerName).toBe(SENIOR.displayName)
    })

    // ── SEC-11: verify must gate on SIGNED status — PENDING → 404 ─────────────
    it('SEC-11: returns 404 for PENDING invoice (no COUNTERPARTY signature)', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-pending',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            invoiceDocumentId: 'doc-pending',
            amount: '1200',
          }),
        ],
        sigs: [
          // Only COMPANY signature present — counterparty has not signed yet
          {
            id: 's-company-only',
            transactionId: 'tx-pending',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: 'd'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
        ],
        users: [
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
        ],
        projects: [],
      })

      h.ctrl.findTxId = 'tx-pending'
      // Must return 404 — not amount/counterparty leak
      await expect(h.svc.verifyInvoice('tx-pending')).rejects.toMatchObject({
        response: { code: 'INVOICE_NOT_FOUND', statusCode: 404 },
      })
    })

    it('SEC-11: returns 404 for PENDING SALARY invoice (no COUNTERPARTY signature)', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-salary-pending',
            type: 'SALARY',
            receiverId: JUNIOR.id,
            invoiceDocumentId: 'doc-salary-pending',
            amount: '700',
          }),
        ],
        sigs: [],
        users: [{ id: JUNIOR.id, displayName: JUNIOR.displayName, role: 'JUNIOR' }],
        projects: [],
      })

      h.ctrl.findTxId = 'tx-salary-pending'
      await expect(h.svc.verifyInvoice('tx-salary-pending')).rejects.toMatchObject({
        response: { code: 'INVOICE_NOT_FOUND', statusCode: 404 },
      })
    })

    it('SEC-11: SIGNED invoice (COUNTERPARTY signature exists) is still accessible', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-signed',
            type: 'SENIOR_INCOME',
            receiverId: SENIOR.id,
            invoiceDocumentId: 'doc-signed',
            amount: '500',
          }),
        ],
        sigs: [
          {
            id: 's-co',
            transactionId: 'tx-signed',
            signerRole: 'COMPANY',
            signerId: ADMIN.id,
            pdfHash: 'e'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'AUTO_COMPANY',
            signedAt: new Date('2026-05-26T10:00:00Z'),
          },
          {
            id: 's-cp',
            transactionId: 'tx-signed',
            signerRole: 'COUNTERPARTY',
            signerId: SENIOR.id,
            pdfHash: 'e'.repeat(64),
            ipAddress: null,
            userAgent: null,
            method: 'MANUAL_CLICK',
            signedAt: new Date('2026-05-26T11:00:00Z'),
          },
        ],
        users: [
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
        ],
        projects: [],
      })

      h.ctrl.findTxId = 'tx-signed'
      const result = await h.svc.verifyInvoice('tx-signed')
      expect(result.transactionId).toBe('tx-signed')
      expect(result.status).toBe('SIGNED')
    })
  })

  // task-aggregate-invoice-per-payout — AC1 / AC2 / AC7.
  //
  // The aggregated PAYOUT invoice model: one PAYOUT row (created at
  // createPayoutRequest time) gets exactly ONE invoice that aggregates all
  // linked SENIOR_INCOME / DROP_INCOME rows sharing the same payoutRequestId.
  // The PAYOUT row's `invoice_document_id` is the idempotency anchor.
  describe('autoCreateForPayout (aggregated invoice per PAYOUT)', () => {
    const REQ_ID = 'req-1'
    const PAYOUT_TX_ID = 'tx-payout-1'

    const SIGNED_CONTRACT_NUMBER = 'CHK-1-2026'

    function makePayoutHarness(opts: {
      payoutHasInvoice?: boolean
      incomeRows?: Array<{ id: string; amount: string; projectId: string }>
      projects?: Array<{ id: string; name: string }>
      noSignedContract?: boolean
    }) {
      const incomeRows = opts.incomeRows ?? [{ id: 'inc-1', amount: '1000', projectId: 'p-1' }]
      const projectRows = opts.projects ?? [{ id: 'p-1', name: 'Acme Corp' }]
      const payoutTotal = incomeRows.reduce((s, r) => s + parseFloat(r.amount), 0).toString()
      const signedContracts: SignedContractRow[] = opts.noSignedContract
        ? []
        : [
            {
              userId: SENIOR.id,
              templateId: 'tmpl-1',
              contractNumber: SIGNED_CONTRACT_NUMBER,
              targetRole: 'SENIOR',
              signedAt: new Date('2026-03-01'),
            },
          ]
      const h = buildHarness({
        txs: [
          tx({
            id: PAYOUT_TX_ID,
            type: 'PAYOUT',
            senderId: SENIOR.id,
            receiverId: null,
            amount: payoutTotal,
            currency: 'USDT',
            payoutRequestId: REQ_ID,
            invoiceDocumentId: opts.payoutHasInvoice ? 'doc-existing' : null,
          }),
          ...incomeRows.map((r) =>
            tx({
              id: r.id,
              type: 'SENIOR_INCOME',
              status: 'PAID',
              amount: r.amount,
              currency: 'USDT',
              receiverId: SENIOR.id,
              projectId: r.projectId,
              payoutRequestId: REQ_ID,
            }),
          ),
        ],
        sigs: [],
        users: [
          {
            id: SENIOR.id,
            displayName: SENIOR.displayName,
            role: 'SENIOR',
            paymentMethod: 'USDT_ERC20',
            walletUsdtErc20: '0xabc',
            createdAt: new Date('2026-02-01'),
          },
          {
            id: ADMIN.id,
            displayName: ADMIN.displayName,
            role: 'ADMIN',
            createdAt: new Date('2026-01-01'),
          },
        ],
        projects: projectRows,
        signedContracts,
      })
      return { h, incomeRows, projectRows, payoutTotal }
    }

    it('idempotent — second trigger for the same PAYOUT is a no-op', async () => {
      const { h } = makePayoutHarness({ payoutHasInvoice: true })
      h.ctrl.findTxId = PAYOUT_TX_ID
      await h.svc.autoCreateForPayout(PAYOUT_TX_ID)
      expect(h.pdfService.generateSignableInvoicePdf).not.toHaveBeenCalled()
      expect(h.uploadInternal).not.toHaveBeenCalled()
      expect(h.notifCreate).not.toHaveBeenCalled()
    })

    it('returns early for non-PAYOUT transaction', async () => {
      const h = buildHarness({
        txs: [tx({ id: 'tx-1', type: 'SENIOR_INCOME' })],
        sigs: [],
        users: [],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-1'
      await h.svc.autoCreateForPayout('tx-1')
      expect(h.pdfService.generateSignableInvoicePdf).not.toHaveBeenCalled()
    })

    it('1-project happy path — single invoice with sum amount', async () => {
      const { h, projectRows } = makePayoutHarness({
        incomeRows: [{ id: 'inc-1', amount: '1500', projectId: 'p-1' }],
      })
      h.ctrl.findTxId = PAYOUT_TX_ID
      h.ctrl.linkedPayoutRequestId = REQ_ID
      // Service calls users.findFirst twice: counterparty, then admin.
      h.ctrl.userFindFirstQueue = [SENIOR.id, ADMIN.id]
      h.ctrl.projectFindQueue = projectRows.map((p) => p.id)
      h.ctrl.updateTargetTxId = PAYOUT_TX_ID

      await h.svc.autoCreateForPayout(PAYOUT_TX_ID)

      expect(h.pdfService.generateSignableInvoicePdf).toHaveBeenCalledTimes(1)
      const pdfArgs = (
        h.pdfService.generateSignableInvoicePdf as unknown as {
          mock: { calls: unknown[][] }
        }
      ).mock.calls[0]?.[0] as {
        transaction: {
          amount: string
          contractNumber?: string
          projectNames?: string[]
        }
      }
      // security-review round 5 (PR #600, HIGH-4): `.toFixed(6)`, not the
      // whole-number `.toString()` this test asserted before — amount now
      // comes from the shared `resolvePayoutAggregateAmount` helper (single
      // source of truth for autoCreateForPayout/signInvoice/verifyInvoice),
      // which formats to numeric(18,6) parity with every other amount.
      expect(pdfArgs.transaction.amount).toBe('1500.000000')
      // Contract number now comes from the real signed_contracts DB lookup.
      expect(pdfArgs.transaction.contractNumber).toBe(SIGNED_CONTRACT_NUMBER)
      expect(pdfArgs.transaction.projectNames).toEqual(['Acme Corp'])

      // Doc must be linked to the PAYOUT row, not the income.
      const payoutRow = h.state.txs.find((t) => t.id === PAYOUT_TX_ID)
      expect(payoutRow?.invoiceDocumentId).not.toBeNull()
      // Signature inserted against the PAYOUT row id.
      expect(h.state.sigs.length).toBe(1)
      expect(h.state.sigs[0]!.transactionId).toBe(PAYOUT_TX_ID)
      expect(h.state.sigs[0]!.signerRole).toBe('COMPANY')
      // Notification fired to the receiver (= senior).
      expect(h.notifCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: SENIOR.id,
          type: 'INVOICE_SIGN_REQUIRED',
          // task-i18n-stage4-task6: structured `data` replaces the old
          // hand-written Russian `body` — amount/currency travel here now.
          data: expect.objectContaining({
            amount: expect.any(String),
            currency: expect.any(String),
          }),
        }),
      )
    })

    it('6-project happy path — single aggregated invoice, sum amount, all project names', async () => {
      const incomes = [
        { id: 'inc-1', amount: '1000', projectId: 'p-1' },
        { id: 'inc-2', amount: '500', projectId: 'p-2' },
        { id: 'inc-3', amount: '200', projectId: 'p-3' },
        { id: 'inc-4', amount: '700', projectId: 'p-4' },
        { id: 'inc-5', amount: '300', projectId: 'p-5' },
        { id: 'inc-6', amount: '800', projectId: 'p-6' },
      ]
      const projects = [
        { id: 'p-1', name: 'Acme Corp' },
        { id: 'p-2', name: 'LearnSpace' },
        { id: 'p-3', name: 'TechCorp AI' },
        { id: 'p-4', name: 'Senior Regression' },
        { id: 'p-5', name: 'Drop Phase 2' },
        { id: 'p-6', name: 'Sixth Project' },
      ]
      const { h } = makePayoutHarness({ incomeRows: incomes, projects })
      h.ctrl.findTxId = PAYOUT_TX_ID
      h.ctrl.linkedPayoutRequestId = REQ_ID
      h.ctrl.userFindFirstQueue = [SENIOR.id, ADMIN.id]
      h.ctrl.projectFindQueue = projects.map((p) => p.id)
      h.ctrl.updateTargetTxId = PAYOUT_TX_ID

      await h.svc.autoCreateForPayout(PAYOUT_TX_ID)

      // ONE invoice for SIX incomes.
      expect(h.pdfService.generateSignableInvoicePdf).toHaveBeenCalledTimes(1)
      expect(h.uploadInternal).toHaveBeenCalledTimes(1)
      expect(h.notifCreate).toHaveBeenCalledTimes(1)

      const pdfArgs = (
        h.pdfService.generateSignableInvoicePdf as unknown as {
          mock: { calls: unknown[][] }
        }
      ).mock.calls[0]?.[0] as {
        transaction: {
          amount: string
          projectNames?: string[]
        }
      }
      // Sum amount: 1000 + 500 + 200 + 700 + 300 + 800 = 3500. `.toFixed(6)`
      // (round 5, HIGH-4) — see the 1-project test's comment above.
      expect(pdfArgs.transaction.amount).toBe('3500.000000')
      // All 6 project names are passed through — the PDF service decides
      // how to render (truncation happens there).
      expect(pdfArgs.transaction.projectNames).toEqual([
        'Acme Corp',
        'LearnSpace',
        'TechCorp AI',
        'Senior Regression',
        'Drop Phase 2',
        'Sixth Project',
      ])
    })

    it('no signed contract → contractNumber is null in PDF args', async () => {
      const { h, projectRows } = makePayoutHarness({
        incomeRows: [{ id: 'inc-1', amount: '800', projectId: 'p-1' }],
        noSignedContract: true,
      })
      h.ctrl.findTxId = PAYOUT_TX_ID
      h.ctrl.linkedPayoutRequestId = REQ_ID
      h.ctrl.userFindFirstQueue = [SENIOR.id, ADMIN.id]
      h.ctrl.projectFindQueue = projectRows.map((p) => p.id)
      h.ctrl.updateTargetTxId = PAYOUT_TX_ID

      await h.svc.autoCreateForPayout(PAYOUT_TX_ID)

      expect(h.pdfService.generateSignableInvoicePdf).toHaveBeenCalledTimes(1)
      const pdfArgs = (
        h.pdfService.generateSignableInvoicePdf as unknown as {
          mock: { calls: unknown[][] }
        }
      ).mock.calls[0]?.[0] as {
        transaction: { contractNumber?: string | null }
      }
      // No signed_contracts row → lookupContractNumber returns null.
      expect(pdfArgs.transaction.contractNumber).toBeNull()
    })

    it('does nothing when PAYOUT row not found', async () => {
      const h = buildHarness({ txs: [], sigs: [], users: [], projects: [] })
      h.ctrl.findTxId = 'tx-missing'
      await h.svc.autoCreateForPayout('tx-missing')
      expect(h.pdfService.generateSignableInvoicePdf).not.toHaveBeenCalled()
    })

    it('defensive-only (round 5, HIGH-4 mutation-gate closure): resolvePayoutAggregateAmount unexpectedly returning null despite non-empty linked incomes is a no-op, not a crash', async () => {
      // "Should never happen in production": the SEPARATE linked-incomes
      // fetch above (project names / receiver resolution) already confirmed
      // length > 0, but the shared helper is forced to return null anyway —
      // the only way to reach this defensive branch, since both queries are
      // structurally identical in the mocked harness and cannot diverge on
      // their own (they read the same `ctrl.linkedPayoutRequestId` state).
      const { h, projectRows } = makePayoutHarness({
        incomeRows: [{ id: 'inc-1', amount: '1500', projectId: 'p-1' }],
      })
      h.ctrl.findTxId = PAYOUT_TX_ID
      h.ctrl.linkedPayoutRequestId = REQ_ID
      // Same lookup queues the happy-path tests seed — the counterparty/
      // admin/project resolution above the mutated branch must still
      // succeed so execution actually reaches it.
      h.ctrl.userFindFirstQueue = [SENIOR.id, ADMIN.id]
      h.ctrl.projectFindQueue = projectRows.map((p) => p.id)
      const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
      vi.spyOn(
        h.svc as unknown as {
          resolvePayoutAggregateAmount: (id: string | null) => Promise<unknown>
        },
        'resolvePayoutAggregateAmount',
      ).mockResolvedValue(null)

      await h.svc.autoCreateForPayout(PAYOUT_TX_ID)

      expect(h.pdfService.generateSignableInvoicePdf).not.toHaveBeenCalled()
      expect(h.uploadInternal).not.toHaveBeenCalled()
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('aggregate amount could not be resolved'),
      )
    })

    it('security-review round 6 (LOW): salaryMonth reads the SAME deterministic order (createdAt ASC) as the aggregated amount/currency, not raw array position', async () => {
      // Array position 0 is the CHRONOLOGICALLY LATER row (April) —
      // deliberately reversed relative to createdAt, so a pre-fix
      // `linkedIncomes[0]?.salaryMonth` would read April while the
      // amount/currency (already sourced from `resolvePayoutAggregateAmount`'s
      // `ORDER BY createdAt ASC`) are keyed off the March row. Only a fix
      // that sorts by the same rule reports March here.
      const h = buildHarness({
        txs: [
          tx({
            id: PAYOUT_TX_ID,
            type: 'PAYOUT',
            senderId: SENIOR.id,
            amount: '1500',
            currency: 'USDT',
            payoutRequestId: REQ_ID,
          }),
          tx({
            id: 'inc-later',
            type: 'SENIOR_INCOME',
            status: 'PAID',
            amount: '1000',
            currency: 'USDT',
            receiverId: SENIOR.id,
            projectId: 'p-1',
            payoutRequestId: REQ_ID,
            salaryMonth: '2026-04',
            createdAt: new Date('2026-04-15T00:00:00Z'),
          }),
          tx({
            id: 'inc-earlier',
            type: 'SENIOR_INCOME',
            status: 'PAID',
            amount: '500',
            currency: 'USDT',
            receiverId: SENIOR.id,
            projectId: 'p-1',
            payoutRequestId: REQ_ID,
            salaryMonth: '2026-03',
            createdAt: new Date('2026-03-10T00:00:00Z'),
          }),
        ],
        sigs: [],
        users: [
          { id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' },
          { id: ADMIN.id, displayName: ADMIN.displayName, role: 'ADMIN' },
        ],
        projects: [{ id: 'p-1', name: 'Acme Corp' }],
        signedContracts: [],
      })
      h.ctrl.findTxId = PAYOUT_TX_ID
      h.ctrl.linkedPayoutRequestId = REQ_ID
      h.ctrl.userFindFirstQueue = [SENIOR.id, ADMIN.id]
      h.ctrl.projectFindQueue = ['p-1']
      h.ctrl.updateTargetTxId = PAYOUT_TX_ID

      await h.svc.autoCreateForPayout(PAYOUT_TX_ID)

      expect(h.pdfService.generateSignableInvoicePdf).toHaveBeenCalledTimes(1)
      const pdfArgs = (
        h.pdfService.generateSignableInvoicePdf as unknown as {
          mock: { calls: unknown[][] }
        }
      ).mock.calls[0]?.[0] as {
        transaction: { amount: string; salaryMonth: string | null }
      }
      expect(pdfArgs.transaction.amount).toBe('1500.000000')
      expect(pdfArgs.transaction.salaryMonth).toBe('2026-03')
      expect(pdfArgs.transaction.salaryMonth).not.toBe('2026-04')
    })
  })

  // ── R2: getInvoice cross-counterparty 403 ──────────────────────────────────
  //
  // RBAC guard in `assertCanViewInvoice`:
  //   - ADMIN see everything.
  //   - SENIOR who is the counterparty (receiverId matches viewer.id) → ok.
  //   - SENIOR who is NOT the counterparty → 403.
  //   - All other roles that are not counterparty → 403.
  //
  // The guard is tested via `getInvoice` (the public-facing method that calls
  // it) so we exercise the real code path, not a private method in isolation.
  describe('getInvoice — R2: assertCanViewInvoice RBAC', () => {
    // A SENIOR_INCOME tx owned by SENIOR (receiverId = SENIOR.id)
    function makeInvoiceTx() {
      return tx({
        id: 'tx-invoice-1',
        type: 'SENIOR_INCOME',
        receiverId: SENIOR.id,
        invoiceDocumentId: 'doc-inv-1',
      })
    }

    it('non-counterparty SENIOR gets ForbiddenException (403)', async () => {
      const h = buildHarness({
        txs: [makeInvoiceTx()],
        sigs: [],
        users: [{ id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' }],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-invoice-1'

      // SENIOR2 is not the counterparty (receiverId = SENIOR.id)
      await expect(h.svc.getInvoice(SENIOR2, 'tx-invoice-1')).rejects.toMatchObject({
        response: { code: 'INVOICE_ACCESS_DENIED', statusCode: 403 },
      })
    })

    it('ADMIN sees invoice for any counterparty', async () => {
      const h = buildHarness({
        txs: [makeInvoiceTx()],
        sigs: [],
        users: [{ id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' }],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-invoice-1'

      const result = await h.svc.getInvoice(ADMIN, 'tx-invoice-1')
      expect(result.transactionId).toBe('tx-invoice-1')
    })

    it('reports the joined counterparty user id for a SENIOR_INCOME row', async () => {
      const h = buildHarness({
        txs: [makeInvoiceTx()],
        sigs: [],
        users: [{ id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' }],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-invoice-1'

      const result = await h.svc.getInvoice(ADMIN, 'tx-invoice-1')
      expect(result.counterpartyId).toBe(SENIOR.id)
    })

    it('falls back to the PAYOUT sender id when the sender relation was not joined', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-payout-cp',
            type: 'PAYOUT',
            senderId: SENIOR.id,
            receiverId: null,
            invoiceDocumentId: 'doc-inv-1',
          }),
        ],
        sigs: [],
        users: [],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-payout-cp'

      const result = await h.svc.getInvoice(ADMIN, 'tx-payout-cp')
      expect(result.counterpartyId).toBe(SENIOR.id)
    })

    it('reports an empty counterparty id when the row has no counterparty at all', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-no-cp',
            type: 'SENIOR_INCOME',
            receiverId: null,
            invoiceDocumentId: 'doc-inv-1',
          }),
        ],
        sigs: [],
        users: [],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-no-cp'

      const result = await h.svc.getInvoice(ADMIN, 'tx-no-cp')
      expect(result.counterpartyId).toBe('')
    })

    it('owner counterparty SENIOR sees their own invoice', async () => {
      const h = buildHarness({
        txs: [makeInvoiceTx()],
        sigs: [],
        users: [{ id: SENIOR.id, displayName: SENIOR.displayName, role: 'SENIOR' }],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-invoice-1'

      const result = await h.svc.getInvoice(SENIOR, 'tx-invoice-1')
      expect(result.transactionId).toBe('tx-invoice-1')
    })
  })

  // security-review round 2 (PR #600, MED-7) on task-invoice-signature-integrity.
  describe('reissueInvoiceIfStillPaid — AC2-bis / MED-7', () => {
    it('MED-7: a PAYOUT-linked row (payoutRequestId set) never triggers a second, per-row invoice on top of the aggregated PAYOUT invoice', async () => {
      const h = buildHarness({
        txs: [
          tx({
            id: 'tx-linked-income',
            type: 'SENIOR_INCOME',
            status: 'PAID',
            payoutRequestId: 'payout-1',
          }),
        ],
        sigs: [],
        users: [],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-linked-income'
      const spy = vi.spyOn(h.svc, 'autoCreateForSeniorPayout')

      await h.svc.reissueInvoiceIfStillPaid('tx-linked-income')

      expect(spy).not.toHaveBeenCalled()
    })

    it('MED-7: swallows an autoCreateFor* failure instead of throwing — mirrors safeAutoCreateInvoice, so the amount-edit endpoint never 500s after the new amount was already committed', async () => {
      const h = buildHarness({
        txs: [tx({ id: 'tx-salary', type: 'SALARY', status: 'PAID', payoutRequestId: null })],
        sigs: [],
        users: [],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-salary'
      vi.spyOn(h.svc, 'autoCreateForSalary').mockRejectedValueOnce(new Error('S3 outage'))
      // mutation-gate closure: assert the warn log itself, not just the
      // resolved value — an empty catch block also "swallows" the
      // rejection, so the resolved-value assertion alone cannot tell the
      // two apart.
      const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

      await expect(h.svc.reissueInvoiceIfStillPaid('tx-salary')).resolves.toBeUndefined()

      expect(warnSpy).toHaveBeenCalledWith(
        'reissueInvoiceIfStillPaid: auto-create failed for tx=tx-salary (Error)',
      )
    })

    it('happy path unaffected: a still-PAID SALARY row with no payoutRequestId still triggers autoCreateForSalary', async () => {
      const h = buildHarness({
        txs: [tx({ id: 'tx-salary-2', type: 'SALARY', status: 'PAID', payoutRequestId: null })],
        sigs: [],
        users: [],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-salary-2'
      const spy = vi.spyOn(h.svc, 'autoCreateForSalary').mockResolvedValueOnce(undefined)

      await h.svc.reissueInvoiceIfStillPaid('tx-salary-2')

      expect(spy).toHaveBeenCalledWith('tx-salary-2')
    })

    it('mutation-gate closure: a still-PAID SENIOR_INCOME row (no payoutRequestId) triggers autoCreateForSeniorPayout, NOT autoCreateForSalary — the type branch actually discriminates', async () => {
      const h = buildHarness({
        txs: [
          tx({ id: 'tx-senior', type: 'SENIOR_INCOME', status: 'PAID', payoutRequestId: null }),
        ],
        sigs: [],
        users: [],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-senior'
      const seniorSpy = vi
        .spyOn(h.svc, 'autoCreateForSeniorPayout')
        .mockResolvedValueOnce(undefined)
      const salarySpy = vi.spyOn(h.svc, 'autoCreateForSalary')

      await h.svc.reissueInvoiceIfStillPaid('tx-senior')

      expect(seniorSpy).toHaveBeenCalledWith('tx-senior')
      expect(salarySpy).not.toHaveBeenCalled()
    })

    it('mutation-gate closure: a NOT-PAID row (status reverted by a cascade) is a pure no-op — no autoCreateFor* call at all', async () => {
      const h = buildHarness({
        txs: [tx({ id: 'tx-pending', type: 'SALARY', status: 'PENDING', payoutRequestId: null })],
        sigs: [],
        users: [],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-pending'
      const salarySpy = vi.spyOn(h.svc, 'autoCreateForSalary')
      const seniorSpy = vi.spyOn(h.svc, 'autoCreateForSeniorPayout')

      await expect(h.svc.reissueInvoiceIfStillPaid('tx-pending')).resolves.toBeUndefined()

      expect(salarySpy).not.toHaveBeenCalled()
      expect(seniorSpy).not.toHaveBeenCalled()
    })

    it('mutation-gate closure: a still-PAID row of neither SALARY nor SENIOR_INCOME (structurally unreachable in practice, e.g. PAYOUT) is a no-op — the else-if genuinely discriminates on type, not just falls through', async () => {
      const h = buildHarness({
        txs: [tx({ id: 'tx-other', type: 'PAYOUT', status: 'PAID', payoutRequestId: null })],
        sigs: [],
        users: [],
        projects: [],
      })
      h.ctrl.findTxId = 'tx-other'
      const salarySpy = vi.spyOn(h.svc, 'autoCreateForSalary')
      const seniorSpy = vi.spyOn(h.svc, 'autoCreateForSeniorPayout')

      await expect(h.svc.reissueInvoiceIfStillPaid('tx-other')).resolves.toBeUndefined()

      expect(salarySpy).not.toHaveBeenCalled()
      expect(seniorSpy).not.toHaveBeenCalled()
    })
  })
})
