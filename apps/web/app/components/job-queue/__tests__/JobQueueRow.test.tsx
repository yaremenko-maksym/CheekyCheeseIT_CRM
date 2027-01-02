import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { jobSourceTypeSchema, type JobQueueListItemDto, type JobSourceType } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { chipsThatFit, JobQueueRow, sourceLabel, type JobQueueRowProps } from '../JobQueueRow'

const NOW = new Date('2026-11-05T12:00:00.000Z')

function item(over: Partial<JobQueueListItemDto> = {}): JobQueueListItemDto {
  return {
    opportunityId: '11111111-1111-4111-8111-111111111111',
    revision: 1,
    title: 'Senior React Engineer',
    companyName: 'Acme Labs',
    location: null,
    primarySource: {
      sourceRecordId: '22222222-2222-4222-8222-222222222222',
      sourceType: 'DOU_RSS',
      url: 'https://jobs.dou.ua/x',
    },
    applicationUrl: null,
    alsoSeenOnCount: 0,
    availability: 'OPEN',
    eligibility: 'LEAD',
    seniority: 'UNKNOWN',
    matchedKeywords: [],
    matchedSeniorCount: 0,
    submittedSeniorCount: 0,
    stopListedSeniorCount: 0,
    openedByTeam: false,
    hidden: false,
    publishedAt: '2026-11-02T12:00:00.000Z',
    firstSeenAt: '2026-11-03T12:00:00.000Z',
    ...over,
  }
}

function renderRow(over: Partial<JobQueueListItemDto> = {}, props: Partial<JobQueueRowProps> = {}) {
  const onOpen = vi.fn()
  const onHide = vi.fn()
  const ui = (now: Partial<JobQueueListItemDto>) => (
    <JobQueueRow
      item={item(now)}
      tab="NEW"
      role="HR"
      desk
      chips={4}
      onOpen={onOpen}
      onHide={onHide}
      {...props}
    />
  )
  const { container, unmount, rerender } = render(ui(over), { wrapper: I18nTestProvider })
  return {
    onOpen,
    onHide,
    container,
    unmount,
    rerender: (now: Partial<JobQueueListItemDto>) => rerender(ui(now)),
    row: screen.getByTestId('job-queue-row-11111111-1111-4111-8111-111111111111'),
  }
}

describe('chipsThatFit', () => {
  it.each<[string, number[], number, number, number]>([
    ['all of them, to the last pixel', [40, 50, 60], 162, 3, 3],
    ['one pixel less leaves the last one out', [40, 50, 60], 161, 3, 2],
    ['room for «+N» where more are left out', [40, 50, 60], 162, 4, 2],
    ['exactly that room', [40, 50, 60], 208, 4, 3],
    ['two chips and «+N», to the pixel', [40, 50, 60], 142, 3, 2],
    ['one chip and «+N»', [40, 50, 60], 141, 3, 1],
    ['a name wider than the line is cut, not left out', [400, 50], 200, 2, 1],
  ])('%s', (_, widths, room, total, fit) => {
    expect(chipsThatFit(widths, room, total)).toBe(fit)
  })
})

describe('JobQueueRow', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    await loadCatalog('uk')
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders title, company and source as one button that opens the card', async () => {
    const { onOpen, row } = renderRow()
    expect(row.tagName).toBe('BUTTON')
    expect(row).toHaveTextContent('Senior React Engineer')
    expect(row).toHaveTextContent('Acme Labs')
    expect(screen.getByTestId('job-queue-row-source-name')).toHaveTextContent(/^DOU$/)
    expect(screen.getByTestId('job-queue-row-source')).toHaveAttribute('aria-hidden', 'true')
    await userEvent.click(row)
    expect(onOpen).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111')
  })

  it.each([
    ['Ctrl-click', new MouseEvent('click', { bubbles: true, ctrlKey: true })],
    ['Cmd-click', new MouseEvent('click', { bubbles: true, metaKey: true })],
    ['Shift-click', new MouseEvent('click', { bubbles: true, shiftKey: true })],
    ['middle click', new MouseEvent('auxclick', { bubbles: true, button: 1 })],
  ])('%s asks for the card in a new tab', (_, event) => {
    const { onOpen, row } = renderRow()
    fireEvent(row, event)
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('11111111-1111-4111-8111-111111111111', true)
  })

  it('a right-button auxclick opens nothing', () => {
    const { onOpen, row } = renderRow()
    fireEvent(row, new MouseEvent('auxclick', { bubbles: true, button: 2 }))
    expect(onOpen).not.toHaveBeenCalled()
  })

  describe('seniority and stack chips', () => {
    it('shows no seniority badge for UNKNOWN', () => {
      renderRow({ seniority: 'UNKNOWN' })
      expect(screen.queryByTestId('job-queue-row-seniority')).not.toBeInTheDocument()
    })

    it.each([
      ['MIDDLE', 'Мідл'],
      ['SENIOR', 'Сеньйор'],
      ['LEAD', 'Лід'],
    ] as const)('labels %s as %s', (seniority, label) => {
      renderRow({ seniority })
      expect(screen.getByTestId('job-queue-row-seniority')).toHaveTextContent(label)
    })

    it('has no line of marks with no badge and 0 keywords', () => {
      renderRow({ seniority: 'UNKNOWN', matchedKeywords: [] })
      expect(screen.queryByTestId('job-queue-row-marks')).not.toBeInTheDocument()
    })

    it('puts the level in its own column on a desktop, under the title elsewhere', () => {
      renderRow({ seniority: 'LEAD', matchedKeywords: ['go'] })
      const badge = screen.getByTestId('job-queue-row-seniority')
      expect(screen.getByTestId('job-queue-row-main')).not.toContainElement(badge)
      cleanup()
      renderRow({ seniority: 'LEAD', matchedKeywords: ['go'] }, { desk: false })
      expect(screen.getByTestId('job-queue-row-main')).toContainElement(
        screen.getByTestId('job-queue-row-seniority'),
      )
      expect(screen.getByTestId('job-queue-row-marks')).not.toContainElement(
        screen.getByTestId('job-queue-row-seniority'),
      )
    })

    it('backlog 414: an excluded TRIAGE row has no triage badge or reason, as the card', () => {
      renderRow({ eligibility: 'TRIAGE', excluded: true, matchedKeywords: ['go'] })
      expect(screen.queryByTestId('job-queue-row-triage')).not.toBeInTheDocument()
      expect(screen.queryByTestId('job-queue-row-triage-reason')).not.toBeInTheDocument()
      expect(screen.getByTestId('job-queue-row-keyword')).toHaveTextContent('Go')
    })

    it('shows the triage badge and its reason instead of the stack on a TRIAGE row (SPEC-M-2)', () => {
      renderRow({ eligibility: 'TRIAGE', seniority: 'LEAD', matchedKeywords: ['go', 'react'] })
      expect(screen.getByTestId('job-queue-row-marks')).toHaveTextContent(/^Потребує розгляду$/)
      expect(screen.queryByTestId('job-queue-row-keyword')).not.toBeInTheDocument()
      expect(screen.getByTestId('job-queue-row-triage-reason')).toBeInTheDocument()
    })

    it('shows 4 keywords without an overflow chip (SPEC-M-1)', () => {
      renderRow({ matchedKeywords: ['go', 'react', 'sql', 'ts'] })
      const chips = within(screen.getByTestId('job-queue-row-marks'))
      expect(chips.getAllByTestId('job-queue-row-keyword').map((c) => c.textContent)).toEqual([
        'Go',
        'React',
        'SQL',
        'TypeScript',
      ])
      expect(chips.queryByTestId('job-queue-row-keywords-more')).not.toBeInTheDocument()
    })

    it('shows the first 4 of 7 keywords and +3 (SPEC-M-1)', () => {
      renderRow({ matchedKeywords: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] })
      const chips = within(screen.getByTestId('job-queue-row-marks'))
      expect(chips.getAllByTestId('job-queue-row-keyword').map((c) => c.textContent)).toEqual([
        'a',
        'b',
        'C',
        'D',
      ])
      expect(chips.getByTestId('job-queue-row-keywords-more')).toHaveTextContent('+3')
    })

    it('counts in «+N» what does not fit, and shows it again when there is room', () => {
      let room = 150
      let resized = () => {}
      const stop = vi.fn()
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(onResize: () => void) {
            resized = onResize
          }
          observe = vi.fn()
          disconnect = stop
        },
      )
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(40)
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => room)
      const { rerender, unmount } = renderRow({ matchedKeywords: ['k0', 'k1', 'k2', 'k3', 'k4'] })
      const shown = () =>
        screen.getAllByTestId('job-queue-row-keyword').map((chip) => chip.textContent)
      const more = () => screen.getByTestId('job-queue-row-keywords-more')
      expect(shown()).toEqual(['k0', 'k1'])
      expect(more()).toHaveTextContent('+3')
      const left = screen.getByText('k2')
      expect(left).toHaveAttribute('aria-hidden', 'true')
      expect(left).toHaveClass('invisible', 'absolute')
      expect(screen.getByText('k0')).not.toHaveAttribute('aria-hidden')
      expect(screen.getByText('k0')).not.toHaveClass('invisible')
      room = 400
      act(() => resized())
      expect(shown()).toEqual(['k0', 'k1', 'k2', 'k3'])
      expect(more()).toHaveTextContent('+1')
      // a row that is not drawn keeps what it had
      room = 0
      act(() => resized())
      expect(shown()).toHaveLength(4)
      // another stack in the same row is measured anew
      room = 100
      rerender({ matchedKeywords: ['n0', 'n1', 'n2', 'n3', 'n4'] })
      expect(shown()).toEqual(['n0'])
      // a fifth name, not shown itself, still needs the room of «+N»
      room = 178
      rerender({ matchedKeywords: ['m0', 'm1', 'm2', 'm3'] })
      expect(shown()).toHaveLength(4)
      rerender({ matchedKeywords: ['m0', 'm1', 'm2', 'm3', 'm4'] })
      expect(shown()).toHaveLength(3)
      expect(more()).toHaveTextContent('+2')
      unmount()
      expect(stop).toHaveBeenCalled()
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    })

    it('shows a 5th keyword as +1', () => {
      renderRow({ matchedKeywords: ['a', 'b', 'c', 'd', 'e'] })
      expect(screen.getByTestId('job-queue-row-keywords-more')).toHaveTextContent('+1')
    })

    it.each([
      [1, 'ще 1 ключове слово'],
      [4, 'ще 4 ключові слова'],
      [5, 'ще 5 ключових слів'],
      [21, 'ще 21 ключове слово'],
    ])('names +%i to a screen reader as "%s", not as the bare count (SO-3)', (more, name) => {
      const { row } = renderRow({
        matchedKeywords: Array.from({ length: 4 + more }, (_, i) => `k${i}`),
      })
      expect(row).toHaveAccessibleName(expect.stringContaining(name))
      expect(row).not.toHaveAccessibleName(expect.stringContaining(`+${more}`))
    })

    it('names the overflow in English under the en catalog (SO-3)', async () => {
      await loadCatalog('en')
      const { row } = renderRow({ matchedKeywords: ['a', 'b', 'c', 'd', 'e', 'f'] })
      expect(row).toHaveAccessibleName(expect.stringContaining('2 more keywords'))
      expect(screen.getByTestId('job-queue-row-keywords-more')).toHaveTextContent('+2')
    })

    it('labels MIDDLE as Mid-level under the en catalog (COPY-L-1)', async () => {
      await loadCatalog('en')
      renderRow({ seniority: 'MIDDLE' })
      expect(screen.getByTestId('job-queue-row-seniority')).toHaveTextContent('Mid-level')
    })

    it('keeps a long keyword readable by title', () => {
      const long = 'k'.repeat(100)
      renderRow({ matchedKeywords: [long] })
      const chip = screen.getByTestId('job-queue-row-keyword')
      expect(chip).toHaveAttribute('title', long)
      expect(chip).toHaveClass('truncate')
    })

    it('renders chips as text, not as markup', () => {
      renderRow({ matchedKeywords: ['<img src=x>'] })
      expect(screen.getByTestId('job-queue-row-keyword').textContent).toBe('<img src=x>')
      expect(screen.queryByRole('img', { name: '' })).not.toBeInTheDocument()
    })

    it('keeps chips inside the row button with no nested interactive element', () => {
      const { row } = renderRow({ seniority: 'LEAD', matchedKeywords: ['a', 'b', 'c', 'd', 'e'] })
      expect(row).toContainElement(screen.getByTestId('job-queue-row-keywords-more'))
      expect(within(row).queryAllByRole('button')).toEqual([])
      expect(screen.getByTestId('job-queue-row-seniority').tagName).toBe('SPAN')
      expect(screen.getByTestId('job-queue-row-marks').tagName).toBe('SPAN')
    })

    it('positions the row, so the sr-only overflow text is contained by it, not the page (QA-MED-1)', () => {
      const { row } = renderRow({ matchedKeywords: ['a', 'b', 'c', 'd', 'e'] })
      expect(row).toHaveClass('relative')
    })
  })

  it('shows publication age when the date is known', () => {
    const { row } = renderRow()
    expect(row).toHaveTextContent('Опубліковано 3 дні тому')
    expect(row).not.toHaveTextContent('невідома')
  })

  it('falls back to first-seen with an unknown-date notice', () => {
    const { row } = renderRow({ publishedAt: null }, { desk: false })
    expect(row).toHaveTextContent('Дата публікації невідома вперше побачено позавчора')
    expect(row).not.toHaveTextContent('Опубліковано')
  })

  it('in the table the two are short and stand on lines of their own', () => {
    renderRow({ publishedAt: null })
    const age = screen.getByTestId('job-queue-row-age')
    expect(age).toHaveTextContent(/^Дата невідома побачено позавчора$/)
    expect(age).toHaveClass('*:block')
  })

  it('labels a triage item and omits the label for a lead', () => {
    renderRow({ eligibility: 'TRIAGE' })
    expect(screen.getByTestId('job-queue-row-triage')).toHaveTextContent('Потребує розгляду')
  })

  it('omits the triage label for a lead', () => {
    renderRow()
    expect(screen.queryByTestId('job-queue-row-triage')).toBeNull()
  })

  it('says 0 matched too, so the column never has a hole', () => {
    renderRow({ matchedSeniorCount: 0 })
    expect(screen.getByTestId('job-queue-row-matched')).toHaveTextContent(
      /^00 сеньйорів ваших команд збігаються за стеком$/,
    )
  })

  it('shows the bare number and says the phrase to a screen reader', () => {
    const { row } = renderRow({ matchedSeniorCount: 1 })
    const matched = screen.getByTestId('job-queue-row-matched')
    expect(matched).toHaveTextContent(/^11 сеньйор ваших команд збігається за стеком$/)
    // eslint-disable-next-line testing-library/no-node-access -- an aria-hidden icon has no role or name to query by
    expect(matched.querySelector('svg')).toBeNull()
    expect(within(matched).getByText('1')).toHaveAttribute('aria-hidden', 'true')
    expect(row).toHaveAccessibleName(
      expect.stringContaining(' 1 сеньйор ваших команд збігається за стеком'),
    )
    cleanup()
    // no header above the number on a phone, so an icon says what it counts
    renderRow({ matchedSeniorCount: 1 }, { desk: false })
    // eslint-disable-next-line testing-library/no-node-access -- an aria-hidden icon has no role or name to query by
    expect(screen.getByTestId('job-queue-row-matched').querySelector('svg')).toHaveAttribute(
      'aria-hidden',
      'true',
    )
  })

  it.each([
    [1, '1 сеньйор ваших команд збігається за стеком'],
    [2, '2 сеньйори ваших команд збігаються за стеком'],
    [5, '5 сеньйорів ваших команд збігаються за стеком'],
    [11, '11 сеньйорів ваших команд збігаються за стеком'],
    [21, '21 сеньйор ваших команд збігається за стеком'],
    [22, '22 сеньйори ваших команд збігаються за стеком'],
    [25, '25 сеньйорів ваших команд збігаються за стеком'],
  ])('HR: %i matched reads «%s»', (n, text) => {
    renderRow({ matchedSeniorCount: n })
    expect(screen.getByTestId('job-queue-row-matched')).toHaveTextContent(text)
  })

  it.each([
    [1, '1 сеньйор має збіг стеку'],
    [2, '2 сеньйори мають збіг стеку'],
    [5, '5 сеньйорів мають збіг стеку'],
    [11, '11 сеньйорів мають збіг стеку'],
    [21, '21 сеньйор має збіг стеку'],
    [22, '22 сеньйори мають збіг стеку'],
    [25, '25 сеньйорів мають збіг стеку'],
  ])('ADMIN: %i matched reads the studio-wide «%s»', (n, text) => {
    renderRow({ matchedSeniorCount: n }, { role: 'ADMIN' })
    expect(screen.getByTestId('job-queue-row-matched')).toHaveTextContent(text)
    expect(screen.getByTestId('job-queue-row-matched')).not.toHaveTextContent('ваших команд')
  })

  it('shows the submitted companion only on the SUBMITTED tab', () => {
    renderRow({ matchedSeniorCount: 2, submittedSeniorCount: 1 }, { tab: 'SUBMITTED' })
    const submitted = screen.getByTestId('job-queue-row-submitted')
    expect(submitted).toHaveTextContent(/^1 подано$/)
  })

  it('shows the submitted companion with no matched count (manual submission)', () => {
    renderRow({ matchedSeniorCount: 0, submittedSeniorCount: 1 }, { tab: 'SUBMITTED' })
    expect(screen.getByTestId('job-queue-row-submitted')).toHaveTextContent(/^1 подано$/)
  })

  it('omits the submitted companion at 0 on the SUBMITTED tab', () => {
    renderRow({ matchedSeniorCount: 2, submittedSeniorCount: 0 }, { tab: 'SUBMITTED' })
    expect(screen.queryByTestId('job-queue-row-submitted')).toBeNull()
  })

  it('explains a row whose every matching senior stop-listed the company (HR)', () => {
    renderRow({ matchedSeniorCount: 0, stopListedSeniorCount: 2 })
    expect(screen.getByTestId('job-queue-row-stop-listed')).toHaveTextContent(
      'Усі сеньйори ваших команд зі збігом внесли компанію до своїх стоп-листів',
    )
  })

  it('uses the studio-wide stop-list wording for ADMIN', () => {
    renderRow({ matchedSeniorCount: 0, stopListedSeniorCount: 1 }, { role: 'ADMIN' })
    const line = screen.getByTestId('job-queue-row-stop-listed')
    expect(line).toHaveTextContent('Усі сеньйори зі збігом внесли компанію до своїх стоп-листів')
    expect(line).not.toHaveTextContent('ваших команд')
  })

  it.each([
    ['some seniors still match', { matchedSeniorCount: 1, stopListedSeniorCount: 2 }],
    ['nobody stop-listed it', { matchedSeniorCount: 0, stopListedSeniorCount: 0 }],
  ])('has no stop-list line when %s', (_label, over) => {
    renderRow(over)
    expect(screen.queryByTestId('job-queue-row-stop-listed')).toBeNull()
  })

  it('gives a triage row its reason line', () => {
    renderRow({ eligibility: 'TRIAGE' })
    expect(screen.getByTestId('job-queue-row-triage-reason')).toHaveTextContent(
      'Вакансію не вдалося перевірити',
    )
  })

  it('QA-MED-1: all stop-listed in the shape the API sends (TRIAGE) says the stop-list only, not the triage reason', () => {
    renderRow({ eligibility: 'TRIAGE', matchedSeniorCount: 0, stopListedSeniorCount: 2 })
    expect(screen.getByTestId('job-queue-row-stop-listed')).toHaveTextContent(
      'Усі сеньйори ваших команд зі збігом внесли компанію до своїх стоп-листів',
    )
    expect(screen.queryByTestId('job-queue-row-triage-reason')).toBeNull()
    expect(screen.queryByText('Вакансію не вдалося перевірити')).toBeNull()
  })

  it('a real triage row (nothing stop-listed) keeps its reason and has no stop-list line', () => {
    renderRow({ eligibility: 'TRIAGE', matchedSeniorCount: 0, stopListedSeniorCount: 0 })
    expect(screen.getByTestId('job-queue-row-triage-reason')).toHaveTextContent(
      'Вакансію не вдалося перевірити',
    )
    expect(screen.queryByTestId('job-queue-row-stop-listed')).toBeNull()
  })

  it('has no reason line for a lead', () => {
    renderRow()
    expect(screen.queryByTestId('job-queue-row-triage-reason')).toBeNull()
  })

  it('does not show the submitted companion on the NEW tab', () => {
    renderRow({ matchedSeniorCount: 2, submittedSeniorCount: 1 })
    expect(screen.queryByTestId('job-queue-row-submitted')).toBeNull()
  })

  it('shows how many other sources carry the vacancy, hidden at 0', () => {
    renderRow({ alsoSeenOnCount: 2 })
    expect(screen.getByTestId('job-queue-row-also-seen')).toHaveTextContent(/^\+2 джерела$/)
  })

  it('omits the also-seen line at 0', () => {
    renderRow()
    expect(screen.queryByTestId('job-queue-row-also-seen')).toBeNull()
  })

  it('names any source type and separates company from source for assistive tech', () => {
    const { row } = renderRow({
      primarySource: {
        sourceRecordId: '33333333-3333-4333-8333-333333333333',
        sourceType: 'HN_HIRING',
        url: 'https://x.test',
      },
    })
    expect(screen.getByTestId('job-queue-row-source-name')).toHaveTextContent(
      /^Hacker News: Who is hiring$/,
    )
    expect(row).toHaveAccessibleName(/Acme Labs ?, ?Hacker News: Who is hiring/)
  })

  it('marks a manual card instead of a source and survives a missing company', () => {
    const { row } = renderRow({ primarySource: null, companyName: null })
    expect(screen.getByTestId('job-queue-row-source-name')).toHaveTextContent(/^Додано вручну$/)
    expect(row).toHaveTextContent('Компанію не вказано')
  })

  it('says the employer is undisclosed when the source withholds it', () => {
    const { row } = renderRow({ companyName: null, employerDisclosure: 'WITHHELD_AT_SOURCE' })
    expect(row).toHaveTextContent('Роботодавця не розкрито джерелом')
    expect(row).not.toHaveTextContent('Компанію не вказано')
  })

  it('a desktop row has a cell per column in the order of the header', () => {
    const { row } = renderRow({ seniority: 'LEAD', matchedSeniorCount: 1, alsoSeenOnCount: 1 })
    const ids = ['main', 'seniority', 'matched', 'also-seen', 'age']
    // eslint-disable-next-line testing-library/no-node-access -- the order of the cells is the assertion
    const cells = [...row.children].slice(1)
    expect(cells).toHaveLength(ids.length)
    ids.forEach((id, i) => {
      const part = screen.getByTestId(`job-queue-row-${id}`)
      expect(cells[i] === part || cells[i]!.contains(part)).toBe(true)
    })
  })

  it('a phone row keeps the level, the date and the other sources under the title', () => {
    const { row } = renderRow({ seniority: 'LEAD', alsoSeenOnCount: 1 }, { desk: false })
    const main = screen.getByTestId('job-queue-row-main')
    for (const id of ['seniority', 'age', 'also-seen']) {
      expect(main).toContainElement(screen.getByTestId(`job-queue-row-${id}`))
    }
    // the tile, the text, the match
    // eslint-disable-next-line testing-library/no-node-access -- the count of the cells is the assertion
    expect(row.children).toHaveLength(3)
  })

  it('says that a row is hidden', () => {
    renderRow({ hidden: true })
    expect(screen.getByTestId('job-queue-row-hidden')).toHaveTextContent('Приховано')
    cleanup()
    renderRow()
    expect(screen.queryByTestId('job-queue-row-hidden')).toBeNull()
  })

  it('marks the row whose card is open', () => {
    // the row itself is a plain box: its list item belongs to the list
    // eslint-disable-next-line testing-library/no-node-access -- see above
    const box = () => screen.getByTestId('job-queue-row-main').closest('[data-list-row]')
    renderRow({}, { selected: true })
    expect(box()).toHaveAttribute('aria-current', 'true')
    cleanup()
    renderRow()
    expect(box()).toBeInTheDocument()
    expect(box()).not.toHaveAttribute('aria-current')
  })

  describe('«Дії»', () => {
    const ID = '11111111-1111-4111-8111-111111111111'
    const openMenu = async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 })
      await user.click(screen.getByRole('button', { name: 'Дії: Senior React Engineer' }))
      return user
    }

    const name = { name: 'Дії: Senior React Engineer' }
    const finger = { pointerType: 'touch', pointerId: 3, button: 0, clientX: 300, clientY: 20 }

    it('a finger opens it with its tap, not with the touch', () => {
      renderRow({}, { desk: false })
      const button = screen.getByRole('button', name)
      fireEvent.pointerDown(button, finger)
      expect(screen.queryByRole('menu')).toBeNull()
      fireEvent.pointerUp(button, finger)
      fireEvent.click(button)
      expect(screen.getByRole('menu')).toBeInTheDocument()
    })

    it('a swipe that starts on its button moves the row and opens no menu', () => {
      renderRow({}, { desk: false })
      const button = screen.getByRole('button', name)
      const row = screen.getByTestId('job-queue-swipe-row')
      row.setPointerCapture = vi.fn()
      // a row 400 px wide: a swipe over half of it would hide it
      // eslint-disable-next-line testing-library/no-node-access
      Object.defineProperty(row.parentElement!, 'offsetWidth', { value: 400 })
      fireEvent.pointerDown(button, finger)
      fireEvent.pointerMove(button, { ...finger, clientX: 190 })
      fireEvent.pointerUp(button, finger)
      fireEvent.click(button)
      expect(row.style.transform).toBe('translateX(-96px)')
      expect(screen.queryByRole('menu')).toBeNull()
    })

    it('a mouse opens it with the press, and the click after it does not close it', () => {
      renderRow()
      const button = screen.getByRole('button', name)
      fireEvent.pointerDown(button, { ...finger, pointerType: 'mouse' })
      expect(screen.getByRole('menu')).toBeInTheDocument()
      fireEvent.click(button)
      expect(screen.getByRole('menu')).toBeInTheDocument()
    })

    it('opens the card here or in a new tab', async () => {
      const { onOpen } = renderRow()
      let user = await openMenu()
      expect(await screen.findByTestId(`job-queue-open-tab-${ID}`)).toHaveTextContent(
        'Відкрити в новій вкладці',
      )
      expect(screen.getByTestId(`job-queue-open-${ID}`)).toHaveTextContent(/^Відкрити$/)
      await user.click(await screen.findByRole('menuitem', { name: 'Відкрити' }))
      expect(onOpen).toHaveBeenLastCalledWith(ID)
      user = await openMenu()
      await user.click(await screen.findByRole('menuitem', { name: 'Відкрити в новій вкладці' }))
      expect(onOpen).toHaveBeenLastCalledWith(ID, true)
      expect(onOpen).toHaveBeenCalledTimes(2)
    })

    it('hides the vacancy; a hidden row has nothing to hide', async () => {
      const { onHide, onOpen } = renderRow()
      const user = await openMenu()
      await user.click(await screen.findByRole('menuitem', { name: 'Приховати' }))
      expect(onHide).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ opportunityId: ID }))
      expect(onOpen).not.toHaveBeenCalled()
      cleanup()
      renderRow({}, { onHide: undefined })
      await openMenu()
      expect(await screen.findAllByRole('menuitem')).toHaveLength(2)
    })
  })

  it('can be swiped only on touch screens and only when there is something to hide', () => {
    renderRow()
    expect(screen.queryByTestId('job-queue-swipe-row')).toBeNull()
    cleanup()
    renderRow({}, { desk: false, onHide: undefined })
    expect(screen.queryByTestId('job-queue-swipe-row')).toBeNull()
    cleanup()
    const { onHide } = renderRow({}, { desk: false })
    expect(screen.getByTestId('job-queue-swipe-row')).toBeInTheDocument()
    expect(onHide).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('job-queue-swipe-hide'))
    expect(onHide).toHaveBeenCalledExactlyOnceWith(item())
  })
})

// Hand-written literals (not derived from the code under test) so a mutated name is caught.
const EXPECTED_SOURCE_NAME: Record<JobSourceType, string> = {
  DOU_RSS: 'DOU',
  REMOTEOK_API: 'RemoteOK',
  REMOTIVE_API: 'Remotive',
  HIMALAYAS_API: 'Himalayas',
  JOBICY_API: 'Jobicy',
  ARBEITNOW_API: 'Arbeitnow',
  WORKINGNOMADS_API: 'Working Nomads',
  JOBGETHER_API: 'Jobgether',
  HN_HIRING: 'Hacker News: Who is hiring',
  GREENHOUSE_ATS: 'Greenhouse',
  LEVER_ATS: 'Lever',
  ASHBY_ATS: 'Ashby',
  WORKABLE_ATS: 'Workable',
  SMARTRECRUITERS_ATS: 'SmartRecruiters',
  RECRUITEE_ATS: 'Recruitee',
  PERSONIO_ATS: 'Personio',
  JOOBLE_API: 'Jooble',
  JSEARCH_API: 'JSearch',
  THEIRSTACK_API: 'TheirStack',
  REED_API: 'Reed',
  DJINNI_RSS: 'Djinni',
  WWR_RSS: 'We Work Remotely',
  EUREMOTEJOBS_RSS: 'EU Remote Jobs',
  JUSTJOIN_HTML: 'Just Join IT',
  NOFLUFF_HTML: 'No Fluff Jobs',
  LANDINGJOBS_HTML: 'Landing.jobs',
  NEXTLEVELJOBS_HTML: 'Next Level Jobs',
  DICE_HTML: 'Dice',
  THEHUB_HTML: 'The Hub',
  WTTJ_HTML: 'Welcome to the Jungle',
  PYTHONORG_RSS: 'Python.org Jobs',
  SOLIDJOBS_RSS: 'solid.jobs',
  BERLINSTARTUPJOBS_RSS: 'Berlin Startup Jobs',
  HELLOWORLD_RSS: 'HelloWorld.rs',
  LARAJOBS_RSS: 'LaraJobs',
  RELOCATEME_HTML: 'Relocate.me',
  REACTJOBS_HTML: 'ReactJobs',
  REMOTEIO_HTML: 'Remote.io',
  REMOTEFIRSTJOBS_HTML: 'Remote First Jobs',
  JOBSPRESSO_HTML: 'Jobspresso',
  FOURDAYWEEK_API: '4 Day Week',
  GERMANTECHJOBS_API: 'GermanTechJobs',
  JOBTECH_API: 'Arbetsförmedlingen',
  WEB3CAREER_API: 'Web3.career',
  FINDWORK_API: 'Findwork',
  ADZUNA_API: 'Adzuna',
  CAREERJET_API: 'Careerjet',
}

describe('sourceLabel', () => {
  it('covers exactly the source types of the schema', () => {
    expect(Object.keys(EXPECTED_SOURCE_NAME).sort()).toEqual(
      [...jobSourceTypeSchema.options].sort(),
    )
    expect(jobSourceTypeSchema.options).toHaveLength(47)
  })

  it.each(Object.entries(EXPECTED_SOURCE_NAME))('%s -> %s', (code, name) => {
    expect(sourceLabel(code)).toBe(name)
  })

  it.each(['toString', 'constructor', '__proto__', 'CUSTOM_API_FEED'])(
    'unknown code %s falls back to the raw string',
    (code) => {
      expect(sourceLabel(code)).toBe(code)
    },
  )
})

describe('JobQueueRow salary (sources-17)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const salary = { min: 4000, max: 5500, currency: 'EUR', period: 'MONTH' } as const

  it('en: one line under the company', async () => {
    await loadCatalog('en')
    renderRow({ salary, matchedSeniorCount: 2 })
    const line = within(screen.getByTestId('job-queue-row-main')).getByTestId(
      'job-queue-row-salary',
    )
    expect(line.textContent).toBe('€4,000 – €5,500 / month')
  })

  it('uk: a single bound reads «до …»', async () => {
    await loadCatalog('uk')
    const { row } = renderRow({ salary: { ...salary, min: null } })
    expect(within(row).getByTestId('job-queue-row-salary').textContent).toMatch(/^до .+ \/ міс$/)
  })

  it('no salary stated: no line, and no "unknown" text', async () => {
    await loadCatalog('en')
    const { row } = renderRow()
    expect(within(row).queryByTestId('job-queue-row-salary')).toBeNull()
    expect(row.textContent).not.toMatch(/salary|зарплат/i)
  })
})
