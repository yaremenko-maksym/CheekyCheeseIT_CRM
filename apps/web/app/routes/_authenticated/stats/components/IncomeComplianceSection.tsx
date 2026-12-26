import { useQuery } from '@tanstack/react-query'
import { ChevronDown, CloudAlert } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Trans, Plural, useLingui } from '@lingui/react/macro'
import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'

import type {
  IncomeComplianceOverviewDto,
  IncomeComplianceProjectDto,
  IncomeComplianceReceiverDto,
} from '@crm/shared'
import { formatMonthLabel } from '@crm/shared'
import { formatPercent } from '@/components/stats/format-percent'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { financeApi } from '../../finance/api'
import { KpiGroup, StatsHeading, type Kpi } from './KpiGroup'
import { hasFailed, NoteLine, RefreshFailed, RetryButton } from './StatsStates'

// ── Income compliance «Контроль приходов» (task-income-compliance) ────────────
//
// ADMIN see this on /stats: a company-wide list of income
// receivers (seniors + admin-as-senior + drops with active projects), how many
// of their projects have a counted income («N з M») and an expandable list of the projects
// WITHOUT a counted (VALIDATED|PAID) income. Laggards (least coverage) on top.
// Fed by GET /api/finance/income-compliance — an RBAC-gated aggregate, so this
// section never renders for a non-privileged viewer (the whole /stats route
// is already ADMIN-only). NOT in the persist allow-list (financial
// data is never written to disk — the query is volatile by default).

/**
 * task-i18n-stage3d-pr4 (template G, COPY-H-fin-2). This is `stats.tsx`'s
 * OWN enum, not the app-wide `Role` — `satisfies` without `as const` (урок
 * #707). DROP was rendered as «Посредник» — none of the four synonyms the
 * glossary actually bans (посередник/підставна особа/номінал/проксі), but a
 * fifth term nobody had approved — and `SENIOR`/`ADMIN_SENIOR` rendered
 * Latin script in an otherwise-Ukrainian sentence. Canon (`CONTEXT.md` →
 * «Волна d»): DROP = «Дроп», SENIOR = «Сеньйор», ADMIN_SENIOR = «Адмін-сеньйор».
 */
const ROLE_LABEL_MESSAGES = {
  SENIOR: msg`Сеньйор`, // en: Senior
  ADMIN_SENIOR: msg`Адмін-сеньйор`, // en: Admin-senior
  DROP: msg`Дроп`, // en: Drop
} satisfies Record<IncomeComplianceReceiverDto['role'], MessageDescriptor>

// ICU strings, not `<Plural>`: a KPI's third line is a plain string.
const RECEIVERS: MessageDescriptor = msg`{count, plural, one {отримувач} few {отримувачі} many {отримувачів} other {отримувача}}`
const PROJECTS: MessageDescriptor = msg`{count, plural, one {проєкт} few {проєкти} many {проєктів} other {проєкту}}`

export function receiverInitials(name: string): string {
  const parts = name.split(/\s/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase()
  return (parts[0]![0]! + parts[1]![0]!).toUpperCase()
}

// Status accent per receiver coverage: complete (green) / has-pending (amber) /
// lagging-no-pending (red). Drives the status pill.
//
// task-compliance-overview-pending-types: `accruedCount` (a company-booked
// obligation still awaiting the COMPANY's payout) is grouped with
// `pendingCount` (self-declared income still awaiting validation) for THIS
// coverage classification only — both mean "nothing left for the receiver to
// do, not their fault", so neither should ever render as the red `lagging`
// false alarm. The two stay separate NUMBERS everywhere else (badge text,
// DTO) — see the extended comment on `incomeComplianceReceiverSchema` — this
// function only decides a colour.
export function receiverStatus(r: IncomeComplianceReceiverDto): 'complete' | 'pending' | 'lagging' {
  if (r.submitted >= r.expected) return 'complete'
  const awaitingSomeoneElse = r.pendingCount + r.accruedCount
  // code-review (round 2, MED): the PREVIOUS suppression sat on the `if` line
  // itself and named BOTH `ConditionalExpression,EqualityOperator` — Stryker
  // applies a line-scoped `// Stryker disable` to EVERY mutant of the named
  // mutator TYPES found on that line, not to one specific replacement value.
  // That `if` line carried several genuinely different, independently
  // catchable mutants (forcing the WHOLE condition to true/false; narrowing
  // `>=` on the gap comparison) ALONGSIDE the two truly equivalent
  // mutations — so the broad directive silently killed six catchable mutants
  // along with the two equivalent ones (confirmed empirically: removing it
  // and re-running let six die to the EXISTING test matrix below, unchanged).
  //
  // Isolating `awaitingSomeoneElse > 0` onto its own line shrinks what's left
  // under the SAME two mutator names to EXACTLY the two mutations this
  // paragraph proves equivalent (re-confirmed empirically after isolating:
  // only these two remained, both provably equivalent — no third mutant
  // appeared here under either name):
  //   - EqualityOperator: `>` widened to `>=`.
  //   - ConditionalExpression: the WHOLE expression forced to literal `true`.
  // Both reduce to the identical question — does anything downstream see a
  // difference between "true" and "awaitingSomeoneElse > 0" for THIS one
  // boolean, used only as the left operand of `hasSomeoneElseInvolved &&
  // awaitingSomeoneElse >= gap`? `pendingCount`/`accruedCount` are
  // `z.number().int().nonnegative()` on the wire
  // (incomeComplianceReceiverSchema), so their sum can never be negative —
  // `> 0` and "always true" therefore differ ONLY at exactly 0. And the line
  // above this one already guarantees `r.expected - r.submitted > 0`
  // whenever this line runs (the `submitted >= expected` case already
  // returned 'complete'), so at `awaitingSomeoneElse === 0` the gap
  // comparison on the right of `&&` is false EITHER WAY. No input
  // (respecting the schema's own nonnegative contract) can make either
  // mutation diverge from the original's output. (A hypothetical
  // force-to-`false` mutant would NOT be equivalent — it would return
  // 'lagging' for every accrued/pending case the test matrix below expects
  // 'pending' — but Stryker does not generate that variant for this node;
  // only the `true` constant shown above.)
  // Stryker disable next-line ConditionalExpression,EqualityOperator: see the paragraph above.
  const hasSomeoneElseInvolved = awaitingSomeoneElse > 0
  if (hasSomeoneElseInvolved && awaitingSomeoneElse >= r.expected - r.submitted) return 'pending'
  return 'lagging'
}

// The tone itself is tested through `data-tone`; its colours are not.
// Stryker disable next-line ObjectLiteral: layout and colour only, no test can tell these classes from none.
const PILL_TONES = {
  // Stryker disable next-line StringLiteral: a colour of the pill, no test can tell it from none; the tone is tested through data-tone.
  ok: 'border-green-500/40 bg-green-500/10 text-green-400',
  // Stryker disable next-line StringLiteral: a colour of the pill, no test can tell it from none; the tone is tested through data-tone.
  neutral: 'border-border bg-muted text-foreground',
  // Stryker disable next-line StringLiteral: a colour of the pill, no test can tell it from none; the tone is tested through data-tone.
  warn: 'border-amber-500/40 bg-amber-500/10 text-amber-400',
  // Stryker disable next-line StringLiteral: a colour of the pill, no test can tell it from none; the tone is tested through data-tone.
  err: 'border-red-500/40 bg-red-500/10 text-red-400',
}

function Pill({ tone, children }: { tone: keyof typeof PILL_TONES; children: ReactNode }) {
  return (
    <span
      data-slot="status-pill"
      data-tone={tone}
      className={cn(
        // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
        'inline-block rounded-md border px-1.5 py-0.5 text-xs leading-4 font-medium',
        PILL_TONES[tone],
      )}
    >
      {children}
    </span>
  )
}

/**
 * The wording follows `receiverStatus`: "in progress" words appear only when pending + accrued
 * cover the whole gap, so a lagging row can never carry a reassuring pill. `accruedCount` (booked,
 * awaiting the company's payout) has its own wording: nobody is validating anything there.
 */
function ReceiverPill({ receiver }: { receiver: IncomeComplianceReceiverDto }) {
  const { expected, submitted, pendingCount, accruedCount } = receiver
  const status = receiverStatus(receiver)
  if (status === 'complete')
    return (
      <Pill tone="ok">
        <Trans>Усе отримано</Trans>
      </Pill>
    )
  if (status === 'lagging') {
    const missing = expected - submitted
    return (
      <Pill tone="err">
        {submitted === 0 ? <Trans>Немає доходів</Trans> : <Trans>Бракує {missing}</Trans>}
      </Pill>
    )
  }
  if (pendingCount > 0 && accruedCount > 0)
    return (
      <Pill tone="warn">
        <Plural
          value={pendingCount + accruedCount}
          one="# у процесі"
          few="# у процесі"
          many="# у процесі"
          other="# у процесі"
        />
      </Pill>
    )
  if (accruedCount > 0)
    return (
      <Pill tone="neutral">
        {accruedCount === 1 ? (
          <Trans>Нараховано</Trans>
        ) : (
          <Plural
            value={accruedCount}
            one="# нараховано"
            few="# нараховано"
            many="# нараховано"
            other="# нараховано"
          />
        )}
      </Pill>
    )
  return (
    <Pill tone="warn">
      {pendingCount === 1 ? (
        <Trans>На валідації</Trans>
      ) : (
        <Plural
          value={pendingCount}
          one="# на валідації"
          few="# на валідації"
          many="# на валідації"
          other="# на валідації"
        />
      )}
    </Pill>
  )
}

function ProjectPill({ project }: { project: IncomeComplianceProjectDto }) {
  // task-compliance-overview-pending-types: `accrued` gets its own wording — it is a
  // company-booked obligation awaiting PAYOUT, not a self-declared income awaiting VALIDATION.
  if (project.accrued)
    return (
      <Pill tone="neutral">
        <Trans>Нараховано, очікує розрахунку</Trans>
      </Pill>
    )
  if (project.pendingValidation)
    return (
      <Pill tone="warn">
        <Trans>На валідації</Trans>
      </Pill>
    )
  return (
    <Pill tone="err">
      <Trans>Немає доходу</Trans>
    </Pill>
  )
}

function ProjectName({ project }: { project: IncomeComplianceProjectDto }) {
  return (
    <>
      <span className="block text-foreground">{project.name}</span>
      <span className="block text-[13px] text-muted-foreground">{project.companyName}</span>
    </>
  )
}

function Initials({ name, className }: { name: string; className: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
        'flex shrink-0 items-center justify-center rounded-full bg-yellow-subtle font-semibold text-avatar-text',
        className,
      )}
    >
      {receiverInitials(name)}
    </span>
  )
}

interface ReceiverListProps {
  receivers: IncomeComplianceReceiverDto[]
  openIds: readonly string[]
  onToggle: (userId: string) => void
}

/** Opens the projects without a counted income; a receiver without them has no control. */
function ToggleButton({
  receiver,
  open,
  onToggle,
  className,
}: {
  receiver: IncomeComplianceReceiverDto
  open: boolean
  onToggle: (userId: string) => void
  className: string
}) {
  const { t } = useLingui()
  if (receiver.missingProjects.length === 0) return null
  const name = receiver.displayName
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={open ? t`Сховати проєкти: ${name}` : t`Показати проєкти: ${name}`}
      onClick={() => onToggle(receiver.userId)}
      className={cn(
        // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
        'flex items-center justify-center rounded-md text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className,
      )}
      data-testid={`compliance-toggle-${receiver.userId}`}
    >
      <ChevronDown
        className="size-4 transition-transform in-aria-expanded:rotate-180 motion-reduce:transition-none"
        aria-hidden="true"
      />
    </button>
  )
}

/**
 * Phone and tablet: one grid in every row, so the pills and the toggles line up. On the phone the pill
 * stands under the name, and the initials wait for 375 px: the name needs that room.
 */
function ReceiverRows({ receivers, openIds, onToggle }: ReceiverListProps) {
  return (
    <ul className="divide-y divide-border" data-testid="compliance-list">
      {receivers.map((r) => {
        const open = openIds.includes(r.userId)
        return (
          <li key={r.userId} data-testid={`compliance-row-${r.userId}`}>
            <div className="grid min-h-16 grid-cols-[minmax(0,1fr)_44px] items-center gap-x-2 py-2.5 pr-1 pl-4 min-[375px]:grid-cols-[36px_minmax(0,1fr)_44px] sm:grid-cols-[36px_minmax(0,1fr)_112px_44px]">
              <Initials
                name={r.displayName}
                className="row-span-2 hidden size-9 text-sm min-[375px]:flex sm:row-span-1"
              />
              <div className="min-w-0">
                <p className="text-[15px] leading-[22px] font-medium break-words">
                  {r.displayName}
                </p>
                <p className="text-[13px] leading-[18px] text-muted-foreground">
                  {i18n._(ROLE_LABEL_MESSAGES[r.role])}
                </p>
              </div>
              <div className="row-start-2 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 min-[375px]:col-start-2 sm:col-start-3 sm:row-start-1 sm:mt-0 sm:flex-col sm:items-end sm:text-right">
                <ReceiverPill receiver={r} />
                <span className="text-[13px] leading-[18px] text-muted-foreground tabular-nums">
                  <Trans>
                    {r.submitted} з {r.expected}
                  </Trans>
                </span>
              </div>
              <ToggleButton
                receiver={r}
                open={open}
                onToggle={onToggle}
                className="row-span-2 row-start-1 -col-end-1 size-11 sm:row-span-1"
              />
            </div>
            {open && (
              <div
                className="border-t border-border bg-muted/40 px-4 py-3 text-sm min-[375px]:pl-15"
                data-testid={`compliance-detail-${r.userId}`}
              >
                <p className="mb-2 text-[13px] text-muted-foreground">
                  <Trans>Проєкти без зарахованого доходу</Trans>
                </p>
                <ul className="space-y-2">
                  {r.missingProjects.map((p) => (
                    <li key={p.projectId} className="flex items-start justify-between gap-3">
                      <span className="min-w-0 break-words">
                        <ProjectName project={p} />
                      </span>
                      <span
                        className="max-w-[60%] shrink-0 text-right"
                        data-testid={`compliance-project-status-${p.projectId}`}
                      >
                        <ProjectPill project={p} />
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** Desktop: one `<tbody>` per receiver, so an open row and its projects are one group. */
function ReceiverTable({ receivers, openIds, onToggle }: ReceiverListProps) {
  return (
    <table className="w-full table-fixed text-left text-sm" data-testid="compliance-list">
      <caption className="sr-only">
        <Trans>Контроль доходів</Trans>
      </caption>
      <thead className="text-xs text-muted-foreground">
        <tr>
          <th scope="col" className="px-3 py-2 font-medium">
            <Trans>Отримувач</Trans>
          </th>
          <th scope="col" className="px-3 py-2 w-36 font-medium">
            <Trans>Роль</Trans>
          </th>
          <th scope="col" className="px-3 py-2 w-28 font-medium">
            <Trans>Проєкти</Trans>
          </th>
          <th scope="col" className="px-3 py-2 w-56 font-medium">
            <Trans>Статус</Trans>
          </th>
          <td className="px-3 py-2 w-16" />
        </tr>
      </thead>
      {receivers.map((r) => {
        const open = openIds.includes(r.userId)
        return (
          <tbody
            key={r.userId}
            className="border-t border-border"
            data-testid={`compliance-row-${r.userId}`}
          >
            <tr>
              <th scope="row" className="px-3 py-2 font-normal">
                <span className="flex items-center gap-2.5">
                  <Initials name={r.displayName} className="size-6 text-[11px]" />
                  <span className="min-w-0 break-words">{r.displayName}</span>
                </span>
              </th>
              <td className="px-3 py-2 text-muted-foreground">
                {i18n._(ROLE_LABEL_MESSAGES[r.role])}
              </td>
              <td className="px-3 py-2 text-muted-foreground tabular-nums">
                <Trans>
                  {r.submitted} з {r.expected}
                </Trans>
              </td>
              <td className="px-3 py-2">
                <ReceiverPill receiver={r} />
              </td>
              <td className="px-3 py-1">
                <ToggleButton
                  receiver={r}
                  open={open}
                  onToggle={onToggle}
                  className="size-8 pointer-coarse:size-11"
                />
              </td>
            </tr>
            {open && (
              <>
                <tr className="bg-muted/40" data-testid={`compliance-detail-${r.userId}`}>
                  <td
                    colSpan={5}
                    className="px-3 pt-3 pb-1 pl-11.5 text-[13px] text-muted-foreground"
                  >
                    <Trans>Проєкти без зарахованого доходу</Trans>
                  </td>
                </tr>
                {r.missingProjects.map((p) => (
                  <tr key={p.projectId} className="bg-muted/40">
                    <td colSpan={3} className="px-3 py-2 pl-11.5 align-top">
                      <ProjectName project={p} />
                    </td>
                    <td
                      colSpan={2}
                      className="px-3 py-2 align-top"
                      data-testid={`compliance-project-status-${p.projectId}`}
                    >
                      <ProjectPill project={p} />
                    </td>
                  </tr>
                ))}
              </>
            )}
          </tbody>
        )
      })}
    </table>
  )
}

export function IncomeComplianceSection() {
  const locale = useLocale()
  const query = useQuery({
    queryKey: ['income-compliance'],
    queryFn: () => financeApi.getIncomeCompliance(),
    // Financial aggregate — avoid refetching on every window focus.
    staleTime: 60_000,
  })
  const { data } = query
  const monthLabel = data && formatMonthLabel(data.month, locale)

  let body
  if (hasFailed(query))
    body = (
      <Card
        className="flex flex-col items-start gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
        role="alert"
        data-testid="income-compliance-error"
      >
        <p className="flex items-start gap-3 text-sm">
          <CloudAlert className="mt-0.5 size-4 shrink-0 text-red-400" aria-hidden="true" />
          <Trans>Не вдалося завантажити контроль доходів.</Trans>
        </p>
        <RetryButton
          onRetry={() => void query.refetch()}
          busy={query.isFetching}
          testId="income-compliance-retry"
        />
      </Card>
    )
  else if (data && data.receivers.length === 0)
    body = (
      <Card className="p-4 text-[13px] text-muted-foreground" data-testid="compliance-empty">
        {/* No full stop: the uk month already ends with one («2026 р.»). */}
        <Trans>Немає активних проєктів-отримувачів доходу за {monthLabel}</Trans>
      </Card>
    )
  else body = <ComplianceBody data={data} />

  return (
    <section className="space-y-3" data-testid="income-compliance-section">
      <StatsHeading trailing={monthLabel}>
        <Trans>Контроль доходів</Trans>
      </StatsHeading>
      <NoteLine
        warning={
          query.isRefetchError && (
            <RefreshFailed
              onRetry={() => void query.refetch()}
              busy={query.isFetching}
              testId="income-compliance-stale"
            />
          )
        }
      >
        <Trans>
          Рахуємо проєкти, за якими цього місяця є підтверджений або оплачений дохід. Дохід у заявці
          на виплату теж враховано.
        </Trans>
      </NoteLine>
      {body}
    </section>
  )
}

/** A counter with its unit; without a number both are placeholders. */
const count = (label: string, n: number | undefined, unit: MessageDescriptor): Kpi => ({
  label,
  value: n === undefined ? undefined : String(n),
  sub: n === undefined ? null : i18n._(unit.id, { count: n }),
})

/** The figures and the receivers; without data the same blocks with placeholders. */
function ComplianceBody({ data }: { data: IncomeComplianceOverviewDto | undefined }) {
  const { t } = useLingui()
  const device = useDeviceClass()
  // Above the two layouts, so an open row stays open when the window crosses a breakpoint.
  // Stryker disable next-line ArrayDeclaration: an id that belongs to no receiver opens nothing.
  const [openIds, setOpenIds] = useState<readonly string[]>([])
  const toggle = (userId: string) =>
    setOpenIds((ids) =>
      ids.includes(userId) ? ids.filter((id) => id !== userId) : [...ids, userId],
    )

  const locale = useLocale()
  const totals = data?.totals
  const counted = totals?.submittedProjects ?? 0
  const expected = totals?.expectedProjects ?? 0
  const coverage = expected > 0 ? Math.round((counted / expected) * 100) : 100
  const Receivers = device === 'desktop' ? ReceiverTable : ReceiverRows

  return (
    <>
      <KpiGroup
        testId="compliance-kpis"
        counts
        items={[
          {
            label: t`Проєкти з доходом`,
            value: totals && t`${counted} з ${expected}`,
            sub: totals ? t`покриття ${formatPercent(coverage, locale)}` : null,
          },
          count(t`Закриті повністю`, totals?.completeReceivers, RECEIVERS),
          count(t`Відстають`, totals?.laggingReceivers, RECEIVERS),
          count(t`На валідації`, totals?.pendingProjects, PROJECTS),
        ]}
      />
      <Card className="overflow-hidden">
        {data ? (
          <Receivers receivers={data.receivers} openIds={openIds} onToggle={toggle} />
        ) : (
          <div className="space-y-3 p-4" aria-hidden="true" data-testid="compliance-skeleton">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} data-slot="value-skeleton" className="h-9 w-full" />
            ))}
          </div>
        )}
      </Card>
    </>
  )
}
