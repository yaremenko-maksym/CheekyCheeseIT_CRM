import { Trans, useLingui } from '@lingui/react/macro'
import { Archive, Ellipsis, Pencil } from 'lucide-react'
import type { ProjectDetailDto, Role } from '@crm/shared'
import { formatNumber } from '@crm/shared'
import { type ExchangeRates, fmtUsd } from '@/routes/_authenticated/finance/constants'
import { cn } from '@/lib/utils'
import { PROJECT_HEADING_ID } from './constants'
import { useDeviceClass } from '@/hooks/use-device-class'
import { type UnarchiveCascadeEntity } from '@/hooks/use-archive'
import { useLocale } from '@/lib/i18n'
import { getInitialsBySpaceSplit } from '@/lib/initials'
import { ProjectLogo } from '@/components/projects/ProjectLogo'
import { ProjectStatusBadge } from '@/components/projects/ProjectStatusBadge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ProjectPill } from './components/ProjectMarks'
import { ProjectHeaderApprovalNote } from './ProjectApprovalBanners'
import { ProjectUnarchiveHeaderButton } from './ProjectUnarchive'

export interface ProjectHeroProps {
  project: ProjectDetailDto
  viewerId: string | undefined
  /** Gates the drop mark. */
  viewerRole: Role | undefined
  /** Today's exchange rates (page-owned query); undefined until loaded. */
  rates: ExchangeRates | undefined
  /** RBAC flags computed by the page (`useProjectPermissions`), passed through unchanged. */
  canArchive: boolean
  canOpenEdit: boolean
  onEdit: () => void
  onArchive: () => void
  onCascadeRequired: (entities: UnarchiveCascadeEntity[]) => void
}

/** Edit and archive: two buttons where there is a mouse and room, one 44 px menu below that. */
function Actions({
  canOpenEdit,
  canArchive,
  onEdit,
  onArchive,
}: Pick<ProjectHeroProps, 'canOpenEdit' | 'canArchive' | 'onEdit' | 'onArchive'>) {
  const { t } = useLingui()
  const desk = useDeviceClass() === 'desktop'
  if (!canOpenEdit && !canArchive) return null
  if (desk) {
    return (
      <>
        {canOpenEdit ? (
          <Button
            type="button"
            variant="secondary"
            className="h-11 lg:pointer-fine:h-9"
            onClick={onEdit}
            data-testid="project-edit-button"
          >
            <Pencil aria-hidden className="size-4" />
            <Trans>Редагувати</Trans>
          </Button>
        ) : null}
        {canArchive ? (
          <Button
            type="button"
            variant="ghost"
            className="h-11 lg:pointer-fine:h-9"
            onClick={onArchive}
            data-testid="project-archive-button"
          >
            <Archive aria-hidden className="size-4" />
            <Trans>Архівувати</Trans>
          </Button>
        ) : null}
      </>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="-mr-2 size-11"
          aria-label={t`Дії з проєктом`}
          data-testid="project-actions"
        >
          <Ellipsis aria-hidden className="size-5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        {canOpenEdit ? (
          <DropdownMenuItem
            className="min-h-11 text-base"
            onSelect={onEdit}
            data-testid="project-edit-button"
          >
            <Pencil aria-hidden />
            <Trans>Редагувати</Trans>
          </DropdownMenuItem>
        ) : null}
        {canArchive ? (
          <DropdownMenuItem
            className="min-h-11 text-base"
            onSelect={onArchive}
            data-testid="project-archive-button"
          >
            <Archive aria-hidden />
            <Trans>Архівувати</Trans>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Whose project this is, its state and rate, and what may be done with it. The same on every tab. */
export function ProjectHero({
  project,
  viewerId,
  viewerRole,
  rates,
  canArchive,
  canOpenEdit,
  onEdit,
  onArchive,
  onCascadeRequired,
}: ProjectHeroProps) {
  const locale = useLocale()
  const { rate, currency } = project
  return (
    <header
      data-testid="project-identity"
      className="flex items-start gap-3.5 pb-1 max-lg:flex-wrap"
    >
      <ProjectLogo
        documentId={project.logoDocumentId}
        externalUrl={project.logoExternalUrl}
        companyName={project.companyName}
        fallback={getInitialsBySpaceSplit(project.companyName)}
        avatarClassName="size-14 shrink-0 rounded-[14px] border border-border bg-surface *:rounded-[inherit] *:bg-surface"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h1
          id={PROJECT_HEADING_ID}
          tabIndex={-1}
          className="text-[22px] font-bold leading-7 outline-none wrap-anywhere"
        >
          {project.companyName}
        </h1>
        <p className="text-[17px] font-medium leading-6 wrap-anywhere">{project.name}</p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <ProjectStatusBadge project={project} />
          {/* Only ADMIN and HR may know that there is a drop behind the project. */}
          {project.dropId !== null && (viewerRole === 'ADMIN' || viewerRole === 'HR') ? (
            <ProjectPill testId="project-drop-badge">
              <Trans>З дропом</Trans>
            </ProjectPill>
          ) : null}
          {/* A JUNIOR gets no rate: the API sends null. */}
          {rate !== null && currency !== null ? (
            <span
              data-testid="project-rate"
              className="text-[13px] leading-[18px] tabular-nums text-muted-foreground"
            >
              {formatNumber(rate, locale)} {currency}
              {rates && currency !== 'USD' && currency !== 'USDT' ? (
                <> ≈ {fmtUsd(rate, currency, rates)}</>
              ) : null}
            </span>
          ) : null}
        </div>
        <ProjectHeaderApprovalNote project={project} viewerId={viewerId} />
      </div>
      {/* «Відновити» is wide: below the desktop it takes a line of its own, not the room of the name. */}
      <div
        data-testid="project-hero-actions"
        className={cn(
          // Stryker disable next-line StringLiteral: presentational classes; the E2E measures the row
          'flex shrink-0 items-center gap-2',
          project.archivedAt && 'max-lg:basis-full empty:hidden',
        )}
      >
        {project.archivedAt ? (
          canArchive ? (
            <ProjectUnarchiveHeaderButton
              projectId={project.id}
              onCascadeRequired={onCascadeRequired}
            />
          ) : null
        ) : (
          <Actions
            canOpenEdit={canOpenEdit}
            canArchive={canArchive}
            onEdit={onEdit}
            onArchive={onArchive}
          />
        )}
      </div>
    </header>
  )
}
