import { createElement, useRef } from 'react'
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useLingui } from '@lingui/react/macro'
import { toast, type ExternalToast } from 'sonner'
import type { InterviewDto, InterviewStage } from '@crm/shared'
import { api } from '@/lib/axios'
import { getUserFacingErrorMessage } from '@/lib/axios-utils'
import { MoveSnackbar } from './components/MoveSnackbar'
import { STAGE_LABEL_MESSAGES } from './constants'
import { invalidateBoards, refreshBoardSeniorsOnNotExclusive } from './use-board-seniors'

export interface InterviewMoveRequest {
  /** The card as it is now (stage, position, seniorId, createdProjectId). */
  interview: InterviewDto
  /** Target stage. */
  stage: InterviewStage
  /** Index among the cards of interview.seniorId in `stage`, excluding the card itself.
   *  Omitted = last (the menu and the detail omit it; the desktop drop passes it). */
  position?: number
}

export type InterviewMoveResult =
  /** Optimistic write done, request in flight. */
  | { status: 'sent' }
  /** Same stage and same index: nothing written, nothing sent. */
  | { status: 'unchanged' }
  /** Target HIRED and the card has no linked project: nothing written, nothing sent; the caller opens
   *  its hire dialog and then calls `hire`. */
  | { status: 'needs-hire' }

export interface UseInterviewMoveOptions {
  /** The board query this move writes to, e.g. ['interviews', seniorId] or a stage-B "all" key.
   *  The cache value is InterviewDto[] (possibly several seniors). The hook never builds a key itself. */
  queryKey: QueryKey
}

export interface UseInterviewMove {
  move: (request: InterviewMoveRequest) => InterviewMoveResult
  /** The hire move, sent by the caller when its project form is saved. Not optimistic, no undo.
   *  `extraBody` is merged into the PATCH body (the page passes `{ project }`; the API refuses a hire without it).
   *  Resolves with the updated card after writing it into the cache; rejects with the axios error. */
  hire: (
    request: InterviewMoveRequest,
    extraBody?: Record<string, unknown>,
  ) => Promise<InterviewDto>
  isPending: boolean
}

const SNACKBAR_TOAST: ExternalToast = {
  // MoveSnackbar owns the 6 s window: sonner cannot pause its timer while focus is inside a toast
  duration: Infinity,
  position: 'bottom-center',
  // above the phone tab bar: globals.css sets --modal-bottom on body when the tab bar exists
  style: { bottom: 'var(--modal-bottom, 0px)' },
  // the global toaster pads every toast for its close button on phones; this one has none.
  // [&&] doubles the selector so it beats that equally !important class.
  // sonner sets `width: var(--width)` only on styled toasts; a custom one would shrink and sit left
  // above 600 px (below it sonner's own phone rule sets the width)
  // Stryker disable next-line ObjectLiteral,StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
  classNames: { toast: 'max-sm:[&&]:pl-0! w-(--width)' },
}

/** One senior's column in position order, without the card `excludeId`. */
function columnOf(
  cards: InterviewDto[],
  seniorId: string,
  stage: InterviewStage,
  excludeId?: string,
): InterviewDto[] {
  return cards
    .filter((c) => c.seniorId === seniorId && c.stage === stage && c.id !== excludeId)
    .sort((a, b) => a.position - b.position)
}

/** The requested index clamped to the target column without the card; omitted = last. */
function resolveIndex(
  cards: InterviewDto[],
  card: InterviewDto,
  stage: InterviewStage,
  position?: number,
) {
  const length = columnOf(cards, card.seniorId, stage, card.id).length
  return Math.min(Math.max(position ?? length, 0), length)
}

/** The card placed at `index` of `stage`; its senior's source and target columns renumbered 0..n-1. */
function applyMove(
  cards: InterviewDto[],
  card: InterviewDto,
  stage: InterviewStage,
  index: number,
) {
  const source = columnOf(cards, card.seniorId, card.stage, card.id)
  // for the same stage this rebuilds the column source already holds
  const target = columnOf(cards, card.seniorId, stage, card.id)
  const placed = [...target.slice(0, index), { ...card, stage }, ...target.slice(index)]
  const next = new Map(placed.map((c, i) => [c.id, { ...c, position: i }]))
  if (stage !== card.stage) source.forEach((c, i) => next.set(c.id, { ...c, position: i }))
  return cards.map((c) => next.get(c.id) ?? c)
}

/**
 * Every stage move of an interview card (menu, detail, desktop drop): an optimistic write to the given
 * board cache, `PATCH /interviews/:id/move`, an undo snackbar, rollback on failure, and `needs-hire` for
 * a first move to HIRED (the caller opens its project form, whose save calls `hire`).
 */
export function useInterviewMove({ queryKey }: UseInterviewMoveOptions): UseInterviewMove {
  const queryClient = useQueryClient()
  const { t } = useLingui()
  // a newer move or hire bumps it; an older request then neither rolls back nor refetches over it
  const seqRef = useRef(0)
  const snackbarRef = useRef<string | number | null>(null)

  const patch = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      api.patch<InterviewDto>(`/interviews/${id}/move`, body).then((r) => r.data),
  })

  const readBoard = () => queryClient.getQueryData<InterviewDto[]>(queryKey) ?? []
  const invalidate = () => invalidateBoards(queryClient)

  function showSnackbar(stage: InterviewStage, onUndo?: () => void) {
    if (snackbarRef.current !== null) toast.dismiss(snackbarRef.current)
    const label = t(STAGE_LABEL_MESSAGES[stage])
    const message = t`Перенесено на стадію «${label}»`
    const actionLabel = onUndo
      ? // Stryker disable next-line ObjectLiteral,StringLiteral: Lingui's t() macro must read this descriptor as a literal at compile time; an instrumented literal misses the catalog entry and the dry run fails before any mutant
        t({ message: 'Скасувати', context: 'undo a stage move' })
      : undefined
    snackbarRef.current = toast.custom(
      (id) => createElement(MoveSnackbar, { toastId: id, message, actionLabel, onAction: onUndo }),
      SNACKBAR_TOAST,
    )
  }

  function send(request: InterviewMoveRequest, undoable: boolean): InterviewMoveResult {
    const { stage } = request
    if (stage === 'HIRED' && !request.interview.createdProjectId) return { status: 'needs-hire' }

    const cards = readBoard()
    const card = cards.find((c) => c.id === request.interview.id) ?? request.interview
    const fromStage = card.stage
    const fromIndex = columnOf(cards, card.seniorId, fromStage).findIndex((c) => c.id === card.id)
    const index = resolveIndex(cards, card, stage, request.position)
    if (stage === fromStage && index === fromIndex) return { status: 'unchanged' }

    const seq = ++seqRef.current
    void queryClient.cancelQueries({ queryKey })
    const snapshot = queryClient.getQueryData(queryKey)
    queryClient.setQueryData(queryKey, applyMove(cards, card, stage, index))

    patch.mutateAsync({ id: card.id, body: { stage, position: index } }).then(
      (updated) => {
        if (seq !== seqRef.current) return
        invalidate()
        // a card that enters HIRED changes its project's state: the projects list shows it
        if (stage === 'HIRED') void queryClient.invalidateQueries({ queryKey: ['projects'] })
        if (!undoable) return
        // moving a project-less card back into HIRED needs the project form: without it the API answers
        // 400 INTERVIEW_HIRE_PROJECT_REQUIRED
        const canUndo = fromStage !== 'HIRED' || Boolean(updated.createdProjectId)
        showSnackbar(
          stage,
          canUndo
            ? () => {
                const now = readBoard().find((c) => c.id === updated.id) ?? updated
                send({ interview: now, stage: fromStage, position: fromIndex }, false)
              }
            : undefined,
        )
      },
      (error: unknown) => {
        if (seq === seqRef.current) {
          queryClient.setQueryData(queryKey, snapshot)
          invalidate()
        }
        refreshBoardSeniorsOnNotExclusive(queryClient, error)
        toast.error(getUserFacingErrorMessage(error))
      },
    )
    return { status: 'sent' }
  }

  async function hire(request: InterviewMoveRequest, extraBody?: Record<string, unknown>) {
    const cards = readBoard()
    const card = cards.find((c) => c.id === request.interview.id) ?? request.interview
    const position = resolveIndex(cards, card, 'HIRED', request.position)
    ++seqRef.current
    try {
      const updated = await patch.mutateAsync({
        id: card.id,
        body: { stage: 'HIRED', position, ...extraBody },
      })
      queryClient.setQueryData<InterviewDto[]>(queryKey, (old) =>
        old?.map((c) => (c.id === updated.id ? updated : c)),
      )
      invalidate()
      showSnackbar('HIRED')
      return updated
    } catch (error) {
      invalidate()
      refreshBoardSeniorsOnNotExclusive(queryClient, error)
      throw error
    }
  }

  return { move: (request) => send(request, true), hire, isPending: patch.isPending }
}
