import { AlertCircle, HelpCircle, Loader2 } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useEffect } from 'react'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { isUnresolved, openDraft, useCreateDrafts, useForgetForeignFiles } from '../create-drafts'
import { clock, draftMoney } from '../draft-view'
import { useSavedRowRequest } from '../open-saved-row'
import { tValues, typeLabelMessage } from '../constants'
import { SessionUncheckedError, isUnknownAction, useRowWritesSnapshot } from '../row-writes'
import { useForgetForeignEdits, useHiddenEdits, type EditWrite } from '../edit-writes'
import { useRowFailures } from '../row-failures'
import { EditPill } from './EditPill'
import { RowFailurePill, useFailureText } from './RowFailurePill'
import { useViewer } from './dialogs/edit/use-viewer'
import { NOT_CHECKED, focusFirstDraftRow } from './PinnedDrafts'

// A module-level `msg` plural, not the `plural()` macro (breaks under Stryker, see TxDateField).
const MORE_NAME = msg`{n, plural, one {Ще # незбережена транзакція} few {Ще # незбережені транзакції} many {Ще # незбережених транзакцій} other {Ще # незбереженої транзакції}}`

const FINANCE = '/finance'
// Needs the person most first. An edit takes the rank of the draft state it matches.
const RANK = { unknown: 0, check: 0, failed: 1, unchanged: 1, saving: 2, saved: 3 }

/**
 * The state of the creates whose sheet is closed, at the base of the floating corner on every
 * screen: the one that needs the person most, or a count when several do. A success is never a
 * pill, it is the snackbar above.
 */
export function MoneyPill() {
  useForgetForeignFiles()
  useForgetForeignEdits()
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const { role } = useViewer()
  const navigate = useNavigate()
  const path = useRouterState({ select: (s) => s.location.pathname })
  const isOnFinance = path === FINANCE
  // The only screen with a floating button on the phone; elsewhere the pill takes the whole width.
  // Stryker disable next-line ConditionalExpression,EqualityOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
  const isWide = path !== '/interviews'
  const savedRow = useSavedRowRequest()
  const drafts = useCreateDrafts()
    .filter((d) => d.phase !== 'saved')
    .sort(
      (a, b) =>
        RANK[a.phase] - RANK[b.phase] ||
        // The last result is the news; of the creates on their way the first is due first.
        (isUnresolved(a) ? b.sentAt - a.sentAt : a.sentAt - b.sentAt),
    )
  const [top] = drafts
  const writes = useRowWritesSnapshot()
  const rankOf = ({ phase, tx }: EditWrite): number =>
    // Another action on its row has no known result: the pill tells that first.
    isUnknownAction(writes.get(tx.id)) ? RANK.unknown : RANK[phase]
  const [topEdit] = useHiddenEdits().sort((a, b) => rankOf(a) - rankOf(b) || b.sentAt - a.sentAt)
  const [refused] = useRowFailures()
  const failureText = useFailureText()
  const unresolved = drafts.filter(isUnresolved)
  const [latest] = unresolved
    .filter((d) => !d.isChecking)
    .sort((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0))

  // «Відкрити» of the snackbar works on any screen; Фінанси then shows the row.
  useEffect(() => {
    if (savedRow && !isOnFinance) void navigate({ to: FINANCE })
  }, [savedRow, isOnFinance, navigate])

  const go = async (then: () => void) => {
    if (!isOnFinance) await navigate({ to: FINANCE })
    then()
  }

  // The later of the two results is the news.
  const isRefusedLast =
    refused && (!latest || refused.sentAt >= (latest.settledAt ?? latest.sentAt))
  const said = isRefusedLast && failureText(refused)
  const refusedText = said && `${said.title}, ${said.detail}. ${said.reason}`
  // The region is mounted empty, so each result is a change inside it and is announced.
  const announcement = (
    <span role="status" className="sr-only" data-testid="money-pill-live">
      {refusedText}
      {latest &&
        !refusedText &&
        [
          latest.phase === 'unknown'
            ? t`Невідомо, чи транзакцію збережено`
            : t`Транзакцію не збережено`,
          draftMoney(latest, locale, role),
          clock(latest.settledAt ?? latest.sentAt, locale),
          ...(latest.error instanceof SessionUncheckedError ? [i18n._(NOT_CHECKED)] : []),
        ].join(', ')}
    </span>
  )
  // Refused like a failed create: the newer of the same rank goes first.
  const isRefusedFirst =
    refused &&
    [
      top && { rank: RANK[top.phase], sentAt: top.sentAt },
      topEdit && { rank: rankOf(topEdit), sentAt: topEdit.sentAt },
    ].every(
      (other) =>
        !other ||
        other.rank > RANK.failed ||
        (other.rank === RANK.failed && refused.sentAt >= other.sentAt),
    )
  if (isRefusedFirst)
    return (
      <>
        <RowFailurePill failure={refused} isWide={isWide} onOpen={(open) => void go(open)} />
        {announcement}
      </>
    )
  const isEditFirst =
    topEdit &&
    (!top ||
      rankOf(topEdit) < RANK[top.phase] ||
      (rankOf(topEdit) === RANK[top.phase] && topEdit.sentAt > top.sentAt))
  if (isEditFirst)
    return (
      <>
        <EditPill write={topEdit} isWide={isWide} onOpen={(open) => void go(open)} />
        {announcement}
      </>
    )
  if (!top) return announcement

  const amount = draftMoney(top, locale, role)
  const kind = i18n._(typeLabelMessage(top.type))
  const time = clock(top.sentAt, locale)
  // The others wait among the drafts of the list.
  const more = unresolved.length - 1
  const open = <Trans>Відкрити</Trans>
  const spinner = (
    <Loader2
      aria-hidden
      className="h-6 w-6 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
    />
  )
  const look = {
    checking: {
      icon: spinner,
      title: t`Перевіряємо вхід`,
      detail: [amount, time],
      name: t`Перевіряємо вхід, ${amount}. Відкрити`,
    },
    unknown: {
      icon: <HelpCircle aria-hidden className="h-6 w-6 shrink-0 text-primary" />,
      title: t`Результат невідомий`,
      detail: [amount, time],
      name: t`Результат невідомий, ${amount}, надіслано о ${time}. Відкрити`,
    },
    failed: {
      icon: <AlertCircle aria-hidden className="h-6 w-6 shrink-0 text-destructive" />,
      title: t`Не збережено ${amount}`,
      detail: [kind, time],
      name: t`Не збережено ${amount}, ${kind.toLocaleLowerCase(locale)}, надіслано о ${time}. Відкрити`,
    },
    saving: {
      icon: spinner,
      title: t`Зберігаємо ${amount}`,
      detail: [],
      name: t`Зберігаємо ${amount}. Відкрити`,
    },
  }[top.isChecking ? 'checking' : (top.phase as 'unknown' | 'failed' | 'saving')]

  const pill = (
    <button
      type="button"
      data-testid="money-pill"
      data-phase={top.phase}
      data-lasting
      aria-label={look.name}
      onClick={() => void go(() => openDraft(top.id))}
      className={cn(
        // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
        'flex min-h-14 w-full min-w-0 items-center gap-3 rounded-[26px] border border-border bg-card px-4 py-1.5 text-left shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-[52px] sm:w-80',
        // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
        isWide && more < 1 && 'max-sm:w-[calc(100vw-24px)]',
        // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
        top.phase === 'failed' && 'border-destructive/60',
      )}
    >
      {look.icon}
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium leading-5 tabular-nums">{look.title}</span>
        <span className="flex flex-wrap gap-x-2 text-[13px] leading-5 text-muted-foreground tabular-nums">
          {look.detail.map((part) => (
            <span key={part}>{part}</span>
          ))}
          <span className="text-primary">{open}</span>
        </span>
      </span>
    </button>
  )
  return (
    <>
      {more < 1 ? (
        pill
      ) : (
        <div
          className={cn(
            // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
            'flex w-full gap-2 sm:w-auto',
            // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
            isWide && 'max-sm:w-[calc(100vw-24px)]',
          )}
        >
          {pill}
          <button
            type="button"
            data-testid="money-pill-more"
            aria-label={tValues(MORE_NAME, { n: more })}
            onClick={() => void go(focusFirstDraftRow)}
            className="w-18 shrink-0 rounded-[26px] border border-border bg-card text-[15px] font-medium tabular-nums shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t`Ще ${more}`}
          </button>
        </div>
      )}
      {announcement}
    </>
  )
}
