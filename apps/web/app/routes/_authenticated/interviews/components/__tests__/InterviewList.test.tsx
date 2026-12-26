import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { InterviewDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { interviewCardId } from '../../focus-moved-card'
import { formatInterviewWhen } from '../../interview-when'
import { InterviewList, type InterviewListProps } from '../InterviewList'

function card(over: Partial<InterviewDto> = {}): InterviewDto {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    seniorId: '22222222-2222-4222-8222-222222222222',
    seniorName: 'Андрій Кравчук',
    hrId: '33333333-3333-4333-8333-333333333333',
    hrName: 'Ірина Савчук',
    companyName: 'Northwind Pay',
    vacancyUrl: null,
    callUrl: 'https://meet.example.com/abc',
    scheduledAt: '2026-11-18T12:00:00.000Z',
    stage: 'TECH_INTERVIEW',
    notesDomain: null,
    notesTechStack: null,
    notesTeamSize: null,
    notesBenefits: null,
    notesPaymentType: null,
    notesSalaryReview: null,
    notesCorpTech: null,
    notesGeneral: null,
    position: 0,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...over,
  }
}

function renderList(props: Partial<InterviewListProps> = {}) {
  const onOpen = vi.fn()
  const onMove = vi.fn()
  render(
    <InterviewList
      interviews={[card()]}
      isLoading={false}
      showSenior
      canMove
      onOpen={onOpen}
      onMove={onMove}
      {...props}
    />,
    { wrapper: I18nTestProvider },
  )
  return { onOpen, onMove }
}

// one load per file, with headroom: a cold catalog load under machine load can pass the 10 s hook default
beforeAll(async () => {
  await loadCatalog('uk')
}, 30_000)

describe('InterviewList', () => {
  it('marks the open button of a card, so a move can return the focus to it', () => {
    renderList()
    expect(screen.getByRole('button', { name: 'Northwind Pay' })).toHaveAttribute(
      'id',
      interviewCardId(card().id),
    )
  })

  it('renders one row per card with company, initial, senior, HR and the date', () => {
    // catches: a row missing its company, HR or date, or rows dropped from the list
    renderList({
      interviews: [card(), card({ id: 'b', companyName: 'Bluefin Health', hrName: null })],
    })
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    const first = screen.getAllByRole('listitem')[0]!
    expect(within(first).getByText('Northwind Pay')).toBeInTheDocument()
    expect(within(first).getByText('N')).toBeInTheDocument()
    expect(within(first).getByText('Андрій Кравчук')).toBeInTheDocument()
    expect(within(first).getByText('HR Ірина Савчук')).toBeInTheDocument()
    expect(within(first).getByText(formatInterviewWhen(card(), 'uk'))).toBeInTheDocument()
    expect(screen.getByText('Bluefin Health')).toBeInTheDocument()
    expect(screen.getAllByText(/^HR /)).toHaveLength(1)
  })

  it('hides the senior name when showSenior is false', () => {
    // catches: a SENIOR seeing their own name repeated on every row (role variant `senior`)
    renderList({ showSenior: false })
    expect(screen.queryByText('Андрій Кравчук')).not.toBeInTheDocument()
    expect(screen.getByText('HR Ірина Савчук')).toBeInTheDocument()
  })

  it('has no «Дії» button when canMove is false', () => {
    // catches: a move action offered to a role that may not move cards
    renderList({ canMove: false })
    expect(screen.queryByRole('button', { name: /^Дії/ })).not.toBeInTheDocument()
  })

  it('asks canMove per card and offers «Дії» only on the cards it allows', () => {
    // catches: a per-card rule (e.g. a SENIOR moving only own cards) applied to every row alike
    renderList({
      interviews: [card(), card({ id: 'b', companyName: 'Bluefin Health' })],
      canMove: (interview) => interview.companyName === 'Bluefin Health',
    })
    expect(screen.getByRole('button', { name: 'Дії: Bluefin Health' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Дії: Northwind Pay' })).not.toBeInTheDocument()
  })

  it('opens the interview when the row is clicked', async () => {
    // catches: a row that looks tappable but does nothing (or opens the wrong card)
    const user = userEvent.setup()
    const { onOpen } = renderList()
    await user.click(screen.getByRole('button', { name: /^Northwind Pay/ }))
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ companyName: 'Northwind Pay' }))
  })

  it('opens the interview from the keyboard', async () => {
    // catches: the row open action reachable only by pointer
    const user = userEvent.setup()
    const { onOpen } = renderList()
    screen.getByRole('button', { name: /^Northwind Pay/ }).focus()
    await user.keyboard('{Enter}')
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('«Дії» > «Перемістити» calls onMove and does not open the row', async () => {
    // catches: the menu twin of drag-and-drop (WCAG 2.5.7) also opening the detail behind it
    const user = userEvent.setup()
    const { onOpen, onMove } = renderList()
    await user.click(screen.getByRole('button', { name: 'Дії: Northwind Pay' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Перемістити' }))
    expect(onMove).toHaveBeenCalledWith(expect.objectContaining({ id: card().id }))
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('shows «Дзвінок» as a new-tab link for a safe URL, without opening the row', async () => {
    // catches: the call link opening the detail sheet instead of (or as well as) the call
    const user = userEvent.setup()
    const { onOpen } = renderList()
    const link = screen.getByRole('link', { name: /Дзвінок/ })
    expect(link).toHaveAttribute('href', 'https://meet.example.com/abc')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', expect.stringContaining('noreferrer'))
    // jsdom would otherwise try to fetch the URL on activation.
    const noNavigate = (e: Event) => e.preventDefault()
    window.addEventListener('click', noNavigate)
    await user.click(link)
    window.removeEventListener('click', noNavigate)
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('gives «Дзвінок» its 44 px touch target as separate class names', () => {
    // catches: two classes glued together, which drops both the negative margin and the flex layout
    renderList()
    expect(screen.getByRole('link', { name: 'Дзвінок' })).toHaveClass(
      '-my-3',
      'inline-flex',
      'py-3',
    )
  })

  it('renders no «Дзвінок» link for a javascript: URL', () => {
    // catches: a stored XSS through a call URL rendered as a clickable href
    renderList({ interviews: [card({ callUrl: 'javascript:alert(1)' })] })
    expect(screen.queryByRole('link', { name: /Дзвінок/ })).not.toBeInTheDocument()
    expect(screen.queryByText('Дзвінок')).not.toBeInTheDocument()
  })

  it('shows «Подано повторно» on a resubmitted archived card', () => {
    // catches: the resubmitted mark lost on the phone layout (D-resubmitted)
    renderList({ interviews: [card({ stage: 'ARCHIVED', resubmitted: true })] })
    expect(screen.getByText('Подано повторно')).toBeInTheDocument()
  })

  it('wraps a long unbroken company name instead of clipping it', () => {
    // catches: a 255-char company name truncated or pushing the row past the viewport
    const long = 'A'.repeat(255)
    renderList({ interviews: [card({ companyName: long })] })
    const name = screen.getByText(long)
    expect(name.className).toMatch(/overflow-wrap:anywhere/)
    expect(name.className).not.toMatch(/truncate/)
  })

  it('shows the empty-stage message when there are no cards', () => {
    // catches: a blank screen on an empty stage with no explanation
    renderList({ interviews: [] })
    expect(screen.getByText('На цій стадії немає співбесід')).toBeInTheDocument()
    expect(
      screen.getByText('Співбесіда з’явиться тут, коли її перемістять на цю стадію.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument()
  })

  it('shows skeleton rows with aria-busy while loading, and no empty text', () => {
    // catches: the empty message flashing before the data arrives, or loading invisible to screen readers
    renderList({ interviews: [], isLoading: true })
    const loading = screen.getByTestId('interview-list-loading')
    expect(loading).toHaveAttribute('aria-busy', 'true')
    expect(within(loading).getByText('Завантаження співбесід')).toBeInTheDocument()
    expect(screen.getAllByTestId('interview-row-skeleton')).toHaveLength(5)
    expect(screen.queryByText('На цій стадії немає співбесід')).not.toBeInTheDocument()
  })
})
