import { useMemo, useState } from 'react'
import {
  DndContext,
  DragOverlay,
  KeyboardCode,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
  type UniqueIdentifier,
} from '@dnd-kit/core'
import { useLingui } from '@lingui/react/macro'
import type { InterviewDto, InterviewStage } from '@crm/shared'
import { ALL_STAGES, STAGE_LABEL_MESSAGES } from '../constants'
import { InterviewCardStatic, KanbanBoard, KanbanColumn } from './KanbanColumn'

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
    if (/^[A-Z][A-Z_]*$/.test(String(id))) stageIds.push(String(id))
  })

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
      // Stryker disable next-line StringLiteral: best is always an index of sorted, so the fallback id is never read
      const bestR = droppableRects.get(sorted[best] ?? '')
      const bestDist = bestR ? Math.abs(curX - (bestR.left + bestR.width / 2)) : Infinity
      return dist < bestDist ? idx : best
    }, 0)
  }

  const nextIdx =
    event.code === KeyboardCode.Right
      ? Math.min(currentIdx + 1, sorted.length - 1)
      : Math.max(currentIdx - 1, 0)

  // Without any column nextIdx falls outside sorted; the fallback id then finds no rect either.
  // Stryker disable next-line StringLiteral: the fallback id only has to miss every droppable, and any non-stage text misses
  const rect = droppableRects.get(sorted[nextIdx] ?? '')
  if (!rect) return undefined

  // Return a point in the lower portion of the target column (80% down).
  // This avoids card droppables that cluster near the top and ensures
  // closestCenter resolves to the column area, not a nearby card.
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height * 0.8 }
}

export interface InterviewBoardProps {
  /** Every stage's cards in display order. */
  byStage: Record<InterviewStage, InterviewDto[]>
  isLoading: boolean
  showSenior: boolean
  selectedId: string | null
  canDrag: (interview: InterviewDto) => boolean
  canMove: (interview: InterviewDto) => boolean
  onOpen: (interview: InterviewDto) => void
  /** «Дії» > «Перемістити». */
  onMove: (interview: InterviewDto) => void
  /** A drop: the target stage, and the card it landed on (null = the column itself). */
  onDrop: (interview: InterviewDto, stage: InterviewStage, overId: string | null) => void
}

/** The desktop board: nine stage columns with drag and drop (pointer and keyboard). */
export function InterviewBoard({
  byStage,
  isLoading,
  showSenior,
  selectedId,
  canDrag,
  canMove,
  onOpen,
  onMove,
  onDrop,
}: InterviewBoardProps): React.JSX.Element {
  const { t } = useLingui()
  const [activeId, setActiveId] = useState<string | null>(null)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: kanbanKeyboardCoordinateGetter }),
  )
  const byId = useMemo(
    () => new Map(ALL_STAGES.flatMap((stage) => byStage[stage]).map((c) => [c.id, c])),
    [byStage],
  )
  const activeCard = activeId ? (byId.get(activeId) ?? null) : null

  function handleDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id))
  }

  function handleDragEnd({ active, over }: DragEndEvent) {
    setActiveId(null)
    if (!over) return
    const card = byId.get(String(active.id))
    if (!card) return
    const overId = String(over.id)
    if ((ALL_STAGES as string[]).includes(overId)) {
      onDrop(card, overId as InterviewStage, null)
      return
    }
    const overCard = byId.get(overId)
    if (overCard) onDrop(card, overCard.stage, overId)
  }

  // What a screen reader hears during a drag: dnd-kit's own texts are English and read out raw ids.
  const company = (id: UniqueIdentifier) => byId.get(String(id))?.companyName ?? ''
  /** The label of a stage column, or of the column that holds a card. */
  const stageLabel = (id: UniqueIdentifier) => {
    const stage = byId.get(String(id))?.stage ?? (id as InterviewStage)
    return t(STAGE_LABEL_MESSAGES[stage])
  }
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      const [name, stage] = [company(active.id), stageLabel(active.id)]
      return t`Картку «${name}» взято зі стадії «${stage}».`
    },
    onDragOver: ({ active, over }) => {
      const name = company(active.id)
      if (!over) return t`Картка «${name}» поза стадіями.`
      const stage = stageLabel(over.id)
      return t`Картка «${name}» над стадією «${stage}».`
    },
    onDragEnd: ({ active, over }) => {
      const name = company(active.id)
      if (!over) return t`Картку «${name}» відпущено поза стадіями, її не переміщено.`
      const stage = stageLabel(over.id)
      return t`Картку «${name}» відпущено на стадії «${stage}».`
    },
    onDragCancel: ({ active }) => {
      const name = company(active.id)
      return t`Переміщення скасовано, картка «${name}» лишилася на місці.`
    },
  }

  return (
    <DndContext
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable: t`Щоб перемістити картку, натисніть пробіл, стрілками вліво і вправо виберіть стадію та натисніть пробіл ще раз. Escape скасовує переміщення.`,
        },
      }}
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveId(null)}
    >
      <KanbanBoard isEmpty={byId.size === 0}>
        {ALL_STAGES.map((stage) => (
          <KanbanColumn
            key={stage}
            stage={stage}
            interviews={byStage[stage]}
            onCardClick={onOpen}
            canDrag={canDrag}
            canMove={canMove}
            onMove={onMove}
            showSenior={showSenior}
            selectedId={selectedId}
            isLoading={isLoading}
          />
        ))}
      </KanbanBoard>
      <DragOverlay>
        {activeCard && <InterviewCardStatic interview={activeCard} showSenior={showSenior} />}
      </DragOverlay>
    </DndContext>
  )
}
