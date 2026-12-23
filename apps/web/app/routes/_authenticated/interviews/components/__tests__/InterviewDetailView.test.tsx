/**
 * Interviews redesign stage A (leaf L4): the presentational read view of one interview
 * (spec §4). No data loading and no role check: every role difference is a prop.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatDate, type InterviewDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { InterviewDetailView, type InterviewDetailViewProps } from '../InterviewDetailView'

const CREATED_AT = '2026-11-14T10:00:00.000Z'

function interview(overrides: Partial<InterviewDto> = {}): InterviewDto {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    seniorId: '22222222-2222-4222-8222-222222222222',
    seniorName: 'Андрій Кравчук',
    hrId: '33333333-3333-4333-8333-333333333333',
    hrName: 'Ірина Савчук',
    companyName: 'Northwind Pay',
    vacancyUrl: 'https://jobs.example.com/1',
    callUrl: 'https://meet.example.com/abc',
    scheduledAt: null,
    stage: 'TECH_INTERVIEW',
    notesDomain: 'FinTech',
    notesTechStack: 'Go, Kafka, PostgreSQL',
    notesTeamSize: '12',
    notesBenefits: null,
    notesPaymentType: 'ФОП',
    notesSalaryReview: null,
    notesCorpTech: null,
    notesGeneral: null,
    position: 0,
    createdProjectId: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  }
}

function renderView(props: Partial<InterviewDetailViewProps> = {}) {
  const all: InterviewDetailViewProps = {
    interview: interview(),
    showSenior: true,
    canEdit: true,
    canMove: true,
    canDelete: true,
    onEdit: vi.fn(),
    onStageClick: vi.fn(),
    onDelete: vi.fn(),
    ...props,
  }
  render(<InterviewDetailView {...all} />, { wrapper: I18nTestProvider })
  return all
}

/** The value cell of a key-value row, found by its label. */
function rowValue(label: string): HTMLElement | null {
  const term = screen.queryByText(label, { selector: 'dt' })
  return term ? (term.nextElementSibling as HTMLElement | null) : null
}

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('InterviewDetailView — heading', () => {
  it('renders the company as an h2 that wraps an unbroken name', () => {
    // catches: a heading that is not h2, or loses the wrap classes so a 255-char name overflows the sheet
    renderView({ interview: interview({ companyName: 'A'.repeat(255) }) })
    const heading = screen.getByRole('heading', { level: 2 })
    expect(heading).toHaveTextContent('A'.repeat(255))
    expect(heading.className).toContain('[overflow-wrap:anywhere]')
    expect(heading.className).toContain('min-w-0')
  })

  it('shows «Подано повторно» only for a resubmitted interview', () => {
    // catches: the resubmitted badge dropped from the detail (D-resubmitted)
    renderView({ interview: interview({ stage: 'ARCHIVED', resubmitted: true }) })
    expect(screen.getByText('Подано повторно')).toBeInTheDocument()
  })

  it('does not show «Подано повторно» for a normal interview', () => {
    // catches: the badge rendered unconditionally
    renderView()
    expect(screen.queryByText('Подано повторно')).not.toBeInTheDocument()
  })
})

describe('InterviewDetailView — action row', () => {
  it('links «Приєднатися до дзвінка» to a safe callUrl in a new tab', () => {
    // catches: a join link that opens in the same tab or leaks the opener
    renderView()
    const join = screen.getByRole('link', { name: 'Приєднатися до дзвінка' })
    expect(join).toHaveAttribute('href', 'https://meet.example.com/abc')
    expect(join).toHaveAttribute('target', '_blank')
    expect(join).toHaveAttribute('rel', 'noreferrer')
  })

  it('renders no join link for a javascript: callUrl', () => {
    // catches: a data URL rendered without safeHttpUrl (stored XSS through the call link)
    renderView({ interview: interview({ callUrl: 'javascript:alert(1)' }) })
    expect(screen.queryByRole('link', { name: 'Приєднатися до дзвінка' })).not.toBeInTheDocument()
  })

  it('renders no join link without a callUrl', () => {
    // catches: an empty join button shown for an interview with no call
    renderView({ interview: interview({ callUrl: null }) })
    expect(screen.queryByRole('link', { name: 'Приєднатися до дзвінка' })).not.toBeInTheDocument()
  })

  it('shows «Редагувати» only with canEdit and calls onEdit', async () => {
    // catches: the edit action shown to a role that cannot edit, or not wired to onEdit
    const props = renderView()
    await userEvent.click(screen.getByRole('button', { name: 'Редагувати' }))
    expect(props.onEdit).toHaveBeenCalledTimes(1)
  })

  it('hides «Редагувати» without canEdit', () => {
    // catches: the edit action leaking to a read-only viewer
    renderView({ canEdit: false })
    expect(screen.queryByRole('button', { name: 'Редагувати' })).not.toBeInTheDocument()
  })
})

describe('InterviewDetailView — key-value grid', () => {
  it('makes Стадія a button that calls onStageClick when canMove', async () => {
    // catches: the stage value not opening the stage list for a role that may move
    const props = renderView()
    const stage = screen.getByRole('button', { name: /Стадія.*Технічна/ })
    await userEvent.click(stage)
    expect(props.onStageClick).toHaveBeenCalledTimes(1)
  })

  it('renders Стадія as plain text without canMove', () => {
    // catches: a move control shown to a role that cannot move
    renderView({ canMove: false })
    expect(screen.queryByRole('button', { name: /Технічна/ })).not.toBeInTheDocument()
    expect(rowValue('Стадія')).toHaveTextContent('Технічна')
  })

  it('shows the Сеньйор row only with showSenior', () => {
    // catches: the senior name shown to a SENIOR viewer (frame senior-detail: no Сеньйор row)
    renderView({ showSenior: false })
    expect(rowValue('Сеньйор')).toBeNull()
  })

  it('shows the Сеньйор row with showSenior', () => {
    // catches: the senior row missing for ADMIN/HR
    renderView()
    expect(rowValue('Сеньйор')).toHaveTextContent('Андрій Кравчук')
  })

  it('renders the filled rows with their values', () => {
    // catches: a field wired to the wrong label, or the date not formatted as shortYYYY
    renderView()
    expect(rowValue('HR')).toHaveTextContent('Ірина Савчук')
    expect(rowValue('Домен')).toHaveTextContent('FinTech')
    expect(rowValue('Стек технологій')).toHaveTextContent('Go, Kafka, PostgreSQL')
    expect(rowValue('Тип оплати')).toHaveTextContent('ФОП')
    expect(rowValue('Розмір команди')).toHaveTextContent('12')
    expect(rowValue('Створено')).toHaveTextContent(formatDate(CREATED_AT, 'uk', 'shortYYYY'))
  })

  it('links Вакансія to a safe vacancy URL in a new tab', () => {
    // catches: the vacancy link opening in place or without noreferrer
    renderView()
    const link = within(rowValue('Вакансія') as HTMLElement).getByRole('link', {
      name: 'Відкрити вакансію',
    })
    expect(link).toHaveAttribute('href', 'https://jobs.example.com/1')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noreferrer')
  })

  it('renders no Вакансія row for an unsafe vacancy URL', () => {
    // catches: a javascript: vacancy URL rendered as a link
    renderView({ interview: interview({ vacancyUrl: 'javascript:alert(1)' }) })
    expect(rowValue('Вакансія')).toBeNull()
  })

  it('renders no row for an empty or whitespace-only value', () => {
    // catches: empty rows with a label and no value
    renderView({
      interview: interview({ hrName: null, notesTechStack: '   ', notesDomain: null }),
    })
    expect(rowValue('HR')).toBeNull()
    expect(rowValue('Стек технологій')).toBeNull()
    expect(rowValue('Домен')).toBeNull()
  })

  it('keeps the benefits, corporate tech and salary review rows when set', () => {
    // catches: the three fields not in the frame silently dropped (task A1 keeps them)
    renderView({
      interview: interview({
        notesBenefits: 'Медстрахування',
        notesCorpTech: 'MacBook Pro',
        notesSalaryReview: 'через 3 місяці',
      }),
    })
    expect(rowValue('Бенефіти')).toHaveTextContent('Медстрахування')
    expect(rowValue('Корпоративна техніка')).toHaveTextContent('MacBook Pro')
    expect(rowValue('Перегляд зарплати')).toHaveTextContent('через 3 місяці')
  })
})

describe('InterviewDetailView — notes', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function mockOverflow(scroll: number, client: number) {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(scroll)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(client)
  }

  it('renders «Загальні нотатки» with the text, line breaks preserved', () => {
    // catches: notes rendered without whitespace-pre-wrap, so line breaks collapse
    renderView({ interview: interview({ notesGeneral: 'line one\nline two' }) })
    expect(screen.getByRole('heading', { name: 'Загальні нотатки' })).toBeInTheDocument()
    const text = screen.getByText(/line one/)
    expect(text.textContent).toBe('line one\nline two')
    expect(text.className).toContain('whitespace-pre-wrap')
  })

  it('toggles aria-expanded with «Читати повністю» when the text overflows', async () => {
    // catches: no way to read clamped notes, or a toggle without its expanded state
    mockOverflow(200, 60)
    renderView({ interview: interview({ notesGeneral: 'long text '.repeat(40) }) })
    const more = await screen.findByRole('button', { name: 'Читати повністю' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(more)
    expect(more).toHaveAttribute('aria-expanded', 'true')
  })

  it('shows no «Читати повністю» when the text fits', () => {
    // catches: a read-more button on a note that is already fully visible
    mockOverflow(40, 60)
    renderView({ interview: interview({ notesGeneral: 'short' }) })
    expect(screen.queryByRole('button', { name: 'Читати повністю' })).not.toBeInTheDocument()
  })

  it('renders no notes block when notes are empty', () => {
    // catches: an empty «Загальні нотатки» heading with nothing under it
    renderView({ interview: interview({ notesGeneral: '  ' }) })
    expect(screen.queryByRole('heading', { name: 'Загальні нотатки' })).not.toBeInTheDocument()
  })

  it('renders children after the notes', () => {
    // catches: the recordings section (stage B children) placed above the notes or dropped
    renderView({
      interview: interview({ notesGeneral: 'notes body' }),
      children: <section data-testid="recordings">recordings</section>,
    })
    const notes = screen.getByText('notes body')
    const recordings = screen.getByTestId('recordings')
    expect(
      notes.compareDocumentPosition(recordings) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })
})

describe('InterviewDetailView — delete', () => {
  it('hides «Видалити співбесіду» without canDelete', () => {
    // catches: the delete action shown to a SENIOR (frame senior-detail: no delete)
    renderView({ canDelete: false })
    expect(screen.queryByRole('button', { name: 'Видалити співбесіду' })).not.toBeInTheDocument()
  })

  it('opens an alertdialog with the Компанія / Сеньйор / Стадія grid', async () => {
    // catches: a confirm that is not an alertdialog, or does not name what is deleted
    renderView()
    await userEvent.click(screen.getByRole('button', { name: 'Видалити співбесіду' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Видалити співбесіду?' })
    expect(within(dialog).getByText('Співбесіду буде видалено безповоротно.')).toBeInTheDocument()
    expect(within(dialog).getByText('Компанія')).toBeInTheDocument()
    expect(within(dialog).getByText('Northwind Pay')).toBeInTheDocument()
    expect(within(dialog).getByText('Сеньйор')).toBeInTheDocument()
    expect(within(dialog).getByText('Андрій Кравчук')).toBeInTheDocument()
    expect(within(dialog).getByText('Стадія')).toBeInTheDocument()
    expect(within(dialog).getByText('Технічна')).toBeInTheDocument()
  })

  it('omits the confirm Сеньйор row without showSenior', async () => {
    // catches: the senior name leaking through the confirm grid
    renderView({ showSenior: false })
    await userEvent.click(screen.getByRole('button', { name: 'Видалити співбесіду' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).queryByText('Сеньйор')).not.toBeInTheDocument()
  })

  it('«Скасувати» closes the confirm without calling onDelete', async () => {
    // catches: cancel that deletes anyway
    const props = renderView()
    await userEvent.click(screen.getByRole('button', { name: 'Видалити співбесіду' }))
    const dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(props.onDelete).not.toHaveBeenCalled()
  })

  it('«Видалити» calls onDelete once, shows pending, closes on resolve', async () => {
    // catches: a double delete on a double click, no pending state, or a confirm that never closes
    let resolve: () => void = () => {}
    const onDelete = vi.fn(
      () =>
        new Promise<void>((r) => {
          resolve = r
        }),
    )
    renderView({ onDelete })
    await userEvent.click(screen.getByRole('button', { name: 'Видалити співбесіду' }))
    const dialog = await screen.findByRole('alertdialog')
    const confirm = within(dialog).getByRole('button', { name: 'Видалити' })
    await userEvent.click(confirm)
    await userEvent.click(confirm)
    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(confirm).toBeDisabled()
    expect(confirm).toHaveAttribute('aria-busy', 'true')
    expect(within(dialog).getByRole('button', { name: 'Скасувати' })).toBeDisabled()
    resolve()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  })

  it('closes on a synchronous onDelete', async () => {
    // catches: a void-returning onDelete leaving the confirm open
    const props = renderView()
    await userEvent.click(screen.getByRole('button', { name: 'Видалити співбесіду' }))
    const dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Видалити' }))
    expect(props.onDelete).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  })

  it('stays open and re-enables «Видалити» when onDelete rejects', async () => {
    // catches: a failed delete closing the confirm as if it succeeded, or an unhandled rejection
    const onDelete = vi.fn(() => Promise.reject(new Error('boom')))
    renderView({ onDelete })
    await userEvent.click(screen.getByRole('button', { name: 'Видалити співбесіду' }))
    const dialog = await screen.findByRole('alertdialog')
    const confirm = within(dialog).getByRole('button', { name: 'Видалити' })
    await userEvent.click(confirm)
    await waitFor(() => expect(confirm).not.toBeDisabled())
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })
})

describe('InterviewDetailView — the rows a reader gets', () => {
  const bare = interview({
    seniorName: null,
    hrName: null,
    vacancyUrl: null,
    callUrl: null,
    notesDomain: null,
    notesTechStack: null,
    notesTeamSize: null,
    notesPaymentType: null,
  })
  const labels = (scope: HTMLElement = document.body) =>
    within(scope)
      .getAllByRole('term')
      .map((term) => term.textContent)

  it('lists exactly the filled rows, in the frame order', () => {
    // catches: an empty row (a label-less <dt>) added for a missing senior, HR, vacancy or note
    renderView()
    expect(labels()).toEqual([
      'Стадія',
      'Сеньйор',
      'HR',
      'Вакансія',
      'Домен',
      'Стек технологій',
      'Тип оплати',
      'Розмір команди',
      'Створено',
    ])
  })

  it('a bare interview has only Стадія and Створено', () => {
    // catches: the optional rows leaving an empty row behind when their value is missing
    renderView({ interview: bare })
    expect(labels()).toEqual(['Стадія', 'Створено'])
  })

  it('the confirm grid of a bare interview has only Компанія and Стадія', async () => {
    // catches: an empty row in the confirm grid when there is no senior to show
    renderView({ interview: bare })
    await userEvent.click(screen.getByRole('button', { name: 'Видалити співбесіду' }))
    expect(labels(await screen.findByRole('alertdialog'))).toEqual(['Компанія', 'Стадія'])
  })

  it('Створено reads the short date with the year, and nothing else', () => {
    // catches: another date format (a substring match would pass a longer one)
    renderView()
    expect(rowValue('Створено')?.textContent).toBe(formatDate(CREATED_AT, 'uk', 'shortYYYY'))
  })

  it('a reader with no call and no edit right gets no empty action row', () => {
    // catches: the action row rendered empty (a blank gap above the grid)
    renderView({ interview: bare, canEdit: false })
    const heading = screen.getByRole('heading', { level: 2 })
    expect(heading.parentElement?.nextElementSibling?.tagName).toBe('DL')
  })
})

describe('InterviewDetailView — long notes', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function mockOverflow(scroll: number, client: number) {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(scroll)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(client)
  }

  const MASK = '[mask-image:linear-gradient(to_bottom,black_45%,transparent)]'

  it('is a region named «Загальні нотатки»', () => {
    // catches: the section losing its aria-labelledby link to the heading
    renderView({ interview: interview({ notesGeneral: 'notes body' }) })
    expect(screen.getByRole('region', { name: 'Загальні нотатки' })).toHaveTextContent('notes body')
  })

  it('«Читати повністю» controls the notes paragraph', async () => {
    // catches: aria-controls pointing at no element
    mockOverflow(200, 60)
    renderView({ interview: interview({ notesGeneral: 'long text' }) })
    const more = await screen.findByRole('button', { name: 'Читати повністю' })
    const text = screen.getByText('long text')
    expect(text.id).not.toBe('')
    expect(more).toHaveAttribute('aria-controls', text.id)
  })

  it('a text exactly as tall as three lines gets no «Читати повністю»', () => {
    // catches: an overflow test that counts a text that fits as overflowing
    mockOverflow(60, 60)
    renderView({ interview: interview({ notesGeneral: 'three lines' }) })
    expect(screen.queryByRole('button', { name: 'Читати повністю' })).not.toBeInTheDocument()
  })

  it('a new text is measured again', () => {
    // catches: the measurement running only once, so a longer note after a save cannot be expanded
    mockOverflow(40, 60)
    const props: InterviewDetailViewProps = {
      interview: interview({ notesGeneral: 'short' }),
      showSenior: true,
      canEdit: true,
      canMove: true,
      canDelete: true,
      onEdit: vi.fn(),
      onStageClick: vi.fn(),
      onDelete: vi.fn(),
    }
    const view = render(<InterviewDetailView {...props} />, { wrapper: I18nTestProvider })
    expect(screen.queryByRole('button', { name: 'Читати повністю' })).not.toBeInTheDocument()
    vi.restoreAllMocks()
    mockOverflow(200, 60)
    view.rerender(
      <InterviewDetailView {...props} interview={interview({ notesGeneral: 'long text' })} />,
    )
    expect(screen.getByRole('button', { name: 'Читати повністю' })).toBeInTheDocument()
  })

  it('an overflowing note is clamped and faded until expanded', async () => {
    // catches: the clamp or the fade missing, or kept after «Читати повністю»
    mockOverflow(200, 60)
    renderView({ interview: interview({ notesGeneral: 'long text' }) })
    const text = screen.getByText('long text')
    expect(text).toHaveClass('line-clamp-3', MASK)
    await userEvent.click(screen.getByRole('button', { name: 'Читати повністю' }))
    expect(text).not.toHaveClass('line-clamp-3')
    expect(text).not.toHaveClass(MASK)
  })

  it('a note that fits is clamped but not faded', () => {
    // catches: the fade drawn over a note that shows in full
    mockOverflow(40, 60)
    renderView({ interview: interview({ notesGeneral: 'short' }) })
    expect(screen.getByText('short')).toHaveClass('line-clamp-3')
    expect(screen.getByText('short')).not.toHaveClass(MASK)
  })
})

describe('InterviewDetailView — a running delete', () => {
  async function pressDelete() {
    renderView({ onDelete: vi.fn(() => new Promise<void>(() => {})) })
    await userEvent.click(screen.getByRole('button', { name: 'Видалити співбесіду' }))
    const dialog = await screen.findByRole('alertdialog')
    return within(dialog).getByRole('button', { name: 'Видалити' })
  }

  it('Escape does not close the confirm while the delete runs', async () => {
    // catches: the confirm closing mid-delete, so its result has nowhere to show
    await userEvent.click(await pressDelete())
    await userEvent.keyboard('{Escape}')
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })

  it('«Видалити» shows a spinner only while the delete runs', async () => {
    // catches: a spinner shown before the press, or none while waiting
    const confirm = await pressDelete()
    // eslint-disable-next-line testing-library/no-node-access -- the aria-hidden spinner has no role, name or testid
    const spinner = () => confirm.querySelector('svg')
    expect(spinner()).toBeNull()
    await userEvent.click(confirm)
    expect(spinner()).not.toBeNull()
  })
})
