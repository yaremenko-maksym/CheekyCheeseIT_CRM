/**
 * The desktop board (spec §7): which column and card a drop reports to the page, the copy of the card
 * that follows a drag, the pointer threshold, and the keyboard's column-by-column moves.
 *
 * happy-dom has no layout, so `DndContext` is the real one wrapped only to capture the handlers it
 * receives, and `DragOverlay` renders its children (the real one waits for a measured drag). Our own
 * components are not mocked.
 */
import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  KeyboardSensor,
  PointerSensor,
  type Announcements,
  type ClientRect,
  type DndContextProps,
  type DragEndEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
  type UniqueIdentifier,
} from '@dnd-kit/core'
import type { InterviewDto, InterviewStage } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { ALL_STAGES } from '../../constants'
import { InterviewBoard, type InterviewBoardProps } from '../InterviewBoard'

const dnd = vi.hoisted(() => ({
  props: null as DndContextProps | null,
  /** The column a drag hovers: happy-dom has no layout for dnd-kit to find it. */
  hovered: null as string | null,
}))

vi.mock('@dnd-kit/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dnd-kit/core')>()
  return {
    ...actual,
    DndContext: (props: DndContextProps) => {
      dnd.props = props
      return <actual.DndContext {...props} />
    },
    DragOverlay: ({ children }: { children?: ReactNode }) => (
      <div data-testid="drag-overlay">{children}</div>
    ),
    useDroppable: (args: Parameters<typeof actual.useDroppable>[0]) => {
      const droppable = actual.useDroppable(args)
      return args.id === dnd.hovered ? { ...droppable, isOver: true } : droppable
    },
  }
})

const ACME = '11111111-1111-4111-8111-111111111111'
const BETA = '44444444-4444-4444-8444-444444444444'

function card(over: Partial<InterviewDto> = {}): InterviewDto {
  return {
    id: ACME,
    seniorId: '22222222-2222-4222-8222-222222222222',
    seniorName: 'Sen Ior',
    hrId: null,
    hrName: null,
    companyName: 'Acme',
    vacancyUrl: null,
    callUrl: null,
    scheduledAt: null,
    stage: 'HR_SCREEN',
    notesDomain: null,
    notesTechStack: null,
    notesTeamSize: null,
    notesBenefits: null,
    notesPaymentType: null,
    notesSalaryReview: null,
    notesCorpTech: null,
    notesGeneral: null,
    position: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

function board(cards: InterviewDto[]): Record<InterviewStage, InterviewDto[]> {
  const byStage = Object.fromEntries(ALL_STAGES.map((s) => [s, []])) as unknown as Record<
    InterviewStage,
    InterviewDto[]
  >
  for (const c of cards) byStage[c.stage].push(c)
  return byStage
}

const TWO_CARDS = [card(), card({ id: BETA, companyName: 'Beta', stage: 'OFFER_RECEIVED' })]

function renderBoard(props: Partial<InterviewBoardProps> = {}) {
  const handlers = {
    canDrag: vi.fn(() => true),
    canMove: vi.fn(() => true),
    onOpen: vi.fn(),
    onMove: vi.fn(),
    onDrop: vi.fn(),
  }
  const all: InterviewBoardProps = {
    byStage: board(TWO_CARDS),
    isLoading: false,
    showSenior: false,
    selectedId: null,
    ...handlers,
    ...props,
  }
  const view = render(<InterviewBoard {...all} />, { wrapper: I18nTestProvider })
  return {
    ...handlers,
    ...props,
    rerender: (next: Partial<InterviewBoardProps>) =>
      view.rerender(<InterviewBoard {...all} {...next} />),
  }
}

const overlay = () => screen.getByTestId('drag-overlay')

function dragStart(id: string) {
  act(() => dnd.props!.onDragStart!({ active: { id } } as unknown as DragStartEvent))
}

function dragEnd(id: string, overId: string | null) {
  act(() =>
    dnd.props!.onDragEnd!({
      active: { id },
      over: overId === null ? null : { id: overId },
    } as unknown as DragEndEvent),
  )
}

beforeAll(async () => {
  await loadCatalog('uk')
}, 30_000)

beforeEach(() => {
  dnd.props = null
  dnd.hovered = null
})

describe('InterviewBoard — drops', () => {
  it('a drop on a column reports that stage and no card', () => {
    // catches: the target stage lost, or a column drop reported as a drop on a card
    const { onDrop } = renderBoard()
    dragEnd(ACME, 'TECH_INTERVIEW')
    expect(onDrop).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: ACME }),
      'TECH_INTERVIEW',
      null,
    )
  })

  it('a drop on a card reports that card and the stage it sits in', () => {
    // catches: the position inside the column dropped, or the stage of the dragged card reported
    const { onDrop } = renderBoard()
    dragEnd(ACME, BETA)
    expect(onDrop).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: ACME }),
      'OFFER_RECEIVED',
      BETA,
    )
  })

  it.each([
    ['outside every column', ACME, null],
    ['of a card no longer on the board', '99999999-9999-4999-8999-999999999999', 'TECH_INTERVIEW'],
    ['on something that is neither a column nor a card', ACME, 'not-a-droppable'],
  ])('a drop %s reports nothing', (_name, activeId, overId) => {
    // catches: a crash, or a move request for a card or target the board does not know
    const { onDrop } = renderBoard()
    dragStart(activeId)
    dragEnd(activeId, overId)
    expect(onDrop).not.toHaveBeenCalled()
    expect(overlay()).toBeEmptyDOMElement()
  })

  it('reports a card that arrived with new data after the first render', () => {
    // catches: the board keeping the cards of its first render (a stale card map)
    const { onDrop, rerender } = renderBoard({ byStage: board([card()]) })
    rerender({ byStage: board(TWO_CARDS) })
    dragEnd(BETA, 'HIRED')
    expect(onDrop).toHaveBeenCalledWith(expect.objectContaining({ id: BETA }), 'HIRED', null)
  })
})

describe('InterviewBoard — what a screen reader hears during a drag', () => {
  type Heard = Parameters<Announcements['onDragOver']>[0]
  const event = (over: string | null): Heard =>
    ({ active: { id: ACME }, over: over === null ? null : { id: over } }) as unknown as Heard
  const texts = () => dnd.props!.accessibility!.announcements!

  it('names the company and the stage of the interface language, never an id or a stage code', () => {
    // catches: dnd-kit's English defaults, which read out the UUID of the card
    renderBoard()
    expect(texts().onDragStart(event(null))).toBe('Картку «Acme» взято зі стадії «HR-скринінг».')
    expect(texts().onDragOver(event('TECH_INTERVIEW'))).toBe(
      'Картка «Acme» над стадією «Технічна».',
    )
    expect(texts().onDragEnd(event('TECH_INTERVIEW'))).toBe(
      'Картку «Acme» відпущено на стадії «Технічна».',
    )
    expect(texts().onDragCancel(event('TECH_INTERVIEW'))).toBe(
      'Переміщення скасовано, картка «Acme» лишилася на місці.',
    )
  })

  it('names the stage of the card it hovers, not that card', () => {
    // catches: a card id taken for a stage id (an empty label or a crash)
    renderBoard({ byStage: board([card(), card({ id: BETA, stage: 'TECH_INTERVIEW' })]) })
    expect(texts().onDragOver(event(BETA))).toBe('Картка «Acme» над стадією «Технічна».')
    expect(texts().onDragEnd(event(BETA))).toBe('Картку «Acme» відпущено на стадії «Технічна».')
  })

  it('says so when the card is outside every stage', () => {
    renderBoard()
    expect(texts().onDragOver(event(null))).toBe('Картка «Acme» поза стадіями.')
    expect(texts().onDragEnd(event(null))).toBe(
      'Картку «Acme» відпущено поза стадіями, її не переміщено.',
    )
  })

  it('says nothing technical when the dragged card has left the board meanwhile', () => {
    // catches: a crash or an id in the text when a refetch removed the card in the air
    const { rerender } = renderBoard()
    rerender({ byStage: board([]) })
    expect(texts().onDragCancel(event(null))).toBe(
      'Переміщення скасовано, картка «» лишилася на місці.',
    )
  })

  it('explains the keys in the language of the interface', () => {
    renderBoard()
    expect(screen.getByText(/^Щоб перемістити картку, натисніть пробіл/)).toBeInTheDocument()
  })
})

describe('InterviewBoard — the card that follows a drag', () => {
  it('shows nothing until a drag starts, then a copy of the dragged card with its senior', () => {
    // catches: an empty drag copy, the wrong card in it, or the senior line not passed through
    renderBoard({ showSenior: true })
    expect(overlay()).toBeEmptyDOMElement()
    dragStart(BETA)
    expect(within(overlay()).getByText('Beta')).toBeInTheDocument()
    expect(within(overlay()).getByText('Sen Ior')).toBeInTheDocument()
    expect(within(overlay()).queryByText('Acme')).toBeNull()
  })

  it('removes the copy when the drag ends and when it is cancelled', () => {
    // catches: a copy of the card left floating after Escape or a drop
    renderBoard()
    dragStart(ACME)
    dragEnd(ACME, 'TECH_INTERVIEW')
    expect(overlay()).toBeEmptyDOMElement()
    dragStart(ACME)
    expect(within(overlay()).getByText('Acme')).toBeInTheDocument()
    act(() => dnd.props!.onDragCancel!({ active: { id: ACME } } as never))
    expect(overlay()).toBeEmptyDOMElement()
  })

  it('a pointer lifts a card only after it travels more than 8 px, so a click still opens it', async () => {
    // catches: a click that starts a drag (no threshold), or a card that never lifts
    const { onOpen } = renderBoard()
    const acme = screen.getByRole('button', { name: /^Acme/ })
    // the press bubbles from the card's button to the card surface, which holds the pointer listener
    fireEvent.pointerDown(acme, {
      isPrimary: true,
      button: 0,
      clientX: 0,
      clientY: 0,
    })
    fireEvent.pointerMove(document, { clientX: 6, clientY: 0 })
    expect(overlay()).toBeEmptyDOMElement()
    fireEvent.pointerMove(document, { clientX: 9, clientY: 0 })
    expect(within(overlay()).getByText('Acme')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' })
    // dnd-kit swallows every click on the document for 50 ms after a drag. Wait until a click opens
    // the card again, or the next test loses its first click.
    await waitFor(() => {
      fireEvent.click(acme)
      expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: ACME }))
    })
  })
})

describe('InterviewBoard — the columns', () => {
  it('passes each card its own drag and move rights, the selection and the open action', async () => {
    // catches: a read-only card that can still be dragged or moved, or the open card not marked
    const user = userEvent.setup()
    const { onOpen, onMove } = renderBoard({
      canDrag: (i) => i.id === ACME,
      canMove: (i) => i.id === ACME,
      selectedId: BETA,
    })
    const acme = screen.getByRole('button', { name: /^Acme/ })
    const beta = screen.getByRole('button', { name: /^Beta/ })
    expect(acme).toHaveAttribute('aria-roledescription', 'sortable')
    expect(beta).not.toHaveAttribute('aria-roledescription')
    expect(beta).toHaveAttribute('aria-current', 'true')
    expect(screen.queryByRole('button', { name: 'Дії: Beta' })).toBeNull()
    await user.click(beta)
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: BETA }))
    await user.click(screen.getByRole('button', { name: 'Дії: Acme' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Перемістити' }))
    expect(onMove).toHaveBeenCalledWith(expect.objectContaining({ id: ACME }))
  })

  it('rings only the column a dragged card hovers', () => {
    // catches: no drop target shown during a drag, or every column lit at once
    dnd.hovered = 'TECH_INTERVIEW'
    renderBoard()
    const stack = (name: string) => within(screen.getByRole('listitem', { name })).getByRole('list')
    expect(stack('Технічна')).toHaveClass('ring-1')
    expect(stack('HR-скринінг')).not.toHaveClass('ring-1')
  })

  it('draws every stage column, with skeletons while loading', () => {
    // catches: a stage column missing from the board, or the loading state not passed to the columns
    renderBoard({ isLoading: true })
    const columns = within(screen.getByRole('list', { name: 'Стадії' })).getAllByRole('listitem', {
      name: /./,
    })
    expect(columns).toHaveLength(ALL_STAGES.length)
    expect(screen.getAllByTestId('interview-card-skeleton')).toHaveLength(ALL_STAGES.length * 3)
  })

  it('is a tab stop only while it holds no card', () => {
    // catches: an empty board the keyboard cannot scroll, or a useless extra stop before the cards
    const { rerender } = renderBoard({ byStage: board([]) })
    const list = screen.getByRole('list', { name: 'Стадії' })
    expect(list).toHaveAttribute('tabindex', '0')
    rerender({ byStage: board(TWO_CARDS) })
    expect(list).not.toHaveAttribute('tabindex')
  })
})

// ── The keyboard: ArrowLeft / ArrowRight move a lifted card column by column ──────────────

function keyboardGetter(): KeyboardCoordinateGetter {
  renderBoard()
  const sensors = dnd.props!.sensors!
  expect(sensors.find((s) => s.sensor === PointerSensor)).toBeDefined()
  const keyboard = sensors.find((s) => s.sensor === KeyboardSensor)!
  return (keyboard.options as { coordinateGetter: KeyboardCoordinateGetter }).coordinateGetter
}

/** A column rect 500 px tall from y = 10: a move lands 80 % down, at y = 410. */
function rect(left: number, width: number): ClientRect {
  return { left, width, right: left + width, top: 10, height: 500, bottom: 510 }
}

const Y = 410
const UNMEASURED = undefined as unknown as ClientRect

function press(
  getter: KeyboardCoordinateGetter,
  code: string,
  x: number,
  rects: [UniqueIdentifier, ClientRect][],
) {
  const event = { code, preventDefault: vi.fn() } as unknown as KeyboardEvent
  const result = getter(event, {
    active: ACME,
    currentCoordinates: { x, y: 100 },
    context: { droppableRects: new Map(rects) },
  } as unknown as Parameters<KeyboardCoordinateGetter>[1])
  return { result, prevented: (event.preventDefault as ReturnType<typeof vi.fn>).mock.calls.length }
}

// Three even columns, inserted out of order and mixed with card droppables that sit inside the
// middle column. Centres: SUBMITTED 50, HR_SCREEN 250, ENGLISH_CHECK 450; the cards are at 260.
const CARD_RECT = rect(220, 80)
const EVEN: [UniqueIdentifier, ClientRect][] = [
  ['ENGLISH_CHECK', rect(400, 100)],
  ['card-X', CARD_RECT],
  ['SUBMITTED', rect(0, 100)],
  ['X-card', CARD_RECT],
  ['HR_SCREEN', rect(200, 100)],
  [ACME, CARD_RECT],
  [7, CARD_RECT],
]

// Uneven columns: a 10 px one, a 400 px one, a 10 px one, a 100 px one, with gaps between them.
// Centres: SUBMITTED 305, HR_SCREEN 520, ENGLISH_CHECK 735, TECH_INTERVIEW 850.
const UNEVEN: [UniqueIdentifier, ClientRect][] = [
  ['TECH_INTERVIEW', rect(800, 100)],
  ['HR_SCREEN', rect(320, 400)],
  ['ENGLISH_CHECK', rect(730, 10)],
  ['SUBMITTED', rect(300, 10)],
]

describe('InterviewBoard — keyboard moves between columns', () => {
  it.each([
    ['ArrowRight from the middle column goes to the next one, past cards', 'ArrowRight', 250, 450],
    ['ArrowRight in the last column stays there', 'ArrowRight', 450, 450],
    ['ArrowLeft from the last column goes to the middle one', 'ArrowLeft', 450, 250],
    ['ArrowLeft in the first column stays there', 'ArrowLeft', 50, 50],
    ['ArrowRight from a gap starts at the nearest column (left)', 'ArrowRight', 140, 250],
    ['ArrowLeft from a gap starts at the nearest column (right)', 'ArrowLeft', 360, 250],
    ['ArrowRight from exactly midway starts at the left column', 'ArrowRight', 150, 250],
  ])('%s', (_name, code, x, expectedX) => {
    // catches: columns taken in DOM order, a card taken for a column, a jump of two, a missed edge
    const { result, prevented } = press(keyboardGetter(), code, x, EVEN)
    expect(result).toEqual({ x: expectedX, y: Y })
    expect(prevented).toBe(1)
  })

  it.each([
    ['on the left edge of a wide column', 320],
    ['inside a wide column, nearer the centre of a narrow neighbour', 330],
    ['on the right edge of a wide column', 720],
  ])('a point %s counts as that column, not the nearest centre', (_name, x) => {
    // catches: the column under the card replaced by the one whose centre is closest
    const { result } = press(keyboardGetter(), 'ArrowRight', x, UNEVEN)
    expect(result).toEqual({ x: 735, y: Y })
  })

  it('ArrowLeft and ArrowRight sort uneven columns by their centres', () => {
    // catches: columns sorted by their left edge or width only
    const getter = keyboardGetter()
    expect(press(getter, 'ArrowLeft', 850, UNEVEN).result).toEqual({ x: 735, y: Y })
    expect(press(getter, 'ArrowLeft', 735, UNEVEN).result).toEqual({ x: 520, y: Y })
    expect(press(getter, 'ArrowLeft', 520, UNEVEN).result).toEqual({ x: 305, y: Y })
    expect(press(getter, 'ArrowRight', 305, UNEVEN).result).toEqual({ x: 520, y: Y })
  })

  it('skips a column that has no rect instead of crashing', () => {
    // catches: the guards for a missing rect dropped (a TypeError mid-drag)
    const rects: [UniqueIdentifier, ClientRect][] = [
      ['OFFER_RECEIVED', UNMEASURED],
      ['HR_SCREEN', rect(200, 100)],
      ['SUBMITTED', rect(0, 100)],
      ['ENGLISH_CHECK', rect(400, 100)],
      ['HIRED', UNMEASURED],
    ]
    const getter = keyboardGetter()
    expect(press(getter, 'ArrowRight', 140, rects).result).toEqual({ x: 250, y: Y })
    expect(press(getter, 'ArrowRight', 250, rects).result).toEqual({ x: 450, y: Y })
    // an unmeasured column counts as the far left, so the last measured column stays the last
    expect(press(getter, 'ArrowRight', 450, rects).result).toEqual({ x: 450, y: Y })
  })

  it('without any column it moves nothing', () => {
    // catches: a crash when only cards are measured
    const { result } = press(keyboardGetter(), 'ArrowRight', 250, [[ACME, CARD_RECT]])
    expect(result).toBeUndefined()
  })

  it.each(['ArrowDown', 'ArrowUp', 'Space'])('%s is left to the default handling', (code) => {
    // catches: the vertical keys or the drop key hijacked, which breaks moving inside a column
    const { result, prevented } = press(keyboardGetter(), code, 250, EVEN)
    expect(result).toBeUndefined()
    expect(prevented).toBe(0)
  })
})
