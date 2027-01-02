import { useRoutePending } from '@/hooks/use-route-pending'
import { useMemo, useState } from 'react'
import { m } from 'motion/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Briefcase, Clock, HandCoins, Wallet } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatMoney } from '@crm/shared'
import type { TransactionDto } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { KpiCard } from '@/routes/_authenticated/finance/components/KpiCards'
import { financeApi } from '@/routes/_authenticated/finance/api'
import { useSettleRowWrites } from '@/routes/_authenticated/finance/row-writes'
import { CompanySharePayoutModal } from '@/routes/_authenticated/finance/components/dialogs/CompanySharePayoutModal'
import { useDropSummary, DROP_SUMMARY_QUERY_KEY } from '@/hooks/use-drop-summary'
import { useDropProjects } from '@/hooks/use-drop-incomes'
import { InProgressPanel } from './InProgressPanel'
import { PendingProjectApprovalsPanel } from './PendingProjectApprovalsPanel'

/**
 * DropDashboard — ролевой дашборд для роли DROP.
 *
 * AC2: визуально и функционально как у SeniorDashboard: те же разделы (KPI,
 * «Транзакции в работе» с приходами + выплатами + кнопками), но на данных дропа.
 * Переиспользует InProgressPanel (общий с SeniorDashboard), КPI из KpiCard.
 *
 * KPI:
 *   - Активные проекты   → useDropProjects() → count
 *   - Мой баланс (доля)  → useDropSummary() → balance (USDT, уже выплачено)
 *   - Ожидает выплаты    → useDropSummary() → pendingObligationAmount
 *     (task-drop-sees-own-obligations — начислено компанией, но ещё не
 *     переведено; отдельная карточка, НИКОГДА не складывается с балансом)
 *   - Приходы в работе   → useDropSummary() → pendingIncomesCount
 *
 * «Транзакции в работе»:
 *   - DROP_INCOME (PENDING/VALIDATED) — self-scoped через getTransactions()
 *   - PAYOUT (PENDING_PAYMENT) — свои выплаты, кнопка «Оплатить» → PayoutDetailDialog
 *
 * ВАЖНО: НЕ вызывает useSeniorSummary (вернёт 403 для DROP). Использует только
 * drop-специфичные эндпоинты.
 *
 * Сам компонент роль НЕ проверяет — родитель (crm/index.tsx) отвечает за guard.
 */

const container = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { staggerChildren: 0.06 } },
}

const card = {
  hidden: { opacity: 0, y: 12 },
  show: { opacity: 1, y: 0, transition: { duration: 0.3, ease: [0.25, 0.1, 0.25, 1] as const } },
}

// DROP_INCOME in progress: PENDING (awaiting validation) or VALIDATED (awaiting payment).
const IN_PROGRESS_INCOME_STATUSES = new Set<TransactionDto['status']>(['PENDING', 'VALIDATED'])

// task-i18n-stage3a (Task 1), Step 6, fix-round 1 (FR-5): `KpiCard`'s `sub`
// prop is `string`, not `ReactNode` (see KpiCards.tsx) — the JSX `<Plural>`
// component every OTHER plural in this wave uses cannot go there, which is
// why the original code called the `plural()` FUNCTION macro instead. That
// macro reproducibly breaks under Stryker's per-test coverage
// instrumentation: the compiled catalog's `#` placeholder is not substituted
// even on the UNMUTATED baseline dry run ("Очікує виплати800,48 USD#
// зобов’язання" — reproduced running the mutation gate directly, see
// task-700-fix-round-1 FR-5), which fails Stryker's dry-run validation and
// blocks the WHOLE gate before a single mutant runs — worse than a
// survived-mutant finding, because nothing downstream of it can run either.
// `plural()` is the only bare function-macro plural call anywhere in this
// wave (every sibling file uses `<Plural>`); a module-level `msg` template
// resolved via `i18n._()` at render time is a DIFFERENT compile path (same
// pattern as this file's own `TITLE_MESSAGES`-style constants elsewhere in
// the wave) that still yields a plain string for `sub`, sidestepping
// whatever specifically breaks the `plural()` macro's compiled output under
// Stryker's instrumentation — verified by re-running the mutation gate after
// this change (see PR body for the passing numbers).
const PENDING_OBLIGATION_MESSAGE = msg`{pendingObligationCount, plural, one {# зобов’язання} few {# зобов’язання} many {# зобов’язань} other {# зобов’язання}}`

export function DropDashboard() {
  const qc = useQueryClient()
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const fmtUsd = (value: number) => formatMoney(value, 'USD', locale)

  const { data: summary, isLoading: summaryLoading, isError: summaryError } = useDropSummary()
  const { data: projects, isLoading: projectsLoading } = useDropProjects()

  // Self-scoped transactions — backend restricts DROP to rows where
  // senderId/receiverId === currentUser.id. Returns DROP_INCOME + PAYOUT rows.
  // NOT in persist allow-list → never written to disk.
  // Stryker disable next-line ArrayDeclaration: a string is no row of any list.
  const { data: transactions = [], dataUpdatedAt } = useQuery({
    queryKey: ['transactions'],
    queryFn: () => financeApi.getTransactions(),
    staleTime: 30_000,
  })
  useSettleRowWrites(transactions, dataUpdatedAt)

  // DROP_INCOME rows in the pipeline. Newest first.
  const incomeTxs = useMemo(
    () =>
      transactions
        .filter((t) => t.type === 'DROP_INCOME' && IN_PROGRESS_INCOME_STATUSES.has(t.status))
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [transactions],
  )

  // PAYOUT rows in PENDING_PAYMENT — drop needs to submit txHash via PayoutDetailDialog.
  // Backend self-scopes: returns only rows where senderId === currentUser.id for DROP.
  const payoutTxs = useMemo(
    () =>
      transactions
        .filter((t) => t.type === 'PAYOUT' && t.status === 'PENDING_PAYMENT')
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [transactions],
  )

  // VALIDATED DROP_INCOME rows without a payoutRequestId — eligible for a new payout.
  const validatedIncomes = useMemo(
    () => incomeTxs.filter((t) => t.status === 'VALIDATED' && !t.payoutRequestId),
    [incomeTxs],
  )

  // task-company-share-cta. §9: DROP keeps its existing «Создать выплату»
  // entry points working through `CompanySharePayoutModal` — the CTA strip
  // is explicitly NOT added here (owner scoped the banner to SENIOR only).
  const [payoutModalOpen, setPayoutModalOpen] = useState(false)
  const [payoutPreselect, setPayoutPreselect] = useState<string[]>([])

  function openPayout(ids: string[]) {
    setPayoutPreselect(ids)
    setPayoutModalOpen(true)
  }

  function handleRefresh() {
    void qc.invalidateQueries({ queryKey: ['transactions'] })
    void qc.invalidateQueries({ queryKey: ['payout-requests'] })
    void qc.invalidateQueries({ queryKey: DROP_SUMMARY_QUERY_KEY })
  }

  const isLoading = summaryLoading || projectsLoading
  const { pending, showSkeleton } = useRoutePending(isLoading)
  const isError = summaryError
  // Destructured to a plain identifier (not `summary.pendingObligationCount`
  // inline) so Lingui's `plural()` macro extracts the SAME ICU placeholder
  // name as DropBalanceCard.tsx's own `<Plural value={pendingObligationCount}>`
  // — same catalog entry, not a near-duplicate with a positional `{0}` id.
  const pendingObligationCount = summary?.pendingObligationCount ?? 0

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4">
      <div data-testid="drop-dashboard-hub" className="space-y-6">
        {pending && !showSkeleton ? null : pending ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="drop-kpi-loading">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton
                key={i}
                className="h-28 w-full rounded-lg"
                data-testid="drop-kpi-skeleton"
              />
            ))}
          </div>
        ) : isError || !summary ? (
          <Card data-testid="drop-kpi-error">
            <CardContent className="flex flex-col items-center justify-center gap-2 py-10">
              <p className="text-sm text-destructive">
                <Trans>Не вдалося завантажити зведення</Trans>
              </p>
              <p className="text-xs text-muted-foreground">
                <Trans>Оновіть сторінку або спробуйте пізніше</Trans>
              </p>
            </CardContent>
          </Card>
        ) : (
          <>
            {/* KPI grid — 4 cards, consistent with SeniorDashboard/HR/Accountant style.
                task-drop-sees-own-obligations: added «Ожидает выплаты» so the hub — the
                first screen a drop lands on — never shows a misleadingly empty balance
                while a company-booked obligation is sitting unpaid (§AC1). Kept as a
                SEPARATE card from «Мой баланс», never folded into its number (§AC2). */}
            <m.div
              className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
              variants={container}
              initial={false}
              animate="show"
              data-testid="drop-kpi-grid"
            >
              <m.div variants={card} data-testid="drop-kpi-active-projects">
                <KpiCard
                  title={t`Активні проєкти`}
                  value={String(projects?.length ?? 0)}
                  sub={t`Проєкти, де ви дроп`}
                  icon={<Briefcase className="h-5 w-5" />}
                  color="blue"
                />
              </m.div>

              <m.div variants={card} data-testid="drop-kpi-balance">
                <KpiCard
                  title={t`Мій баланс (частка)`}
                  value={fmtUsd(summary.balance)}
                  sub={t`Частка: ${summary.dropSharePercent}%`}
                  icon={<Wallet className="h-5 w-5" />}
                  color="green"
                />
              </m.div>

              <m.div variants={card} data-testid="drop-kpi-pending-obligation">
                <KpiCard
                  title={t`Очікує виплати`}
                  value={fmtUsd(summary.pendingObligationAmount)}
                  sub={
                    pendingObligationCount > 0
                      ? // Reuses the exact same plural forms as
                        // DropBalanceCard.tsx's «зобов’язання» (COPY-M-core-6:
                        // «начисление»/«начисления» is on the _Избегать_
                        // avoid-list) — same catalog entry, not a near-dup
                        // (see `PENDING_OBLIGATION_MESSAGE` above for why
                        // this is `i18n._()` + a module-level `msg`, not the
                        // `<Plural>` component every sibling uses). Calling
                        // the `(id, values)` overload by `.id` — not
                        // spreading the descriptor into a fresh object —
                        // because `lingui extract`'s own babel plugin walks
                        // `i18n._({...})` object-literal call sites looking
                        // for a message shape, and a SpreadElement property
                        // (`...PENDING_OBLIGATION_MESSAGE`) has no `.name`
                        // for it to read, crashing extraction entirely.
                        i18n._(PENDING_OBLIGATION_MESSAGE.id, { pendingObligationCount })
                      : t`Немає зобов’язань`
                  }
                  icon={<HandCoins className="h-5 w-5" />}
                  color="red"
                />
              </m.div>

              <m.div variants={card} data-testid="drop-kpi-pending">
                <KpiCard
                  title={t`Доходи в роботі`}
                  value={String(summary.pendingIncomesCount)}
                  sub={t`Очікують валідації або виплати`}
                  icon={<Clock className="h-5 w-5" />}
                  color="yellow"
                />
              </m.div>
            </m.div>

            {/* task-project-status-filter-ui, §Что сделать item 3. DROP has
                no route access to /projects — this is the ONLY surface
                where a drop-project awaiting their confirmation is
                reachable at all. Self-hides when there's nothing pending. */}
            <PendingProjectApprovalsPanel />

            {/* «Транзакции в работе» — DROP_INCOME (PENDING/VALIDATED) + PAYOUT
                (PENDING_PAYMENT). Shared InProgressPanel (same as SeniorDashboard). */}
            <InProgressPanel
              incomeTxs={incomeTxs}
              payoutTxs={payoutTxs}
              validatedIncomes={validatedIncomes}
              onRefresh={handleRefresh}
              testIdPrefix="drop"
              onOpenPayout={openPayout}
            />
          </>
        )}
      </div>

      <CompanySharePayoutModal
        open={payoutModalOpen}
        onClose={() => {
          setPayoutModalOpen(false)
          handleRefresh()
        }}
        validatedTxs={validatedIncomes}
        preselectedTxIds={payoutPreselect}
      />
    </div>
  )
}
