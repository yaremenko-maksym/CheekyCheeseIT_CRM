import { useRoutePending } from '@/hooks/use-route-pending'
/**
 * /project — JUNIOR hub «Мой проект» (round 4 redesign)
 *
 * Design spec: docs/design/junior-hub-round4.md
 * Changes from round 3:
 *  - Equal-height columns: removed items-start, left stack gets self-start,
 *    right m.div gets flex flex-col, SalaryCard gets flex-1 className
 *  - SalarySnapshotCard: 3-zone layout (rate / payments / summary), text-4xl,
 *    flex flex-col flex-1, summary anchored mt-auto
 *  - Removed: «Все мои выплаты» Link + ExternalLink import + Link import
 *
 * AC1: ставка/реальные идентичности отсутствуют в DOM.
 * AC3: redirect JUNIOR → /project при логине (в index.tsx).
 */
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { m } from 'motion/react'
import { Trans, useLingui } from '@lingui/react/macro'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { BookOpen, DollarSign, Phone, Send, UserCircle } from 'lucide-react'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { HrContactDto, ProjectDto, SalaryMetaDto, TransactionDto } from '@crm/shared'
import {
  hrContactSchema,
  salaryMetaSchema,
  transactionSchema,
  formatDate,
  formatNumber,
} from '@crm/shared'
import { useLegend } from '@/hooks/use-legend'
import { useJuniorProjects } from '@/hooks/use-junior-projects'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { useLocale } from '@/lib/i18n'
import { api } from '@/lib/axios'
import { getAxiosStatus } from '@/lib/axios-utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { ProjectLogo } from '@/components/projects/ProjectLogo'
import { ProjectCredentialsSection } from '@/components/projects/ProjectCredentialsSection'
import { PageHeader } from '@/components/crm/StickyPageHeader'

export const Route = createFileRoute('/_authenticated/project')({
  component: JuniorProjectHub,
})

// ---------------------------------------------------------------------------
// Motion variants — same stagger pattern as /index.tsx
// ---------------------------------------------------------------------------

const container = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { staggerChildren: 0.06 } },
}

const card = {
  hidden: { opacity: 0, y: 12 },
  show: { opacity: 1, y: 0, transition: { duration: 0.3, ease: [0.25, 0.1, 0.25, 1] as const } },
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getInitials(name: string | null | undefined): string {
  if (!name) return '?'
  const parts = name.trim().split(/\s+/)
  const first = parts[0]?.[0] ?? ''
  const second = parts[1]?.[0] ?? ''
  return (first + second).toUpperCase() || '?'
}

// ---------------------------------------------------------------------------
// Data hooks
// ---------------------------------------------------------------------------

function useSalaryMeta() {
  return useQuery({
    queryKey: ['salary', 'meta'],
    queryFn: async () => {
      const res = await api.get<unknown>('/users/me/salary-meta')
      return salaryMetaSchema.parse(res.data)
    },
    staleTime: 60_000,
  })
}

function useSalaryTransactions() {
  return useQuery<TransactionDto[]>({
    queryKey: ['transactions', 'salary'],
    queryFn: async () => {
      try {
        const res = await api.get<unknown[]>('/transactions', { params: { type: 'SALARY' } })
        if (!Array.isArray(res.data)) return []
        return res.data
          .map((item) => transactionSchema.parse(item))
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
          .slice(0, 3)
      } catch {
        return []
      }
    },
    staleTime: 60_000,
  })
}

function useHrContact(projectId: string | undefined) {
  return useQuery<HrContactDto | null>({
    queryKey: ['hr-contact', projectId],
    queryFn: async () => {
      try {
        const res = await api.get<unknown>(`/projects/${projectId}/hr-contact`)
        return hrContactSchema.parse(res.data)
      } catch (err: unknown) {
        if (getAxiosStatus(err) === 403 || getAxiosStatus(err) === 404) return null
        throw err
      }
    },
    enabled: !!projectId,
    staleTime: 5 * 60_000,
  })
}

// ---------------------------------------------------------------------------
// Root component
// ---------------------------------------------------------------------------

function JuniorProjectHub() {
  const { denied } = useRoleGuard(['JUNIOR'])

  const { data: projects, isLoading: projectsLoading } = useJuniorProjects()

  const [activeIdx, setActiveIdx] = useState(0)
  const activeProject = projects?.[activeIdx] ?? null
  const projectId = activeProject?.id

  const { pending, showSkeleton } = useRoutePending(projectsLoading)

  if (denied) return null

  if (pending && !showSkeleton) return <div className="h-full" aria-busy="true" />

  if (pending) {
    return (
      <div className="flex flex-col h-full" data-testid="junior-hub">
        <div className="flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-6">
          <div className="space-y-4">
            <Skeleton className="h-7 w-44" />
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {/* Left stack skeleton */}
              <div className="lg:col-span-1 flex flex-col gap-4 self-start">
                <Skeleton className="h-44 rounded-lg" />
                <Skeleton className="h-28 rounded-lg" />
              </div>
              {/* Right wide skeleton — flex flex-col matches equal-height strategy */}
              <div className="lg:col-span-2 flex flex-col">
                <Skeleton className="flex-1 min-h-[200px] rounded-lg" />
              </div>
              {/* Bottom skeleton */}
              <div className="col-span-full">
                <Skeleton className="h-32 rounded-lg" />
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (!projects || projects.length === 0) {
    return (
      <div className="flex flex-col h-full" data-testid="junior-hub">
        <div className="flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-6">
          <div className="flex flex-col items-center justify-center py-20 gap-3 text-muted-foreground">
            <UserCircle className="h-10 w-10 opacity-30" />
            <p className="text-sm font-medium">
              <Trans>Вас ще не додали до проєкту.</Trans>
            </p>
            <p className="text-xs">
              <Trans>Зв’яжіться з вашим HR, щоб він додав вас до проєкту.</Trans>
            </p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full" data-testid="junior-hub">
      <PageHeader>
        <div className="flex items-center justify-between">
          <div>
            {activeProject && (
              <p className="text-sm text-muted-foreground">{activeProject.companyName}</p>
            )}
          </div>
        </div>
      </PageHeader>

      <div className="flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-6">
        <div className="space-y-4">
          {/* Project switcher — only when >1 project */}
          {projects.length > 1 && (
            <ProjectSwitcher projects={projects} activeIdx={activeIdx} onSelect={setActiveIdx} />
          )}

          {activeProject && <HubCards project={activeProject} projectId={projectId!} />}
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// ProjectSwitcher — button group when >1 active project
// ---------------------------------------------------------------------------

function ProjectSwitcher({
  projects,
  activeIdx,
  onSelect,
}: {
  projects: ProjectDto[]
  activeIdx: number
  onSelect: (i: number) => void
}) {
  const { t } = useLingui()
  return (
    <div
      className="flex gap-2 flex-wrap"
      data-testid="project-switcher"
      role="group"
      aria-label={t`Вибір проєкту`}
    >
      {projects.slice(0, 2).map((p, i) => (
        <Button
          key={p.id}
          variant={i === activeIdx ? 'default' : 'outline'}
          size="sm"
          onClick={() => onSelect(i)}
          aria-pressed={i === activeIdx}
          className="transition-opacity duration-200"
        >
          {p.companyName}
        </Button>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------------------
// HubCards — round 4 bento (equal-height: stretch default + self-start left)
// ---------------------------------------------------------------------------

function HubCards({ project, projectId }: { project: ProjectDto; projectId: string }) {
  const { data: legend, isLoading: legendLoading } = useLegend(projectId, true)
  const { data: salaryMeta, isLoading: salaryMetaLoading } = useSalaryMeta()
  const { data: salaryTxs, isLoading: salaryTxsLoading } = useSalaryTransactions()
  const { data: hrContact, isLoading: hrLoading } = useHrContact(projectId)

  const salaryLoading = salaryMetaLoading || salaryTxsLoading

  return (
    // Round 4 equal-height strategy:
    //  - No items-start → default align-items: stretch
    //  - Left m.div: self-start → height = content (~551px), cards stay h-fit
    //  - Right m.div: flex flex-col → SalaryCard flex-1 fills grid row height
    // Structure: left 1/3 stack + right 2/3 salary + full-width credentials.
    <m.div
      className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4"
      variants={container}
      initial={false}
      animate="show"
      data-testid="junior-hub-bento"
    >
      {/* Left stack: self-start → h-fit cards, не растягиваются по высоте ряда */}
      <m.div variants={card} className="lg:col-span-1 flex flex-col gap-4 self-start">
        <ProjectInfoCard project={project} hrContact={hrContact ?? null} hrLoading={hrLoading} />
        <PersonaCard legend={legend ?? null} isLoading={legendLoading} />
      </m.div>

      {/* Right wide: flex flex-col → SalaryCard flex-1 = grid row height */}
      <m.div variants={card} className="lg:col-span-2 flex flex-col">
        <SalarySnapshotCard
          salaryMeta={salaryMeta ?? null}
          salaryTxs={salaryTxs ?? []}
          isLoading={salaryLoading}
          className="flex-1"
        />
      </m.div>

      {/* Bottom full-width: Пароли проекта — twoColumn for wide layout */}
      <m.div variants={card} className="col-span-full">
        <ProjectCredentialsSection projectId={projectId} canEdit={false} canAdd twoColumn />
      </m.div>
    </m.div>
  )
}

// ---------------------------------------------------------------------------
// ProjectInfoCard — project meta + embedded HrInline (no separate HrContactCard)
// ---------------------------------------------------------------------------

const PROJECT_STATUS_ACTIVE: MessageDescriptor = msg`Активний`
const PROJECT_STATUS_ARCHIVED: MessageDescriptor = msg`В архіві`

function ProjectInfoCard({
  project,
  hrContact,
  hrLoading,
}: {
  project: ProjectDto
  hrContact: HrContactDto | null
  hrLoading: boolean
}) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const isActive = !project.archivedAt
  const statusVariant = isActive ? ('status-active' as const) : ('status-closed' as const)

  return (
    <Card className="border-border/40 bg-card" data-testid="project-info-card">
      <CardHeader className="flex flex-row items-start gap-3 pb-3">
        <ProjectLogo
          documentId={project.logoDocumentId ?? null}
          externalUrl={project.logoExternalUrl ?? null}
          companyName={project.companyName}
          avatarClassName="h-10 w-10 shrink-0 rounded-md"
        />
        <div className="min-w-0">
          <CardTitle className="text-sm font-semibold leading-tight truncate">
            {project.companyName}
          </CardTitle>
          {project.domain && (
            <p className="text-xs text-muted-foreground mt-0.5 truncate">{project.domain}</p>
          )}
        </div>
      </CardHeader>
      <CardContent className="pt-0 space-y-3 text-sm">
        {/* Project meta rows */}
        <div className="space-y-2">
          {project.startDate && (
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground text-xs">{t`Старт`}</span>
              <span className="font-medium text-xs">
                {formatDate(project.startDate, locale, 'long')}
              </span>
            </div>
          )}
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground text-xs">{t`Статус`}</span>
            <Badge variant={statusVariant} className="text-xs">
              {isActive ? i18n._(PROJECT_STATUS_ACTIVE) : i18n._(PROJECT_STATUS_ARCHIVED)}
            </Badge>
          </div>
        </div>

        {/* HR contact — embedded, no separate Card */}
        <Separator className="opacity-30" />
        <section aria-label={t`Контакт HR`}>
          <HrInline hrContact={hrContact} isLoading={hrLoading} />
        </section>
      </CardContent>
    </Card>
  )
}

// ---------------------------------------------------------------------------
// HrInline — compact HR block inside ProjectInfoCard (not a separate Card)
// ---------------------------------------------------------------------------

function HrInline({
  hrContact,
  isLoading,
}: {
  hrContact: HrContactDto | null
  isLoading: boolean
}) {
  if (isLoading) {
    return (
      <div data-testid="hr-inline">
        <p className="text-xs text-muted-foreground mb-1">
          <Trans>Ваш HR</Trans>
        </p>
        <Skeleton className="h-4 w-32" />
      </div>
    )
  }

  const hasContact = hrContact?.displayName || hrContact?.telegram || hrContact?.phone

  return (
    <div data-testid="hr-inline">
      <p className="text-xs text-muted-foreground mb-1">
        <Trans>Ваш HR</Trans>
      </p>
      {!hasContact ? (
        <p className="text-xs text-muted-foreground/60 italic">
          <Trans>HR не призначений</Trans>
        </p>
      ) : (
        <div className="space-y-1.5">
          {hrContact?.displayName && (
            <div className="flex items-center gap-2">
              <Avatar className="h-8 w-8 shrink-0">
                <AvatarImage src={hrContact.avatarUrl ?? undefined} alt={hrContact.displayName} />
                <AvatarFallback className="text-xs">
                  {hrContact.displayName
                    .split(' ')
                    .map((n) => n[0])
                    .join('')
                    .slice(0, 2)
                    .toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <p className="text-sm font-medium">{hrContact.displayName}</p>
            </div>
          )}
          <div className="flex flex-wrap gap-3">
            {hrContact?.telegram && (
              <a
                href={`https://t.me/${hrContact.telegram.replace(/^@/, '')}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors min-h-[24px]"
              >
                <Send className="h-3 w-3 shrink-0" />
                {hrContact.telegram}
              </a>
            )}
            {hrContact?.phone && (
              <a
                href={`tel:${hrContact.phone}`}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors min-h-[24px]"
              >
                <Phone className="h-3 w-3 shrink-0" />
                {hrContact.phone}
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// PersonaCard — compact h-fit (round 3: no h-full, gap-3, avatar h-10)
// ---------------------------------------------------------------------------

interface PersonaCardProps {
  legend: { fullName?: string | null; presentedRole?: string | null } | null
  isLoading: boolean
}

function PersonaCard({ legend, isLoading }: PersonaCardProps) {
  const { t } = useLingui()
  const navigate = useNavigate()

  const fullName = legend?.fullName ?? null
  const presentedRole = legend?.presentedRole ?? null
  const initials = getInitials(fullName)

  if (isLoading) {
    return (
      <Card className="border-border/40 bg-card" data-testid="persona-card">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold">
            <Trans>Сеньйор проєкту</Trans>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex items-center gap-3">
          <Skeleton className="h-10 w-10 rounded-full shrink-0" />
          <div className="space-y-2 flex-1">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-3 w-24" />
          </div>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card className="border-border/40 bg-card" data-testid="persona-card">
      <CardHeader className="flex flex-row items-center justify-between pb-3">
        <CardTitle className="text-sm font-semibold">
          <Trans>Сеньйор проєкту</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          {/* h-10 (compact vs round2 h-12) per design spec */}
          <Avatar className="h-10 w-10 shrink-0">
            <AvatarFallback className="bg-yellow-subtle text-avatar-text font-bold text-sm">
              {initials}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <p
              className="font-semibold text-sm leading-tight truncate"
              data-testid="persona-fullname"
            >
              {fullName ?? '—'}
            </p>
            <p className="text-xs text-muted-foreground mt-0.5 truncate" data-testid="persona-role">
              {presentedRole ?? '—'}
            </p>
          </div>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="w-full gap-2"
          onClick={() => void navigate({ to: '/legend' })}
          data-testid="persona-open-legend-btn"
          aria-label={t`Відкрити легенду`}
        >
          <BookOpen className="h-3.5 w-3.5" />
          <Trans>Відкрити легенду</Trans>
        </Button>
      </CardContent>
    </Card>
  )
}

// ---------------------------------------------------------------------------
// SalarySnapshotCard — round 4: 3-zone layout, flex flex-col, text-4xl
// Zones: Rate (крупная ставка) / Payments (выплаты) / Summary (прижат к низу)
// «Все мои выплаты» link REMOVED per UT round 4 feedback.
// ---------------------------------------------------------------------------

interface SalarySnapshotCardProps {
  salaryMeta: SalaryMetaDto | null
  salaryTxs: TransactionDto[]
  isLoading: boolean
  className?: string
}

function SalarySnapshotCard({
  salaryMeta,
  salaryTxs,
  isLoading,
  className,
}: SalarySnapshotCardProps) {
  const { t } = useLingui()
  const locale = useLocale()
  const baseClass = 'border-border/40 bg-card flex flex-col'
  const cardClass = className ? `${baseClass} ${className}` : baseClass

  if (isLoading) {
    return (
      <Card className={cardClass} data-testid="salary-snapshot-card">
        <CardHeader className="pb-3 shrink-0">
          <CardTitle className="text-sm font-semibold">
            <Trans>Моя зарплата</Trans>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col flex-1 pt-0 gap-0">
          <Skeleton className="h-10 w-40 mb-4" />
          <Skeleton className="h-4 w-48" />
        </CardContent>
      </Card>
    )
  }

  const hasRate = salaryMeta?.monthlySalary != null
  const currency = salaryMeta?.salaryCurrency ?? 'USD'
  const amount = hasRate ? formatNumber(Number(salaryMeta!.monthlySalary), locale) : null

  return (
    <Card className={cardClass} data-testid="salary-snapshot-card">
      {/* Header — shrink-0 prevents compression when card grows via flex-1 */}
      <CardHeader className="flex flex-row items-center justify-between pb-3 shrink-0">
        <CardTitle className="text-sm font-semibold">
          <Trans>Моя зарплата</Trans>
        </CardTitle>
        <DollarSign className="h-4 w-4 text-muted-foreground" aria-hidden />
      </CardHeader>

      {/* CardContent: flex flex-col flex-1 → fills grid row height */}
      <CardContent className="flex flex-col flex-1 pt-0 gap-0">
        {/* Rate zone */}
        {hasRate ? (
          <div className="flex items-baseline gap-2 pb-1" data-testid="salary-rate-zone">
            <span
              className="text-4xl font-bold tabular-nums leading-none"
              data-testid="salary-rate-amount"
            >
              {amount}
            </span>
            <span className="text-base text-muted-foreground uppercase tracking-wide">
              {currency}
            </span>
            <span className="text-sm text-muted-foreground">
              <Trans>/ місяць</Trans>
            </span>
          </div>
        ) : (
          <div className="pb-1">
            <p className="text-sm text-muted-foreground/60 italic" data-testid="salary-no-rate">
              <Trans>Ставку не призначено</Trans>
            </p>
          </div>
        )}

        {/* Changed-at — directly under the rate (UT round 6: moved from bottom summary). */}
        {hasRate && (
          <p className="text-xs text-muted-foreground pb-1" data-testid="salary-changed-at">
            {salaryMeta?.changedAt != null
              ? t`Змінено ${formatDate(salaryMeta.changedAt, locale, 'long')}`
              : t`Ставку ще не змінювали`}
          </p>
        )}

        <Separator className="opacity-30 mb-4 shrink-0" />

        {/* Payments zone */}
        <div className="space-y-0" data-testid="salary-tx-list">
          <p className="text-xs text-muted-foreground uppercase tracking-wider mb-2">
            <Trans>Останні виплати</Trans>
          </p>
          {salaryTxs.length === 0 ? (
            <p className="text-xs text-muted-foreground/60 italic py-2">
              <Trans>Виплат ще не було</Trans>
            </p>
          ) : (
            salaryTxs.map((tx) => {
              const isPaid = tx.status === 'PAID' || tx.status === 'VALIDATED'
              const txVariant = isPaid ? ('paid' as const) : ('pending' as const)
              // COPY-H-proj-6: `salaryMonth` ("2026-04") is parsed into a date
              // and formatted with the SAME function as the `createdAt`
              // fallback, so both branches of this ternary go through the
              // locale together instead of one staying a bare string.
              const label = formatDate(
                tx.salaryMonth ? `${tx.salaryMonth}-01` : tx.createdAt,
                locale,
                'monthYear',
              )
              return (
                <div
                  key={tx.id}
                  className="flex items-center justify-between py-2.5 border-b border-border/20 last:border-0"
                  data-testid="salary-tx-row"
                >
                  <span className="text-sm text-muted-foreground capitalize">{label}</span>
                  <div className="flex items-center gap-3">
                    <span className="tabular-nums text-sm font-medium">
                      {formatNumber(Number(tx.amount), locale)} {tx.currency}
                    </span>
                    <Badge variant={txVariant} className="text-xs min-w-[72px] justify-center">
                      {isPaid ? t`Виплачено` : t`Очікування`}
                    </Badge>
                  </div>
                </div>
              )
            })
          )}
        </div>

        {/* Spacer — fills remaining height so the card matches the left column (equal-height). */}
        <div className="flex-1" />
      </CardContent>
    </Card>
  )
}
