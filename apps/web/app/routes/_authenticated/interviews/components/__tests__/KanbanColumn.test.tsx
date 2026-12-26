/**
 * task-i18n-3c-pr1 (Step 2) — the kanban column header reads its stage
 * label from `STAGE_LABEL_MESSAGES` (the `msg`-descriptor map `constants.ts`
 * moves to) against the ACTIVE catalog, not a hardcoded English/Russian
 * literal. `it.each` covers ALL NINE stages on `uk` — the mutation gate
 * (`pnpm mutation:changed`) turned every stage NOT covered here into a
 * `Survived` StringLiteral mutant (`msg\`Фінальна\`` → `msg\`\``, etc. —
 * with only 3/9 stages under test the first local run left exactly the
 * other 6 survived), so every entry of the map needs its own assertion, not
 * a representative sample. One `en` case (`TECH_INTERVIEW`) additionally
 * proves the second-language catalog resolves through the same map. Also
 * asserts the rendered text never contains a raw stage enum or the legacy
 * English/Russian column label — the exact regression `constants.ts`'s old
 * `STAGE_LABELS` (half English literals, half Russian) would reintroduce.
 *
 * Interviews redesign stage A (leaf L5): the desktop board card and column
 * (spec §3.3, §7, §9). The card shows company, the senior line (only when
 * `showSenior`), «HR {name}», the date of `formatInterviewWhen` and a «Дзвінок»
 * link; the column is a `listitem` of the board `list`, its cards a `list`.
 */
import { DndContext, KeyboardSensor, useSensor, useSensors } from '@dnd-kit/core'
import type { DndContextProps } from '@dnd-kit/core'
import {
  act,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import type { InterviewDto } from '@crm/shared'
import { interviewCardId } from '../../focus-moved-card'
import { InterviewCardStatic, KanbanBoard, KanbanColumn } from '../KanbanColumn'

/** The board's keyboard drag, without its pointer sensor. */
function KeyboardDndBoard(props: DndContextProps) {
  const sensors = useSensors(useSensor(KeyboardSensor))
  return <DndContext sensors={sensors} {...props} />
}

const RAW_STAGE =
  /HR_SCREEN|TECH_INTERVIEW|OFFER_RECEIVED|HR Screen|\bTech\b|\bOffer\b|\bFinal\b|\bClient\b|\bEnglish\b|Нанят|Отказ|Архив\b/

describe('KanbanColumn — stage label from the catalog (COPY-H-proj-1)', () => {
  it.each([
    ['uk', 'HR_SCREEN', 'HR-скринінг'],
    ['uk', 'ENGLISH_CHECK', 'Англійська'],
    ['uk', 'TECH_INTERVIEW', 'Технічна'],
    ['uk', 'FINAL_INTERVIEW', 'Фінальна'],
    ['uk', 'CLIENT_INTERVIEW', 'З клієнтом'],
    ['uk', 'OFFER_RECEIVED', 'Оффер'],
    ['uk', 'HIRED', 'Найнято'],
    ['uk', 'REJECTED', 'Відмова'],
    ['uk', 'ARCHIVED', 'Архів'],
    ['en', 'TECH_INTERVIEW', 'Technical'],
  ] as const)(
    '%s: stage %s reads %s, no raw enum or legacy literal',
    async (locale, stage, label) => {
      await loadCatalog(locale)
      const { container } = render(
        <KanbanColumn stage={stage} interviews={[]} onCardClick={() => {}} />,
        { wrapper: I18nTestProvider },
      )
      expect(screen.getByText(label)).toBeInTheDocument()
      expect(container.textContent ?? '').not.toMatch(RAW_STAGE)
    },
  )
})

function card(vacancyUrl: string | null, callUrl: string | null): InterviewDto {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    seniorId: '22222222-2222-4222-8222-222222222222',
    seniorName: 'Sen Ior',
    hrId: null,
    hrName: null,
    companyName: 'Acme',
    vacancyUrl,
    callUrl,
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
  }
}

function renderColumn(props: Partial<Parameters<typeof KanbanColumn>[0]> = {}) {
  const onCardClick = vi.fn()
  render(
    <KanbanColumn
      stage="HR_SCREEN"
      interviews={[card(null, null)]}
      onCardClick={onCardClick}
      {...props}
    />,
    { wrapper: I18nTestProvider },
  )
  return { onCardClick }
}

/** The card itself: the button that opens the detail, named by its text (company first). */
function cardEl(company = 'Acme') {
  return screen.getByRole('button', { name: new RegExp(`^${company}`) })
}

/** The whole card surface: its button plus the date and the call link beside it. */
function surfaceOf(company: string) {
  return within(cardEl(company).closest<HTMLElement>('[role="listitem"]')!)
}

describe('KanbanColumn — the card is findable after a move', () => {
  it('puts the id of the card on its button', async () => {
    await loadCatalog('uk')
    renderColumn()
    expect(cardEl()).toHaveAttribute('id', interviewCardId(card(null, null).id))
  })
})

describe('KanbanColumn — call URL scheme allow-list (SR-M-1)', () => {
  it('renders no link at all for javascript:/data: URLs', async () => {
    // catches: an unsafe vacancy or call URL rendered as a clickable href (XSS via javascript:)
    await loadCatalog('uk')
    renderColumn({ interviews: [card('javascript:alert(1)', 'data:text/html,x')] })
    expect(screen.queryAllByRole('link')).toHaveLength(0)
  })

  it('renders the «Дзвінок» link for an http(s) call URL, opening a new tab', async () => {
    // catches: the call link missing, pointing elsewhere, or leaking the opener
    await loadCatalog('uk')
    renderColumn({ interviews: [card('https://jobs.example/1', 'http://meet.example/2')] })
    const call = screen.getByRole('link', { name: 'Дзвінок' })
    expect(call).toHaveAttribute('href', 'http://meet.example/2')
    expect(call).toHaveAttribute('target', '_blank')
    expect(call).toHaveAttribute('rel', expect.stringContaining('noreferrer'))
  })

  it('keeps «Дзвінок» outside the card button', async () => {
    // catches: a link nested in role=button, which screen readers flatten to text (WCAG 4.1.2)
    await loadCatalog('uk')
    renderColumn({ interviews: [card(null, 'https://meet.example/2')] })
    expect(screen.getByRole('link', { name: 'Дзвінок' })).toBeInTheDocument()
    expect(within(cardEl()).queryByRole('link')).not.toBeInTheDocument()
  })

  it('draws no vacancy link on the card (the detail keeps «Відкрити вакансію»)', async () => {
    // catches: the old vacancy chip left on the card, which the frame does not draw
    await loadCatalog('uk')
    renderColumn({ interviews: [card('https://jobs.example/1', null)] })
    expect(screen.queryAllByRole('link')).toHaveLength(0)
  })

  it('a click or Enter on «Дзвінок» never opens the card', async () => {
    // catches: the call link bubbling to the card (Enter would also preventDefault the navigation)
    await loadCatalog('uk')
    const { onCardClick } = renderColumn({
      interviews: [card(null, 'https://meet.example/2')],
      canDrag: false,
    })
    const call = screen.getByRole('link', { name: 'Дзвінок' })
    // the test DOM would follow the link (a network fetch); the app's handlers still see the click
    const click = createEvent.click(call)
    click.preventDefault()
    fireEvent(call, click)
    fireEvent.keyDown(call, { key: 'Enter' })
    expect(onCardClick).not.toHaveBeenCalled()
  })
})

describe('the board card (frame list-1440)', () => {
  it('shows the senior line only with showSenior', async () => {
    // catches: the senior name shown to SENIOR (own board) or hidden from ADMIN/HR
    await loadCatalog('uk')
    const { unmount } = render(
      <KanbanColumn stage="HR_SCREEN" interviews={[card(null, null)]} onCardClick={() => {}} />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.queryByText('Sen Ior')).toBeNull()
    unmount()
    renderColumn({ showSenior: true })
    expect(screen.getByText('Sen Ior')).toBeInTheDocument()
  })

  it('shows «HR {name}» only when the card has an HR', async () => {
    // catches: an empty «HR» line on a card without an HR, or the HR name dropped
    await loadCatalog('uk')
    renderColumn({
      interviews: [
        { ...card(null, null), hrId: '33333333-3333-4333-8333-333333333333', hrName: 'Ірина' },
        { ...card(null, null), id: '44444444-4444-4444-8444-444444444444', companyName: 'Beta' },
      ],
    })
    expect(within(cardEl('Acme')).getByText('HR Ірина')).toBeInTheDocument()
    expect(within(cardEl('Beta')).queryByText(/^HR/)).toBeNull()
  })

  it('dates the card by the scheduled call, else by the creation day', async () => {
    // catches: the card showing createdAt when a call is scheduled (formatInterviewWhen bypassed)
    await loadCatalog('uk')
    renderColumn({
      interviews: [
        { ...card(null, null), createdAt: '2026-11-14T12:00:00.000Z' },
        {
          ...card(null, null),
          id: '44444444-4444-4444-8444-444444444444',
          companyName: 'Beta',
          createdAt: '2026-11-14T12:00:00.000Z',
          scheduledAt: '2026-11-18T12:00:00.000Z',
        },
      ],
    })
    expect(surfaceOf('Acme').getByText('14.11.2026')).toBeInTheDocument()
    expect(surfaceOf('Beta').getByText(/^18\.11/)).toBeInTheDocument()
    expect(surfaceOf('Beta').queryByText('14.11.2026')).toBeNull()
  })

  it('a click on the date, outside the button, opens the card once', async () => {
    // catches: only the button part of the card reacting to the pointer
    await loadCatalog('uk')
    const { onCardClick } = renderColumn()
    fireEvent.click(surfaceOf('Acme').getByText('01.01.2026'))
    expect(onCardClick).toHaveBeenCalledTimes(1)
  })

  it('a static card opens on click, Enter and Space', async () => {
    // catches: a card a keyboard user cannot open (SC 2.1.1)
    await loadCatalog('uk')
    const { onCardClick } = renderColumn({ canDrag: false })
    const el = cardEl()
    fireEvent.click(el)
    fireEvent.keyDown(el, { key: 'Enter' })
    fireEvent.keyDown(el, { key: ' ' })
    expect(onCardClick).toHaveBeenCalledTimes(3)
  })

  it('on a draggable card Enter opens it, Space picks it up, and Enter then drops it', async () => {
    // catches: Enter starting a drag, which leaves keyboard users no way to open the card (SC 2.1.1)
    await loadCatalog('uk')
    const onCardClick = vi.fn()
    const onDragStart = vi.fn()
    const onDragEnd = vi.fn()
    render(
      <KeyboardDndBoard onDragStart={onDragStart} onDragEnd={onDragEnd}>
        <KanbanColumn stage="HR_SCREEN" interviews={[card(null, null)]} onCardClick={onCardClick} />
      </KeyboardDndBoard>,
      { wrapper: I18nTestProvider },
    )

    fireEvent.keyDown(cardEl(), { key: 'Enter', code: 'Enter' })
    expect(onCardClick).toHaveBeenCalledTimes(1)
    expect(onDragStart).not.toHaveBeenCalled()

    fireEvent.keyDown(cardEl(), { key: ' ', code: 'Space' })
    await waitFor(() => expect(onDragStart).toHaveBeenCalledTimes(1))
    // the sensor starts listening for the drop key one tick after the pick-up
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    fireEvent.keyDown(cardEl(), { key: 'Enter', code: 'Enter' })
    await waitFor(() => expect(onDragEnd).toHaveBeenCalledTimes(1))
    expect(onCardClick).toHaveBeenCalledTimes(1)
  })

  it('marks only the selected card with aria-current', async () => {
    // catches: the open card not exposed to AT, or every card marked current
    await loadCatalog('uk')
    renderColumn({
      interviews: [
        card(null, null),
        { ...card(null, null), id: '44444444-4444-4444-8444-444444444444', companyName: 'Beta' },
      ],
      selectedId: '11111111-1111-4111-8111-111111111111',
    })
    expect(cardEl('Acme')).toHaveAttribute('aria-current', 'true')
    expect(cardEl('Beta')).not.toHaveAttribute('aria-current')
  })

  it('«Дії» > «Перемістити» calls onMove with the card and never opens it', async () => {
    // catches: the WCAG 2.5.7 twin of dragging missing, or the menu click bubbling to the card
    await loadCatalog('uk')
    const onMove = vi.fn()
    const { onCardClick } = renderColumn({ onMove })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Дії: Acme' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Перемістити' }))
    expect(onMove).toHaveBeenCalledWith(expect.objectContaining({ companyName: 'Acme' }))
    expect(onCardClick).not.toHaveBeenCalled()
  })

  it('shows no «Дії» button without onMove', async () => {
    // catches: a menu offered to a role that may not move cards
    await loadCatalog('uk')
    renderColumn()
    expect(screen.queryByRole('button', { name: /^Дії/ })).toBeNull()
  })
})

describe('the board column and region (spec §7, §9)', () => {
  it('isLoading draws 3 skeleton cards, no cards and no count', async () => {
    // catches: stale cards or a «0» count shown while the board loads
    await loadCatalog('uk')
    renderColumn({ isLoading: true })
    const column = screen.getByRole('listitem', { name: 'HR-скринінг' })
    expect(within(column).getAllByTestId('interview-card-skeleton')).toHaveLength(3)
    expect(screen.queryByText('Acme')).toBeNull()
    expect(within(column).queryByText('1')).toBeNull()
  })

  it('shows the card count beside the label when loaded', async () => {
    // catches: the header count dropped or not matching the cards
    await loadCatalog('uk')
    renderColumn()
    const column = screen.getByRole('listitem', { name: 'HR-скринінг' })
    expect(within(column).getByText('1')).toBeInTheDocument()
  })

  it('the board is a list «Стадії» of columns named by stage, each holding a list of cards', async () => {
    // catches: the board structure screen readers navigate by (spec §9) lost
    await loadCatalog('uk')
    render(
      <KanbanBoard isEmpty={false}>
        <KanbanColumn stage="HR_SCREEN" interviews={[card(null, null)]} onCardClick={() => {}} />
        <KanbanColumn stage="TECH_INTERVIEW" interviews={[]} onCardClick={() => {}} />
      </KanbanBoard>,
      { wrapper: I18nTestProvider },
    )
    const board = screen.getByRole('list', { name: 'Стадії' })
    // its cards are the tab stops
    expect(board).not.toHaveAttribute('tabindex')
    const columns = within(board).getAllByRole('listitem', { name: /HR-скринінг|Технічна/ })
    expect(columns).toHaveLength(2)
    const stack = within(columns[0]!).getByRole('list')
    expect(within(stack).getAllByRole('listitem')).toHaveLength(1)
  })
})

describe('the re-submitted mark (backlog 468)', () => {
  it.each([
    ['uk', 'Подано повторно'],
    ['en', 'Re-submitted'],
  ] as const)('%s: an archived card HR submitted again carries it', async (locale, text) => {
    await loadCatalog(locale)
    const marked: InterviewDto = { ...card(null, null), stage: 'ARCHIVED', resubmitted: true }
    render(
      <>
        <KanbanColumn stage="ARCHIVED" interviews={[marked]} onCardClick={() => {}} />
        <InterviewCardStatic interview={marked} />
      </>,
      { wrapper: I18nTestProvider },
    )
    // on the board card and on the copy of it that follows the pointer during a drag
    expect(screen.getAllByText(text)).toHaveLength(2)
  })

  it.each([
    ['an archived card without it', { stage: 'ARCHIVED', resubmitted: false }],
    ['an answer of the old API', { stage: 'ARCHIVED' }],
    [
      'a card dragged out of the archive, before the refetch',
      { stage: 'SUBMITTED', resubmitted: true },
    ],
  ] as const)('no mark on %s', async (_name, over) => {
    await loadCatalog('uk')
    render(
      <KanbanColumn
        stage={over.stage}
        interviews={[{ ...card(null, null), ...over }]}
        onCardClick={() => {}}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByText('Acme')).toBeInTheDocument()
    expect(screen.queryByText('Подано повторно')).toBeNull()
  })
})

describe('the card flags and the column state', () => {
  const beta = {
    ...card(null, null),
    id: '44444444-4444-4444-8444-444444444444',
    companyName: 'Beta',
  }

  it('keeps room for «Дії» beside the company only on a card that has the menu', async () => {
    // catches: the name running under the «Дії» button, or a gap reserved on a card without one
    await loadCatalog('uk')
    renderColumn({
      interviews: [card(null, null), beta],
      canMove: (c) => c.companyName === 'Acme',
      onMove: () => {},
    })
    expect(screen.getByText('Acme')).toHaveClass('pr-7')
    expect(screen.getByText('Beta')).not.toHaveClass('pr-7')
  })

  it('the drag overlay card reserves no «Дії» room and hides the senior by default', async () => {
    // catches: the overlay card shifted by a menu slot it never has, or the senior shown on the own board
    await loadCatalog('uk')
    render(<InterviewCardStatic interview={card(null, null)} />, { wrapper: I18nTestProvider })
    expect(screen.getByText('Acme')).not.toHaveClass('pr-7')
    expect(screen.queryByText('Sen Ior')).toBeNull()
  })

  it('highlights only the selected card and keeps only its «Дії» shown at rest', async () => {
    // catches: the open card not highlighted, every card highlighted, or every «Дії» shown at rest
    await loadCatalog('uk')
    renderColumn({ interviews: [card(null, null), beta], selectedId: beta.id, onMove: () => {} })
    // eslint-disable-next-line testing-library/no-node-access -- the card surface around the button has no role or testid
    expect(cardEl('Beta').parentElement).toHaveClass('bg-accent')
    // eslint-disable-next-line testing-library/no-node-access -- the card surface around the button has no role or testid
    expect(cardEl('Acme').parentElement).not.toHaveClass('bg-accent')
    expect(screen.getByRole('button', { name: 'Дії: Beta' })).toHaveClass('opacity-100')
    expect(screen.getByRole('button', { name: 'Дії: Acme' })).not.toHaveClass('opacity-100')
  })

  it('a draggable card outside a drag context ignores Space and arrows without an error', async () => {
    // catches: the key handler calling a drag listener that a card outside a DndContext does not have
    await loadCatalog('uk')
    const errors: unknown[] = []
    const onError = (event: ErrorEvent) => errors.push(event.error)
    window.addEventListener('error', onError)
    try {
      const { onCardClick } = renderColumn()
      fireEvent.keyDown(cardEl(), { key: ' ', code: 'Space' })
      fireEvent.keyDown(cardEl(), { key: 'ArrowDown', code: 'ArrowDown' })
      expect(onCardClick).not.toHaveBeenCalled()
      expect(errors).toEqual([])
    } finally {
      window.removeEventListener('error', onError)
    }
  })

  it('a static card does not open on an arrow key', async () => {
    // catches: any key opening the card, so arrow scrolling jumps into the detail
    await loadCatalog('uk')
    const { onCardClick } = renderColumn({ canDrag: false })
    fireEvent.keyDown(cardEl(), { key: 'ArrowDown', code: 'ArrowDown' })
    expect(onCardClick).not.toHaveBeenCalled()
  })

  it('marks the card list busy only while it loads', async () => {
    // catches: screen readers told the column is loading after the cards arrived, or never told
    await loadCatalog('uk')
    const { unmount } = render(
      <KanbanColumn stage="HR_SCREEN" interviews={[]} onCardClick={() => {}} isLoading />,
      { wrapper: I18nTestProvider },
    )
    const loadingColumn = screen.getByRole('listitem', { name: 'HR-скринінг' })
    expect(within(loadingColumn).getByRole('list')).toHaveAttribute('aria-busy', 'true')
    unmount()
    renderColumn()
    const column = screen.getByRole('listitem', { name: 'HR-скринінг' })
    expect(within(column).getByRole('list')).not.toHaveAttribute('aria-busy')
  })
})
