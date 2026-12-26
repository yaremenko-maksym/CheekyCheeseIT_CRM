import { useState, type ReactNode } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { UserProfileDto, ViewPermissions } from '@crm/shared'
import { pendingShareAudience } from '@/components/pending-share/cancel-pending-share'
import { SeniorAvailabilitySection } from '@/components/senior-availability/SeniorAvailabilitySection'
import { useAuth } from '@/context/auth'
import { useLocale } from '@/lib/i18n'
import { AdminNoteDialog } from '../admin-actions/AdminNoteDialog'
import { LanguageSection } from '../LanguageSection'
import { ProfileCredentialsSection } from '../ProfileCredentialsSection'
import { RecordSection, SectionAction } from '../RecordSection'
import { SectionEdit } from '../SectionEdit'
import { DropRequisites, RequisitesMissingBanner } from './DropRequisites'
import { AccountFields, ContactFields, MoneyFields, WorkFields } from './OverviewRecord'
import { PendingBaseShareBanner } from './PendingBaseShareBanner'

export interface OverviewTabProps {
  user: UserProfileDto
  data: Record<string, unknown>
  permissions: ViewPermissions
  mode: 'self' | 'view'
  onGoToTab?: (tab: string) => void
  /** Closes the overview on a phone and a tablet: the list of the other sections. */
  children?: ReactNode
}

interface OverviewData {
  adminNote?: string | null
  tosAcceptedAt?: string | null
  tosVersion?: number | null
}

/** The first section of a profile. What stands in it follows `permissions` and who looks. */
export function OverviewTab({
  user,
  mode,
  data,
  permissions,
  onGoToTab,
  children,
}: OverviewTabProps) {
  const locale = useLocale()
  const { user: me } = useAuth()
  const overview = (data.overview ?? {}) as OverviewData
  const self = mode === 'self'
  const ownDrop = self && user.role === 'DROP'
  const goToRequisites = () => onGoToTab?.('requisites')
  // Asked by person, not by route: a senior may open himself by a link to `/profile/$userId`.
  const showsPendingBanner = pendingShareAudience(me?.id, user.pendingSeniorShare) === 'approver'
  // The API answers `null` both for "not accepted" and for "not yours to know", so the row is drawn
  // only for those it tells: an ADMIN, and the owner unless he is a JUNIOR.
  const knowsTerms =
    overview.tosAcceptedAt !== undefined &&
    (me?.role === 'ADMIN' || (me?.id === user.id && user.role !== 'JUNIOR'))

  return (
    <div className="space-y-4">
      {ownDrop && user.paymentMethod === null && (
        <RequisitesMissingBanner onGoToRequisites={goToRequisites} />
      )}
      {showsPendingBanner && user.pendingSeniorShare && (
        <PendingBaseShareBanner
          userId={user.id}
          currentPercent={user.seniorSharePercent}
          pending={user.pendingSeniorShare}
        />
      )}

      <ContactFields
        user={user}
        action={self && <SectionEdit user={user} group="contacts" self />}
      />
      <MoneyFields
        user={user}
        permissions={permissions}
        showsPendingBanner={showsPendingBanner}
        action={
          !self &&
          !user.archivedAt &&
          permissions.actions.includes('change-salary') && <SectionEdit user={user} group="money" />
        }
      />
      {ownDrop && user.paymentMethod !== null && (
        <DropRequisites user={user} onGoToRequisites={goToRequisites} />
      )}
      <WorkFields
        user={user}
        permissions={permissions}
        action={
          (self || (!user.archivedAt && permissions.actions.includes('edit-profile'))) && (
            <SectionEdit user={user} group="work" self={self} />
          )
        }
      />

      {user.role === 'JUNIOR' && permissions.fields.projectCredentials === true && (
        <ProfileCredentialsSection userId={user.id} readOnly={!!user.archivedAt} />
      )}

      {/* The senior and an ADMIN set it; a MANAGER reads it and sets it only for a senior who is
          exclusively his (`contractWrite` is that flag). HR reads it on the queue card only. */}
      {user.role === 'SENIOR' &&
        user.archivedAt === null &&
        (self || me?.role === 'ADMIN' || me?.role === 'MANAGER') && (
          <SeniorAvailabilitySection
            userId={user.id}
            canEdit={me?.role !== 'MANAGER' || permissions.fields.contractWrite === true}
          />
        )}

      {permissions.actions.includes('set-note') && (
        <AdminNote
          userId={user.id}
          note={overview.adminNote ?? null}
          readOnly={!!user.archivedAt}
        />
      )}

      <AccountFields
        user={user}
        // An ADMIN does not see his own registration date, as before.
        showCreatedAt={
          permissions.fields.registrationDate !== false && !(self && user.role === 'ADMIN')
        }
        tos={
          knowsTerms
            ? { acceptedAt: overview.tosAcceptedAt ?? null, version: overview.tosVersion ?? null }
            : undefined
        }
      />

      {self && <LanguageSection current={locale} />}
      {children}
    </div>
  )
}

/** Present in the actions only for an ADMIN who looks at someone else. */
function AdminNote({
  userId,
  note,
  readOnly,
}: {
  userId: string
  note: string | null
  readOnly: boolean
}) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  return (
    <RecordSection
      title={<Trans>Нотатка адміністратора</Trans>}
      testId="profile-admin-note"
      action={
        !readOnly && (
          <SectionAction
            onClick={() => setOpen(true)}
            label={note ? t`Змінити нотатку` : t`Додати нотатку`}
          >
            {note ? <Trans>Змінити</Trans> : <Trans>Додати</Trans>}
          </SectionAction>
        )
      }
    >
      <p className="rounded-xl border border-border bg-card px-4 py-3 text-base leading-[22px] [overflow-wrap:anywhere] whitespace-pre-wrap sm:rounded-none sm:border-x-0 sm:border-b-0 sm:bg-transparent sm:px-0 sm:text-[15px] sm:leading-5">
        {note || (
          <span className="text-muted-foreground">
            <Trans>Не вказано</Trans>
          </span>
        )}
      </p>
      {open && (
        <AdminNoteDialog userId={userId} currentNote={note} onClose={() => setOpen(false)} />
      )}
    </RecordSection>
  )
}
