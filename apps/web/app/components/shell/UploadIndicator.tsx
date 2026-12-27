import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, ChevronUp, CircleCheck, RotateCcw, X } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { cn } from '@/lib/utils'
import { aDialogIsOpen, useAnyDialogOpen } from '@/hooks/use-any-dialog-open'
import { useQuietList } from '@/hooks/use-quiet-list'
import {
  ANNOUNCE_DELAY_MS,
  dismissFeedback,
  useVisibleFeedback,
  type FeedbackEntry,
} from '@/lib/undo-toast'
import { dismissUpload, useUploads, type UploadJob } from '@/lib/upload-queue'
import { isOwnPress } from '@/lib/own-press'
import { SHELL_CONTENT_ID } from './shell-ids'

// Module-level `msg` plurals, not the `plural()` macro (breaks under Stryker, see TxDateField).
const PILL_LONG = msg`{n, plural, one {Завантаження # файлу} other {Завантаження # файлів}}`
const PILL_SHORT = msg`{n, plural, one {# файл} few {# файли} many {# файлів} other {# файлу}}`
const PILL_FAILED = msg`{n, plural, one {# файл не завантажено} few {# файли не завантажено} many {# файлів не завантажено} other {# файлу не завантажено}}`
const SR_STARTED = msg`{n, plural, one {Почалося завантаження # файлу} other {Почалося завантаження # файлів}}`
const SR_FAILED = msg`{n, plural, one {Не вдалося завантажити # файл} few {Не вдалося завантажити # файли} many {Не вдалося завантажити # файлів} other {Не вдалося завантажити # файлу}}`
const SR_DONE = msg`Файли завантажено`

type Guard = ReturnType<typeof useQuietList>['guard']

const isRunning = (j: UploadJob) => j.state === 'uploading'

/**
 * The one floating corner (primitives-v2 §5): the upload pill at the base, toasts stacked 8 px above
 * it. Mounted once in the shell's `uploads` slot and portalled to <body>, so it is `position:
 * fixed` against the viewport whatever chrome holds the slot, and never moves content (OD-4).
 * Phone: left 12, right 80 (clear of the FAB), 16 above the tab bar. ≥ 640: bottom-right, 24 px
 * from both edges, 420 wide.
 */
export function UploadIndicator() {
  const { i18n } = useLingui()
  const toasts = useVisibleFeedback()
  useUndoShortcut(toasts)
  const [live, announce] = useAnnouncer()
  /** The way back of the toast that has the focus, for the toast the focus goes to next. */
  const originRef = useRef<HTMLElement | null>(null)

  // What leaves lets the rest move, maybe under the finger that pressed it, and a new upload at the
  // base lifts the messages. A new message stands on top and moves nothing.
  const { hush, guard } = useQuietList()
  const uploadIds = useUploads().map((entry) => entry.id)
  const ids = [...toasts.map((entry) => entry.id), ...uploadIds]
  const shownIds = useRef(ids)
  useLayoutEffect(() => {
    const left = shownIds.current.some((id) => !ids.includes(id))
    if (left || uploadIds.some((id) => !shownIds.current.includes(id))) hush()
    shownIds.current = ids
  })

  // Each toast is announced once, when it becomes visible (a queued snackbar only when it shows).
  const announced = useRef(new Set<string>())
  useEffect(() => {
    for (const entry of toasts) {
      if (announced.current.has(entry.id)) continue
      announced.current.add(entry.id)
      announce(i18n._(entry.message))
    }
  }, [toasts, announce, i18n])

  return createPortal(
    <div
      data-testid="floating-stack"
      className={cn(
        'pointer-events-none fixed z-50 flex flex-col gap-2 [&>*]:pointer-events-auto',
        'right-20 bottom-[calc(var(--mobile-tab-height)+var(--safe-bottom)+16px)] left-3',
        'sm:right-6 sm:bottom-[calc(24px+var(--safe-bottom))] sm:left-auto sm:w-[420px] sm:items-end',
      )}
    >
      {/* Newest on top, nearest the content; the oldest sits by the pill. */}
      {[...toasts].reverse().map((entry) => (
        <FeedbackToast key={entry.id} entry={entry} guard={guard} originRef={originRef} />
      ))}
      <UploadPill announce={announce} guard={guard} />
      {/* The one polite region for the whole corner: mounted empty, so every message is a change
          inside an existing region (a region inserted with its text is not reliably announced).
          `aria-live` though `status` implies it: a modal dialog hides from a reader whatever has no
          such attribute, and goes on doing so while it closes. */}
      <span role="status" aria-live="polite" data-testid="feedback-live" className="sr-only">
        {live}
      </span>
    </div>,
    document.body,
  )
}

/** Clear, then set after a beat: an identical message twice in a row is still announced. */
function useAnnouncer(): [string, (text: string) => void] {
  const [text, setText] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // A lazy state initialiser gives one stable function without a dependency list.
  const [announce] = useState(() => (next: string) => {
    clearTimeout(timer.current)
    setText('')
    timer.current = setTimeout(() => setText(next), ANNOUNCE_DELAY_MS)
  })
  return [text, announce]
}

function subscribeVisibility(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}

function usePageHidden(): boolean {
  return useSyncExternalStore(subscribeVisibility, () => document.visibilityState === 'hidden')
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.isContentEditable ||
    target.closest('input, textarea, select, [contenteditable="true"], .cm-editor') !== null
  )
}

/**
 * ⌘Z / Ctrl+Z runs the newest live undo; in a text field the key keeps undoing typing, and under an
 * open dialog, which covers the toast and pauses its window, it does nothing.
 */
function useUndoShortcut(toasts: FeedbackEntry[]): void {
  const newestUndo = toasts.findLast((e) => e.kind === 'undo')
  useEffect(() => {
    if (!newestUndo?.action) return
    const { id, action } = newestUndo
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return
      if (isEditable(e.target) || aDialogIsOpen()) return
      e.preventDefault()
      // A held shortcut is one press, not one for each message.
      if (e.repeat) return
      dismissFeedback(id)
      action.run()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [newestUndo])
}

function FeedbackToast({
  entry,
  guard,
  originRef,
}: {
  entry: FeedbackEntry
  guard: Guard
  originRef: RefObject<HTMLElement | null>
}) {
  const { i18n } = useLingui()
  const messageId = useId()
  const pageHidden = usePageHidden()
  // A modal dialog covers the corner (and hides it from assistive tech): the window waits for it.
  const dialogOpen = useAnyDialogOpen()
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const paused = pageHidden || dialogOpen || hovered || focused
  // Where focus came from when it entered the toast, so running its action never drops focus
  // to <body>.
  const returnFocus = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (paused) return
    const timer = setTimeout(() => dismissFeedback(entry.id), entry.durationMs)
    return () => clearTimeout(timer)
  }, [paused, entry.id, entry.durationMs])

  const isMac = /Mac|iPhone|iPad/.test(navigator.platform)

  const { action } = entry
  const runAction = (run: NonNullable<FeedbackEntry['action']>, trigger: HTMLElement) => {
    // Only when focus is on the action (the toast's one focusable): a pointer press that left
    // focus elsewhere keeps it there.
    if (document.activeElement === trigger) {
      const back = returnFocus.current?.isConnected
        ? returnFocus.current
        : document.getElementById(SHELL_CONTENT_ID)
      back?.focus()
    }
    dismissFeedback(entry.id)
    run.run()
  }

  return (
    <div
      role="group"
      data-feedback
      {...guard}
      aria-labelledby={messageId}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onPointerDown={() => {
        // A press with the focus nowhere has no way back: an old one would move the page.
        if (document.activeElement === document.body) returnFocus.current = null
      }}
      onFocus={(e) => {
        setFocused(true)
        const from = e.relatedTarget
        // From another toast its way back comes along: the focus never lands on the other action.
        if (from instanceof HTMLElement && !e.currentTarget.contains(from))
          returnFocus.current = from.closest('[data-feedback]') ? originRef.current : from
        originRef.current = returnFocus.current
      }}
      // The action is the toast's only focusable, so any blur leaves the toast.
      onBlur={() => setFocused(false)}
      // A phone has little room beside the action, so the text gets what the gaps can give.
      className="relative flex w-full items-center gap-2 overflow-hidden rounded-[14px] border border-border bg-card py-2 pr-1 pl-3 shadow-lg sm:gap-3 sm:pr-2 sm:pl-4"
    >
      <CircleCheck aria-hidden className="h-5 w-5 shrink-0 text-emerald-400" />
      <span
        id={messageId}
        className="min-w-0 flex-1 py-1 text-sm leading-snug break-words sm:text-[15px]"
      >
        {i18n._(entry.message)}
      </span>
      {entry.kind === 'undo' ? (
        <kbd
          aria-hidden
          className="hidden shrink-0 text-xs text-muted-foreground tabular-nums sm:pointer-fine:inline"
        >
          {isMac ? '⌘Z' : 'Ctrl+Z'}
        </kbd>
      ) : null}
      {action ? (
        <button
          type="button"
          onClick={(event) => {
            if (isOwnPress(event)) runAction(action, event.currentTarget)
          }}
          className="min-h-11 shrink-0 rounded-md px-2 text-sm font-semibold sm:text-base text-primary hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:px-3 pointer-fine:min-h-10"
        >
          {i18n._(action.label)}
        </button>
      ) : null}
      {/* Unmounted while paused, so it remounts and restarts in full with the timer. */}
      {!paused ? (
        <span
          aria-hidden
          data-testid="toast-timer"
          className="snackbar-drain absolute inset-x-0 bottom-0 h-0.5 bg-primary"
          style={{ animationDuration: `${entry.durationMs}ms` }}
        />
      ) : null}
    </div>
  )
}

/** A whole-percent ring; the ring is the `progressbar` (primitives-v2 §5 «Uploads»). */
function ProgressRing({ value, label }: { value: number; label: string }) {
  const r = 9
  const c = 2 * Math.PI * r
  return (
    <svg
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      viewBox="0 0 24 24"
      className="h-6 w-6 shrink-0 -rotate-90"
    >
      <circle cx="12" cy="12" r={r} fill="none" strokeWidth="3" className="stroke-border" />
      <circle
        cx="12"
        cy="12"
        r={r}
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        data-testid="progress-arc"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - value / 100)}
        className="stroke-primary transition-[stroke-dashoffset] duration-200 motion-reduce:transition-none"
      />
    </svg>
  )
}

function UploadPill({ announce, guard }: { announce: (text: string) => void; guard: Guard }) {
  const { t, i18n } = useLingui()
  const jobs = useUploads()
  const [open, setOpen] = useState(false)
  const listId = useId()
  useUploadAnnouncement(jobs, announce)

  const batch = jobs.filter((j) => j.state !== 'error')
  const running = batch.some(isRunning)
  // Read only while something runs, when the batch is never empty.
  const pct = Math.floor(batch.reduce((sum, j) => sum + j.progress, 0) / batch.length)

  if (jobs.length === 0) return null

  return (
    <div className="flex w-full flex-col gap-2 sm:w-80">
      {open ? (
        <ul
          id={listId}
          {...guard}
          className="flex max-h-[50svh] flex-col overflow-y-auto rounded-[14px] border border-border bg-card shadow-lg"
        >
          {jobs.map((job) => (
            <UploadRow key={job.id} job={job} />
          ))}
        </ul>
      ) : null}
      <button
        type="button"
        data-testid="upload-pill"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          'flex min-h-14 w-full items-center gap-3 rounded-full border bg-card px-4 text-left shadow-lg sm:min-h-[52px] lg:pointer-fine:min-h-10',
          'focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
          running ? 'border-border' : 'border-destructive/60',
        )}
      >
        {running ? (
          <>
            <ProgressRing value={pct} label={t`Прогрес завантаження`} />
            <span className="min-w-0 text-[15px]">
              <span className="sm:hidden">{i18n._(PILL_SHORT.id, { n: batch.length })}</span>
              <span className="hidden sm:inline">{i18n._(PILL_LONG.id, { n: batch.length })}</span>
            </span>
            <span className="mr-auto shrink-0 text-[15px] text-muted-foreground tabular-nums">
              {pct}%
            </span>
          </>
        ) : (
          <>
            <AlertCircle aria-hidden className="h-6 w-6 shrink-0 text-destructive" />
            <span className="min-w-0 flex-1 text-[15px]">
              {/* Nothing runs, so finished jobs have left: every listed job failed. */}
              {i18n._(PILL_FAILED.id, { n: jobs.length })}
            </span>
          </>
        )}
        <ChevronUp
          aria-hidden
          data-testid="pill-chevron"
          className={cn(
            'h-5 w-5 shrink-0 transition-transform motion-reduce:transition-none',
            open && 'rotate-180',
          )}
        />
      </button>
    </div>
  )
}

function UploadRow({ job }: { job: UploadJob }) {
  const { t } = useLingui()
  const state =
    job.state === 'error' ? (
      <span className="text-destructive">{t`Не вдалося завантажити`}</span>
    ) : job.state === 'done' ? (
      <span className="text-emerald-400">{t`Готово`}</span>
    ) : (
      <>
        {t`Завантаження`} <span className="tabular-nums">{job.progress}%</span>
      </>
    )
  return (
    <li className="flex items-center gap-2 border-b border-border/60 py-2 pr-2 pl-4 last:border-b-0">
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] break-words">{job.label}</span>
        <span className="block text-[13px] text-muted-foreground">{state}</span>
      </span>
      {job.state === 'error' ? (
        <>
          <button
            type="button"
            onClick={job.retry}
            className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-md bg-accent px-3 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-fine:min-h-10"
          >
            <RotateCcw aria-hidden className="h-4 w-4" />
            {t`Повторити`}
          </button>
          <button
            type="button"
            aria-label={t`Прибрати: ${job.label}`}
            onClick={() => dismissUpload(job.id)}
            className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <X aria-hidden className="h-5 w-5" />
          </button>
        </>
      ) : null}
    </li>
  )
}

/**
 * The hidden status line: once when a batch starts, then only finished / failed (§5 «Uploads»).
 * Per-percent progress is never announced.
 */
function useUploadAnnouncement(jobs: UploadJob[], announce: (text: string) => void): void {
  const { i18n } = useLingui()
  const runningCount = jobs.filter(isRunning).length
  // Once nothing runs, finished jobs have left the list, so every job still listed failed.
  const failedCount = jobs.length
  const wasRunning = useRef(0)
  useEffect(() => {
    const before = wasRunning.current
    wasRunning.current = runningCount
    if (before === 0 && runningCount > 0) announce(i18n._(SR_STARTED.id, { n: runningCount }))
    else if (before > 0 && runningCount === 0)
      announce(failedCount > 0 ? i18n._(SR_FAILED.id, { n: failedCount }) : i18n._(SR_DONE))
  }, [runningCount, failedCount, i18n, announce])
}
