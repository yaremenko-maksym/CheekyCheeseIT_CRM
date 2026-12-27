import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { ApiErrorCode, TransactionDto } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { getApiErrorCode, getAxiosStatus } from '@/lib/axios-utils'
import { holdPresses } from '@/lib/hold-presses'
import { holdReload } from '@/lib/reload-guard'
import { confirmUserId, knownUserId } from '@/lib/session-check'
import { financeApi } from './api'
import { dropReceiptUpload } from './components/dialogs/create-transaction/receipt-upload'
import {
  isOvertaken,
  editOutcome,
  type EditForm,
  type EditKind,
  type EditRequest,
} from './edit-request'
import {
  RowChangedError,
  SERVER_LIMIT_MS,
  SessionUncheckedError,
  endRowWrite,
  getRowWrite,
  isUnknownOutcome,
  loseRowWrite,
  trackRowWrite,
} from './row-writes'

/**
 * The edits of existing transactions that are not settled (spec «Edit lifecycle»). An edit is never
 * optimistic, never repeated by itself and has no key, so a lost answer is settled by reading the
 * row. Kept in memory only, one per transaction, each under the id of the person who sent it.
 */
export type EditPhase =
  | 'saving'
  /** Refused, or never left the device. */
  | 'failed'
  /** No answer: the row takes no other write until a check settles it. */
  | 'unknown'
  /** A check found that nothing was saved. */
  | 'unchanged'
  /**
   * The row holds another state than the one the edit was made for: `now` is shown before a new
   * save. Without `now` it is still to be read, and the row takes no other edit.
   */
  | 'check'

export interface EditContent {
  kind: EditKind
  /** The row the form was filled from. */
  tx: TransactionDto
  request: EditRequest
  form: EditForm
  run: () => Promise<TransactionDto>
  /** `false` for a send some time after its form, such as an undo: another person may be signed in. */
  isFirstSend: boolean
  /** Takes the row as the server has it now into the lists and refreshes them. */
  refresh: (now: TransactionDto | null) => void
  /** Called once, when the save is known to have landed. */
  onSaved: (now: TransactionDto) => void
  /** Called once, when the person can no longer read the row; `isRefused`: nothing was saved. */
  onGone: (isRefused: boolean) => void
}

export interface EditWrite extends EditContent {
  userId: string
  phase: EditPhase
  sentAt: number
  error: unknown
  isChecking: boolean
  /** The last check got no answer. */
  isCheckFailed: boolean
  /** The row as the settling check read it. */
  now: TransactionDto | null
}

/** `held`: nothing was sent, the last save of this row is not settled. */
export type EditResult = 'saved' | 'failed' | 'unknown' | 'held'

let writes: readonly EditWrite[] = []
/** The transactions whose form is on screen: it says itself what became of the save. */
// Stryker disable next-line ArrayDeclaration: an id that no transaction has hides nothing.
let shown: readonly string[] = []
/** What the pill asked Фінанси to open. */
let request: string | null = null
const listeners = new Set<() => void>()
const holds = new Map<string, () => void>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()

function emit(): void {
  for (const listener of listeners) listener()
}

/** On its way, or without an answer: the row takes no other edit. */
export const isBusyEdit = (write: EditWrite): boolean =>
  write.phase === 'saving' || write.phase === 'unknown' || isUnread(write)

/** The server refused the save because the row has changed, and the row could not be read yet. */
export const isUnread = (write: EditWrite): boolean => write.phase === 'check' && !write.now

/** The plan the save was made with is not true any more. A 409 without a code came from the plan too. */
export function isStalePlan({ error, request }: Pick<EditWrite, 'error' | 'request'>): boolean {
  const code = getApiErrorCode(error)
  return (
    'cascadeVersion' in request &&
    (code === 'FINANCE_CASCADE_PREVIEW_STALE' || (code === null && getAxiosStatus(error) === 409))
  )
}

/** Refusals that name a state the row was not in when its form opened: it is read again. */
const ROW_STATE_REFUSALS: ReadonlySet<string | null> = new Set<ApiErrorCode>([
  'FINANCE_CLOSING_ROW_AMOUNT_LOCKED',
  'FINANCE_EDIT_INCOME_CASH_SETTLED',
  'FINANCE_EDIT_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN',
  'FINANCE_EDIT_REJECTED_ONLY',
  // Of the edits only the receipt of a MANAGER gets it, and his form opened on a row that allowed it.
  'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
  'FINANCE_ONCHAIN_DEPOSIT_AMOUNT_LOCKED',
  'FINANCE_PAID_ROW_AMOUNT_EDIT_NEEDS_PREVIEW',
  'FINANCE_PAID_ROW_CURRENCY_LOCKED',
  'FINANCE_PAID_ROW_SALARY_MONTH_LOCKED',
  'FINANCE_PAYMENT_FACT_AMOUNT_LOCKED',
  'FINANCE_RECEIPT_REPLACE_AFTER_PAID_FORBIDDEN',
  'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
  'FINANCE_SETTLED_AMOUNT_LOCKED',
  'FINANCE_TRANSACTION_DELETED_RESTORE_FIRST',
  'FINANCE_TRANSACTION_NOT_FOUND',
  'FINANCE_TX_DATE_LOCKED_ROW',
])

/** Nothing was saved, because the row is not the one the form was filled from any more. */
export const isConflict = (write: EditWrite): boolean =>
  write.error instanceof RowChangedError ||
  ROW_STATE_REFUSALS.has(getApiErrorCode(write.error)) ||
  isStalePlan(write)

/** Whether the person still has to do something about it. */
export const isUnresolvedEdit = (write: EditWrite): boolean => write.phase !== 'saving'

export const getEdit = (txId: string | undefined): EditWrite | undefined =>
  writes.find((w) => w.tx.id === txId)

function release(txId: string): void {
  clearTimeout(timers.get(txId))
  timers.delete(txId)
  holds.get(txId)?.()
  holds.delete(txId)
}

function put(write: EditWrite): void {
  writes = [...writes.filter((w) => w.tx.id !== write.tx.id), write]
  if (!isBusyEdit(write)) release(write.tx.id)
  emit()
}

function remove(txId: string): void {
  release(txId)
  writes = writes.filter((w) => w.tx.id !== txId)
  emit()
}

/** The same send is still the one of its row: no later save, and no other person, took its place. */
const isCurrent = (write: EditWrite): boolean => {
  const viewer = knownUserId()
  return (
    getEdit(write.tx.id)?.sentAt === write.sentAt &&
    (viewer === undefined || viewer === write.userId)
  )
}

function finish(write: EditWrite, now: TransactionDto): void {
  remove(write.tx.id)
  write.refresh(now)
  write.onSaved(now)
}

/**
 * Reads the row once and settles the edit by what is stored. Until the server can no longer carry
 * the request out, only a landed save settles it: «nothing saved» may still change.
 */
export async function checkEdit(txId: string): Promise<void> {
  const write = getEdit(txId)
  if (!write || write.isChecking || (write.phase !== 'unknown' && !isUnread(write))) return
  put({ ...write, isChecking: true })
  const askedAt = Date.now()
  let now: TransactionDto
  try {
    now = await financeApi.getTransaction(txId)
  } catch (error) {
    const status = getAxiosStatus(error)
    // The answer is about this person only when nobody else has signed in from another tab.
    const isGone = (status === 404 || status === 403) && (await confirmUserId()) === write.userId
    if (!isCurrent(write)) return
    if (isGone) {
      // There is nothing left to compare or to save.
      endRowWrite(txId)
      remove(txId)
      write.refresh(null)
      write.onGone(write.phase === 'check')
    } else put({ ...write, isChecking: false, isCheckFailed: true })
    return
  }
  if (!isCurrent(write)) return
  if (write.phase === 'check') {
    // A refused save has landed nowhere. A row that is as it was leaves only the refusal itself.
    const isSame =
      now.updatedAt === write.tx.updatedAt && !isOvertaken(write.request, write.tx, now)
    put({
      ...write,
      phase: isSame ? 'failed' : 'check',
      isChecking: false,
      isCheckFailed: false,
      now: isSame ? null : now,
    })
    if (!isSame) write.refresh(now)
    return
  }
  const outcome = editOutcome(write, now)
  const limit = write.sentAt + SERVER_LIMIT_MS
  if (outcome === 'saved') {
    endRowWrite(txId)
    finish(write, now)
  } else if (askedAt < limit) {
    put({ ...write, isChecking: false, isCheckFailed: false })
    clearTimeout(timers.get(txId))
    timers.set(
      txId,
      setTimeout(() => void checkEdit(txId), limit - Date.now()),
    )
  } else {
    endRowWrite(txId)
    put({ ...write, phase: outcome, isChecking: false, isCheckFailed: false, now })
    write.refresh(now)
  }
}

/** Sends one edit. A second press while the first is on its way, or not settled, sends nothing. */
export async function sendEdit(userId: string, content: EditContent): Promise<EditResult> {
  const { tx } = content
  const last = getEdit(tx.id)
  if (last && isBusyEdit(last)) return 'held'
  const write: EditWrite = {
    ...content,
    userId,
    phase: 'saving',
    // Also the name of this send, so it differs from the last one of the same millisecond.
    sentAt: Math.max(Date.now(), (last?.sentAt ?? 0) + 1),
    error: null,
    isChecking: false,
    isCheckFailed: false,
    now: null,
  }
  put(write)
  holds.set(tx.id, holdReload('mutation'))
  if (last || !content.isFirstSend) {
    // A sign-in in another tab changes the cookie under this page (see `resend` in create-drafts).
    const viewer = await confirmUserId()
    if (!isCurrent(write)) return 'failed'
    if (viewer !== userId) {
      const error = viewer === undefined ? new SessionUncheckedError() : null
      put({ ...write, phase: 'failed', error })
      return 'failed'
    }
  }
  try {
    const saved = await trackRowWrite(tx, content.run, { isEdit: true })
    if (!isCurrent(write)) return 'saved'
    // Its form closes now.
    if (shown.includes(tx.id)) holdPresses()
    finish(write, saved)
    return 'saved'
  } catch (error) {
    const isUnknown = isUnknownOutcome(error)
    // Its form closes now too; a refused one stays open.
    if (isUnknown && shown.includes(tx.id)) holdPresses()
    if (isCurrent(write)) {
      const phase = isUnknown ? 'unknown' : isConflict({ ...write, error }) ? 'check' : 'failed'
      put({ ...write, phase, error })
      // Asks only about an edit without an answer, or one the row has moved away from.
      void checkEdit(tx.id)
      // A refused one has left no marker.
    } else loseRowWrite(tx.id)
    return isUnknown ? 'unknown' : 'failed'
  }
}

/** The person let the values go. A save nobody knows the outcome of is not theirs to let go. */
export function dropEdit(txId: string): void {
  const write = getEdit(txId)
  if (!write || isBusyEdit(write)) return
  if (write.form.receipt && write.form.receipt !== 'removed') dropReceiptUpload(write.form.receipt)
  remove(txId)
}

/** Another person is signed in: nothing the others typed or picked stays. */
export function forgetForeignEdits(userId: string): void {
  for (const { tx, form, userId: owner } of writes) {
    if (owner === userId) continue
    if (form.receipt && form.receipt !== 'removed') dropReceiptUpload(form.receipt)
    remove(tx.id)
    if (getRowWrite(tx.id)?.phase === 'unknown') loseRowWrite(tx.id)
  }
}

export function useForgetForeignEdits(): void {
  const { user } = useAuth()
  // Stryker disable next-line OptionalChaining: the pill is mounted for a signed-in user only.
  const userId = user?.id
  useEffect(() => {
    if (userId) forgetForeignEdits(userId)
  }, [userId])
}

/** Marks the form of a transaction as on screen for as long as it is. */
export function useShownEdit(txId: string | undefined): void {
  useEffect(() => {
    // Stryker disable next-line ConditionalExpression: a missing id on the list hides nothing.
    if (!txId) return undefined
    shown = [...shown, txId]
    emit()
    return () => {
      const at = shown.indexOf(txId)
      shown = shown.filter((_, i) => i !== at)
      emit()
    }
  }, [txId])
}

export function openEdit(txId: string | null): void {
  request = txId
  emit()
}

/** Test seam: forget everything. */
export function resetEdits(): void {
  for (const { tx } of writes) release(tx.id)
  writes = []
  // Stryker disable next-line ArrayDeclaration: an id that no transaction has hides nothing.
  shown = []
  request = null
  emit()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useEdits(): EditWrite[] {
  const { user } = useAuth()
  const all = useSyncExternalStore(subscribe, () => writes)
  // Stryker disable next-line OptionalChaining: every consumer renders for a signed-in user only.
  const userId = user?.id
  return useMemo(() => all.filter((w) => w.userId === userId), [all, userId])
}

export const useEdit = (txId: string | undefined): EditWrite | undefined =>
  useEdits().find((w) => w.tx.id === txId)

/** The edits whose form is closed. */
export function useHiddenEdits(): EditWrite[] {
  const onScreen = useSyncExternalStore(subscribe, () => shown)
  return useEdits().filter((w) => !onScreen.includes(w.tx.id))
}

/** The edit the pill asked to open, for the person who sent it. */
export function useEditRequest(): EditWrite | undefined {
  const txId = useSyncExternalStore(subscribe, () => request)
  return useEdit(txId ?? undefined)
}
