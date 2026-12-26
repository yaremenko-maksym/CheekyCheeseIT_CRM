import { useRef } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { Archive, Ellipsis, Pencil } from 'lucide-react'
import type { ProjectDetailDto, Role } from '@crm/shared'
import { formatNumber } from '@crm/shared'
import { type ExchangeRates, fmtUsd } from '@/routes/_authenticated/finance/constants'
import { cn } from '@/lib/utils'
import { PROJECT_HEADING_ID } from './constants'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useChangeGuard } from '@/hooks/use-press-guard'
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
  const trigger = useRef<HTMLButtonElement>(null)
  /** What the menu opens once it has closed: a form takes the focus, and gives it back to the menu. */
  const chosen = useRef<(() => void) | null>(null)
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
          ref={trigger}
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
      <DropdownMenuContent
        align="end"
        className="min-w-52"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          trigger.current?.focus()
          chosen.current?.()
          chosen.current = null
        }}
      >
        {canOpenEdit ? (
          <DropdownMenuItem
            className="min-h-11 text-base"
            onSelect={() => (chosen.current = onEdit)}
            data-testid="project-edit-button"
          >
            <Pencil aria-hidden />
            <Trans>Редагувати</Trans>
          </DropdownMenuItem>
        ) : null}
        {canArchive ? (
          <DropdownMenuItem
            className="min-h-11 text-base"
            onSelect={() => (chosen.current = onArchive)}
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
  const archived = Boolean(project.archivedAt)
  // The buttons of the other state come to the place of the pressed one.
  const guard = useChangeGuard(archived)
  return (
    <header
      data-testid="project-identity"
      className="grid grid-cols-[56px_minmax(0,1fr)_auto] items-start gap-x-3.5 pb-1"
    >
      {/* On a phone the company is the large title of the page, over the full width. */}
      <h1
        id={PROJECT_HEADING_ID}
        tabIndex={-1}
        className="col-span-3 pb-2 text-[28px] font-bold leading-9 outline-none wrap-anywhere sm:col-span-1 sm:col-start-2 sm:row-start-1 sm:pb-1 sm:text-[22px] sm:leading-7"
      >
        {project.companyName}
      </h1>
      <div className="col-start-1 max-[360px]:row-start-3 sm:row-span-2 sm:row-start-1">
        <ProjectLogo
          documentId={project.logoDocumentId}
          externalUrl={project.logoExternalUrl}
          companyName={project.companyName}
          fallback={getInitialsBySpaceSplit(project.companyName)}
          avatarClassName="size-14 shrink-0 rounded-[14px] border border-border bg-surface *:rounded-[inherit] *:bg-surface"
        />
      </div>
      {/* On the narrowest phones the name takes a line of its own: beside the logo and the menu a long
          word would break. */}
      <div className="col-start-2 flex min-w-0 flex-col gap-1 max-[360px]:contents">
        <p className="text-[17px] font-medium leading-6 wrap-anywhere max-[360px]:col-span-3 max-[360px]:row-start-2 max-[360px]:pb-2">
          {project.name}
        </p>
        <div className="flex min-w-0 flex-col gap-1 max-[360px]:col-start-2 max-[360px]:row-start-3">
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
      </div>
      {/* «Відновити» is wide: below the desktop it takes a line of its own, not the room of the name. */}
      <div
        {...guard}
        data-testid="project-hero-actions"
        className={cn(
          // Stryker disable next-line StringLiteral: presentational classes; the E2E measures the row
          'col-start-3 row-start-2 flex items-center gap-2 max-[360px]:row-start-3 sm:row-span-2 sm:row-start-1',
          archived &&
            'max-lg:col-span-3 max-lg:col-start-1 max-lg:row-start-3 max-lg:pt-3 max-[360px]:row-start-4! empty:hidden',
        )}
      >
        {archived ? (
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
