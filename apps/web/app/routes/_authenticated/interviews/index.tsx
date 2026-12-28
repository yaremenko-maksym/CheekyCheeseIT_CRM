import { useEffect, useMemo, useRef, useState } from 'react'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import { CloudAlert, IdCard, Mic, Plus, RefreshCw, UsersRound } from 'lucide-react'
import { toast } from 'sonner'
import { Trans, useLingui } from '@lingui/react/macro'
import {
  MEETING_RECORDER_UNMATCHED_LIMIT,
  type InterviewDto,
  type InterviewStage,
} from '@crm/shared'
import { useAuth } from '@/context/auth'
import { api } from '@/lib/axios'
import { getApiErrorCode, getUserFacingErrorMessage } from '@/lib/axios-utils'
import { trackFeatureClick } from '@/lib/telemetry'
import { cn } from '@/lib/utils'
import { useUnmatchedInterviewRecordings } from '@/lib/meeting-recorder-api'
import { Button } from '@/components/ui/button'
import { RejoinTeamDialog } from '@/components/users/RejoinTeamDialog'
import { useActiveTeam } from '@/hooks/use-active-team'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { useRoutePending } from '@/hooks/use-route-pending'
import { ALL_STAGES } from './constants'
import { currentPosition, dropPosition } from './drop-position'
import { focusMovedCard } from './focus-moved-card'
import { pickDefaultStage } from './pick-default-stage'
import { useBoardSeniors } from './use-board-seniors'
import { useInterviewMove } from './use-interview-move'
import { useWideScreen } from './use-wide-screen'
import { CreateInterviewDialog } from './components/CreateInterviewDialog'
import { CreateProjectFromHiredDialog } from './components/CreateProjectFromHiredDialog'
import { HireConfirmDialog } from './components/HireConfirmDialog'
import { InterviewBoard } from './components/InterviewBoard'
import { InterviewDetailSheet, type LeaveInterviewDetail } from './components/InterviewDetailSheet'
import { InterviewList } from './components/InterviewList'
import { ALL_SENIORS, SeniorFilter, TOOLBAR_CHIP } from './components/SeniorFilter'
import { StageChips } from './components/StageChips'
import { StagePicker } from './components/StagePicker'
import { StateBlock } from './components/StateBlock'

// `seniorId=all` (or no param) is every board the viewer can open; a uuid is one senior's board.
const searchSchema = z.object({
  seniorId: z.string().optional(),
})

// task-sources-07c (owner, 2026-11-19): the board has NO entry point into the
// vacancy queue any more, for any role. The queue is ADMIN/HR work on
// `/job-queue`; a senior only ever sees its outcome, as a card that appears in
// the `SUBMITTED` column of this board.

export const Route = createFileRoute('/_authenticated/interviews/')({
  validateSearch: searchSchema,
  component: InterviewsPage,
})

/** Desktop frames draw an empty or failed board as one card over the whole pane. */
// Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
const DESKTOP_CARD = 'lg:h-full lg:rounded-xl lg:border lg:border-border lg:bg-card/40'

// Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
const STATE_ACTION = 'mt-3 h-11 px-4 text-base font-semibold lg:h-9 lg:text-sm'

/** A first move to «Найнято» waiting for its dialog; `position` comes from a desktop drop. */
type HireState = { id: string; snapshot: InterviewDto; position?: number } | null

function InterviewsPage() {
  // Drop role - phase 1 fix (AC4): DROP must not access /interviews, even by a direct URL.
  useRoleGuard(['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'MANAGER'])
  const { user } = useAuth()
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const device = useDeviceClass()
  const wide = useWideScreen()

  const isAdmin = user?.role === 'ADMIN'
  const isHR = user?.role === 'HR'
  const isSenior = user?.role === 'SENIOR'
  const isManager = user?.role === 'MANAGER'
  const isJunior = user?.role === 'JUNIOR'
  // ADMIN and HR create the project in the hire dialog; SENIOR and MANAGER confirm a plain move (D2)
  const canCreateProject = isAdmin || isHR

  const search = Route.useSearch()
  const navigate = useNavigate()

  // The selector's list: the SAME team-scope function that gates GET /interviews, so it offers exactly the
  // boards the viewer can open, each marked canWrite (a MANAGER writes only on his exclusive seniors).
  const asksSeniors = isAdmin || isHR || isManager
  const seniorsQuery = useBoardSeniors(asksSeniors)
  const { data: seniors = [] } = seniorsQuery

  const seniorFilter = search.seniorId || ALL_SENIORS
  const allMode = !isSenior && seniorFilter === ALL_SENIORS
  // Stryker disable next-line OptionalChaining,StringLiteral: isSenior already implies a user; a SENIOR with no id asks no board (asksInterviews is false), so the key only names a disabled empty query
  const boardSeniorId = isSenior ? (user?.id ?? '') : seniorFilter
  const boardQueryKey = useMemo(() => ['interviews', boardSeniorId] as const, [boardSeniorId])

  const canWriteSenior = (seniorId: string) =>
    isAdmin ||
    isHR ||
    isSenior ||
    (isManager && seniors.find((s) => s.id === seniorId)?.canWrite === true)
  const writableSeniors = isManager ? seniors.filter((s) => s.canWrite) : seniors
  const canCreate =
    isAdmin ||
    isHR ||
    isSenior ||
    (isManager && (allMode ? writableSeniors.length > 0 : canWriteSenior(boardSeniorId)))
  // The menu and the detail move any card the viewer writes; dragging is ADMIN, HR and a writing MANAGER
  // only, which also keeps today's rule that only they move terminal cards by drag.
  const canMoveCard = (card: InterviewDto) => canWriteSenior(card.seniorId)
  const canDragCard = (card: InterviewDto) => !isSenior && canWriteSenior(card.seniorId)

  const { isTeamless: isTeamlessSenior, isLoading: isTeamLoading } = useActiveTeam()
  // only a known role asks: no stray `seniorId=all` before the user (or the DROP redirect) is known
  // Stryker disable next-line OptionalChaining: isSenior is true only when a user is known, so user is never undefined here
  const asksInterviews = isSenior ? !!user?.id && !isTeamlessSenior : asksSeniors
  const interviewsQuery = useQuery<InterviewDto[]>({
    queryKey: boardQueryKey,
    queryFn: () =>
      api
        .get<InterviewDto[]>(`/interviews?seniorId=${encodeURIComponent(boardSeniorId)}`)
        .then((r) => r.data),
    enabled: asksInterviews,
  })
  // Stryker disable next-line ArrayDeclaration: an entry without a stage lands in no column
  const { data: interviews = [] } = interviewsQuery
  const unmatchedQuery = useUnmatchedInterviewRecordings(isAdmin)

  // A MANAGER's write rights come from the seniors list: his board waits for it too, or his cards would
  // show no move first. ADMIN and HR write everywhere, so their board does not wait for the selector's list.
  // `isPending`, not `isLoading`: an offline request is paused, not in flight, and has no answer either.
  const seniorsPending = isManager && seniorsQuery.isPending
  const boardPending = (asksInterviews && interviewsQuery.isPending) || seniorsPending
  const boardError = interviewsQuery.isLoadingError || (isManager && seniorsQuery.isLoadingError)
  // The API refuses a SENIOR without a team, who has his own screen below: wait for the team first.
  const maybeTeamless = isSenior && isTeamLoading && interviewsQuery.isLoadingError
  const { pending: routePending, showSkeleton } = useRoutePending(boardPending || maybeTeamless)

  const byStage = useMemo(() => {
    const map = Object.fromEntries(ALL_STAGES.map((s) => [s, [] as InterviewDto[]])) as Record<
      InterviewStage,
      InterviewDto[]
    >
    for (const i of interviews) map[i.stage]?.push(i)
    // a stable sort keeps the API's order (createdAt, id) between equal positions of different seniors
    for (const stage of ALL_STAGES) map[stage].sort((a, b) => a.position - b.position)
    return map
  }, [interviews])
  const counts = useMemo(
    () =>
      Object.fromEntries(ALL_STAGES.map((s) => [s, byStage[s].length])) as Record<
        InterviewStage,
        number
      >,
    [byStage],
  )

  // The phone stage opens on the first active stage with a card, picked once per board: the choice is
  // stored with its board, so a senior switch picks again only once the new board's answer is in.
  const [stageChoice, setStageChoice] = useState<{
    board: string
    stage: InterviewStage
  } | null>(null)
  if (interviewsQuery.isSuccess && stageChoice?.board !== boardSeniorId) {
    setStageChoice({ board: boardSeniorId, stage: pickDefaultStage(byStage) })
  }
  const stage = stageChoice?.board === boardSeniorId ? stageChoice.stage : 'SUBMITTED'

  // CR-L-5: the card is read from the board query, so a move or a save shows at once. The opened copy
  // only keeps the sheet mounted when the card leaves the board: the sheet then closes itself, unless it holds typed text.
  const [opened, setOpened] = useState<InterviewDto | null>(null)
  const selectedId = opened?.id ?? null
  const liveSelected = interviews.find((i) => i.id === selectedId)
  const selected = liveSelected ?? opened
  const leaveDetail = useRef<LeaveInterviewDetail>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const stopFocus = useRef<() => void>(() => {})
  // Stryker disable next-line ArrayDeclaration: a constant dependency never changes, so any constant array runs the effect once
  useEffect(() => () => stopFocus.current(), [])
  const lastOpenedId = useRef<string | null>(null)
  // A deleted card takes the focus its sheet gave back to it down to <body>; the page heading takes it instead.
  useEffect(() => {
    if (opened) {
      lastOpenedId.current = opened.id
      return
    }
    if (!lastOpenedId.current || interviews.some((i) => i.id === lastOpenedId.current)) return
    lastOpenedId.current = null
    // the next task: the closing sheet returns the focus in a timer of its own
    setTimeout(() => {
      if (document.activeElement === document.body) {
        headingRef.current?.focus({ preventScroll: true })
      }
    })
  }, [opened, interviews])
  /** Beside the inline detail the board and the selector stay live: a dirty form asks before a switch. */
  const afterDetail = (next: () => void) =>
    leaveDetail.current ? leaveDetail.current(next) : next()
  const [pickerId, setPickerId] = useState<string | null>(null)
  const pickerCard = pickerId ? (interviews.find((i) => i.id === pickerId) ?? null) : null
  const [hireState, setHireState] = useState<HireState>(null)
  const hireCard = hireState
    ? (interviews.find((i) => i.id === hireState.id) ?? hireState.snapshot)
    : null
  const [hirePending, setHirePending] = useState(false)
  const hireInFlight = useRef(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [rejoinDialogOpen, setRejoinDialogOpen] = useState(false)

  const { move, hire } = useInterviewMove({ queryKey: boardQueryKey })

  function setSeniorFilter(value: string) {
    afterDetail(() => {
      setOpened(null)
      void navigate({ to: '/interviews', search: { seniorId: value }, replace: true })
    })
  }

  function openCard(card: InterviewDto) {
    if (card.id !== selectedId) afterDetail(() => setOpened(card))
  }

  function requestMove(card: InterviewDto, target: InterviewStage, position?: number) {
    const at = position !== undefined ? { position } : {}
    const result = move({ interview: card, stage: target, ...at })
    if (result.status === 'needs-hire') setHireState({ id: card.id, snapshot: card, ...at })
    if (result.status === 'sent') {
      stopFocus.current()
      stopFocus.current = focusMovedCard(card.id, () => headingRef.current)
    }
    return result
  }

  function handleDrop(card: InterviewDto, target: InterviewStage, overId: string | null) {
    if (!canDragCard(card)) return
    const column = byStage[target]
    const position = dropPosition(column, card, overId)
    // a drop back into its own slot is no move (and no hire dialog for a project-less HIRED card);
    // a card of another stage is not in this column, so its -1 never equals a drop slot
    if (position === currentPosition(column, card)) return
    // task-telemetry-web: a dnd-kit drag is invisible to the [data-track] listener, so it is sent here
    if (requestMove(card, target, position).status === 'sent') {
      trackFeatureClick('interview-kanban-drag')
    }
  }

  function onHireError(error: unknown) {
    // CR-M-2: another hire made the project first; the projects list shows it
    if (getApiErrorCode(error) === 'INTERVIEW_PROJECT_ALREADY_EXISTS') {
      void queryClient.invalidateQueries({ queryKey: ['projects'] })
    }
    toast.error(getUserFacingErrorMessage(error))
  }

  function hireRequest() {
    // Stryker disable next-line ConditionalExpression,LogicalOperator: hireCard is null exactly when hireState is, and both callers exist only while a hire dialog is rendered for a card, so the `false` and operator variants are unreachable; the `if (true)` variant is killed by every hire test but cannot be split from them by mutator name
    if (!hireState || !hireCard) return null
    return {
      interview: hireCard,
      stage: 'HIRED' as const,
      ...(hireState.position !== undefined && { position: hireState.position }),
    }
  }

  function confirmHire() {
    const request = hireRequest()
    // the ref, not the state: a double click lands before the pending render
    if (!request || hireInFlight.current) return
    hireInFlight.current = true
    setHirePending(true)
    hire(request)
      .then(() => {
        void queryClient.invalidateQueries({ queryKey: ['projects'] })
        setHireState(null)
      }, onHireError)
      .finally(() => {
        hireInFlight.current = false
        setHirePending(false)
      })
  }

  if (isJunior) {
    return (
      <div className="flex flex-col h-full px-6 pt-4">
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border py-24 text-center">
          <p className="text-sm font-medium text-muted-foreground">
            <Trans>
              Немає доступу до цього розділу — якщо він потрібен для роботи, напишіть адміністратору
            </Trans>
          </p>
        </div>
      </div>
    )
  }

  const isDesktop = device === 'desktop'
  const heading = (
    // the desktop top bar draws the breadcrumb; the page keeps its own heading for assistive tech
    <h1
      ref={headingRef}
      tabIndex={-1}
      className={
        isDesktop
          ? // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
            'sr-only'
          : // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
            'px-4 pb-2 pt-4 outline-none text-[28px] font-bold leading-tight tracking-tight sm:px-0'
      }
    >
      <Trans>Співбесіди</Trans>
    </h1>
  )

  if (isSenior && !isTeamLoading && isTeamlessSenior) {
    return (
      <div className="mx-auto flex h-full w-full max-w-[640px] flex-col lg:max-w-none lg:px-6 lg:pb-6 lg:pt-4">
        {heading}
        <StateBlock
          data-testid="interviews-teamless-empty-state"
          className={DESKTOP_CARD}
          icon={<UsersRound className="size-5" />}
          title={<Trans>У вас немає активної команди</Trans>}
        >
          <p className="max-w-xs text-sm text-muted-foreground">
            <Trans>Доступ до співбесід відкриється, щойно ви створите або оберете команду.</Trans>
          </p>
          <Button
            variant="secondary"
            className={STATE_ACTION}
            onClick={() => setRejoinDialogOpen(true)}
          >
            <Plus aria-hidden="true" className="size-4" />
            <Trans>Створити або обрати команду</Trans>
          </Button>
        </StateBlock>
        <RejoinTeamDialog open={rejoinDialogOpen} onClose={() => setRejoinDialogOpen(false)} />
      </div>
    )
  }

  const showSenior = !isSenior
  const showSelector = (isAdmin && seniors.length > 0) || isHR || isManager
  const unmatchedCount = unmatchedQuery.data?.length ?? 0

  const selector = showSelector && (
    <SeniorFilter
      value={seniorFilter}
      seniors={seniors}
      boardSeniorName={allMode ? undefined : interviews[0]?.seniorName}
      onChange={setSeniorFilter}
    />
  )
  // a link can carry any id: offer the profile only of a senior the list or the board knows
  const seniorKnown = seniors.some((s) => s.id === boardSeniorId) || interviews.length > 0
  const profileLink = !allMode && !isSenior && seniorKnown && (
    <Link
      to="/profile/$userId"
      params={{ userId: boardSeniorId }}
      className={cn(
        TOOLBAR_CHIP,
        // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring lg:border-transparent lg:text-muted-foreground lg:hover:text-foreground',
      )}
    >
      <IdCard aria-hidden="true" className="size-4" />
      <Trans>Профіль</Trans>
    </Link>
  )
  const unmatchedLink = isAdmin && (
    <Link
      to="/interviews/unmatched"
      className={cn(
        TOOLBAR_CHIP,
        // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
        'hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring lg:hover:bg-accent',
      )}
    >
      <Mic aria-hidden="true" className="size-4" />
      <Trans>Неприв’язані записи</Trans>
      {unmatchedCount > 0 && (
        <span className="tabular-nums text-muted-foreground">
          {unmatchedCount > MEETING_RECORDER_UNMATCHED_LIMIT
            ? `${MEETING_RECORDER_UNMATCHED_LIMIT}+`
            : unmatchedCount}
        </span>
      )}
    </Link>
  )

  const content =
    routePending && !showSkeleton ? null : boardError && !routePending ? (
      <StateBlock
        role="alert"
        className={DESKTOP_CARD}
        icon={<CloudAlert className="size-5 text-destructive" />}
        title={<Trans>Не вдалося завантажити співбесіди</Trans>}
      >
        <p className="max-w-xs text-sm text-muted-foreground">
          <Trans>Перевірте з’єднання та спробуйте ще раз.</Trans>
        </p>
        <Button
          variant="secondary"
          className={STATE_ACTION}
          onClick={() => {
            if (interviewsQuery.isLoadingError) void interviewsQuery.refetch()
            if (seniorsQuery.isLoadingError) void seniorsQuery.refetch()
          }}
        >
          <RefreshCw aria-hidden />
          <Trans>Спробувати ще раз</Trans>
        </Button>
      </StateBlock>
    ) : isDesktop ? (
      <InterviewBoard
        byStage={byStage}
        isLoading={routePending}
        showSenior={showSenior}
        selectedId={selectedId}
        canDrag={canDragCard}
        canMove={canMoveCard}
        onOpen={openCard}
        onMove={(card) => setPickerId(card.id)}
        onDrop={handleDrop}
      />
    ) : (
      <InterviewList
        interviews={byStage[stage]}
        isLoading={routePending}
        showSenior={showSenior}
        canMove={canMoveCard}
        onOpen={openCard}
        onMove={(card) => setPickerId(card.id)}
      />
    )

  return (
    <div className="flex h-full min-h-0" data-testid="interviews-page">
      <div className="flex min-w-0 flex-1 flex-col">
        {isDesktop ? (
          <>
            {heading}
            <div className="flex shrink-0 flex-wrap items-center gap-3 px-6 pb-4 pt-4">
              {selector}
              {profileLink}
              <div className="ml-auto flex items-center gap-3">
                {unmatchedLink}
                {canCreate && (
                  <Button size="sm" onClick={() => setCreateOpen(true)}>
                    <Plus className="mr-1.5 h-4 w-4" />
                    <Trans>Нова співбесіда</Trans>
                  </Button>
                )}
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">{content}</div>
          </>
        ) : (
          <div className="mx-auto flex w-full max-w-[640px] flex-col pb-24">
            {heading}
            {(selector || unmatchedLink || profileLink) && (
              <div className="flex items-center gap-2 overflow-x-auto overscroll-x-contain px-4 pb-2 [scrollbar-width:none] sm:px-0">
                {selector}
                {profileLink}
                {unmatchedLink}
              </div>
            )}
            <StageChips
              value={stage}
              counts={interviewsQuery.data && counts}
              onChange={(s) => setStageChoice({ board: boardSeniorId, stage: s })}
            />
            <div className="px-4 sm:px-0">{content}</div>
            {canCreate && (
              <button
                type="button"
                aria-label={t`Нова співбесіда`}
                onClick={() => setCreateOpen(true)}
                style={{ bottom: 'calc(var(--modal-bottom, 0px) + 16px)' }}
                // The FAB steps above the move snackbar, which shares its corner (frame `move-undo`).
                className="fixed right-4 z-30 flex size-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg motion-safe:transition-transform [body:has([data-move-snackbar])_&]:-translate-y-16 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <Plus aria-hidden="true" className="size-6" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* One stable tree position for both presentations, so crossing 1440 px keeps the open detail. */}
      {selected && (
        <InterviewDetailSheet
          key={selected.id}
          interview={selected}
          boardQueryKey={boardQueryKey}
          presentation={isDesktop && wide ? 'inline' : 'sheet'}
          leaveRef={leaveDetail}
          onClose={() => setOpened(null)}
          gone={!liveSelected}
          onStageClick={() => setPickerId(selected.id)}
          showSenior={!isSenior}
          canEdit={canWriteSenior(selected.seniorId)}
          canMove={canMoveCard(selected)}
          canDelete={isAdmin || isHR}
          canViewRecordings={!isManager}
        />
      )}

      <StagePicker
        open={!!pickerCard}
        onOpenChange={(open) => {
          if (!open) setPickerId(null)
        }}
        // Stryker disable next-line StringLiteral: the fallback is used only while the picker is closed, and a closed picker renders no stage rows to mark
        current={pickerCard?.stage ?? 'SUBMITTED'}
        companyName={pickerCard?.companyName}
        onPick={(target) => {
          // Stryker disable next-line ConditionalExpression: onPick fires only from the open picker, whose render already has a pickerCard, so the `true` variant is unreachable; the `if (false)` variant is killed by the picker tests but cannot be split from them by mutator name
          if (pickerCard) requestMove(pickerCard, target)
        }}
      />

      {createOpen && (
        <CreateInterviewDialog
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          seniors={writableSeniors}
          // «усі» opens the form without a senior: its required field asks for one
          // Stryker disable next-line OptionalChaining: isSenior is true only when a user is known, so user is never undefined here
          defaultSeniorId={isSenior ? (user?.id ?? '') : allMode ? '' : boardSeniorId}
          isSenior={isSenior}
        />
      )}

      {/* D2: ADMIN and HR fill the project first; Save sends the one move with it. */}
      {hireCard && canCreateProject && (
        <CreateProjectFromHiredDialog
          open
          onClose={() => setHireState(null)}
          seniorName={hireCard.seniorName}
          companyName={hireCard.companyName}
          onHire={(project) => {
            const request = hireRequest()
            // Stryker disable next-line ConditionalExpression: this dialog renders only while hireCard is set, so hireRequest() never answers null here and the `false` variant is unreachable; the `if (true)` variant is killed by the Save tests but cannot be split from them by mutator name
            if (!request) return Promise.resolve(null)
            return hire(request, { project }).then(
              (updated) => {
                void queryClient.invalidateQueries({ queryKey: ['projects'] })
                return updated
              },
              (error: unknown) => {
                onHireError(error)
                return null
              },
            )
          }}
        />
      )}

      {/* D2: SENIOR and a writing MANAGER confirm, then a plain move (the API makes the draft project). */}
      {hireCard && !canCreateProject && (
        <HireConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open && !hirePending) setHireState(null)
          }}
          companyName={hireCard.companyName}
          seniorName={isSenior ? undefined : hireCard.seniorName}
          onConfirm={confirmHire}
          pending={hirePending}
        />
      )}
    </div>
  )
}
