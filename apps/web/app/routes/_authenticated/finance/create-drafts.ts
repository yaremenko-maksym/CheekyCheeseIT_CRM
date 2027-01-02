import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useAuth } from '@/context/auth'
import { getApiErrorCode, getAxiosStatus } from '@/lib/axios-utils'
import { holdReload } from '@/lib/reload-guard'
import { confirmUserId, knownUserId } from '@/lib/session-check'
import { dropSendMarker, writeSendMarker } from './create-send-markers'
import { signedAmount } from './draft-view'
import { emptyReceiptState } from './components/ReceiptInput'
import { dropReceiptUpload } from './components/dialogs/create-transaction/receipt-upload'
import { OfflineWriteError, SessionUncheckedError, classifyWriteError } from './row-writes'
import type {
  CreateForm,
  Currency,
  DialogTxType,
} from './components/dialogs/create-transaction/shared'

/**
 * The money-draft model (foundation §11): a sent create is a draft that owns the exact request it
 * sent, its idempotency key included, until the server gives a definite answer. Drafts live in
 * memory only, each under the id of the person who sent it.
 */
export type DraftPhase = 'saving' | 'saved' | 'failed' | 'unknown'

/** One submit of the form: what is sent, and what the reopened sheet shows of it. */
export interface CreateContent {
  type: DialogTxType
  /** What the person typed, unsigned. */
  amount: number
  currency: Currency
  form: CreateForm
  /** The names behind the ids of the form, for the read-only record. */
  names: { project: string | null; receiver: string | null; payer: string | null }
  /** Sends the frozen request under the key of the draft. */
  send: (idempotencyKey: string) => Promise<unknown>
  /** Refreshes the lists the create changes; resolves when they are read again. */
  refresh: () => Promise<unknown>
  /** Called once, after the server confirmed, unless the page has another user by then. */
  onSaved: (savedId: string | null) => void
}

export interface CreateDraft extends CreateContent {
  id: string
  userId: string
  /** The key of the latest send. */
  key: string
  /** The key of each kind this draft was sent as: a refusal and a correction keep it. */
  keys: Partial<Record<DialogTxType, string>>
  phase: DraftPhase
  /** The server is asked who is signed in before a later send; nothing has left the device yet. */
  isChecking: boolean
  /** The latest attempt, the time the person is told. */
  sentAt: number
  /** The first send of the key: a row of any attempt under it was written after this. */
  firstSentAt: number
  /** When the last answer, or the loss of it, arrived. */
  settledAt: number | null
  error: unknown
  savedId: string | null
}

/** What the sheet is asked to show: a kept draft, or a new form with the amount of a lost one. */
export type SheetRequest =
  { draftId: string } | { prefill: { amount: string; currency: Currency }; userId: string }

interface State {
  drafts: readonly CreateDraft[]
  request: SheetRequest | null
}

const EMPTY: State = { drafts: [], request: null }
let state = EMPTY
const listeners = new Set<() => void>()
const holds = new Map<string, () => void>()

/**
 * The kinds whose key outlives the form. While an attempt under a key has no known answer, the next
 * create of that person and kind goes under the same key: the server then returns the row it wrote,
 * or answers 409 to other data, and never books a second one.
 */
const KEPT_KINDS: ReadonlySet<DialogTxType> = new Set(['EXPENSE', 'ADMIN_INCOME', 'MANAGER_PAYOUT'])
// Stryker disable next-line ArrayDeclaration: equivalent, what the mutant puts there has no slot and no key, so nothing ever finds it
let openKeys: readonly { slot: string; key: string; unanswered: number }[] = []
const slotOf = (draft: CreateDraft): string => `${draft.userId} ${draft.type}`

/**
 * One key per person and kind, as on `main`: a new or corrected form takes the key of a create that
 * has no known answer before a key of its own. Only a lost create repeats its own request.
 */
function keyFor(draft: CreateDraft): string {
  const own = draft.keys[draft.type]
  if (draft.phase === 'unknown' && own) return own
  const open = openKeys.findLast((other) => other.slot === slotOf(draft))
  return open?.key ?? own ?? crypto.randomUUID()
}

/** Counts the attempts under a key whose outcome is unknown: one more is sent, or one is refused. */
function countAttempt(draft: CreateDraft, by: 1 | -1): void {
  if (!KEPT_KINDS.has(draft.type)) return
  const found = openKeys.find((open) => open.key === draft.key)
  const open = found ?? { slot: slotOf(draft), key: draft.key, unanswered: 0 }
  const next = { ...open, unanswered: open.unanswered + by }
  openKeys = [
    ...openKeys.filter((other) => other !== found),
    // Stryker disable next-line ArrayDeclaration: equivalent, what the mutant puts there has no slot and no key, so nothing ever finds it
    ...(next.unanswered > 0 ? [next] : []),
  ]
}

/** A row exists under the key, or the server refused it for good: no later send may use it. */
function retireKey(key: string): void {
  openKeys = openKeys.filter((open) => open.key !== key)
  commit({
    drafts: state.drafts.map((d) =>
      d.phase === 'failed'
        ? { ...d, keys: Object.fromEntries(Object.entries(d.keys).filter(([, k]) => k !== key)) }
        : d,
    ),
  })
}

function commit(next: Partial<State>): void {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}

/** The draft without the file of its receipt; the name stays, for the record of what was sent. */
function withoutFile(draft: CreateDraft): CreateDraft {
  const { receipt } = draft.form
  if (!receipt.file) return draft
  dropReceiptUpload(receipt)
  const named = { ...emptyReceiptState(), fileName: receipt.fileName }
  return { ...draft, form: { ...draft.form, receipt: named } }
}

function put(sent: CreateDraft): void {
  const viewer = knownUserId()
  // An answer that comes after another person signed in brings no file back into their session.
  const draft = viewer === undefined || viewer === sent.userId ? sent : withoutFile(sent)
  commit({
    drafts: state.drafts.some((d) => d.id === draft.id)
      ? state.drafts.map((d) => (d.id === draft.id ? draft : d))
      : [...state.drafts, draft],
  })
}

/**
 * Another person is signed in: the files the others picked, and their uploads, are gone. The draft
 * stays, for its request may have been carried out; its own person finds it again.
 */
export function forgetForeignFiles(userId: string): void {
  commit({ drafts: state.drafts.map((d) => (d.userId === userId ? d : withoutFile(d))) })
}

export function useForgetForeignFiles(): void {
  const { user } = useAuth()
  // Stryker disable next-line OptionalChaining: every consumer renders for a signed-in user only.
  const userId = user?.id
  useEffect(() => {
    if (userId) forgetForeignFiles(userId)
  }, [userId])
}

export const getCreateDraft = (id: string | undefined): CreateDraft | undefined =>
  state.drafts.find((d) => d.id === id)

/** Ends a draft: answered, discarded, or found in the list. */
function end(draft: CreateDraft): void {
  dropSendMarker(draft.userId, draft.id)
  holds.get(draft.id)?.()
  holds.delete(draft.id)
  commit({ drafts: state.drafts.filter((d) => d.id !== draft.id) })
}

const savedIdOf = (answer: unknown): string | null => {
  const id = answer && typeof answer === 'object' && 'id' in answer ? answer.id : null
  return typeof id === 'string' ? id : null
}

async function run(draft: CreateDraft): Promise<void> {
  // The answer was lost: no later refusal says what became of the first attempt.
  const maybeSaved = draft.phase === 'unknown'
  const now = Date.now()
  const key = keyFor(draft)
  const sending: CreateDraft = {
    ...draft,
    key,
    keys: { ...draft.keys, [draft.type]: key },
    phase: 'saving',
    isChecking: false,
    sentAt: now,
    firstSentAt: maybeSaved ? draft.firstSentAt : now,
    error: null,
  }
  const mark = (phase: 'sent' | 'failed') =>
    writeSendMarker(sending.userId, sending.id, {
      t: sending.firstSentAt,
      last: sending.sentAt,
      phase,
      amount: signedAmount(sending.type, sending.amount),
      currency: sending.currency,
    })
  put(sending)
  countAttempt(sending, 1)
  // The draft is in memory only, so the service worker may not reload the page under it.
  if (!holds.has(draft.id)) holds.set(draft.id, holdReload('mutation'))
  let answer: unknown
  try {
    if (!navigator.onLine) throw new OfflineWriteError()
    mark('sent')
    answer = await sending.send(sending.key)
  } catch (error) {
    const isKept = KEPT_KINDS.has(sending.type)
    // The key is taken by other data or by a deleted row: this request can never be written.
    const isConflict = isKept && getApiErrorCode(error) === 'FINANCE_CREATE_IDEMPOTENCY_CONFLICT'
    // As on `main`, no 5xx settles a key that outlives its form, whatever reason it carries.
    const isLost =
      classifyWriteError(error) === 'unknown' || (isKept && Number(getAxiosStatus(error)) >= 500)
    const unknown = !isConflict && !isSpentSalaryKey(error) && (maybeSaved || isLost)
    const offline = error instanceof OfflineWriteError
    mark(unknown ? 'sent' : 'failed')
    put({
      ...sending,
      phase: unknown ? 'unknown' : 'failed',
      // Nothing left the device, so the time of the attempt that did stays.
      sentAt: offline && maybeSaved ? draft.sentAt : sending.sentAt,
      settledAt: Date.now(),
      error,
    })
    if (isConflict) retireKey(key)
    else if (!isLost) countAttempt(sending, -1)
    // The row may exist, or the server knows the key: the list must show it.
    if (!offline) void sending.refresh().catch(() => undefined)
    return
  }
  const savedId = savedIdOf(answer)
  dropSendMarker(sending.userId, sending.id)
  // The optimistic row stays until the list is read again, so the server row takes its place.
  put({ ...sending, phase: 'saved', settledAt: Date.now(), savedId })
  retireKey(key)
  const viewer = knownUserId()
  if (viewer === undefined || viewer === sending.userId) sending.onSaved(savedId)
  await sending.refresh().catch(() => undefined)
  end(sending)
}

/** Sends a new create and returns the id of its draft. */
export function sendCreate(userId: string, content: CreateContent): string {
  const id = crypto.randomUUID()
  void run({
    ...content,
    id,
    userId,
    // Stryker disable next-line StringLiteral: equivalent, run() sets it before anyone reads it.
    key: '',
    keys: {},
    // Stryker disable next-line StringLiteral: run() sets the phase and reads only `unknown` here.
    phase: 'saving',
    // Stryker disable next-line BooleanLiteral: equivalent, run() sets it before anyone reads it.
    isChecking: false,
    sentAt: 0,
    firstSentAt: 0,
    settledAt: null,
    error: null,
    savedId: null,
  })
  return id
}

/**
 * A later send may find another person's cookie: a sign-in in another tab changes it under this page.
 * So the server is asked first who is signed in. Another person, or no answer: nothing is sent, and
 * the draft gets its phase, key and times back.
 */
async function resend(draft: CreateDraft): Promise<void> {
  put({ ...draft, isChecking: true })
  const userId = await confirmUserId()
  if (userId !== draft.userId) {
    put(userId === undefined ? { ...draft, error: new SessionUncheckedError() } : draft)
    return
  }
  await run(draft)
}

/** A refusal wrote nothing, so the corrected form goes under the key of the draft. */
export function sendCorrected(id: string, content: CreateContent): void {
  const draft = getCreateDraft(id)
  if (draft?.phase === 'failed' && !draft.isChecking) void resend({ ...draft, ...content })
}

/**
 * Sends an unknown draft again: the same request under the same key, so a row the lost answer had
 * already written is returned, never doubled.
 */
export function sendAgain(id: string): void {
  const draft = getCreateDraft(id)
  if (draft?.phase === 'unknown' && !draft.isChecking) void resend(draft)
}

/** «Видалити чернетку»; never while the request is on its way. */
export function discardDraft(id: string): void {
  const draft = getCreateDraft(id)
  if (draft && isUnresolved(draft) && !draft.isChecking) end(draft)
}

/**
 * «Згорнути» over a failed draft keeps what was corrected in it. A text that is no clear amount stays
 * in the form; the draft goes on being named by the amount it was sent with.
 */
export function keepDraftEdits(
  id: string,
  edits: Pick<CreateContent, 'type' | 'amount' | 'currency' | 'form'>,
): void {
  const draft = getCreateDraft(id)
  if (draft?.phase === 'failed' && !draft.isChecking)
    put({ ...draft, ...edits, amount: Number.isNaN(edits.amount) ? draft.amount : edits.amount })
}

const isSpentSalaryKey = (error: unknown): boolean =>
  getApiErrorCode(error) === 'FINANCE_SALARY_IDEMPOTENCY_CONFLICT'

/** Its key is spent and a salary keeps its key: no send of this draft can succeed, only a new form. */
export const isRefusedForGood = (draft: CreateDraft): boolean => isSpentSalaryKey(draft.error)

/** The salary its key wrote was deleted since; the only cause of `isRefusedForGood` the page can name. */
export const isDeletedSince = (draft: CreateDraft): boolean =>
  isRefusedForGood(draft) &&
  (draft.error as { response: { data: { reason?: unknown } } }).response.data.reason ===
    'DELETED_PART'

/** The drafts that wait for the person: not saved, or not known to be. */
export const isUnresolved = (draft: CreateDraft): boolean =>
  draft.phase === 'failed' || draft.phase === 'unknown'

/** Its request is on its way, answered while the list is read, or waits for the sign-in check. */
export const isBusy = (draft: CreateDraft | undefined): boolean =>
  draft !== undefined && (draft.isChecking || !isUnresolved(draft))

export const openDraft = (draftId: string): void => commit({ request: { draftId } })
export const openPrefilled = (
  userId: string,
  prefill: { amount: string; currency: Currency },
): void => commit({ request: { prefill, userId } })
export const clearSheetRequest = (): void => {
  if (state.request) commit({ request: null })
}

/** Test seam: forget every draft. */
export function resetCreateDrafts(): void {
  for (const release of holds.values()) release()
  holds.clear()
  // Stryker disable next-line ArrayDeclaration: equivalent, what the mutant puts there has no slot and no key, so nothing ever finds it
  openKeys = []
  commit(EMPTY)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const useStore = (): State => useSyncExternalStore(subscribe, () => state)

/** The drafts of the signed-in person, in the order they were sent. */
export function useCreateDrafts(): CreateDraft[] {
  const { user } = useAuth()
  const { drafts } = useStore()
  // Stryker disable next-line OptionalChaining: every consumer renders for a signed-in user only.
  const userId = user?.id
  return useMemo(() => drafts.filter((d) => d.userId === userId), [drafts, userId])
}

/** What the signed-in person asked the sheet to show. A draft that got saved closes the sheet. */
export function useSheetRequest(): SheetRequest | null {
  const { user } = useAuth()
  const { request, drafts } = useStore()
  if (!request) return null
  const owner =
    'draftId' in request
      ? drafts.find((d) => d.id === request.draftId && d.phase !== 'saved')?.userId
      : request.userId
  return owner !== undefined && owner === user?.id ? request : null
}
