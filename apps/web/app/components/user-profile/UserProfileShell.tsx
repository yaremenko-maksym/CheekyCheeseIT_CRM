import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import { ChevronLeft, UsersRound } from 'lucide-react'
import type { UserWithPermissionsResponse } from '@crm/shared'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { RejoinTeamDialog } from '@/components/users/RejoinTeamDialog'
import { useAuth } from '@/context/auth'
import { useOnboardingGate } from '@/context/onboarding'
import { useActiveTeam } from '@/hooks/use-active-team'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useLeaveGuard } from '@/hooks/use-leave-guard'
import { useOnline } from '@/hooks/use-online'
import { useRoutePending } from '@/hooks/use-route-pending'
import { useMe, useUser } from '@/hooks/use-user-profile'
import { getAxiosStatus } from '@/lib/axios-utils'
import { UserWriteBanners } from '@/components/users/UserWriteBanners'
import { cn } from '@/lib/utils'
import { AdminActionsMenu } from './admin-actions/AdminActionsMenu'
import { ContractTab } from './contract/ContractTab'
import { ProfileIdentity, ProfileIdentitySkeleton } from './ProfileIdentity'
import { ProfileSectionNav } from './ProfileSectionNav'
import {
  OverviewSkeleton,
  ProfileLoadFailed,
  ProfileNoAccess,
  ProfileNotFound,
  ProfileOffline,
  StaleNotice,
} from './ProfileStates'
import { sectionLabel, visibleSections, type ProfileSection } from './profile-sections'
import { ResumeTab } from './resume/ResumeTab'
import { DocumentsTab } from './tabs/DocumentsTab'
import { FinanceTab } from './tabs/FinanceTab'
import { InterviewsTab } from './tabs/InterviewsTab'
import { NotificationSettingsTab } from './tabs/NotificationSettingsTab'
import { OverviewTab } from './tabs/OverviewTab'
import { ProjectsTab } from './tabs/ProjectsTab'
import { RequisitesTab } from './tabs/RequisitesTab'
import { TeamTab } from './tabs/TeamTab'

const AvatarUploadDialog = lazy(() =>
  import('./AvatarUploadDialog').then((mod) => ({ default: mod.AvatarUploadDialog })),
)

export interface UserProfileShellProps {
  mode: 'self' | 'view'
  userId: string
  tab: string
  onTabChange: (tab: string) => void
}

/**
 * A profile is a record page (`docs/design/screens/profiles/profiles.md`): whose record it is, the
 * list of its sections, and the one that is open. At desktop all three stand side by side; on a
 * phone and a tablet the overview is the page, and the other sections open from its end.
 */
export function UserProfileShell({ mode, userId, tab, onTabChange }: UserProfileShellProps) {
  const { user: viewer } = useAuth()
  const self = mode === 'self'
  // Before the onboarding is done `/users/me` is a 403, and the layout sends the person there. A
  // failed status still asks.
  const onboarding = useOnboardingGate()
  const meAllowed = onboarding.isComplete || onboarding.isError
  const meQuery = useMe(self && meAllowed)
  const userQuery = useUser(userId, !self)
  const query = self ? meQuery : userQuery
  const { data } = query
  const online = useOnline()
  // The query forgets its error while it asks again; the notice stays, its button says it is busy.
  const [retrying, setRetrying] = useState(false)
  const retry = () => {
    setRetrying(true)
    void query.refetch().finally(() => setRetrying(false))
  }
  const navigate = useNavigate()

  const status = query.isError ? getAxiosStatus(query.error) : undefined
  // A DROP who opens someone outside his teams goes to the dashboard, without a notice on the way.
  const sentHome = !self && viewer?.role === 'DROP' && status === 403
  useEffect(() => {
    if (sentHome) void navigate({ to: '/', replace: true })
  }, [sentHome, navigate])

  // Not `isPending`: with no connection the request waits, and the page says so.
  const { pending, showSkeleton } = useRoutePending(
    (query.isLoading && !retrying) || (self && !meAllowed),
  )

  if (sentHome) return null
  // Over a cached profile too: whoever lost access must not go on reading it, or act on it.
  if (!pending && status === 403) return <ProfileNoAccess />
  if (!pending && status === 404) return <ProfileNotFound />
  if (!pending && !data) {
    if (query.isSuccess) return <ProfileNotFound />
    return <ProfileLoadFailed online={online} retrying={retrying} onRetry={retry} />
  }
  if (pending || !data) return <ProfileLoading shown={showSkeleton} self={self} />
  if (visibleSections(data.permissions.tabs, self, data.user.role).length === 0)
    return <ProfileNoAccess />

  return (
    <LoadedProfile
      key={userId}
      profile={data}
      self={self}
      userId={userId}
      tab={tab}
      onTabChange={onTabChange}
      online={online}
      stale={query.isError ? query : null}
    />
  )
}

// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const PAGE = 'h-full min-h-0 overflow-y-auto px-4 pt-3 pb-8 sm:px-6 lg:pt-5'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const COLUMNS = 'mt-2 lg:mt-6 lg:grid lg:grid-cols-[200px_minmax(0,720px)] lg:gap-10'
/** The contract and the résumé are working tools with a preview beside them, not a text to read. */
const TOOLS: readonly ProfileSection[] = ['contract', 'resume']

function ProfileLoading({ shown, self }: { shown: boolean; self: boolean }) {
  const { t } = useLingui()
  // For a wait nobody notices nothing is drawn, and nothing is read out.
  if (!shown) return <div className={PAGE} />
  return (
    <div className={PAGE} role="status" aria-label={t`Завантажуємо профіль`}>
      <ProfileIdentitySkeleton />
      <div className={COLUMNS}>
        <div aria-hidden className="hidden space-y-0.5 lg:block">
          {
            // Stryker disable next-line ObjectLiteral,ArrowFunction: a hidden placeholder, only its shape
            Array.from({ length: self ? 3 : 6 }, (_, row) => (
              <div key={row} className="flex h-10 items-center gap-3 px-3">
                <Skeleton className="size-[18px]" />
                <Skeleton className="h-4 w-24" />
              </div>
            ))
          }
        </div>
        <OverviewSkeleton />
      </div>
    </div>
  )
}

function LoadedProfile({
  profile,
  self,
  userId,
  tab,
  onTabChange,
  online,
  stale,
}: {
  profile: UserWithPermissionsResponse
  self: boolean
  userId: string
  tab: string
  onTabChange: (tab: string) => void
  online: boolean
  /** The last refresh failed: what is shown is older. */
  stale: { refetch: () => Promise<unknown> } | null
}) {
  const { i18n } = useLingui()
  const { user: viewer } = useAuth()
  const { user, permissions } = profile
  const aside = useDeviceClass() === 'desktop'
  const sections = visibleSections(permissions.tabs, self, user.role)
  const active: ProfileSection = sections.find((one) => one === tab) ?? sections[0]!
  // A pushed section of the phone and the tablet: it has the page to itself.
  const pushed = !aside && active !== 'overview' && sections.includes('overview')
  const label = i18n._(sectionLabel(active, user.role))

  const [avatarOpen, setAvatarOpen] = useState(false)
  // These two edit in place without autosave: leaving one with changes asks first, whichever way.
  const [dirtyIn, setDirtyIn] = useState<ProfileSection | null>(null)
  // The same, known at once: a press on another section can come before the next render.
  const dirtyNow = useRef<ProfileSection | null>(null)
  const [onDirty] = useState(() => {
    const of = (section: ProfileSection) => (dirty: boolean) => {
      dirtyNow.current = dirty ? section : null
      setDirtyIn(dirtyNow.current)
    }
    return { contract: of('contract'), resume: of('resume') }
  })
  const leaving = useLeaveGuard(dirtyIn === active, true, () => dirtyNow.current === active)

  // A section that takes the page over says so: from its top, with the focus on its title. The way
  // back leads to the row it was opened from.
  const page = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const shown = useRef(active)
  useEffect(() => {
    if (shown.current === active) return
    const from = shown.current
    shown.current = active
    page.current!.scrollTo({ top: 0 })
    if (pushed) title.current!.focus({ preventScroll: true })
    else if (!aside) page.current!.querySelector<HTMLElement>(`[data-section="${from}"]`)?.focus()
  }, [active, pushed, aside])

  const nav = (
    <ProfileSectionNav
      sections={sections}
      active={active}
      target={user.role}
      boardOf={user.role === 'SENIOR' ? user.id : undefined}
      aside={aside}
      onOpen={onTabChange}
    />
  )

  return (
    <div
      ref={page}
      tabIndex={-1}
      className={cn(PAGE, 'outline-none')}
      data-testid="profile-page"
      data-focus-holder
    >
      {!online ? <ProfileOffline /> : stale && <StaleNotice query={stale} />}
      <UserWriteBanners
        of={userId}
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        className="mb-3"
      />
      {/* Hidden, not taken away: the menu keeps its open form when a rotation changes the layout. */}
      <div className={cn(pushed && 'hidden')} data-testid="profile-identity">
        <ProfileIdentity
          user={user}
          onAvatarClick={self ? () => setAvatarOpen(true) : undefined}
          actions={
            permissions.actions.length > 0 && (
              <AdminActionsMenu userId={userId} user={user} actions={permissions.actions} />
            )
          }
        />
        {self && user.role === 'SENIOR' && <TeamlessBanner />}
      </div>
      {pushed && (
        <div>
          <Button
            variant="link"
            className="-ml-3 h-11 gap-1 px-2 text-[15px]"
            onClick={() => onTabChange('overview')}
          >
            <ChevronLeft className="size-5" aria-hidden />
            {i18n._(sectionLabel('overview', user.role))}
          </Button>
          <h1
            ref={title}
            tabIndex={-1}
            className="text-xl leading-7 font-semibold focus-visible:outline-none"
          >
            {label}
          </h1>
          <p className="text-[13px] leading-5 [overflow-wrap:anywhere] text-muted-foreground">
            {user.displayName}
          </p>
        </div>
      )}

      <div
        className={cn(
          COLUMNS,
          // Stryker disable next-line ConditionalExpression,LogicalOperator,StringLiteral: layout only; happy-dom computes no layout
          pushed && 'mt-4',
          TOOLS.includes(active) && 'lg:grid-cols-[200px_minmax(0,1fr)]',
        )}
      >
        {aside && nav}
        {/* One place in the tree at every width, so a rotation neither remounts it nor asks again. */}
        <section aria-label={label} className="@container min-w-0">
          {active === 'overview' && (
            <OverviewTab
              user={user}
              data={profile.data as Record<string, unknown>}
              permissions={permissions}
              mode={self ? 'self' : 'view'}
              onGoToTab={onTabChange}
            >
              {!aside && nav}
            </OverviewTab>
          )}
          {active === 'finance' && (
            // Another person: the list must not start with the failed load of the one before.
            <FinanceTab key={user.id} userId={user.id} targetRole={user.role} />
          )}
          {active === 'projects' && <ProjectsTab userId={user.id} role={user.role} />}
          {active === 'team' && <TeamTab userId={user.id} />}
          {active === 'interviews' && <InterviewsTab seniorId={user.id} />}
          {active === 'requisites' && (
            <RequisitesTab user={user} mode={self ? 'self' : 'view'} permissions={permissions} />
          )}
          {active === 'documents' && viewer && <DocumentsTab userId={user.id} viewer={viewer} />}
          {active === 'contract' && (
            <ContractTab
              userId={user.id}
              targetRole={user.role}
              canEdit={
                viewer?.role === 'ADMIN' ||
                (viewer?.role === 'MANAGER' && permissions.fields.contractWrite === true)
              }
              canManageTemplates={viewer?.role === 'ADMIN'}
              // the API refuses a MANAGER only another user's signed snapshot
              // Stryker disable next-line ConditionalExpression: equivalent, a MANAGER's own profile has no contract
              canViewSignedPdf={viewer?.role !== 'MANAGER' || viewer.id === user.id}
              onDirtyChange={onDirty.contract}
            />
          )}
          {active === 'resume' && (
            <ResumeTab
              userId={user.id}
              displayName={user.displayName}
              telegram={user.telegram}
              onDirtyChange={onDirty.resume}
              canDelete={viewer?.role !== 'MANAGER'}
            />
          )}
          {active === 'notifications' && <NotificationSettingsTab />}
        </section>
      </div>

      {self && avatarOpen && (
        <Suspense fallback={null}>
          <AvatarUploadDialog user={user} onClose={() => setAvatarOpen(false)} />
        </Suspense>
      )}

      <AlertDialog
        open={leaving.status === 'blocked'}
        // Stryker disable next-line OptionalChaining: equivalent, open means blocked, and then there is one
        onOpenChange={(next) => !next && leaving.reset?.()}
      >
        <AlertDialogContent data-testid="contract-dirty-guard-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>
              <Trans>Вийти без збереження?</Trans>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <Trans>Незбережені зміни буде втрачено.</Trans>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-11 lg:pointer-fine:h-9">
              <Trans>Залишитися</Trans>
            </AlertDialogCancel>
            <AlertDialogAction
              className="h-11 lg:pointer-fine:h-9"
              // Stryker disable next-line OptionalChaining: equivalent, open means blocked, and then there is one
              onClick={() => leaving.proceed?.()}
              data-testid="contract-dirty-guard-confirm"
            >
              <Trans>Покинути</Trans>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/** A SENIOR without a team loses his projects and interviews until he makes or joins one. */
function TeamlessBanner() {
  const { isTeamless } = useActiveTeam()
  const [open, setOpen] = useState(false)
  return (
    <>
      {isTeamless && (
        <div
          className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4"
          data-testid="profile-teamless-banner"
        >
          <p className="flex items-center gap-3 text-[15px] leading-5 font-semibold">
            <UsersRound className="size-5 shrink-0 text-amber-300" aria-hidden />
            <Trans>У вас немає активної команди</Trans>
          </p>
          <p className="mt-1 pl-8 text-[13px] leading-5 text-muted-foreground">
            <Trans>
              Створіть свою команду або приєднайтеся до команди дропа, щоб повернути доступ до
              проєктів і співбесід
            </Trans>
          </p>
          <Button
            className="mt-3 h-11 px-5"
            onClick={() => setOpen(true)}
            data-testid="profile-rejoin-button"
          >
            <Trans>Створити або обрати команду</Trans>
          </Button>
        </div>
      )}
      <RejoinTeamDialog open={open} onClose={() => setOpen(false)} />
    </>
  )
}
