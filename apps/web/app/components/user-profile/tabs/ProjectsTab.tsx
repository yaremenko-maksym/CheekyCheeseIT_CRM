import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Trans } from '@lingui/react/macro'
import { formatDate } from '@crm/shared'
import { ProjectLogo } from '@/components/projects/ProjectLogo'
import { Badge } from '@/components/ui/badge'
import { api } from '@/lib/axios'
import { formatAmount } from '@/lib/format-amount'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { RecordList, RecordSection, ROW_LINK } from '../RecordSection'
import { SectionEmpty, SectionFailed, SectionRowsSkeleton } from '../ProfileStates'

interface ProjectListItem {
  id: string
  name: string
  companyName: string
  archivedAt: string | null
  startDate: string
  logoDocumentId: string | null
  logoExternalUrl: string | null
  rate: number
  currency: string
  domain: string | null
}

export function ProjectsTab({ userId, role }: { userId: string; role: string }) {
  const query = useQuery({
    queryKey: ['user-projects', userId],
    queryFn: () => api.get<ProjectListItem[]>(`/projects?userId=${userId}`).then((r) => r.data),
    staleTime: 30_000,
  })
  if (query.isLoading) return <SectionRowsSkeleton />
  if (!query.data) return <SectionFailed query={query} />

  const active = query.data.filter((p) => p.archivedAt === null)
  const archived = query.data.filter((p) => p.archivedAt !== null)

  // A JUNIOR is on one project at a time, and his history is not shown.
  if (role === 'JUNIOR') {
    return (
      <RecordSection title={<Trans>Поточний проєкт</Trans>}>
        <Projects list={active.slice(0, 1)}>
          <Trans>Зараз не призначено на проєкт</Trans>
        </Projects>
      </RecordSection>
    )
  }
  return (
    <div className="space-y-4">
      <RecordSection title={<Trans>Активні ({active.length})</Trans>}>
        <Projects list={active}>
          <Trans>Немає активних проєктів</Trans>
        </Projects>
      </RecordSection>
      <RecordSection title={<Trans>Історія ({archived.length})</Trans>}>
        <Projects list={archived}>
          <Trans>Немає завершених проєктів</Trans>
        </Projects>
      </RecordSection>
    </div>
  )
}

/** `children`: what stands in for no projects. */
function Projects({ list, children }: { list: ProjectListItem[]; children: React.ReactNode }) {
  if (list.length === 0) return <SectionEmpty>{children}</SectionEmpty>
  return (
    <RecordList>
      {list.map((p) => (
        <ProjectRow key={p.id} p={p} />
      ))}
    </RecordList>
  )
}

function ProjectRow({ p }: { p: ProjectListItem }) {
  const locale = useLocale()
  const about = [p.companyName, p.domain].filter(Boolean).join(', ')
  const from = formatDate(p.startDate, locale, 'short')
  return (
    <li>
      <Link to="/projects/$projectId" params={{ projectId: p.id }} className={ROW_LINK}>
        <ProjectLogo
          documentId={p.logoDocumentId}
          externalUrl={p.logoExternalUrl}
          companyName={p.name}
          avatarClassName="h-10 w-10 shrink-0 [&_[data-slot=avatar-fallback]]:text-xs"
        />
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <p className="text-base leading-[22px]">{p.name}</p>
          <p className="text-[13px] leading-5 text-muted-foreground">{about}</p>
          <p className="text-[13px] leading-5 text-muted-foreground tabular-nums">
            {p.archivedAt ? (
              <Trans>
                {from} – {formatDate(p.archivedAt, locale, 'short')}
              </Trans>
            ) : (
              <Trans>з {from}</Trans>
            )}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <p className="text-[15px] leading-5 whitespace-nowrap tabular-nums">
            {formatAmount(p.rate, p.currency)}
          </p>
          <Badge
            variant="outline"
            className={cn(
              // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
              'text-xs',
              !p.archivedAt && 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400',
            )}
          >
            {p.archivedAt ? <Trans>В архіві</Trans> : <Trans>Активний</Trans>}
          </Badge>
        </div>
      </Link>
    </li>
  )
}
