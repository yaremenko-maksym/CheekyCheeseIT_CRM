import { useRoutePending } from '@/hooks/use-route-pending'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { StickyPageHeader } from '@/components/crm/StickyPageHeader'
import { ShieldOff, UsersRound } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import type { TabKey } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { useOnboardingGate } from '@/context/onboarding'
import { cn } from '@/lib/utils'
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
import { AnimatedTabs } from '@/components/ui/animated-tabs'
import { useMe, useUser } from '@/hooks/use-user-profile'
import { useActiveTeam } from '@/hooks/use-active-team'
import { RejoinTeamDialog } from '@/components/users/RejoinTeamDialog'
import { AdminActionsMenu } from './admin-actions/AdminActionsMenu'
const AvatarUploadDialog = lazy(() =>
  import('./AvatarUploadDialog').then((mod) => ({ default: mod.AvatarUploadDialog })),
)
import { UserProfileHeader } from './UserProfileHeader'
import { DocumentsTab } from './tabs/DocumentsTab'
import { FinanceTab } from './tabs/FinanceTab'
import { InterviewsTab } from './tabs/InterviewsTab'
import { OverviewTab } from './tabs/OverviewTab'
import { ProjectsTab } from './tabs/ProjectsTab'
import { RequisitesTab } from './tabs/RequisitesTab'
import { TeamTab } from './tabs/TeamTab'
import { ContractTab } from './contract/ContractTab'
import { ResumeTab } from './resume/ResumeTab'
import { NotificationSettingsTab } from './tabs/NotificationSettingsTab'

const TAB_LABELS: Record<string, MessageDescriptor> = {
  overview: msg`Огляд`,
  finance: msg`Фінанси`,
  projects: msg`Проєкти`,
  team: msg`Команда`,
  interviews: msg`Співбесіди`,
  requisites: msg`Реквізити`,
  documents: msg`Документи`,
  contract: msg`Контракт`,
  resume: msg`Резюме`,
  notifications: msg`Сповіщення`,
} satisfies Record<string, MessageDescriptor>
const PROJECTS_TAB_JUNIOR_LABEL = msg`Проєкт`

export interface UserProfileShellProps {
  mode: 'self' | 'view'
  userId: string
  tab: string
  onTabChange: (tab: string) => void
}

export function UserProfileShell({ mode, userId, tab, onTabChange }: UserProfileShellProps) {
  const { i18n } = useLingui()
  const { user: viewer } = useAuth()
  // QA-1343-A: as the hub does (PR #1334 QA-LOW-2), only once the onboarding status is in. A
  // not-onboarded account is the layout's to send to /onboarding, and /users/me is a 403 before it.
  // A failed status still asks.
  const onboarding = useOnboardingGate()
  const meAllowed = onboarding.isComplete || onboarding.isError
  const meQuery = useMe(mode === 'self' && meAllowed)
  const userQuery = useUser(userId, mode === 'view')
  const query = mode === 'self' ? meQuery : userQuery
  const { data, isError, error } = query
  const isLoading = query.isLoading || (mode === 'self' && !meAllowed)
  const [avatarOpen, setAvatarOpen] = useState(false)
  const [avatarRequested, setAvatarRequested] = useState(false)
  // Dirty guard: a tab registers its own isDirty state here via onDirtyChange.
  // When the user tries to switch away from a tab with unsaved changes we show
  // an AlertDialog (consistent with ContractActionBar UX, no event-loop block).
  //
  // task-resume-base: generalised from "contract only" to a per-tab map, so the
  // resume tab (which also edits in place, without autosave) gets exactly the
  // same protection instead of a second, parallel guard.
  const dirtyTabsRef = useRef<Record<string, boolean>>({})
  const [dirtyGuardOpen, setDirtyGuardOpen] = useState(false)
  const [dirtyGuardTab, setDirtyGuardTab] = useState<string | null>(null)
  const pendingTabRef = useRef<string | null>(null)
  const handleContractDirtyChange = useCallback((dirty: boolean) => {
    dirtyTabsRef.current['contract'] = dirty
  }, [])
  const handleResumeDirtyChange = useCallback((dirty: boolean) => {
    dirtyTabsRef.current['resume'] = dirty
  }, [])
  const handleTabChange = useCallback(
    (nextTab: string) => {
      if (dirtyTabsRef.current[tab]) {
        pendingTabRef.current = nextTab
        setDirtyGuardTab(tab)
        setDirtyGuardOpen(true)
        return
      }
      onTabChange(nextTab)
    },
    [tab, onTabChange],
  )
  const handleDirtyGuardConfirm = useCallback(() => {
    const next = pendingTabRef.current
    pendingTabRef.current = null
    setDirtyGuardOpen(false)
    if (next) onTabChange(next)
  }, [onTabChange])
  const handleDirtyGuardCancel = useCallback(() => {
    pendingTabRef.current = null
    setDirtyGuardOpen(false)
  }, [])
  // Drop role - phase 1 (AC7): track teamless SENIOR state. Banner is
  // shown only on the self-profile of a teamless SENIOR.
  const { isTeamless: isTeamlessSenior } = useActiveTeam()
  const [rejoinOpen, setRejoinOpen] = useState(false)
  const navigate = useNavigate()

  // task-drop-profile-rbac-r2 (Finding B2): a DROP hitting a 403 (viewing a
  // profile that is NOT their own-team open card — e.g. an outsider) is silently
  // redirected to the dashboard instead of seeing the "Нет доступа" screen.
  // Computed at top-level (not inside the error branch) so the effect is an
  // unconditional hook — mirrors the JUNIOR redirect in profile/$userId.tsx.
  const is403 =
    isError &&
    error != null &&
    typeof error === 'object' &&
    'response' in error &&
    (error as { response?: { status?: number } }).response?.status === 403
  const isDropViewer = viewer?.role === 'DROP'
  const shouldRedirectDrop = mode === 'view' && isDropViewer && is403 === true
  useEffect(() => {
    if (shouldRedirectDrop) {
      void navigate({ to: '/', replace: true })
    }
  }, [shouldRedirectDrop, navigate])

  const { pending, showSkeleton } = useRoutePending(isLoading)
  if (!pending && (isError || !data)) {
    // DROP viewer + 403 → redirect (effect above). Render nothing while it
    // fires so the "Нет доступа" screen never flashes for a DROP. Other roles
    // keep the access-denied / not-found message unchanged.
    if (shouldRedirectDrop) return null
    return (
      <div className="flex flex-col items-center justify-center gap-4 py-24 text-center">
        <ShieldOff className="h-12 w-12 text-muted-foreground" />
        <h2 className="text-xl font-semibold">
          {is403 ? <Trans>Немає доступу до профілю</Trans> : <Trans>Профіль не знайдено</Trans>}
        </h2>
        <p className="max-w-sm text-sm text-muted-foreground">
          {is403 ? (
            <Trans>Якщо він потрібен для роботи, напишіть адміністратору</Trans>
          ) : (
            <Trans>Можливо, користувача заархівовано — перевірте фільтр «Архів» у списку</Trans>
          )}
        </p>
      </div>
    )
  }

  // Derive display values — all undefined while loading (data is undefined).
  const profileUser = data?.user
  const permissions = data?.permissions
  const viewData = data?.data

  // ADMIN looking at own profile: hide "registration date" line (matches hidden KPI cards)
  const showCreatedAt =
    !!permissions &&
    !!profileUser &&
    permissions.fields.registrationDate !== false &&
    !(mode === 'self' && profileUser.role === 'ADMIN')
  // Any SENIOR profile (self or viewed by ADMIN) surfaces the kanban board
  // link in the header — the dedicated 'interviews' tab was removed.
  const showInterviewsLink = profileUser?.role === 'SENIOR'

  // §2c: on own profile show only overview + requisites + contract.
  // view-mode is unchanged (backend permissions govern what's shown there).
  // task-resume-base: 'resume' joins the self allow-list — a SENIOR maintaining
  // their OWN resume is half the point of the feature (§4: SENIOR own = R/W).
  // The backend still decides whether the tab is offered at all, so a non-SENIOR
  // self-view never gets it.
  const SELF_ALLOWED_TABS = ['overview', 'requisites', 'contract', 'resume'] as const
  // task-notification-settings-ui (position 7b): 'notifications' is added
  // client-side, UNCONDITIONALLY on top of whatever the backend sends for
  // `mode === 'self'`, rather than through the SELF_ALLOWED_TABS intersection
  // above. Reasoning (docs/design/notification-settings.md §0.1/§12, A1):
  // the backend's `getViewPermissions().tabs` (7a) never learned about this
  // tab (verified — no 'notifications' string anywhere in
  // users-access.service.ts), and adding it there is apps/api, out of this
  // task's zone-of-write. "Каналы настраивает сам сотрудник" (task file) has
  // no stated role exception besides the in-tab admin-group gate, so every
  // self profile gets the tab unconditionally — reversible A1 decision,
  // recorded here and in the PR body, not escalated.
  //
  // SR-M-2 (security-review, fix-round 2, PR #675): `mode === 'view'` filters
  // 'notifications' out of whatever the backend sends, EXPLICITLY, rather
  // than relying solely on "the backend never sends it there" — that
  // single-layer defense would have gone silently stale the moment
  // `getViewPermissions().tabs` ever grows a 'notifications' entry for ANY
  // role (now typeable at all, since this same PR adds it to `tabKeySchema`),
  // at which point an ADMIN on `/profile/$userId` would get a tab that reads
  // and writes the ADMIN's OWN preferences while looking like it controls the
  // viewed employee's — a false write, not a cross-user leak, but still wrong
  // (the component takes no `userId`; the endpoint resolves the session
  // user). The render gate below adds the matching `mode === 'self'` check on
  // the other side of the same belief.
  const roleTabs: TabKey[] = !permissions
    ? []
    : mode === 'self'
      ? [
          ...permissions.tabs.filter((t) => (SELF_ALLOWED_TABS as readonly string[]).includes(t)),
          'notifications',
        ]
      : permissions.tabs.filter((t) => t !== 'notifications')
  // A MANAGER has no contract (task-manager-share-slider AC 9), whoever views the profile.
  const visibleTabs =
    profileUser?.role === 'MANAGER' ? roleTabs.filter((t) => t !== 'contract') : roleTabs

  const activeTab = visibleTabs.includes(tab as never) ? tab : (visibleTabs[0] ?? 'overview')

  // JUNIOR sees a single project, not a portfolio — relabel tab
  const tabLabel = (t: string): string => {
    // Stryker disable next-line OptionalChaining: `user` is a REQUIRED field
    // in `userWithPermissionsResponseSchema` (packages/shared/src/schemas/
    // users.ts) — whenever `data` (and therefore `permissions`, and therefore
    // any tab this function is called for) is populated, `data.user` is
    // guaranteed non-null by the same Zod parse. `profileUser` can only be
    // undefined while `permissions` is ALSO undefined, in which case
    // `visibleTabs` is `[]` and `tabLabel` is never invoked at all (see
    // `visibleTabs` above). The `?.` here is defensive against a schema
    // change, not a reachable branch today — mutating it to `.` cannot be
    // observed by any test that goes through the component's real data flow.
    if (t === 'projects' && profileUser?.role === 'JUNIOR') return i18n._(PROJECTS_TAB_JUNIOR_LABEL)
    const descriptor = TAB_LABELS[t]
    return descriptor ? i18n._(descriptor) : t
  }

  // Stryker disable next-line StringLiteral: the inner `'contract'` fallback
  // is unobservable on its own — `TAB_LABELS['contract']` and
  // `TAB_LABELS['']` are BOTH undefined-or-defined the same way relative to
  // the OUTER `?? TAB_LABELS['contract']!` fallback that follows: whichever
  // string the inner default is, a miss on it falls through to the SAME
  // outer `TAB_LABELS['contract']!`, producing an identical final label.
  // Mutating it to `''` cannot change what renders, by construction of the
  // double-fallback below.
  const dirtyGuardTabLabel = TAB_LABELS[dirtyGuardTab ?? 'contract'] ?? TAB_LABELS['contract']!

  return (
    <div className="flex flex-col h-full min-h-0">
      <StickyPageHeader>
        {/* Header: skeleton avatar+name while loading, real header when data arrives */}
        {pending && !showSkeleton ? (
          <div aria-hidden className="h-16" />
        ) : pending ? (
          <div className="flex items-center gap-3">
            <Skeleton className="h-16 w-16 rounded-full shrink-0" />
            <div className="space-y-1.5">
              <Skeleton className="h-6 w-40" />
              <Skeleton className="h-4 w-28" />
            </div>
          </div>
        ) : profileUser ? (
          <UserProfileHeader
            user={profileUser}
            showCreatedAt={showCreatedAt}
            showInterviewsLink={showInterviewsLink}
            onAvatarClick={
              mode === 'self'
                ? () => {
                    setAvatarRequested(true)
                    setAvatarOpen(true)
                  }
                : undefined
            }
            actionsSlot={
              permissions && permissions.actions.length > 0 ? (
                <AdminActionsMenu
                  userId={userId}
                  user={profileUser}
                  actions={permissions.actions as import('@crm/shared').ActionKey[]}
                />
              ) : null
            }
          />
        ) : null}

        {/* Tab bar: skeleton pills while loading, real tabs when data arrives */}
        {pending && !showSkeleton ? (
          <div aria-hidden className="h-8" />
        ) : pending ? (
          <div className="flex gap-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-8 w-20 rounded-full" />
            ))}
          </div>
        ) : (
          visibleTabs.length > 0 && (
            // Tab bar: horizontal scroll for many tabs on narrow viewports; pb-1
            // keeps the pill's shadow from being clipped by overflow-x-auto.
            // task-border-reset-and-profile-shell (2026-08-16, defect в):
            // `scroll-fade-x` (globals.css) adds a self-hiding "more tabs →"
            // shadow hint at whichever edge still has overflow — previously
            // this scrolled with zero visual affordance (confirmed live: the
            // last tab was silently clipped even at 1024px on an 8-tab
            // profile, e.g. ADMIN viewing a SENIOR).
            // UX-H-1 (design review, PR #675 fix-round 2): the native
            // scrollbar this container would otherwise show on a
            // non-touch pointer (mouse/trackpad) is hidden — `scroll-fade-x`
            // already carries the "more to scroll" affordance, a bare
            // scrollbar underneath it is a second, uglier signal for the
            // exact same fact. Scoped to THIS instance (arbitrary variant on
            // the wrapper), not the shared `.scroll-fade-x` utility itself —
            // other current/future callers of that class keep their default
            // scrollbar unless they opt in the same way.
            <div
              className={cn(
                'relative overflow-x-auto pb-1 scroll-fade-x',
                '[scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
              )}
            >
              <AnimatedTabs
                tabs={visibleTabs.map((t) => ({ value: t, label: tabLabel(t) }))}
                value={activeTab}
                onChange={handleTabChange}
              />
            </div>
          )
        )}
      </StickyPageHeader>

      {/* ── Off-sticky content ─────────────────────────────────────────────── */}

      {/* Avatar upload dialog — rendered via portal, position doesn't matter.
          Loaded on the first open, then kept mounted: closing mid-save must not
          unmount it, or its success toast is lost. */}
      {mode === 'self' && profileUser && avatarRequested && (
        <Suspense fallback={null}>
          <AvatarUploadDialog
            open={avatarOpen}
            onClose={() => setAvatarOpen(false)}
            userId={profileUser.id}
            avatarDocumentId={profileUser.avatarDocumentId ?? null}
            avatarUrl={profileUser.avatarUrl}
          />
        </Suspense>
      )}

      {/* Drop role - phase 1 (AC7): teamless SENIOR banner.
          Intentionally scrollable (not sticky) — it's a notification. */}
      {mode === 'self' && profileUser?.role === 'SENIOR' && isTeamlessSenior && (
        <div
          className="mt-4 flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 sm:flex-row sm:items-center sm:justify-between"
          data-testid="profile-teamless-banner"
        >
          <div className="flex items-start gap-3">
            <UsersRound className="h-5 w-5 text-amber-500/80 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="text-sm font-medium">
                <Trans>У вас немає активної команди</Trans>
              </p>
              <p className="text-xs text-muted-foreground">
                <Trans>
                  Створіть свою команду або приєднайтеся до команди дропа, щоб повернути доступ до
                  проєктів і співбесід
                </Trans>
              </p>
            </div>
          </div>
          <Button size="sm" onClick={() => setRejoinOpen(true)} data-testid="profile-rejoin-button">
            <Trans>Створити або обрати команду</Trans>
          </Button>
        </div>
      )}
      {mode === 'self' && (
        <RejoinTeamDialog open={rejoinOpen} onClose={() => setRejoinOpen(false)} />
      )}

      {/* Dirty guard — replaces window.confirm for consistent non-blocking UX */}
      <AlertDialog open={dirtyGuardOpen} onOpenChange={setDirtyGuardOpen}>
        <AlertDialogContent data-testid="contract-dirty-guard-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>
              <Trans>Покинути вкладку «{i18n._(dirtyGuardTabLabel)}»?</Trans>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <Trans>Є незбережені зміни — якщо перейти, їх буде втрачено</Trans>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={handleDirtyGuardCancel}>
              <Trans>Залишитися</Trans>
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDirtyGuardConfirm}
              data-testid="contract-dirty-guard-confirm"
            >
              <Trans>Покинути</Trans>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {!pending &&
        visibleTabs.length === 0 &&
        // Stryker disable next-line ConditionalExpression: `mode === 'view'` -> true is equivalent (a loaded own profile always lists the notifications tab, so zero tabs is reachable only in view mode)
        mode === 'view' && (
          <div
            className="mt-4 rounded-lg border border-border bg-muted/40 px-6 py-10 text-center"
            data-testid="profile-no-access"
          >
            <p className="text-sm text-muted-foreground">
              <Trans>
                Немає доступу до профілю — якщо він потрібен для роботи, напишіть адміністратору
              </Trans>
            </p>
          </div>
        )}

      {/* Content area: skeleton while loading, real tabs when data arrives.
          task-border-reset-and-profile-shell (2026-08-16, defect б):
          `max-w-6xl` (1152px) caps row width on large screens
          (foundation.md §10 — "content columns get a max-w cap on ≥1440,
          tables/dashboards may stay full-width"). Left-aligned on purpose
          (no `mx-auto`) so it lines up with the header above instead of
          jumping to a centered column — a block element's used width
          defaults to its container's start edge, so `max-w` alone (no
          `mx-auto`) is enough. Sidebar+padding take a fixed ~208px on
          desktop, so this only *starts* binding past a ~1360px viewport —
          1024/1280 render byte-for-byte as before (natural content width
          816px/1072px, both under the cap); 1440 narrows modestly
          (1232px→1152px) and 1920 substantially (1712px→1152px) — verified
          via computed layout at all four widths. */}
      <div className="flex-1 min-h-0 overflow-y-auto pt-4 pb-6 min-w-0 px-6 max-w-6xl">
        {pending && !showSkeleton ? null : pending ? (
          <Skeleton className="h-64 w-full" />
        ) : (
          visibleTabs.length > 0 &&
          profileUser && (
            <>
              {activeTab === 'overview' && visibleTabs.includes('overview') && (
                <OverviewTab
                  user={profileUser}
                  data={viewData as Record<string, unknown>}
                  permissions={permissions!}
                  mode={mode}
                  onGoToTab={handleTabChange}
                />
              )}
              {activeTab === 'finance' && visibleTabs.includes('finance') && (
                // Another person: the list must not start with the failed load of the one before.
                <FinanceTab
                  key={profileUser.id}
                  userId={profileUser.id}
                  targetRole={profileUser.role}
                />
              )}
              {activeTab === 'projects' && visibleTabs.includes('projects') && (
                <ProjectsTab userId={profileUser.id} role={profileUser.role} />
              )}
              {activeTab === 'team' && visibleTabs.includes('team') && (
                <TeamTab userId={profileUser.id} />
              )}
              {activeTab === 'interviews' && visibleTabs.includes('interviews') && (
                <InterviewsTab seniorId={profileUser.id} />
              )}
              {activeTab === 'requisites' && visibleTabs.includes('requisites') && (
                <RequisitesTab user={profileUser} mode={mode} />
              )}
              {activeTab === 'documents' && visibleTabs.includes('documents') && viewer && (
                <DocumentsTab userId={profileUser.id} viewer={viewer} />
              )}
              {activeTab === 'contract' && visibleTabs.includes('contract') && (
                <ContractTab
                  userId={profileUser.id}
                  targetRole={profileUser.role}
                  canEdit={
                    viewer?.role === 'ADMIN' ||
                    (viewer?.role === 'MANAGER' &&
                      // Stryker disable next-line OptionalChaining: equivalent — with no permissions
                      // `visibleTabs` is empty, so this tab never renders and `?.` vs `.` is never observed.
                      permissions?.fields.contractWrite === true)
                  }
                  canManageTemplates={viewer?.role === 'ADMIN'}
                  // the API refuses a MANAGER only another user's signed snapshot
                  canViewSignedPdf={viewer?.role !== 'MANAGER' || viewer.id === profileUser.id}
                  onDirtyChange={handleContractDirtyChange}
                />
              )}
              {activeTab === 'resume' && visibleTabs.includes('resume') && (
                <ResumeTab
                  userId={profileUser.id}
                  displayName={profileUser.displayName}
                  telegram={profileUser.telegram}
                  onDirtyChange={handleResumeDirtyChange}
                  canDelete={viewer?.role !== 'MANAGER'}
                />
              )}
              {
                // This whole three-clause condition is over-determined by
                // construction, and the mutation gate's report is the proof:
                // collapsing ANY prefix of it (just the first clause, the
                // first two, or all three) to a literal `true` silences 5
                // separate ConditionalExpression mutants below, and none of
                // them is independently observable — not because the tests
                // are missing a case, but because `visibleTabs` (above) can
                // only ever GAIN `'notifications'` in the `mode === 'self'`
                // branch (the `view` branch explicitly filters it back out,
                // SR-M-2), and `activeTab` (above) can only ever equal a tab
                // that is already a member of `visibleTabs`. So
                // `activeTab === 'notifications'` ALONE already implies both
                // `mode === 'self'` AND `visibleTabs.includes('notifications')`
                // — the other two clauses can never independently flip the
                // outcome once that one holds. What each clause changing
                // `===` to `!==` (or similar) still catches — see the
                // "Killed EqualityOperator/LogicalOperator" entries in the
                // mutation report for this line — is real: this comment
                // only concerns the specific "replace with the literal
                // `true`/`false`" mutant shape. Kept as three clauses anyway
                // for the SAME reason every sibling tab gate in this file
                // repeats its own `visibleTabs.includes(...)` next to its
                // `activeTab === '<tab>'` check (see `resume`/`contract`/
                // etc. above) — one consistent per-tab idiom, not a special
                // case for this tab alone.
                // Stryker disable next-line ConditionalExpression: see comment above — silences 5 mutants (documented, not a blind blanket).
                mode === 'self' &&
                  activeTab === 'notifications' &&
                  visibleTabs.includes('notifications') && <NotificationSettingsTab />
              }
            </>
          )
        )}
      </div>
    </div>
  )
}
