/**
 * A stateful interviews board for the redesigned Interviews screen (interviews-v2 specs).
 *
 * Registered after `mockAuthAs`, so Playwright's LIFO matching puts it in front of the stateless
 * defaults of `mockProjectRoutes`. It keeps the cards, applies every create / edit / move / delete to
 * them, and records each request, so a refetch after a move shows what the server would hold.
 */
import type { Page, Request, Route } from '@playwright/test'
import { apiErrorEnvelopeSchema } from '../../../../packages/shared/src/schemas/api-errors'
import { interviewSchema } from '../../../../packages/shared/src/schemas/interviews'
import { API_RE, jsonValid, noContent } from './route-helpers'
import { INTERVIEWS } from './mock-data'

export type Card = Omit<(typeof INTERVIEWS)[number], 'stage' | 'createdProjectId'> & {
  stage: string
  createdProjectId?: string | null
}

export interface MoveCall {
  id: string
  body: { stage: string; position: number; project?: Record<string, unknown> }
}

export interface BoardMock {
  cards: Card[]
  moves: MoveCall[]
  edits: { id: string; body: Record<string, unknown> }[]
  deletes: string[]
  creates: Record<string, unknown>[]
  /** Every board GET URL (`/interviews?seniorId=…`), in order. */
  boardGets: string[]
  /** The next move answers 500 and changes nothing. */
  failNextMove(): void
  /** The next move waits until the returned function is called. */
  holdNextMove(): () => void
}

export const NEW_INTERVIEW_ID = 'c1000000-0000-4000-8000-0000000000aa'
export const NEW_PROJECT_ID = 'c2000000-0000-4000-8000-0000000000aa'

const RESERVED = new Set(['seniors', 'hr-summary', 'unmatched'])

function notFound(route: Route) {
  const body = { statusCode: 404, code: 'INTERVIEW_NOT_FOUND', message: 'Interview not found' }
  return jsonValid(route, apiErrorEnvelopeSchema, body, 404)
}

/** Moves `card` to `index` of `stage` and renumbers both columns of its senior, as the API does. */
function place(cards: Card[], card: Card, stage: string, index: number): Card[] {
  const column = (s: string) =>
    cards
      .filter((c) => c.seniorId === card.seniorId && c.stage === s && c.id !== card.id)
      .sort((a, b) => a.position - b.position)
  const target = column(stage)
  const placed = [...target.slice(0, index), { ...card, stage }, ...target.slice(index)]
  const next = new Map(placed.map((c, i) => [c.id, { ...c, position: i }]))
  if (stage !== card.stage)
    column(card.stage).forEach((c, i) => next.set(c.id, { ...c, position: i }))
  return cards.map((c) => next.get(c.id) ?? c)
}

export async function mockBoard(page: Page, initial: Card[] = INTERVIEWS): Promise<BoardMock> {
  let failNext = false
  let hold: Promise<void> | null = null
  const board: BoardMock = {
    cards: initial.map((c) => ({ ...c })),
    moves: [],
    edits: [],
    deletes: [],
    creates: [],
    boardGets: [],
    failNextMove: () => {
      failNext = true
    },
    holdNextMove: () => {
      let release = () => {}
      hold = new Promise<void>((resolve) => (release = resolve))
      return release
    },
  }

  await page.route(new RegExp(`${API_RE}/interviews(\\?.*)?$`), (route) => {
    const request = route.request()
    if (request.method() === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>
      board.creates.push(body)
      const card: Card = {
        ...INTERVIEWS[0]!,
        id: NEW_INTERVIEW_ID,
        companyName: String(body.companyName),
        vacancyUrl: (body.vacancyUrl as string | null) ?? null,
        callUrl: (body.callUrl as string | null) ?? null,
        stage: 'HR_SCREEN',
        position: board.cards.filter((c) => c.stage === 'HR_SCREEN').length,
      }
      board.cards = [...board.cards, card]
      return jsonValid(route, interviewSchema, card, 201)
    }
    board.boardGets.push(request.url())
    return jsonValid(route, interviewSchema.array(), board.cards)
  })

  await page.route(new RegExp(`${API_RE}/interviews/([^/?]+)$`), (route) => {
    const request = route.request()
    const id = new URL(request.url()).pathname.split('/').pop() ?? ''
    if (RESERVED.has(id)) return route.fallback()
    const card = board.cards.find((c) => c.id === id)
    if (!card) return notFound(route)
    if (request.method() === 'DELETE') {
      board.deletes.push(id)
      board.cards = board.cards.filter((c) => c.id !== id)
      return noContent(route, 200) // the API answers DELETE with 200 and an empty body
    }
    if (request.method() === 'PATCH') {
      const body = request.postDataJSON() as Record<string, unknown>
      board.edits.push({ id, body })
      const updated = { ...card, ...body }
      board.cards = board.cards.map((c) => (c.id === id ? updated : c))
      return jsonValid(route, interviewSchema, updated)
    }
    return jsonValid(route, interviewSchema, card)
  })

  await page.route(new RegExp(`${API_RE}/interviews/([^/?]+)/move$`), async (route) => {
    const request = route.request()
    const id = new URL(request.url()).pathname.split('/').at(-2) ?? ''
    const body = request.postDataJSON() as MoveCall['body']
    board.moves.push({ id, body })
    const waitFor = hold
    hold = null
    if (waitFor) await waitFor
    if (failNext) {
      failNext = false
      const body = { statusCode: 500, code: 'GENERIC', message: 'Internal server error' }
      return jsonValid(route, apiErrorEnvelopeSchema, body, 500)
    }
    const card = board.cards.find((c) => c.id === id)
    if (!card) return notFound(route)
    board.cards = place(board.cards, card, body.stage, body.position)
    if (body.project) {
      board.cards = board.cards.map((c) =>
        c.id === id ? { ...c, createdProjectId: NEW_PROJECT_ID } : c,
      )
    }
    return jsonValid(
      route,
      interviewSchema,
      board.cards.find((c) => c.id === id),
    )
  })

  return board
}

/** The next `PATCH /interviews/:id/move`. */
export function nextMove(page: Page): Promise<Request> {
  return page.waitForRequest(
    (r) => r.method() === 'PATCH' && /\/interviews\/[^/]+\/move$/.test(r.url()),
  )
}
