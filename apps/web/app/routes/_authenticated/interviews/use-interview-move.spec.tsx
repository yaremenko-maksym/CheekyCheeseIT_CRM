/**
 * Unit coverage for useInterviewMove (interviews redesign, stage A leaf L1): every stage move of a card
 * (menu, detail, desktop drop) goes through this hook, so its optimistic write, undo, rollback and the
 * first-hire gate are pinned here against the REAL hook with a mocked `api` and a mocked `sonner`.
 *
 * The cache is seeded with `setQueryData` and has no observer, so `invalidateQueries` never refetches
 * over an assertion; invalidation is checked through a spy instead.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactElement, ReactNode } from 'react'
import type { InterviewDto, InterviewStage } from '@crm/shared'
import { I18nTestProvider } from '@/test/i18n'

const { patchMock, toastMock } = vi.hoisted(() => {
  const toastFn = Object.assign(vi.fn(), {
    custom: vi.fn(
      (_render: (id: string | number) => ReactElement, _options?: unknown) => 'toast-1',
    ),
    error: vi.fn(),
    dismiss: vi.fn(),
  })
  return { patchMock: vi.fn(), toastMock: toastFn }
})
vi.mock('@/lib/axios', () => ({ api: { patch: patchMock } }))
vi.mock('sonner', () => ({ toast: toastMock }))

const { refreshMock } = vi.hoisted(() => ({ refreshMock: vi.fn() }))
vi.mock('./use-board-seniors', async (orig) => ({
  ...(await orig<typeof import('./use-board-seniors')>()),
  refreshBoardSeniorsOnNotExclusive: refreshMock,
}))

import { useInterviewMove } from './use-interview-move'

const KEY = ['interviews', 'all'] as const
/** Every board, not the selector's list (use-board-seniors.spec.ts proves the predicate). */
const BOARDS = { queryKey: ['interviews'], predicate: expect.any(Function) }
const S1 = '11111111-1111-4111-8111-111111111111'
const S2 = '22222222-2222-4222-8222-222222222222'
const PROJECT = '33333333-3333-4333-8333-333333333333'

function card(
  id: string,
  seniorId: string,
  stage: InterviewStage,
  position: number,
  createdProjectId: string | null = null,
): InterviewDto {
  return {
    id,
    seniorId,
    seniorName: 'Senior',
    hrId: null,
    hrName: null,
    companyName: `Company ${id}`,
    vacancyUrl: null,
    callUrl: null,
    scheduledAt: null,
    stage,
    notesDomain: null,
    notesTechStack: null,
    notesTeamSize: null,
    notesBenefits: null,
    notesPaymentType: null,
    notesSalaryReview: null,
    notesCorpTech: null,
    notesGeneral: null,
    position,
    createdProjectId,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  }
}

/** Board fixture: senior S1 has a, b in HR_SCREEN and c, d in TECH_INTERVIEW; S2 has x in TECH_INTERVIEW. */
function board(): InterviewDto[] {
  return [
    card('d', S1, 'TECH_INTERVIEW', 1),
    card('a', S1, 'HR_SCREEN', 0),
    card('x', S2, 'TECH_INTERVIEW', 0),
    card('b', S1, 'HR_SCREEN', 1),
    card('c', S1, 'TECH_INTERVIEW', 0),
  ]
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function setup(cards: InterviewDto[] = board()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(KEY, cards)
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <I18nTestProvider>{children}</I18nTestProvider>
    </QueryClientProvider>
  )
  const hook = renderHook(() => useInterviewMove({ queryKey: KEY }), { wrapper })
  return { qc, invalidate, hook }
}

/** Ids of one senior's column, in position order, with their positions. */
function column(qc: QueryClient, seniorId: string, stage: InterviewStage) {
  return (qc.getQueryData<InterviewDto[]>(KEY) ?? [])
    .filter((i) => i.seniorId === seniorId && i.stage === stage)
    .sort((x, y) => x.position - y.position)
    .map((i) => `${i.id}:${i.position}`)
}

function find(qc: QueryClient, id: string) {
  return qc.getQueryData<InterviewDto[]>(KEY)?.find((i) => i.id === id)
}

/** Renders the last snackbar the hook handed to `toast.custom`. */
function renderLastSnackbar() {
  const calls = toastMock.custom.mock.calls
  const [renderToast] = calls[calls.length - 1]!
  return render(<I18nTestProvider>{renderToast('toast-1')}</I18nTestProvider>)
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  patchMock.mockReset()
  toastMock.custom.mockClear()
  toastMock.error.mockClear()
  toastMock.dismiss.mockClear()
  refreshMock.mockClear()
})

describe('useInterviewMove — move', () => {
  it('writes the card into the target column at the index, renumbers both columns and PATCHes {stage, position}', async () => {
    // catches: a wrong optimistic index or a missing renumber of the source column
    patchMock.mockResolvedValue({ data: card('a', S1, 'TECH_INTERVIEW', 1) })
    const { qc, hook } = setup()

    let result
    act(() => {
      result = hook.result.current.move({
        interview: card('a', S1, 'HR_SCREEN', 0),
        stage: 'TECH_INTERVIEW',
        position: 1,
      })
    })

    expect(result).toEqual({ status: 'sent' })
    expect(column(qc, S1, 'TECH_INTERVIEW')).toEqual(['c:0', 'a:1', 'd:2'])
    expect(column(qc, S1, 'HR_SCREEN')).toEqual(['b:0'])
    await flush()
    expect(patchMock).toHaveBeenCalledWith('/interviews/a/move', {
      stage: 'TECH_INTERVIEW',
      position: 1,
    })
    const options = toastMock.custom.mock.calls[0]![1] as Record<string, unknown>
    expect(options).toMatchObject({ position: 'bottom-center', duration: Infinity })
    // above the phone tab bar, which publishes its height as --modal-bottom
    expect(options.style).toEqual({ bottom: expect.stringContaining('--modal-bottom') })
    renderLastSnackbar()
    expect(screen.getByRole('status')).toHaveTextContent('Перенесено на стадію «Технічна»')
  })

  it('reorders inside one column', async () => {
    // catches: a same-column move that duplicates the card or skips the renumber
    patchMock.mockReturnValue(new Promise(() => {}))
    const { qc, hook } = setup()

    act(() => {
      hook.result.current.move({
        interview: card('d', S1, 'TECH_INTERVIEW', 1),
        stage: 'TECH_INTERVIEW',
        position: 0,
      })
    })

    expect(column(qc, S1, 'TECH_INTERVIEW')).toEqual(['d:0', 'c:1'])
    await flush()
    expect(patchMock).toHaveBeenCalledWith('/interviews/d/move', {
      stage: 'TECH_INTERVIEW',
      position: 0,
    })
  })

  it('appends after the senior’s other cards when position is omitted, leaving other seniors untouched', async () => {
    // catches: counting another senior's cards in the target index, or renumbering their column
    patchMock.mockReturnValue(new Promise(() => {}))
    const { qc, hook } = setup()

    act(() => {
      hook.result.current.move({
        interview: card('a', S1, 'HR_SCREEN', 0),
        stage: 'TECH_INTERVIEW',
      })
    })

    expect(column(qc, S1, 'TECH_INTERVIEW')).toEqual(['c:0', 'd:1', 'a:2'])
    expect(column(qc, S2, 'TECH_INTERVIEW')).toEqual(['x:0'])
    await flush()
    expect(patchMock).toHaveBeenCalledWith('/interviews/a/move', {
      stage: 'TECH_INTERVIEW',
      position: 2,
    })
  })

  it('answers unchanged for the same stage and index, writing and sending nothing', () => {
    // catches: a no-op drop or menu pick that still fires a request and an undo snackbar
    const { qc, hook } = setup()
    const before = qc.getQueryData(KEY)

    let atIndex
    let atEnd
    act(() => {
      atIndex = hook.result.current.move({
        interview: card('a', S1, 'HR_SCREEN', 0),
        stage: 'HR_SCREEN',
        position: 0,
      })
      atEnd = hook.result.current.move({
        interview: card('b', S1, 'HR_SCREEN', 1),
        stage: 'HR_SCREEN',
      })
    })

    expect(atIndex).toEqual({ status: 'unchanged' })
    expect(atEnd).toEqual({ status: 'unchanged' })
    expect(patchMock).not.toHaveBeenCalled()
    expect(qc.getQueryData(KEY)).toBe(before)
  })

  it('invalidates the board after a successful move', async () => {
    // catches: a board left on the optimistic guess instead of the server's numbering
    patchMock.mockResolvedValue({ data: card('a', S1, 'TECH_INTERVIEW', 2) })
    const { invalidate, hook } = setup()

    act(() => {
      hook.result.current.move({
        interview: card('a', S1, 'HR_SCREEN', 0),
        stage: 'TECH_INTERVIEW',
      })
    })
    await flush()

    expect(invalidate).toHaveBeenCalledWith(BOARDS)
  })
})

describe('useInterviewMove — undo', () => {
  it('«Скасувати» sends the old stage at the old position and shows no new snackbar', async () => {
    // catches: an undo that returns the card to the wrong stage/index, or stacks another snackbar
    patchMock.mockResolvedValueOnce({ data: card('b', S1, 'TECH_INTERVIEW', 2) })
    const { qc, hook } = setup()

    act(() => {
      hook.result.current.move({
        interview: card('b', S1, 'HR_SCREEN', 1),
        stage: 'TECH_INTERVIEW',
      })
    })
    await flush()

    patchMock.mockResolvedValueOnce({ data: card('b', S1, 'HR_SCREEN', 1) })
    renderLastSnackbar()
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))

    expect(column(qc, S1, 'HR_SCREEN')).toEqual(['a:0', 'b:1'])
    await flush()
    expect(patchMock).toHaveBeenLastCalledWith('/interviews/b/move', {
      stage: 'HR_SCREEN',
      position: 1,
    })
    expect(toastMock.custom).toHaveBeenCalledTimes(1)
  })

  it('dismisses the previous snackbar when a newer move lands', async () => {
    // catches: two live «Скасувати» buttons, the older one undoing with stale indices
    patchMock.mockResolvedValue({ data: card('a', S1, 'TECH_INTERVIEW', 2) })
    const { hook } = setup()

    act(() => {
      hook.result.current.move({
        interview: card('a', S1, 'HR_SCREEN', 0),
        stage: 'TECH_INTERVIEW',
      })
    })
    await flush()
    // sonner's dismiss with no id closes every toast, an error toast included
    expect(toastMock.dismiss).not.toHaveBeenCalled()
    act(() => {
      hook.result.current.move({
        interview: card('b', S1, 'HR_SCREEN', 0),
        stage: 'TECH_INTERVIEW',
      })
    })
    await flush()

    expect(toastMock.dismiss).toHaveBeenCalledWith('toast-1')
  })
})

describe('useInterviewMove — failure', () => {
  it('rolls the cache back, shows the error toast and refreshes the selector', async () => {
    // catches: a failed move that leaves the card in its optimistic column with no feedback
    const error = new Error('boom')
    patchMock.mockRejectedValue(error)
    const { qc, invalidate, hook } = setup()
    const before = qc.getQueryData(KEY)

    act(() => {
      hook.result.current.move({
        interview: card('a', S1, 'HR_SCREEN', 0),
        stage: 'TECH_INTERVIEW',
      })
    })
    await flush()

    expect(qc.getQueryData(KEY)).toEqual(before)
    expect(toastMock.error).toHaveBeenCalledTimes(1)
    expect(refreshMock).toHaveBeenCalledWith(qc, error)
    expect(invalidate).toHaveBeenCalledWith(BOARDS)
    expect(toastMock.custom).not.toHaveBeenCalled()
  })

  it('a late failure of an older move does not overwrite a newer move', async () => {
    // catches: restoring the first move's snapshot, or refetching, over the second move's optimistic state
    const first = deferred<{ data: InterviewDto }>()
    patchMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(new Promise(() => {}))
    const { qc, invalidate, hook } = setup()

    act(() => {
      hook.result.current.move({
        interview: card('a', S1, 'HR_SCREEN', 0),
        stage: 'TECH_INTERVIEW',
      })
    })
    act(() => {
      hook.result.current.move({
        interview: card('b', S1, 'HR_SCREEN', 0),
        stage: 'TECH_INTERVIEW',
      })
    })
    const afterSecond = qc.getQueryData(KEY)
    invalidate.mockClear()

    first.reject(new Error('late'))
    await flush()

    expect(qc.getQueryData(KEY)).toBe(afterSecond)
    expect(invalidate).not.toHaveBeenCalled()
    expect(column(qc, S1, 'TECH_INTERVIEW')).toEqual(['c:0', 'd:1', 'a:2', 'b:3'])
    expect(toastMock.error).toHaveBeenCalledTimes(1)
  })

  it('a late success of an older move neither invalidates nor shows a snackbar', async () => {
    // catches: an older move's refetch or undo snackbar landing on top of a newer move
    const first = deferred<{ data: InterviewDto }>()
    patchMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(new Promise(() => {}))
    const { invalidate, hook } = setup()

    act(() => {
      hook.result.current.move({
        interview: card('a', S1, 'HR_SCREEN', 0),
        stage: 'TECH_INTERVIEW',
      })
    })
    act(() => {
      hook.result.current.move({
        interview: card('b', S1, 'HR_SCREEN', 0),
        stage: 'TECH_INTERVIEW',
      })
    })
    invalidate.mockClear()
    first.resolve({ data: card('a', S1, 'TECH_INTERVIEW', 2) })
    await flush()

    expect(invalidate).not.toHaveBeenCalled()
    expect(toastMock.custom).not.toHaveBeenCalled()
  })
})

describe('useInterviewMove — HIRED', () => {
  it('answers needs-hire for a first hire, sending and writing nothing', () => {
    // catches: an optimistic move to HIRED that would create a project without the confirm dialog
    const { qc, hook } = setup()
    const before = qc.getQueryData(KEY)

    let result
    act(() => {
      result = hook.result.current.move({
        interview: card('a', S1, 'HR_SCREEN', 0),
        stage: 'HIRED',
      })
    })

    expect(result).toEqual({ status: 'needs-hire' })
    expect(patchMock).not.toHaveBeenCalled()
    expect(qc.getQueryData(KEY)).toBe(before)
  })

  it('answers needs-hire for a reorder inside HIRED of a card with no project', () => {
    // catches: a reorder in HIRED slipping past the dialog because the stage does not change
    const cards = [card('h1', S1, 'HIRED', 0), card('h2', S1, 'HIRED', 1)]
    const { hook } = setup(cards)

    let result
    act(() => {
      result = hook.result.current.move({ interview: cards[1]!, stage: 'HIRED', position: 0 })
    })

    expect(result).toEqual({ status: 'needs-hire' })
    expect(patchMock).not.toHaveBeenCalled()
  })

  it('moves a card with a linked project into HIRED as an ordinary move with undo', async () => {
    // catches: a re-hire forced through the dialog, or offered without its undo
    const rehire = card('a', S1, 'HR_SCREEN', 0, PROJECT)
    patchMock.mockResolvedValue({ data: card('a', S1, 'HIRED', 0, PROJECT) })
    const { qc, hook } = setup([rehire, card('b', S1, 'HR_SCREEN', 1)])

    let result
    act(() => {
      result = hook.result.current.move({ interview: rehire, stage: 'HIRED' })
    })
    await flush()

    expect(result).toEqual({ status: 'sent' })
    expect(find(qc, 'a')?.stage).toBe('HIRED')
    renderLastSnackbar()
    expect(screen.getByRole('button', { name: 'Скасувати' })).toBeInTheDocument()
  })

  it('offers no undo when the card leaves HIRED without a project', async () => {
    // catches: an undo that would send the card back to HIRED and create a project unconfirmed
    const hired = card('h', S1, 'HIRED', 0)
    patchMock.mockResolvedValue({ data: card('h', S1, 'REJECTED', 0) })
    const { hook } = setup([hired])

    act(() => {
      hook.result.current.move({ interview: hired, stage: 'REJECTED' })
    })
    await flush()

    renderLastSnackbar()
    expect(screen.getByRole('status')).toHaveTextContent('Перенесено на стадію')
    expect(screen.queryByRole('button', { name: 'Скасувати' })).toBeNull()
  })
})

describe('useInterviewMove — hire', () => {
  it('sends extraBody merged, writes the response and shows the text without undo', async () => {
    // catches: a dropped `project` body for ADMIN/HR, a stale card after hire, or an undo on a hire
    const hired = card('a', S1, 'HIRED', 0, PROJECT)
    patchMock.mockResolvedValue({ data: hired })
    const { qc, invalidate, hook } = setup()

    let resolved: InterviewDto | undefined
    await act(async () => {
      resolved = await hook.result.current.hire(
        { interview: card('a', S1, 'HR_SCREEN', 0), stage: 'HIRED' },
        { project: { name: 'P' } },
      )
    })

    expect(patchMock).toHaveBeenCalledWith('/interviews/a/move', {
      stage: 'HIRED',
      position: 0,
      project: { name: 'P' },
    })
    expect(resolved).toEqual(hired)
    expect(find(qc, 'a')).toEqual(hired)
    expect(invalidate).toHaveBeenCalledWith(BOARDS)
    renderLastSnackbar()
    expect(screen.getByRole('status')).toHaveTextContent('Перенесено на стадію «Найнято»')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('rejects with the error, invalidates and refreshes, but shows no toast', async () => {
    // catches: a hire error toasted on top of the caller's dialog error (e.g. a 409)
    const error = new Error('conflict')
    patchMock.mockRejectedValue(error)
    const { qc, invalidate, hook } = setup()

    let caught: unknown
    await act(async () => {
      await hook.result.current
        .hire({ interview: card('a', S1, 'HR_SCREEN', 0), stage: 'HIRED' })
        .catch((e: unknown) => {
          caught = e
        })
    })

    expect(caught).toBe(error)
    expect(invalidate).toHaveBeenCalledWith(BOARDS)
    expect(refreshMock).toHaveBeenCalledWith(qc, error)
    expect(toastMock.error).not.toHaveBeenCalled()
    expect(toastMock.custom).not.toHaveBeenCalled()
  })
})

describe('useInterviewMove — stale requests and shared state', () => {
  it('reads the card from the board, not the request, so a stale request to its current place is unchanged', () => {
    // catches: trusting the caller's copy of the card, which re-sends a move the board already shows
    const { hook } = setup()

    let result
    act(() => {
      result = hook.result.current.move({
        interview: card('a', S1, 'TECH_INTERVIEW', 0),
        stage: 'HR_SCREEN',
        position: 0,
      })
    })

    expect(result).toEqual({ status: 'unchanged' })
    expect(patchMock).not.toHaveBeenCalled()
  })

  it('writes an empty board when there was no board cache yet', () => {
    // catches: a placeholder entry written into a board that had no data
    patchMock.mockReturnValue(new Promise(() => {}))
    const { qc, hook } = setup()
    qc.removeQueries({ queryKey: KEY })

    act(() => {
      hook.result.current.move({
        interview: card('a', S1, 'HR_SCREEN', 0),
        stage: 'TECH_INTERVIEW',
      })
    })

    expect(qc.getQueryData(KEY)).toEqual([])
  })

  it('cancels only its own board fetch, leaving other queries in flight', async () => {
    // catches: a move that cancels every query of the app, not just the board it writes
    patchMock.mockReturnValue(new Promise(() => {}))
    const { qc, hook } = setup()
    qc.fetchQuery({ queryKey: ['other'], queryFn: () => new Promise(() => {}) }).catch(() => {})

    act(() => {
      hook.result.current.move({
        interview: card('a', S1, 'HR_SCREEN', 0),
        stage: 'TECH_INTERVIEW',
      })
    })
    await flush()

    expect(qc.getQueryState(['other'])?.fetchStatus).toBe('fetching')
  })

  it('a hire between two moves still makes the first move older than the second', async () => {
    // catches: a move or a hire stepping the sequence the other way, so the first and last moves share a number
    const first = deferred<{ data: InterviewDto }>()
    patchMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(new Promise(() => {}))
      .mockReturnValueOnce(new Promise(() => {}))
    const { qc, invalidate, hook } = setup()

    act(() => {
      hook.result.current.move({
        interview: card('a', S1, 'HR_SCREEN', 0),
        stage: 'TECH_INTERVIEW',
      })
    })
    act(() => {
      void hook.result.current.hire({
        interview: card('x', S2, 'TECH_INTERVIEW', 0),
        stage: 'HIRED',
      })
    })
    act(() => {
      hook.result.current.move({
        interview: card('b', S1, 'HR_SCREEN', 0),
        stage: 'TECH_INTERVIEW',
      })
    })
    const afterSecond = qc.getQueryData(KEY)
    invalidate.mockClear()

    first.reject(new Error('late'))
    await flush()

    expect(qc.getQueryData(KEY)).toBe(afterSecond)
    expect(invalidate).not.toHaveBeenCalled()
  })

  it('undo checks the project on the board’s copy of the card, not on the move response', async () => {
    // catches: an undo that sends a card back into HIRED although its project is gone from the board
    const hired = card('h', S1, 'HIRED', 0, PROJECT)
    patchMock.mockResolvedValueOnce({ data: card('h', S1, 'REJECTED', 0, PROJECT) })
    const { qc, hook } = setup([hired])

    act(() => {
      hook.result.current.move({ interview: hired, stage: 'REJECTED' })
    })
    await flush()
    act(() => {
      qc.setQueryData<InterviewDto[]>(KEY, [card('h', S1, 'REJECTED', 0)])
    })

    renderLastSnackbar()
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await flush()

    expect(patchMock).toHaveBeenCalledTimes(1)
  })

  it('hire places the card last in HIRED of the senior the board shows, not the stale request’s senior', async () => {
    // catches: the HIRED index counted in the wrong senior's column (or in no column at all)
    patchMock.mockReturnValue(new Promise(() => {}))
    const { hook } = setup([
      card('a', S1, 'HR_SCREEN', 0),
      card('h1', S1, 'HIRED', 0, PROJECT),
      card('h2', S1, 'HIRED', 1, PROJECT),
    ])

    act(() => {
      void hook.result.current.hire({ interview: card('a', S2, 'HR_SCREEN', 0), stage: 'HIRED' })
    })
    await flush()

    expect(patchMock).toHaveBeenCalledWith('/interviews/a/move', { stage: 'HIRED', position: 2 })
  })

  it('hire writes only the hired card and leaves every other card as it was', async () => {
    // catches: the response written over every card of the board, or over all but the hired one
    const hired = card('a', S1, 'HIRED', 0, PROJECT)
    patchMock.mockResolvedValue({ data: hired })
    const { qc, hook } = setup()

    await act(async () => {
      await hook.result.current.hire({ interview: card('a', S1, 'HR_SCREEN', 0), stage: 'HIRED' })
    })

    expect(qc.getQueryData(KEY)).toEqual(board().map((c) => (c.id === 'a' ? hired : c)))
  })

  it('hire still resolves when the board cache was dropped while the request was in flight', async () => {
    // catches: a crash writing the response into a board that no longer exists
    const hired = card('a', S1, 'HIRED', 0, PROJECT)
    const pending = deferred<{ data: InterviewDto }>()
    patchMock.mockReturnValue(pending.promise)
    const { qc, hook } = setup()

    let result: Promise<InterviewDto> | undefined
    act(() => {
      result = hook.result.current.hire({
        interview: card('a', S1, 'HR_SCREEN', 0),
        stage: 'HIRED',
      })
    })
    qc.removeQueries({ queryKey: KEY })
    pending.resolve({ data: hired })

    await act(async () => {
      await expect(result).resolves.toEqual(hired)
    })
    expect(qc.getQueryData(KEY)).toBeUndefined()
  })
})
