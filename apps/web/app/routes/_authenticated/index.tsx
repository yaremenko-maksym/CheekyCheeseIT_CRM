import { useRoutePending } from '@/hooks/use-route-pending'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Briefcase, CalendarClock, Clock, Users } from 'lucide-react'
import { m } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Role, TransactionDto } from '@crm/shared'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuth } from '@/context/auth'
import { hasStashedPrefill, takeStashedPrefill } from '@/lib/external-prefill'
import { useOnboardingGate } from '@/context/onboarding'
import { resolveRoleHome } from '@/lib/route-access'
import { useAdminSummary, ADMIN_SUMMARY_QUERY_KEY } from '@/hooks/use-admin-summary'
import { useQueryClient } from '@tanstack/react-query'
import { KpiCard } from './finance/components/KpiCards'
import {
  ActiveTransactionsTable,
  toTransactionDto,
} from './finance/components/ActiveTransactionsTable'
import { SettleSeniorPayoutDialog } from './finance/components/dialogs/SettleSeniorPayoutDialog'
import { PaySalaryDialog } from './finance/components/dialogs/PaySalaryDialog'
import { useTellGoneRows } from './finance/hooks/useTellGoneRows'
import { useSettleRowWrites } from './finance/row-writes'
import { ConfirmPayoutDialog } from '@/components/finance/ConfirmPayoutDialog'
import { DropDashboard } from './routing/components/DropDashboard'
import { HRDashboard } from './routing/components/HRDashboard'
import { SeniorDashboard } from './routing/components/SeniorDashboard'

/**
 * `/` — корневая страница авторизованной CRM. Единая точка входа,
 * рендерит роль-зависимый дашборд (консолидация: бывший /dashboard удалён):
 *   - DROP        → DropDashboard (платёжный хаб)
 *   - HR          → HRDashboard (рекрутинг хаб + KPI собеседований)
 *   - SENIOR      → SeniorDashboard (рабочий хаб: мои проекты + доход + выплаты)
 *   - JUNIOR      → редирект на собственный хаб /project
 *   - ADMIN       → AdminDashboard («центр действий»: 4 KPI + активные транзакции)
 *   - any other role (MANAGER, a stale retired role) → redirect to its role home, never the
 *     admin dashboard (manager-role plan PR 2)
 *
 * `/` — fail-open в route-access (доступен всем аутентифицированным ролям, вкл.
 * DROP); per-role контент дашбордов НЕ меняется здесь — только консолидация роутинга.
 */
export const Route = createFileRoute('/_authenticated/')({
  component: CrmDashboard,
})

const container = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { staggerChildren: 0.07 } },
}

const item = {
  hidden: { opacity: 0, y: 16 },
  show: { opacity: 1, y: 0, transition: { duration: 0.4, ease: [0.25, 0.1, 0.25, 1] as const } },
}

/** Roles that get a dashboard on `/`; every other role is redirected to its role home. */
const DASHBOARD_ROLES: ReadonlySet<Role> = new Set<Role>(['ADMIN', 'SENIOR', 'HR', 'DROP'])

function CrmDashboard() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const onboarding = useOnboardingGate()
  // PR #1334 QA-LOW-2: only once the onboarding status is in. A not-onboarded JUNIOR is the
  // layout's to send to /onboarding; leaving earlier raced that redirect and opened the hub, which
  // asked the API for its projects as the not-onboarded account (403). A failed status still leaves.
  const mayLeave = onboarding.isComplete || onboarding.isError
  // Roles without a dashboard here leave for their role home: JUNIOR → /project, MANAGER →
  // /profile, and any role this file does not know (default-deny, manager-role plan PR 2).
  const leaves = user !== null && !DASHBOARD_ROLES.has(user.role)

  useEffect(() => {
    // S1 (PR #1593): a MANAGER with a stashed bookmarklet hand-off goes to the queue (below), not home
    if (user?.role === 'MANAGER' && hasStashedPrefill()) return
    if (user && leaves && mayLeave) {
      void navigate({ to: resolveRoleHome(user.role), replace: true })
    }
  }, [user, leaves, mayLeave, navigate])
  // A bookmarklet hand-off stashed before login lands here; the queue page opens its dialog.
  // Any other role cannot use it, so it is dropped rather than kept for the tab's lifetime.
  useEffect(() => {
    if (!user || !hasStashedPrefill()) return
    if (user.role === 'ADMIN' || user.role === 'HR' || user.role === 'MANAGER')
      void navigate({ to: '/job-queue', replace: true })
    else takeStashedPrefill()
  }, [user, navigate])
  // a pending placeholder, not a blank screen, until the status is in (a hang errors at its timeout)
  if (leaves) {
    return (
      <div
        data-testid={user.role === 'JUNIOR' ? 'junior-hub-pending' : 'role-home-pending'}
        aria-busy="true"
        className="flex-1 px-6 py-4"
      >
        <Skeleton className="h-28 w-full rounded-lg" />
      </div>
    )
  }

  // DROP role: платёжный хаб вместо общего дашборда.
  if (user?.role === 'DROP') {
    return <DropDashboard />
  }

  // HR role: рекрутинг хаб-дашборд с KPI собеседований + статусом зарплаты.
  // Данные KPI отдаёт GET /api/interviews/hr-summary (RBAC HR+ADMIN).
  if (user?.role === 'HR') {
    return <HRDashboard />
  }

  // SENIOR role: рабочий хаб-дашборд (мои проекты + senior-доход + выплаты +
  // статус зарплаты). Данные отдаёт GET /api/finance/senior-summary —
  // СТРОГО self-scoped (RBAC SENIOR+ADMIN; синьор не видит данные другого синьора).
  if (user?.role === 'SENIOR') {
    return <SeniorDashboard />
  }

  // ADMIN role: «центр действий» — рабочий дашборд с реальными данными
  // (GET /api/admin/summary, RBAC ADMIN-only). 4 нейтральных KPI + таблица
  // «Активные транзакции» в стиле страницы Финансы (переиспользует TransactionRow).
  // ADMIN only: no session yet, or a role that slipped past the checks above, renders nothing.
  if (user?.role !== 'ADMIN') return null
  return <AdminDashboard />
}

/**
 * AdminDashboard — «центр действий» для роли ADMIN.
 *
 * 4 одинаковые нейтральные KPI-карточки (KpiCard, color="default") + панель
 * «Активные транзакции», переиспользующая финансовый TransactionRow через
 * ActiveTransactionsTable (строки выглядят идентично странице Финансы).
 *
 * Данные отдаёт GET /api/admin/summary (useAdminSummary, AdminSummary). RBAC на
 * бэкенде — ADMIN→200, иначе 403; этот компонент монтируется только для ADMIN
 * (диспетч в CrmDashboard).
 *
 * UT-feedback (PR #280): клик по экшн-кнопке строки больше НЕ ведёт на /finance —
 * он открывает ТУ ЖЕ модалку оплаты, что и страница Финансы, прямо на дашборде, и
 * выполняет ТУ ЖЕ мутацию (диалоги переиспользуются 1:1, ничего не дублируется):
 *   - SENIOR_PENDING_PAYOUT «Выплатить»  → SettleSeniorPayoutDialog
 *   - PAYOUT «Подтвердить оплату»         → ConfirmPayoutDialog
 *   - SALARY «Выплатить»                  → PaySalaryDialog
 * Каждый диалог сам инвалидирует свои query-ключи (['transactions'],
 * ['finance-summary'] …). Здесь мы дополнительно
 * инвалидируем ['admin','summary'] на закрытии диалога, чтобы строка дашборда
 * обновилась после успешной оплаты.
 */
function AdminDashboard() {
  const qc = useQueryClient()
  const { data: summary, isLoading, isError, dataUpdatedAt } = useAdminSummary()
  useSettleRowWrites(summary?.activeTransactions, dataUpdatedAt)
  const active = summary?.activeTransactions
  useTellGoneRows(useMemo(() => active?.map(toTransactionDto), [active]))
  const { t } = useLingui()

  const { pending, showSkeleton } = useRoutePending(isLoading)
  // One row-action dialog open at a time. Each holds the TransactionDto adapted
  // from the slim admin-summary row (ActiveTransactionsTable builds it). The
  // reused finance dialogs operate on tx.id / tx.payoutRequestId — both are
  // present on the adapted DTO (the backend now projects payoutRequestId).
  const [settleSeniorTx, setSettleSeniorTx] = useState<TransactionDto | null>(null)
  const [confirmPayoutTx, setConfirmPayoutTx] = useState<TransactionDto | null>(null)
  const [paySalaryTx, setPaySalaryTx] = useState<TransactionDto | null>(null)

  // After any dialog closes (incl. a successful pay), refresh the admin summary
  // so the just-settled row drops out of «Активные транзакции». The dialogs
  // already invalidate the finance query-keys; this only adds the dashboard's
  // own ['admin','summary'] key (the finance page keeps working untouched).
  const refreshSummary = () => {
    void qc.invalidateQueries({ queryKey: ADMIN_SUMMARY_QUERY_KEY })
  }

  const closeSettleSenior = () => {
    setSettleSeniorTx(null)
    refreshSummary()
  }
  const closeConfirmPayout = () => {
    setConfirmPayoutTx(null)
    refreshSummary()
  }
  const closePaySalary = () => {
    setPaySalaryTx(null)
    refreshSummary()
  }

  const kpis = summary?.kpis

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4">
      <div data-testid="admin-dashboard-hub" className="space-y-6">
        {/* KPI grid — 4 одинаковые нейтральные карточки. `items-stretch` + KpiCard
            `h-full` делают ВСЕ карточки одной высоты, даже если заголовок
            «Проектов не оплачено в этом месяце» переносится на 2 строки. */}
        {pending && !showSkeleton ? null : pending ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="admin-kpi-loading">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-28 w-full animate-pulse rounded-lg bg-muted" />
            ))}
          </div>
        ) : isError || !kpis ? (
          <Card data-testid="admin-kpi-error">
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
          <m.div
            className="grid items-stretch gap-4 sm:grid-cols-2 lg:grid-cols-4"
            variants={container}
            initial={false}
            animate="show"
            data-testid="admin-kpi-grid"
          >
            <m.div variants={item} className="h-full" data-testid="kpi-active-projects">
              <KpiCard
                title={t`Активних проєктів`}
                value={String(kpis.activeProjects)}
                icon={<Briefcase className="h-5 w-5" />}
                color="default"
                className="h-full"
              />
            </m.div>
            <m.div variants={item} className="h-full" data-testid="kpi-employees">
              <KpiCard
                title={t`Співробітників`}
                value={String(kpis.employees)}
                icon={<Users className="h-5 w-5" />}
                color="default"
                className="h-full"
              />
            </m.div>
            <m.div variants={item} className="h-full" data-testid="kpi-projects-unpaid">
              <KpiCard
                title={t`Проєктів не оплачено цього місяця`}
                value={String(kpis.projectsUnpaidThisMonth)}
                icon={<CalendarClock className="h-5 w-5" />}
                color="default"
                className="h-full"
              />
            </m.div>
            <m.div variants={item} className="h-full" data-testid="kpi-active-interviews">
              <KpiCard
                title={t`Співбесід`}
                value={String(kpis.activeInterviews)}
                icon={<Clock className="h-5 w-5" />}
                color="default"
                className="h-full"
              />
            </m.div>
          </m.div>
        )}

        {/* Активные транзакции — таблица в стиле страницы Финансы. Self-contained
            fade-up: this card is a SIBLING of the KPI grid (not a child of the
            `container` variant), so it animates with the SAME transition as `item`
            via explicit initial/animate (no reliance on parent variant propagation,
            which would never fire here and leave the table un-animated). */}
        <m.div initial={false} animate={item.show}>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                <Trans>Активні транзакції</Trans>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {(!pending || showSkeleton) && (
                <ActiveTransactionsTable
                  transactions={summary?.activeTransactions ?? []}
                  loading={pending}
                  onConfirmPayout={setConfirmPayoutTx}
                  onSettleSeniorPayout={setSettleSeniorTx}
                  onPaySalary={setPaySalaryTx}
                />
              )}
            </CardContent>
          </Card>
        </m.div>
      </div>

      {/* Reused finance pay dialogs — mounted ON the dashboard so an admin
          completes the payout right here (same dialogs, same mutations, same
          receipt/txHash fields as the Финансы page; no flow duplicated). */}
      <SettleSeniorPayoutDialog tx={settleSeniorTx} onClose={closeSettleSenior} />
      <ConfirmPayoutDialog tx={confirmPayoutTx} onClose={closeConfirmPayout} />
      <PaySalaryDialog tx={paySalaryTx} onClose={closePaySalary} />
    </div>
  )
}
