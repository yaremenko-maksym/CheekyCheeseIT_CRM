import { useSyncExternalStore } from 'react'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { reportCaughtError } from './telemetry/errors'

/**
 * Every feedback duration in one place (foundation §11 «Snackbar», primitives-v2 §5 «Undo toast»).
 * The undo window is 6 s, equal to the action snackbar (owner decision on PR #1548).
 */
export const FEEDBACK_TIMING = {
  /** A success snackbar without an action. */
  snackbarMs: 4000,
  /** A success snackbar that carries an action («Відкрити»). */
  snackbarWithActionMs: 6000,
  /** The undo toast's window, 6 s (WCAG 2.2.1: pauses on hover, focus and a hidden tab). */
  undoWindowMs: 6000,
} as const

/**
 * The shared live region is emptied, then filled after this delay, so a screen reader announces
 * a message even when it repeats the previous one word for word.
 */
export const ANNOUNCE_DELAY_MS = 100

export interface FeedbackEntry {
  id: string
  /** Undo toasts stack and each keeps its full window; plain snackbars show one at a time. */
  kind: 'snackbar' | 'undo'
  message: MessageDescriptor
  action?: { label: MessageDescriptor; run: () => void }
  durationMs: number
  /** Undo only: the id of what it brings back, for `dismissUndoOf`. */
  subject?: string
}

// Stryker disable next-line ArrayDeclaration: a non-entry string in the queue has no `kind`, so it is never visible and never matched by id.
let queue: FeedbackEntry[] = []
let visible: FeedbackEntry[] = []
const listeners = new Set<() => void>()
let seq = 0

function commit(next: FeedbackEntry[]): void {
  queue = next
  // Shell-v2 §2 «Undo collisions»: a live undo is never queued behind another toast (its window
  // would silently shrink), so every undo shows; plain snackbars queue behind the first one.
  const firstPlain = next.find((e) => e.kind === 'snackbar')
  visible = next.filter((e) => e.kind === 'undo' || e === firstPlain)
  for (const l of listeners) l()
}

function push(entry: Omit<FeedbackEntry, 'id'>): void {
  // Stryker disable next-line UpdateOperator: ids only need to be unique; counting down is as unique as counting up.
  commit([...queue, { ...entry, id: `feedback-${++seq}` }])
}

const sameWords = (e: FeedbackEntry, { id, values }: MessageDescriptor) =>
  !e.action && e.message.id === id && JSON.stringify(e.message.values) === JSON.stringify(values)

/**
 * A success message (foundation §11 «Snackbar»): 4 s, or 6 s with an action. The action is
 * optional and must be reachable elsewhere. Never for a failure or an unknown outcome.
 */
export function snackbar(p: {
  message: MessageDescriptor
  action?: { label: MessageDescriptor; run: () => void }
}): void {
  // Said again while the same words still wait for their turn: once is enough (quick switches).
  if (!p.action && queue.some((e) => !visible.includes(e) && sameWords(e, p.message))) return
  push({
    kind: 'snackbar',
    message: p.message,
    ...(p.action ? { action: p.action } : {}),
    durationMs: p.action ? FEEDBACK_TIMING.snackbarWithActionMs : FEEDBACK_TIMING.snackbarMs,
  })
}

/** Why an undo sent nothing: what its save stored is not there any more. */
export const UNDO_MOVED = msg`Нічого не змінено: відтоді тут уже зберегли інше значення`

// «Скасувати» alone is «Cancel» in the catalog.
// Stryker disable next-line ObjectLiteral,StringLiteral: Lingui's descriptor macro must read this object as a literal at compile time (the `{}` mutant makes the transform throw before any test runs)
const UNDO_LABEL = msg({ message: 'Скасувати', context: 'undo' })

/**
 * «Скасувати» for an action that already has a real reversal endpoint. The message names the
 * object and the change («Архівовано: Олена Коваль»).
 */
export function undoToast(p: {
  message: MessageDescriptor
  undo: () => Promise<void>
  /** The action's word where «Скасувати» would mislead (Users: «Відновити», open point 24). */
  label?: MessageDescriptor
  subject?: string
  /**
   * A failed undo is caught and handed here, never left unhandled: the caller shows its own
   * failure UI (an inline alert, never a snackbar). Without it the error goes to
   * `reportCaughtError` (the telemetry funnel), not to an unhandled rejection.
   */
  onError?: (error: unknown) => void | Promise<void>
}): void {
  const onError =
    p.onError ??
    ((error: unknown) => {
      reportCaughtError(error)
    })
  // A double press is one request; a press after its end is a new try.
  let running = false
  const run = () => {
    if (running) return
    running = true
    void p
      .undo()
      .catch(onError)
      .finally(() => {
        running = false
      })
  }
  push({
    kind: 'undo',
    message: p.message,
    action: { label: p.label ?? UNDO_LABEL, run },
    durationMs: FEEDBACK_TIMING.undoWindowMs,
    ...(p.subject ? { subject: p.subject } : {}),
  })
}

export function dismissFeedback(id: string): void {
  commit(queue.filter((e) => e.id !== id))
}

/** The subject was brought back by another control: its undo is spent. */
export function dismissUndoOf(subject: string): void {
  commit(queue.filter((e) => e.subject !== subject))
}

let session = Symbol()

/**
 * Changes with every `clearSnackbars`. A slow write reads it at its start and compares it at its
 * end, so what it would announce or offer never lands in the next account's session.
 */
export function feedbackSession(): symbol {
  return session
}

/** Drops every toast (a changed account, tests). */
export function clearSnackbars(): void {
  session = Symbol()
  // Stryker disable next-line ArrayDeclaration: a non-entry string in the queue has no `kind`, so it is never visible and never matched by id.
  commit([])
}

export function subscribeFeedback(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The toasts on screen now, oldest first. */
export function useVisibleFeedback(): FeedbackEntry[] {
  return useSyncExternalStore(subscribeFeedback, () => visible)
}
