import { Trans, useLingui } from '@lingui/react/macro'
import type { ProjectDetailDto, Role } from '@crm/shared'
import { formatDate, formatNumber } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { ProjectLegendSection } from '@/components/projects/ProjectLegendSection'
import { ProjectCredentialsSection } from '@/components/projects/ProjectCredentialsSection'
import { ClampedText } from './components/ClampedText'
import { ProjectDropShareInfo, ProjectShareInfo } from './components/ProjectShares'
import { InfoRow, NotSet, Section } from './components/Section'
import { EDIT_FIELD_LABEL_MESSAGES, PAYMENT_TYPE_MESSAGES } from './constants'

export interface ProjectOverviewTabProps {
  project: ProjectDetailDto
  viewerId: string | undefined
  viewerRole: Role | undefined
  /** RBAC flags computed by the page (`useProjectPermissions`), passed through unchanged. */
  canSeeProjectFinance: boolean
  canEditOverride: boolean
  canAccessLegend: boolean
  canManageCredentials: boolean
}

/** What the project is: its facts, the shares in it, notes, the legend and the passwords. */
export function ProjectOverviewTab({
  project,
  viewerId,
  viewerRole,
  canSeeProjectFinance,
  canEditOverride,
  canAccessLegend,
  canManageCredentials,
}: ProjectOverviewTabProps) {
  const { i18n } = useLingui()
  const locale = useLocale()
  const notes = project.notesGeneral?.trim()
  return (
    <>
      <Section testId="project-details" title={<Trans>Деталі проєкту</Trans>}>
        <dl>
          <InfoRow label={<Trans>Компанія</Trans>}>{project.companyName}</InfoRow>
          {project.rate !== null && project.currency !== null ? (
            <InfoRow label={<Trans>Ставка</Trans>}>
              <span className="tabular-nums">
                {formatNumber(project.rate, locale)} {project.currency}
              </span>
            </InfoRow>
          ) : null}
          {/* The API masks it for a JUNIOR; the row itself is left out as well. */}
          {viewerRole === 'JUNIOR' ? null : (
            <InfoRow label={i18n._(EDIT_FIELD_LABEL_MESSAGES.paymentType)}>
              {project.paymentType ? (
                i18n._(PAYMENT_TYPE_MESSAGES[project.paymentType])
              ) : (
                <NotSet />
              )}
            </InfoRow>
          )}
          <InfoRow label={<Trans>Старт</Trans>}>
            <span className="tabular-nums">{formatDate(project.startDate, locale, 'short')}</span>
          </InfoRow>
          {project.archivedAt ? (
            <InfoRow label={<Trans>В архіві з</Trans>}>
              <span className="tabular-nums">
                {formatDate(project.archivedAt, locale, 'short')}
              </span>
            </InfoRow>
          ) : null}
          <InfoRow label={<Trans>Домен</Trans>}>{project.domain}</InfoRow>
          {(['techStack', 'teamSize', 'benefits', 'salaryReview', 'corpTech'] as const).map(
            (field) => (
              <InfoRow key={field} label={i18n._(EDIT_FIELD_LABEL_MESSAGES[field])}>
                {project[field] || <NotSet />}
              </InfoRow>
            ),
          )}
        </dl>
      </Section>

      {canSeeProjectFinance ? (
        <Section testId="project-shares" title={<Trans>Частки</Trans>}>
          <dl>
            <InfoRow
              label={<Trans>Частка сеньйора</Trans>}
              stacked={Boolean(project.pendingSeniorShare)}
            >
              <ProjectShareInfo
                project={project}
                canCancelPendingShare={canEditOverride}
                viewerId={viewerId}
              />
            </InfoRow>
            {project.dropId === null ? null : (
              <InfoRow label={<Trans>Частка дропа</Trans>}>
                <ProjectDropShareInfo project={project} />
              </InfoRow>
            )}
          </dl>
        </Section>
      ) : null}

      <Section testId="project-notes" title={<Trans>Загальні нотатки</Trans>}>
        {notes ? (
          <ClampedText text={notes} testId="project-notes-text" />
        ) : (
          <p className="pb-3 text-[15px] leading-5">
            <NotSet />
          </p>
        )}
      </Section>

      {/* The subject of a legend (the senior, the drop) never gets it: `canAccessLegend`. */}
      <ProjectLegendSection projectId={project.id} canAccess={canAccessLegend} />
      {canManageCredentials ? <ProjectCredentialsSection projectId={project.id} canEdit /> : null}
    </>
  )
}
