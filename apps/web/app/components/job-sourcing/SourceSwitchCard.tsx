import { useId, useRef, type ReactNode } from 'react'
import {
  Check,
  CircleStop,
  Globe,
  Lock,
  Pause,
  Power,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatRelativeTime, type JobSourceDto } from '@crm/shared'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { jobSourceHealthQueryKey } from '@/hooks/use-job-source-admin'
import { jobSourcesQueryKey, useSetJobSourceEnabled } from '@/hooks/use-job-sourcing'
import { useOfflineRefusal } from '@/hooks/use-offline-refusal'
import { getApiErrorCode, getUserFacingErrorMessage, hasNoAnswer } from '@/lib/axios-utils'
import { useLocale } from '@/lib/i18n'
import { sourceLabel } from '@/components/job-queue/JobQueueRow'
import { QuotaBar, type QuotaFigures } from './QuotaBar'
import { readinessPhrases } from './readiness-reason'
import { SourceBudgetRow, SourceTriggerLabel } from './SourceBudgetRow'
import { deriveSourceState, type SourceStateKind } from './source-state'

/**
 * One source in the ADMIN panel — task 7.5, docs/design/vacancy-queue.md §7.
 *
 * Disabled / paused / blocked are three chips with three icons and three words, never one grey
 * badge: they have different causes and different remedies. Everything shown here is read off the
 * `/job-sourcing/sources` DTO; the switch is the only write, and it is never optimistic — the
 * switch always shows the SERVER's value, so a refused enable leaves it exactly where it was and
 * no cached policy or cost state is touched (the hook only refetches on success).
 */

const DAY_MS = 24 * 60 * 60 * 1000
/** Backlog 418: an ACTIVE source cap shows its own row once this share of it is spent. */
const NEARLY_SPENT = 0.8

// Backlog 418: the bar names whose limit it draws and its window. Module-level `msg`, looked up by key.
const ACCOUNT_LIMIT = {
  DAY: msg`Ліміт акаунта на добу`,
  MONTH: msg`Ліміт акаунта на місяць`,
  LIFETIME: msg`Ліміт акаунта`,
} satisfies Record<NonNullable<JobSourceDto['meter']>['window'], ReturnType<typeof msg>>

const SOURCE_LIMIT = {
  DAY: msg`Ліміт джерела на добу`,
  MONTH: msg`Ліміт джерела на місяць`,
  NONE: msg`Ліміт джерела`,
} satisfies Record<'DAY' | 'MONTH' | 'NONE', ReturnType<typeof msg>>

// Design §7 / §8, built from `globals.css` tokens only: running is outlined; disabled is the
// `secondary` fill with `foreground` text (muted text on `secondary` is 4.23:1); paused is the
// amber tint (`yellow-subtle` fill, `yellow-muted` line, `primary` text); blocked is a destructive
// outline. `self-start`: the chip sits on its own line and must not stretch across the card.
const CHIP: Record<
  SourceStateKind,
  { variant: 'secondary' | 'outline'; className: string; Icon: LucideIcon }
> = {
  running: { variant: 'outline', className: 'self-start', Icon: Check },
  disabled: { variant: 'secondary', className: 'self-start text-foreground', Icon: Power },
  paused: {
    variant: 'outline',
    className: 'self-start border-yellow-muted/40 bg-yellow-subtle text-primary',
    Icon: Pause,
  },
  blocked: {
    variant: 'outline',
    className: 'self-start border-destructive text-destructive',
    Icon: Lock,
  },
  // Backlog 420: switched on, but the budget lets nothing through. Outlined like running, with a
  // destructive icon and text and a softer line than blocked, so the two never read alike.
  stopped: {
    variant: 'outline',
    className: 'self-start border-destructive/50 text-destructive',
    Icon: CircleStop,
  },
}

// Design §7 state table: the pause is an amber info note, the block a destructive note; the admin
// switch-off is a plain muted line (no entry here). The icon is decoration, the text the content.
const BOXED_NOTE: Partial<Record<SourceStateKind, { className: string; Icon: LucideIcon }>> = {
  paused: { className: 'border-yellow-muted/40 bg-yellow-subtle text-foreground', Icon: Pause },
  blocked: { className: 'border-destructive/50 font-medium text-destructive', Icon: Lock },
}

/** A message ends in exactly one sentence stop, whether or not the server text already had one. */
const endSentence = (text: string): string => (/[.!?…]$/.test(text) ? text : `${text}.`)

// A deadline is a calendar day stored as a UTC instant: read in UTC, it never moves by a day.
const formatDeadline = (iso: string, locale: string): string =>
  new Date(iso).toLocaleDateString(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'UTC',
  })

export function SourceSwitchCard({
  source,
  showTrigger,
}: {
  source: JobSourceDto
  /** The queue-page section leaves the trigger mode out; the suggestion dialog keeps it. */
  showTrigger: boolean
}) {
  // Reads Date.now() for paused / blocked. Today the compiler's cache key also holds the whole
  // `useMutation` result, a new object every render, so the block re-runs anyway; the directive
  // keeps the card correct if that result ever becomes stable (a pause that ended reading as paused).
  'use no memo'
  const { i18n, t } = useLingui()
  const locale = useLocale()
  const noteId = useId()
  const mutation = useSetJobSourceEnabled()
  const queryClient = useQueryClient()
  const refusedOffline = useOfflineRefusal()
  // `mutate` twice in one tick would send two requests before `isPending` re-renders the switch
  // disabled, so the guard is a ref, not state.
  const inFlight = useRef(false)

  // eslint-disable-next-line react-hooks/purity -- every render must read the clock, see above
  const now = Date.now()
  const state = deriveSourceState(source, now)
  const readinessReason = source.readinessReason
  // The server text is `CODE: english detail`; only the mapped phrase for a known CODE is shown.
  const reasonText = readinessPhrases(readinessReason, i18n).join('; ')
  const name = sourceLabel(source.type)

  const label: Record<SourceStateKind, ReactNode> = {
    running: t`Працює`,
    disabled: t`Вимкнено`,
    paused: t`Призупинено`,
    // Own context: the bare «Заблоковано» is already the finance «Locked» in the English catalog.
    // `Trans` (not `t({ message })`): Stryker rewrites the string literal the macro needs.
    blocked: <Trans context="job source readiness">Заблоковано</Trans>,
    // Own context: the budget row beside it says «збір зупинено», this is the same fact as a state.
    stopped: <Trans context="job source collection state">Зупинено</Trans>,
  }

  const pauseReason = (code: string | null): string | null => {
    if (!code) return null
    if (code === 'HTTP_429') return t`джерело просило зачекати (429)`
    if (code === 'CHALLENGE_DETECTED') return t`джерело вимагає перевірки`
    if (code === 'ACCESS_POLICY') return t`джерело відмовило в доступі`
    return t`код ${code}`
  }

  const note = (() => {
    if (state.kind === 'disabled') return t`Вимкнено адміністратором`
    if (state.kind === 'blocked') {
      return reasonText ? t`Не готове: ${reasonText}` : t`Не готове до роботи`
    }
    if (state.kind === 'paused') {
      // A host ban or a cooldown always states an end time; an admin pause and an access refusal
      // (backlog 477, cleared by an ADMIN failure reset) do not, and only the refusal has a code.
      if (!state.pausedUntil) {
        const reason = pauseReason(state.code)
        return reason ? t`Призупинено: ${reason}` : t`Призупинено адміністратором`
      }
      const until = new Date(state.pausedUntil)
      const when =
        until.getTime() - now < DAY_MS
          ? until.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
          : until.toLocaleString(locale, {
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })
      const reason = pauseReason(state.code)
      return reason ? t`Призупинено до ${when}: ${reason}` : t`Призупинено до ${when}`
    }
    return null
  })()

  const toggle = () => {
    if (inFlight.current || mutation.isPending || refusedOffline()) return
    inFlight.current = true
    mutation.reset()
    mutation.mutate(
      { id: source.id, enabled: !source.enabled },
      {
        onError: (error) => {
          if (!hasNoAnswer(error)) return
          // It may have been switched: both lists read the state again.
          void queryClient.invalidateQueries({ queryKey: jobSourcesQueryKey })
          void queryClient.invalidateQueries({ queryKey: jobSourceHealthQueryKey })
        },
        onSettled: () => {
          inFlight.current = false
        },
      },
    )
  }

  // The account meter (r5) is the truth for a source that has one; the legacy per-source counter
  // (DOU) has no reserved / uncertain amounts. A limit of null or 0 draws no bar.
  const { budget, meter } = source
  const budgetWindow = budget.window ?? 'NONE'
  const meterQuota: QuotaFigures | null = meter?.limit
    ? {
        ...meter,
        total: meter.limit,
        label: i18n._(ACCOUNT_LIMIT[meter.window]),
      }
    : null
  const quota: QuotaFigures | null = meter
    ? meterQuota
    : (budget.state === 'ACTIVE' || budget.state === 'EXHAUSTED') && budget.limit
      ? {
          used: budget.used,
          reserved: 0,
          uncertain: 0,
          total: budget.limit,
          unit: 'REQUEST',
          label: i18n._(SOURCE_LIMIT[budgetWindow]),
          resetsAt: budget.resetsAt,
        }
      : null
  // Without a meter the bar IS the source cap, and its own spent line and reset time say it all.
  // Beside an account meter the source cap gets its own row when spent or nearly spent (418).
  const capNearlySpent =
    budget.state === 'ACTIVE' && !!budget.limit && budget.used >= NEARLY_SPENT * budget.limit
  const showBudgetRow =
    !quota ||
    budget.state === 'MISCONFIGURED' ||
    (!!meter && (budget.state === 'EXHAUSTED' || capNearlySpent))

  const never = t`ніколи`
  const ago = (iso: string) => formatRelativeTime(iso, locale)
  const on = (iso: string) => formatDeadline(iso, locale)
  // The three attempts say «ніколи» when there was none; a deadline that does not exist has no row.
  type Stamp = [string, string | null | undefined, (iso: string) => string]
  const stamps: Stamp[] = [
    [t`Остання спроба`, source.lastAttemptAt, ago],
    [t`Остання вдала`, source.lastSuccessAt, ago],
    [t`Остання з даними`, source.lastNonemptyAt, ago],
    ...(source.policyUntil ? [[t`Політика діє до`, source.policyUntil, on] satisfies Stamp] : []),
    ...(source.authUntil ? [[t`Авторизація до`, source.authUntil, on] satisfies Stamp] : []),
  ]

  const attemptedEnable = mutation.variables?.enabled === true
  // One sentence, ending in one stop: only the server's readiness refusal names the mapped
  // readiness reason; any other failure carries the (already sentence-shaped) user-facing text.
  const failureReason =
    getApiErrorCode(mutation.error) === 'JOB_SOURCE_NOT_READY' && readinessReason
      ? reasonText
        ? t`Причина: ${reasonText}.`
        : endSentence(t`Не готове до роботи`)
      : endSentence(getUserFacingErrorMessage(mutation.error))

  const chip = CHIP[state.kind]
  const boxed = BOXED_NOTE[state.kind]

  return (
    <li
      data-testid="job-source-card"
      data-source-type={source.type}
      className="@container flex flex-col gap-2.5 rounded-lg border border-border/60 p-3 text-xs"
    >
      <div data-testid="job-source-header" className="flex items-center justify-between gap-3">
        <div data-testid="job-source-title" className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden
            data-testid="job-source-icon"
            className="flex size-6 shrink-0 items-center justify-center rounded-full bg-secondary text-muted-foreground"
          >
            <Globe className="size-3.5" />
          </span>
          <span
            data-testid="job-source-name"
            className="truncate text-sm font-medium text-foreground"
          >
            {name}
          </span>
        </div>
        <Switch
          // 44 px hit area around a 36 × 20 control, without growing the visible switch. The
          // off track is `muted-foreground`, not the primitive's near-black `input`, so the
          // switched-off control keeps ≥ 3:1 against the card (SC 1.4.11).
          className="relative after:absolute after:left-1/2 after:top-1/2 after:size-11 after:-translate-x-1/2 after:-translate-y-1/2 aria-disabled:cursor-not-allowed aria-disabled:opacity-60 data-[state=unchecked]:bg-muted-foreground"
          checked={source.enabled}
          // Not `disabled`: a natively disabled button drops keyboard focus mid-toggle. The ref
          // guard in `toggle` is what refuses the second send.
          aria-disabled={mutation.isPending || undefined}
          onCheckedChange={toggle}
          aria-label={name}
          aria-describedby={note ? noteId : undefined}
        />
      </div>

      <Badge
        variant={chip.variant}
        className={chip.className}
        data-testid="job-source-state-chip"
        data-state={state.kind}
        data-icon={chip.Icon.displayName}
      >
        <chip.Icon
          aria-hidden
          data-testid="job-source-state-icon"
          className="mr-1 size-3 shrink-0"
        />
        {label[state.kind]}
      </Badge>

      {note &&
        (boxed ? (
          <p
            id={noteId}
            data-testid="job-source-state-note"
            className={`flex items-start gap-2 rounded-lg border px-3 py-2 ${boxed.className}`}
          >
            <boxed.Icon
              aria-hidden
              data-testid="job-source-note-icon"
              data-icon={boxed.Icon.displayName}
              className="mt-0.5 size-3.5 shrink-0"
            />
            {note}
          </p>
        ) : (
          <p id={noteId} data-testid="job-source-state-note" className="text-muted-foreground">
            {note}
          </p>
        ))}

      {showTrigger && <SourceTriggerLabel source={source} />}

      {/* A bar states the quota itself, so the budget line would repeat it; it stays only for a
          problem the bar cannot show: a limiter the collector cannot use, or a spent or nearly
          spent source cap beside an account meter. */}
      {showBudgetRow && <SourceBudgetRow source={source} />}

      {quota && <QuotaBar {...quota} />}

      <dl
        data-testid="job-source-timestamps"
        className="grid grid-cols-1 gap-x-4 gap-y-1.5 @min-[560px]:grid-cols-3"
      >
        {stamps.map(([term, iso, format]) => (
          <div key={term} className="flex flex-col gap-0.5">
            <dt className="text-muted-foreground">{term}</dt>
            <dd className="tabular-nums text-foreground">{iso ? format(iso) : never}</dd>
          </div>
        ))}
      </dl>

      {mutation.isError && hasNoAnswer(mutation.error) ? (
        <p role="alert" data-testid="job-source-enable-unknown" className="text-amber-400">
          <Trans>Невідомо, чи стан джерела змінено. Перевірте його у списку</Trans>
        </p>
      ) : mutation.isError ? (
        <div
          role="alert"
          data-testid="job-source-enable-failure"
          className="flex items-start gap-2 rounded-lg border border-destructive/50 px-3 py-2"
        >
          <TriangleAlert
            aria-hidden
            data-testid="job-source-failure-icon"
            className="mt-0.5 size-3.5 shrink-0 text-destructive"
          />
          <p data-testid="job-source-failure-text" className="flex min-w-0 flex-col gap-0.5">
            <span
              data-testid="job-source-failure-headline"
              className="font-medium text-destructive"
            >
              {attemptedEnable ? t`Не вдалося увімкнути.` : t`Не вдалося вимкнути.`}
            </span>{' '}
            <span data-testid="job-source-failure-detail" className="text-muted-foreground">
              {failureReason} {t`Стан не змінено.`}
            </span>
          </p>
        </div>
      ) : null}
    </li>
  )
}
