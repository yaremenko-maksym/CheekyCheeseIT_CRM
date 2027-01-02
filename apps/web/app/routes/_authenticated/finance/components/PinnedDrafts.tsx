import { useState } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { useAuth } from '@/context/auth'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { SectionHeader } from '@/components/ui/section-header'
import { isUnresolved, openDraft, useCreateDrafts, type CreateDraft } from '../create-drafts'
import { clock, draftMoney } from '../draft-view'
import { SessionUncheckedError } from '../row-writes'
import { tValues, typeLabelMessage } from '../constants'

// Module-level `msg` plurals, not the `plural()` macro (breaks under Stryker, see TxDateField).
const MORE_DRAFTS = msg`{n, plural, one {Ще # чернетка} few {Ще # чернетки} many {Ще # чернеток} other {Ще # чернетки}}`
const NEED_ATTENTION = msg`{n, plural, one {# чернетка потребує уваги} few {# чернетки потребують уваги} many {# чернеток потребують уваги} other {# чернетки потребують уваги}}`

/** Why a draft that was sent again is still here: it never left. */
export const NOT_CHECKED = msg`Вхід не перевірено, нічого не надіслано`

const MAX_ROWS = 3

const ROW = '[data-testid="draft-row"]'
export const focusFirstDraftRow = (): void =>
  // Stryker disable next-line OptionalChaining: the rows are on Фінанси whenever the pill counts them.
  document.querySelector<HTMLElement>(ROW)?.focus()

/** The drafts that wait for the person, pinned above the list: unknown results first. */
export function PinnedDrafts({ className }: { className?: string }) {
  const { t } = useLingui()
  const [isExpanded, setExpanded] = useState(false)
  const drafts = useCreateDrafts()
    .filter(isUnresolved)
    .sort(
      (a, b) =>
        Number(b.phase === 'unknown') - Number(a.phase === 'unknown') || a.sentAt - b.sentAt,
    )
  if (drafts.length === 0) return null
  const isFolding = drafts.length > MAX_ROWS
  const shown = isFolding && !isExpanded ? drafts.slice(0, MAX_ROWS - 1) : drafts
  return (
    <section
      aria-label={t`Чернетки`}
      // The heading brings its own 16 px: its text stands over the edge of the cards, as a day does.
      // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
      className={cn('[&>[data-slot=section-header]]:-mx-4', className)}
      data-testid="pinned-drafts"
    >
      <SectionHeader>
        <Trans>Чернетки</Trans>
      </SectionHeader>
      <ul className="space-y-2">
        {shown.map((draft) => (
          <li key={draft.id}>
            <DraftRow draft={draft} />
          </li>
        ))}
      </ul>
      {isFolding && (
        <button
          type="button"
          aria-expanded={isExpanded}
          onClick={() => setExpanded((v) => !v)}
          className="mt-2 flex min-h-11 w-full items-center justify-between rounded-lg px-4 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="drafts-fold"
        >
          <span>{!isExpanded && tValues(MORE_DRAFTS, { n: drafts.length - shown.length })}</span>
          <span className="font-medium text-primary">
            {isExpanded ? <Trans>Згорнути</Trans> : <Trans>Показати</Trans>}
          </span>
        </button>
      )}
    </section>
  )
}

function DraftRow({ draft }: { draft: CreateDraft }) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  // Stryker disable next-line OptionalChaining: equivalent, without a user there are no drafts to show.
  const amount = draftMoney(draft, locale, useAuth().user?.role)
  const time = clock(draft.sentAt, locale)
  const isUnknown = draft.phase === 'unknown'
  const isUnchecked = draft.error instanceof SessionUncheckedError
  return (
    <button
      type="button"
      onClick={() => openDraft(draft.id)}
      aria-label={t`Відкрити чернетку ${amount}, надіслано о ${time}`}
      data-testid="draft-row"
      data-phase={draft.phase}
      className={cn(
        // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
        'flex min-h-14 w-full items-center gap-3 rounded-lg border px-4 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
        isUnknown && 'border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/15',
        // Stryker disable next-line BooleanLiteral,ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
        !isUnknown && 'border-destructive/40 bg-destructive/10 hover:bg-destructive/15',
      )}
    >
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap gap-x-2 text-[15px] font-semibold leading-6 tabular-nums">
          <span>{amount}</span>
          <span className="font-normal text-muted-foreground">{time}</span>
        </span>
        <span className="flex flex-wrap gap-x-2 text-[13px] leading-5">
          <span
            // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
            className={isUnknown ? 'text-amber-300' : 'text-destructive'}
          >
            {draft.isChecking ? (
              <Trans>Перевіряємо вхід</Trans>
            ) : isUnchecked ? (
              i18n._(NOT_CHECKED)
            ) : isUnknown ? (
              <Trans>Результат невідомий</Trans>
            ) : (
              <Trans>Не збережено</Trans>
            )}
          </span>
          {!draft.isChecking && !isUnchecked && (
            <span className="text-muted-foreground">{i18n._(typeLabelMessage(draft.type))}</span>
          )}
        </span>
      </span>
      <span className="shrink-0 text-sm font-medium text-primary">
        <Trans>Відкрити</Trans>
      </span>
    </button>
  )
}

/** The badge of two drafts and more, with its number in it. */
const MANY =
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  '-right-2 -top-2 h-[18px] min-w-[18px] px-1 text-center text-[11px] font-semibold leading-[18px] tabular-nums'

/** A dot on the create button for one waiting draft, a number from two; both are in its name. */
export function DraftsBadge() {
  const n = useCreateDrafts().filter(isUnresolved).length
  if (n === 0) return null
  return (
    <>
      <span className="sr-only">{tValues(NEED_ATTENTION, { n })}</span>
      <span
        aria-hidden="true"
        data-testid="drafts-badge"
        className={cn(
          // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
          'absolute rounded-full bg-destructive text-white ring-2 ring-background',
          // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
          n === 1 ? '-right-1 -top-1 size-2.5' : MANY,
        )}
      >
        {n > 1 && n}
      </span>
    </>
  )
}
