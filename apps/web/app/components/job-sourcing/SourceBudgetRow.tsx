import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { JobSourceDto } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { formatCount } from './quota-format'

/**
 * Remaining request budget of one source — task-vacancy-matching AC7 (moved out of
 * `SourceBudgetPanel.tsx` in task 7.5 so the panel and `SourceSwitchCard` do not import each other).
 *
 * WHY IT IS ON SCREEN AT ALL. External job APIs meter us hard (JSearch: 200 a
 * MONTH). When an allowance runs out the collector refuses to fetch, and from
 * the outside that is byte-for-byte identical to a quiet day: no new vacancies,
 * no error. The same "breakage disguised as silence" problem the collector
 * already solved for broken feeds, one level further out — so the remainder is
 * shown before it matters, not explained after it does.
 *
 * The copy follows ResumeStatusPanel's quota case, which is the pattern this
 * codebase already settled on: name the number, name WHEN it comes back, and
 * never say only "limit reached".
 */

/**
 * The source cap names itself and its window in one phrase (backlog 418 / 419): the card can also
 * carry the account meter, and «Ліміт вичерпано на місяць» read as "used up for a month".
 * Module-level `msg`: these are looked up by key, not written inline where a macro could read them.
 */
const SOURCE_LIMIT_LEFT = {
  DAY: msg`Ліміт джерела на добу: залишилось {remaining} з {limit}`,
  MONTH: msg`Ліміт джерела на місяць: залишилось {remaining} з {limit}`,
  NONE: msg`Ліміт джерела: залишилось {remaining} з {limit}`,
} satisfies Record<'DAY' | 'MONTH' | 'NONE', ReturnType<typeof msg>>

const SOURCE_LIMIT_SPENT = {
  DAY: msg`Ліміт джерела на добу вичерпано`,
  MONTH: msg`Ліміт джерела на місяць вичерпано`,
  NONE: msg`Ліміт джерела вичерпано`,
} satisfies Record<'DAY' | 'MONTH' | 'NONE', ReturnType<typeof msg>>

const TRIGGER_LABEL = {
  SCHEDULED: msg`Збір запускається за розкладом`,
  MANUAL: msg`Збір запускається кнопкою`,
  BOTH: msg`Збір запускається за розкладом і кнопкою`,
} satisfies Record<JobSourceDto['triggerMode'], ReturnType<typeof msg>>

export function formatResetAt(iso: string | null, locale: string): string {
  if (!iso) return ''
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  return at.toLocaleString(locale, {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/**
 * How the source is triggered. It lives outside the budget row: the row is hidden behind a quota
 * bar, and the suggestion dialog must keep the label either way.
 */
export function SourceTriggerLabel({ source }: { source: JobSourceDto }) {
  const { i18n } = useLingui()
  return (
    <p data-testid="job-source-trigger" className="text-xs text-muted-foreground">
      {i18n._(TRIGGER_LABEL[source.triggerMode])}
    </p>
  )
}

/** Sits inside a `SourceSwitchCard`, which already names the source and draws the box. */
export function SourceBudgetRow({ source }: { source: JobSourceDto }) {
  const { i18n } = useLingui()
  const locale = useLocale()
  const { state, window, resetsAt } = source.budget
  // Named like the placeholders in the messages below; counts follow the active locale.
  const limit = formatCount(locale, source.budget.limit ?? 0)
  const remaining = formatCount(locale, source.budget.remaining ?? 0)
  const used = formatCount(locale, source.budget.used)
  const root =
    'flex flex-col gap-0.5 text-xs sm:flex-row sm:items-center sm:justify-between sm:gap-3'

  // Code review MED-4: this used to be inferred here as
  // `limit === null || window === null`, which read a MISCONFIGURED source — a
  // cap the collector cannot use, so it refuses every request — as "no request
  // limit", i.e. showed a hard stop as no restriction at all. The server now
  // states which case this is; the UI only renders it.
  if (state === 'MISCONFIGURED') {
    return (
      <div data-testid="job-source-budget-row" data-source-type={source.type} className={root}>
        <span className="font-medium text-destructive" data-testid="job-source-budget-broken">
          <Trans>
            Ліміт джерела налаштовано неправильно, збір зупинено. Перевірте налаштування джерела.
          </Trans>
        </span>
      </div>
    )
  }

  const unlimited = state === 'UNLIMITED'
  const exhausted = state === 'EXHAUSTED'
  const resetAt = formatResetAt(resetsAt, locale)

  return (
    <div data-testid="job-source-budget-row" data-source-type={source.type} className={root}>
      {unlimited ? (
        <span className="text-muted-foreground" data-testid="job-source-budget-unlimited">
          <Trans>Без ліміту запитів</Trans>
        </span>
      ) : (
        <span
          data-testid="job-source-budget-remaining"
          className={exhausted ? 'font-medium text-destructive' : 'text-muted-foreground'}
        >
          {/* `window` is non-null whenever the server says ACTIVE/EXHAUSTED —
              a cap without a window is MISCONFIGURED and returned above. The
              window-less phrase keeps that a rendering detail, never a wrong window. */}
          {exhausted
            ? i18n._(SOURCE_LIMIT_SPENT[window ?? 'NONE'])
            : i18n._(SOURCE_LIMIT_LEFT[window ?? 'NONE'].id, { remaining, limit })}
          {/* The reset instant is the actionable half — without it "limit reached"
              tells an operator nothing they can plan around. */}
          {resetsAt && (
            <span>
              {' · '}
              <Trans>оновиться {resetAt}</Trans>
            </span>
          )}
          {!exhausted && source.budget.used > 0 && (
            <span className="sr-only">
              {' '}
              <Trans>(використано {used})</Trans>
            </span>
          )}
        </span>
      )}
    </div>
  )
}
