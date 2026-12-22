import { useRoutePending } from '@/hooks/use-route-pending'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import {
  DndContext,
  DragOverlay,
  KeyboardCode,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
} from '@dnd-kit/core'
import { arrayMove } from '@dnd-kit/sortable'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { m } from 'motion/react'
import { z } from 'zod'
import { Plus, Unlink2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Trans } from '@lingui/react/macro'
import type { HiredProjectDto, InterviewDto, InterviewStage } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { api } from '@/lib/axios'
import { getApiErrorCode, getUserFacingErrorMessage } from '@/lib/axios-utils'
import { trackFeatureClick } from '@/lib/telemetry'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { RejoinTeamDialog } from '@/components/users/RejoinTeamDialog'
import { useActiveTeam } from '@/hooks/use-active-team'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { UsersRound } from 'lucide-react'
import { ACTIVE_STAGES, ALL_STAGES, TERMINAL_STAGES } from './constants'
import { InterviewCardStatic, KanbanColumn } from './components/KanbanColumn'
import { InterviewDetailSheet } from './components/InterviewDetailSheet'
import { CreateInterviewDialog } from './components/CreateInterviewDialog'
import { CreateProjectFromHiredDialog } from './components/CreateProjectFromHiredDialog'
import { refreshBoardSeniorsOnNotExclusive, useBoardSeniors } from './use-board-seniors'

// coordinateGetter for KeyboardSensor on the Kanban board.
//
// ArrowLeft / ArrowRight navigate column-by-column using droppable rect centers.
// This is deterministic regardless of scroll position or how many cards are in
// each column — it does NOT rely on 25-px increments or sortable-item iteration.
// The approach makes E2E keyboard-drag tests reliable in headless Playwright.
const kanbanKeyboardCoordinateGetter: KeyboardCoordinateGetter = (
  event,
  { currentCoordinates, context: { droppableRects } },
) => {
  if (event.code !== KeyboardCode.Right && event.code !== KeyboardCode.Left) return undefined

  event.preventDefault()

  // Collect column droppable ids — stage ids are UPPER_SNAKE_CASE strings.
  const stageIds: string[] = []
  droppableRects.forEach((_rect, id) => {
    if (typeof id === 'string' && /^[A-Z][A-Z_]*$/.test(id)) stageIds.push(id)
  })

  if (stageIds.length === 0) return undefined

  // Sort columns left-to-right by rect center x.
  const sorted = stageIds.sort((a, b) => {
    const ra = droppableRects.get(a)
    const rb = droppableRects.get(b)
    return (ra?.left ?? 0) + (ra?.width ?? 0) / 2 - ((rb?.left ?? 0) + (rb?.width ?? 0) / 2)
  })

  // Find which column contains the current coordinates.
  const curX = currentCoordinates.x
  let currentIdx = sorted.findIndex((id) => {
    const r = droppableRects.get(id)
    return r && curX >= r.left && curX <= r.right
  })
  if (currentIdx === -1) {
    // Fallback: find nearest column center
    currentIdx = sorted.reduce((best, id, idx) => {
      const r = droppableRects.get(id)
      if (!r) return best
      const dist = Math.abs(curX - (r.left + r.width / 2))
      const bestR = droppableRects.get(sorted[best] ?? '')
      const bestDist = bestR ? Math.abs(curX - (bestR.left + bestR.width / 2)) : Infinity
      return dist < bestDist ? idx : best
    }, 0)
  }

  const nextIdx =
    event.code === KeyboardCode.Right
      ? Math.min(currentIdx + 1, sorted.length - 1)
      : Math.max(currentIdx - 1, 0)

  const targetId = sorted[nextIdx]
  if (!targetId) return undefined
  const rect = droppableRects.get(targetId)
  if (!rect) return undefined

  // Return a point in the lower portion of the target column (80% down).
  // This avoids card droppables that cluster near the top and ensures
  // closestCenter resolves to the column area, not a nearby card.
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height * 0.8 }
}

const searchSchema = z.object({
  seniorId: z.string().optional(),
})

// task-sources-07c (owner, 2026-11-19): the board has NO entry point into the
// vacancy queue any more, for any role. The queue is ADMIN/HR work on
// `/job-queue`; a senior only ever sees its outcome, as a card that appears in
// the `SUBMITTED` column of this board. The dialog that used to live here (and
// the suggestion/exclusion hooks behind it) were deleted with the entry point —
// there is nothing left to flip back on.

export const Route = createFileRoute('/_authenticated/interviews/')({
  validateSearch: searchSchema,
  component: InterviewsPage,
})

// State for the "hired via DnD" create-project prompt
type HiredDndState = {
  interview: InterviewDto
  seniorName: string
  /** Where the drop asked to put the card in HIRED; the move is sent only on Save. */
  position: number
} | null

function InterviewsPage() {
  // Drop role - phase 1 fix (AC4): DROP must not access /interviews —
  // sidebar already hides the link, but a direct URL navigation should also
  // redirect away. Mirrors the guard pattern used by /projects.
  useRoleGuard(['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'MANAGER'])
  const { user } = useAuth()
  const queryClient = useQueryClient()

  const isAdmin = user?.role === 'ADMIN'
  const isHR = user?.role === 'HR'
  const isSenior = user?.role === 'SENIOR'
  const isManager = user?.role === 'MANAGER'
  const isJunior = user?.role === 'JUNIOR'
  // ADMIN and HR can create projects from hired candidates
  const canCreateProject = isAdmin || isHR

  const search = Route.useSearch()
  const navigate = useNavigate()
  const [createOpen, setCreateOpen] = useState(false)
  const [selectedCard, setSelectedCard] = useState<InterviewDto | null>(null)
  const [activeCardId, setActiveCardId] = useState<string | null>(null)

  // QA-M-40: a drop into HIRED that must create a project waits here for the hire dialog.
  const [hiredDndState, setHiredDndState] = useState<HiredDndState>(null)

  function setSelectedSeniorId(id: string) {
    void navigate({ to: '/interviews', search: { seniorId: id }, replace: true })
  }

  // task-hr-drop-team-senior-board: single source of truth for the board
  // selector — ADMIN/HR only (SENIOR sees only their own board via
  // effectiveSeniorId = user.id below and never needs this list). Backed by
  // the SAME team-scope function that gates GET /interviews, so a drop-team
  // HR sees exactly the boards they can actually open (see the hook's own
  // docblock for the divergence this replaces).
  const asksSeniors = isAdmin || isHR || isManager
  const seniorsQuery = useBoardSeniors(asksSeniors)
  const { data: seniors = [] } = seniorsQuery

  const effectiveSeniorId = isSenior ? (user?.id ?? '') : (search.seniorId ?? seniors[0]?.id ?? '')
  // manager-role plan PR 3b: a MANAGER writes only on a board whose senior is
  // exclusively his — the API marks it per senior (`canWrite`) and refuses the rest.
  const managerCanWrite =
    isManager && seniors.find((s) => s.id === effectiveSeniorId)?.canWrite === true
  const canCreate = isAdmin || isHR || isSenior || managerCanWrite
  const canDrag = isAdmin || isHR || managerCanWrite
  const canMove = isAdmin || isHR || isSenior || managerCanWrite

  const asksInterviews = !!effectiveSeniorId && !isJunior
  const interviewsQuery = useQuery<InterviewDto[]>({
    queryKey: ['interviews', effectiveSeniorId],
    queryFn: () =>
      api.get<InterviewDto[]>(`/interviews?seniorId=${effectiveSeniorId}`).then((r) => r.data),
    enabled: asksInterviews,
  })
  // Stryker disable next-line ArrayDeclaration: an entry without a stage lands in no column
  const { data: interviewsList = [] } = interviewsQuery
  const { isTeamless: isTeamlessSenior, isLoading: isTeamLoading } = useActiveTeam()

  // The seniors list first, then the interviews: without an answer columns would read a false 0.
  // `isPending`, not `isLoading`: an offline request is paused, not in flight, and has no answer either.
  const boardUnknown = asksSeniors && !effectiveSeniorId
  const boardQuery = boardUnknown ? seniorsQuery : interviewsQuery
  const boardPending = (boardUnknown || asksInterviews) && boardQuery.isPending
  // The API refuses a SENIOR without a team, who has his own screen below: wait for the team first.
  const maybeTeamless = isSenior && isTeamLoading && boardQuery.isLoadingError

  const byStage = useMemo(() => {
    const map: Record<string, InterviewDto[]> = {}
    for (const stage of ALL_STAGES) map[stage] = []
    for (const i of interviewsList) map[i.stage]?.push(i)
    for (const stage of ALL_STAGES) map[stage]!.sort((a, b) => a.position - b.position)
    return map
  }, [interviewsList])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    // KeyboardSensor enables a11y keyboard drag-and-drop.
    // kanbanKeyboardCoordinateGetter navigates column-by-column using droppable
    // rect centers — deterministic regardless of scroll position or column fill.
    useSensor(KeyboardSensor, { coordinateGetter: kanbanKeyboardCoordinateGetter }),
  )
  const activeCard = activeCardId
    ? (interviewsList.find((i) => i.id === activeCardId) ?? null)
    : null

  const moveMutation = useMutation({
    mutationFn: ({
      id,
      stage,
      position,
      project,
    }: {
      id: string
      stage: InterviewStage
      position: number
      project?: HiredProjectDto
    }) =>
      api
        .patch<InterviewDto>(`/interviews/${id}/move`, { stage, position, project })
        .then((r) => r.data),
    onError: (error) => {
      queryClient.invalidateQueries({ queryKey: ['interviews', effectiveSeniorId] })
      refreshBoardSeniorsOnNotExclusive(queryClient, error)
      toast.error(getUserFacingErrorMessage(error))
      // CR-M-2: another hire made the project first; the list shows it, the dialog keeps the values.
      if (getApiErrorCode(error) === 'INTERVIEW_PROJECT_ALREADY_EXISTS') {
        void queryClient.invalidateQueries({ queryKey: ['projects'] })
      }
    },
    onSuccess: (_updated, variables) => {
      queryClient.invalidateQueries({ queryKey: ['interviews', effectiveSeniorId] })
      if (variables.stage === 'HIRED')
        void queryClient.invalidateQueries({ queryKey: ['projects'] })
    },
  })

  function handleDragStart(event: DragStartEvent) {
    setActiveCardId(event.active.id as string)
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveCardId(null)
    const { active, over } = event
    if (!over) return

    const draggedId = active.id as string
    const overId = over.id as string
    const draggedCard = interviewsList.find((i) => i.id === draggedId)
    if (!draggedCard) return

    // Only admin/HR can move terminal cards
    if (TERMINAL_STAGES.includes(draggedCard.stage) && !isAdmin && !isHR && !managerCanWrite) return

    const overIsStage = (ACTIVE_STAGES as string[]).concat(TERMINAL_STAGES).includes(overId)
    let targetStage: InterviewStage
    let targetIndex: number

    const sourceColumn = byStage[draggedCard.stage] ?? []

    if (overIsStage) {
      targetStage = overId as InterviewStage
      targetIndex = byStage[targetStage]?.length ?? 0
    } else {
      const overCard = interviewsList.find((i) => i.id === overId)
      if (!overCard) return
      targetStage = overCard.stage
      const targetColumn = byStage[targetStage] ?? []
      targetIndex = targetColumn.findIndex((i) => i.id === overId)
      if (targetIndex === -1) targetIndex = targetColumn.length
    }

    const oldIndex = sourceColumn.findIndex((i) => i.id === draggedId)
    if (draggedCard.stage === targetStage && oldIndex === targetIndex) return

    // QA-M-40: a hire that creates a project asks for it first. Nothing moves until Save; Cancel
    // leaves the card in its column. A card that already has its project moves plainly. CR-L-1: a
    // reorder inside HIRED of a card without a project creates one too, so it asks as well.
    if (targetStage === 'HIRED' && canCreateProject && !draggedCard.createdProjectId) {
      setHiredDndState({
        interview: draggedCard,
        seniorName: draggedCard.seniorName,
        position: targetIndex,
      })
      return
    }

    queryClient.setQueryData<InterviewDto[]>(['interviews', effectiveSeniorId], (old) => {
      if (!old) return old

      if (draggedCard.stage === targetStage) {
        // Same column — reorder with arrayMove, reassign positions by index
        const col = [...sourceColumn]
        const reordered = arrayMove(col, oldIndex, targetIndex)
        const updated = new Map(reordered.map((c, idx) => [c.id, { ...c, position: idx }]))
        return old.map((i) => updated.get(i.id) ?? i)
      } else {
        // Cross-column move — insert into target, shift positions
        const targetColumn = (byStage[targetStage] ?? []).filter((i) => i.id !== draggedId)
        targetColumn.splice(targetIndex, 0, { ...draggedCard, stage: targetStage })
        const updatedTarget = new Map(targetColumn.map((c, idx) => [c.id, { ...c, position: idx }]))
        const updatedSource = new Map(
          sourceColumn
            .filter((i) => i.id !== draggedId)
            .map((c, idx) => [c.id, { ...c, position: idx }]),
        )
        return old.map((i) => updatedTarget.get(i.id) ?? updatedSource.get(i.id) ?? i)
      }
    })

    // task-telemetry-web: not a click — the delegated [data-track] listener
    // can't see a dnd-kit drag, so this feature signal is fired manually,
    // gated on an ACTUAL move (the early-returns above already ruled out a
    // same-column no-op reorder).
    trackFeatureClick('interview-kanban-drag')
    moveMutation.mutate({ id: draggedId, stage: targetStage, position: targetIndex })
  }

  // Drop role - phase 1 (AC7): teamless SENIOR empty state. Hook order
  // is stable — `useActiveTeam` always runs; the gate just toggles render.
  const { pending: routePending, showSkeleton } = useRoutePending(boardPending || maybeTeamless)
  const [rejoinDialogOpen, setRejoinDialogOpen] = useState(false)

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

  if (isSenior && !isTeamLoading && isTeamlessSenior) {
    return (
      <div className="flex flex-col h-full px-6 pt-4">
        <div
          className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border py-24 text-center"
          data-testid="interviews-teamless-empty-state"
        >
          <UsersRound className="h-10 w-10 text-muted-foreground/30" />
          <p className="mt-4 text-sm font-medium">
            <Trans>У вас немає активної команди</Trans>
          </p>
          <p className="mt-1 text-xs text-muted-foreground max-w-md">
            <Trans>Доступ до співбесід відкриється, щойно ви створите або оберете команду.</Trans>
          </p>
          <Button size="sm" className="mt-4 gap-1.5" onClick={() => setRejoinDialogOpen(true)}>
            <Plus className="h-4 w-4" />
            <Trans>Створити або обрати команду</Trans>
          </Button>
        </div>
        <RejoinTeamDialog open={rejoinDialogOpen} onClose={() => setRejoinDialogOpen(false)} />
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full min-h-0 overflow-hidden" data-testid="interviews-page">
      <m.div
        className="px-6 pt-4 mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between shrink-0"
        initial={false}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
      >
        <div className="flex items-center gap-3 flex-wrap">
          {((isAdmin && seniors.length > 0) || isHR || isManager) && (
            <div className="flex items-center gap-2">
              <select
                className="h-9 rounded-md border border-border bg-input px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                value={effectiveSeniorId}
                onChange={(e) => setSelectedSeniorId(e.target.value)}
              >
                {seniors.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.displayName}
                  </option>
                ))}
              </select>
              {effectiveSeniorId && (
                <Link
                  to="/profile/$userId"
                  params={{ userId: effectiveSeniorId }}
                  className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2"
                >
                  <Trans>Профіль</Trans>
                </Link>
              )}
            </div>
          )}

          {canCreate && (
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="mr-1.5 h-4 w-4" />
              <Trans>Нова співбесіда</Trans>
            </Button>
          )}

          {isAdmin && (
            <Button size="sm" variant="outline" asChild>
              <Link to="/interviews/unmatched">
                <Unlink2 className="mr-1.5 h-4 w-4" />
                <Trans>Неприв’язані записи</Trans>
              </Link>
            </Button>
          )}
        </div>
      </m.div>

      <div className="flex flex-1 min-h-0 overflow-x-auto overflow-y-hidden pb-6">
        {routePending && !showSkeleton ? null : routePending ? (
          <div className="flex gap-3 px-6">
            {ACTIVE_STAGES.map((s) => (
              <div key={s} className="flex flex-col min-w-44 w-44 shrink-0 gap-2">
                <Skeleton className="h-7 w-full" />
                {[1, 2].map((i) => (
                  <Skeleton key={i} className="h-20 w-full" />
                ))}
              </div>
            ))}
          </div>
        ) : boardQuery.isLoadingError ? (
          <div className="flex-1 px-6">
            <Alert variant="destructive">
              <AlertDescription className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <span>
                  <Trans>Не вдалося завантажити співбесіди.</Trans>
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className="min-h-11 lg:min-h-0"
                  onClick={() => void boardQuery.refetch()}
                >
                  <Trans>Повторити</Trans>
                </Button>
              </AlertDescription>
            </Alert>
          </div>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
          >
            <m.div
              className="flex gap-3 items-stretch h-full px-6"
              initial={false}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.4, delay: 0.1 }}
            >
              {ACTIVE_STAGES.map((stage, idx) => (
                <m.div
                  key={stage}
                  className="h-full"
                  initial={false}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.3, delay: idx * 0.05 }}
                >
                  <KanbanColumn
                    stage={stage}
                    interviews={byStage[stage] ?? []}
                    onCardClick={setSelectedCard}
                    canDrag={canDrag}
                  />
                </m.div>
              ))}

              <div className="shrink-0 self-stretch w-px bg-border/60 mx-1" />

              {TERMINAL_STAGES.map((stage, idx) => (
                <m.div
                  key={stage}
                  className="h-full"
                  initial={false}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.3, delay: (ACTIVE_STAGES.length + idx) * 0.05 }}
                >
                  <KanbanColumn
                    stage={stage}
                    interviews={byStage[stage] ?? []}
                    onCardClick={setSelectedCard}
                    canDrag={canDrag}
                  />
                </m.div>
              ))}
            </m.div>
            <DragOverlay>
              {activeCard && <InterviewCardStatic interview={activeCard} />}
            </DragOverlay>
          </DndContext>
        )}
      </div>

      {selectedCard && (
        <InterviewDetailSheet
          interview={selectedCard}
          open={!!selectedCard}
          onClose={() => setSelectedCard(null)}
          onSaved={(updated) => setSelectedCard(updated)}
          onDeleted={() => setSelectedCard(null)}
          canEdit={!isManager || managerCanWrite}
          canViewRecordings={!isManager}
          canDelete={isAdmin || isHR}
          canMove={canMove}
          canMoveTerminal={canMove}
          canCreateProject={canCreateProject}
        />
      )}

      {createOpen && (
        <CreateInterviewDialog
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          seniors={isManager ? seniors.filter((s) => s.canWrite) : seniors}
          defaultSeniorId={isSenior ? (user?.id ?? '') : effectiveSeniorId}
          isSenior={isSenior}
        />
      )}

      {/* QA-M-40: the hire dialog of a drop into HIRED, rendered at page level (not inside the
          Sheet) so its portal and focus trap work on their own. Save sends the one move. */}
      {hiredDndState && (
        <CreateProjectFromHiredDialog
          open={!!hiredDndState}
          onClose={() => setHiredDndState(null)}
          seniorName={hiredDndState.seniorName}
          companyName={hiredDndState.interview.companyName}
          onHire={(project) =>
            moveMutation
              .mutateAsync({
                id: hiredDndState.interview.id,
                stage: 'HIRED',
                position: hiredDndState.position,
                project,
              })
              .catch(() => null)
          }
        />
      )}
    </div>
  )
}
