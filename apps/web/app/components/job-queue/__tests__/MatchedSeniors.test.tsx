/** r5 Task 7.3 — «Сеньйори зі збігом» (spec §5.2–§5.6, visibility §3). */
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { JobQueueCardResponseDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { useJobQueueSeniors } from '@/hooks/use-job-queue'
import { MatchedSeniors, ownSubmission } from '../MatchedSeniors'
import {
  cardFixture,
  GRADED_SENIOR_ID,
  gradedSenior,
  idleContinuation,
  OPP,
  senior,
  submission,
} from './card-fixtures'

// the tailored resume controls have their own spec (TailoredResumeControls.test); none here
vi.mock('../useTailoredResumes', async (orig) => ({
  ...(await orig<typeof import('../useTailoredResumes')>()),
  useTailoredRows: () => new Map(),
  useOpenForDetail: () => undefined,
}))
vi.mock('@/hooks/use-job-queue', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-job-queue')>()),
  useJobQueueSeniors: vi.fn(),
}))

const HR = { actorId: 'actor', role: 'HR' as const, teamId: null }
const ADMIN = { actorId: 'actor', role: 'ADMIN' as const, teamId: null }
const seniorsHook = vi.mocked(useJobQueueSeniors)

const S1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const S2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const S3 = 'aaaaaaaa-0000-4000-8000-000000000003'

function renderBlock(
  card: JobQueueCardResponseDto = cardFixture(),
  scope: typeof HR | typeof ADMIN = HR,
  renderAction?: Parameters<typeof MatchedSeniors>[0]['renderAction'],
  notice?: ReactNode,
) {
  return render(
    <MatchedSeniors
      scope={scope}
      card={card}
      renderAction={renderAction}
      notice={notice}
      onAccessLost={onAccessLost}
    />,
    { wrapper: I18nTestProvider },
  )
}

const none = { items: [], totalCount: 0, nextCursor: null }
const onAccessLost = vi.fn()

describe('MatchedSeniors', () => {
  beforeEach(async () => {
    seniorsHook.mockReset()
    seniorsHook.mockReturnValue(idleContinuation() as never)
    await loadCatalog('uk')
  })

  it('one block per own senior: name, «Збіг за:» chips in the hit style', () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [senior({ matchedKeywords: ['React', 'Node.js'] })],
          totalCount: 1,
          nextCursor: null,
        },
      }),
    )
    const heading = screen.getByRole('heading', { name: 'Сеньйори зі збігом 1' })
    expect(heading).toBeVisible()
    expect(heading).toHaveClass('flex', 'items-baseline', 'gap-2', 'text-sm', 'font-semibold')
    // UX-L-4: one bordered list, rows split by dividers rather than a box per senior
    expect(screen.getByTestId('job-queue-seniors-list')).toHaveClass(
      'divide-y',
      'rounded-lg',
      'border',
      'bg-card',
    )
    const block = screen.getByTestId(`job-queue-senior-${S1}`)
    expect(block).not.toHaveClass('border')
    expect(within(block).getByText('Олена Коваль')).toBeVisible()
    expect(within(block).getByText('Збіг за:')).toBeVisible()
    const chip = within(block).getByText('Node.js')
    expect(chip).toHaveClass('bg-yellow-subtle', 'text-primary')
    expect(within(block).getByText('React')).toHaveClass('bg-yellow-subtle')
    // a long token wraps like the card's stack chips, it is never cut to an ellipsis
    expect(chip).toHaveClass('max-w-full', '[overflow-wrap:anywhere]')
    expect(chip).not.toHaveClass('truncate')
    expect(chip).toHaveAttribute('title', 'Node.js')
    expect(within(block).queryByText('Збіг неточний')).toBeNull()
  })

  it.each([3, 5, 21])(
    'SPEC-L-4: the label stays, a muted count follows; it counts every matched senior: %i',
    (totalCount) => {
      renderBlock(cardFixture({ seniors: { items: [senior()], totalCount, nextCursor: 's-1' } }))
      const heading = screen.getByRole('heading', { name: `Сеньйори зі збігом ${totalCount}` })
      const count = within(heading).getByText(String(totalCount))
      expect(count).toHaveClass('text-muted-foreground', 'tabular-nums')
      expect(count.tagName).toBe('SPAN')
    },
  )

  it('UX-L-6: the count sits at the right end of the heading row (spec §5.1)', () => {
    renderBlock(cardFixture({ seniors: { items: [senior()], totalCount: 3, nextCursor: 's-1' } }))
    const heading = screen.getByRole('heading', { name: 'Сеньйори зі збігом 3' })
    expect(heading).toHaveClass('flex', 'items-baseline')
    expect(within(heading).getByText('3')).toHaveClass(
      'ml-auto',
      'text-muted-foreground',
      'tabular-nums',
    )
  })

  it('UX-L-5: a triage card with TRIAGE-outcome matches shows no count, since no list renders', () => {
    renderBlock(
      cardFixture({
        eligibility: 'TRIAGE',
        noMatchReason: 'TRIAGE',
        seniors: { items: [senior()], totalCount: 1, nextCursor: null },
      }),
    )
    expect(screen.getByTestId('job-queue-seniors-triage')).toBeVisible()
    expect(screen.queryByTestId('job-queue-seniors-list')).toBeNull()
    expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent(/^Сеньйори зі збігом$/)
  })

  it('UX-L-5: no count over the stop-all state either', () => {
    renderBlock(
      cardFixture({
        noMatchReason: 'STOP_LISTED',
        stopListedSeniorCount: 2,
        seniors: { ...none, totalCount: 2 },
      }),
    )
    expect(screen.getByTestId('job-queue-seniors-stop-all')).toBeVisible()
    expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent(/^Сеньйори зі збігом$/)
  })

  it('the notice slot (apply-first) sits between the heading and the first senior, only over a list', () => {
    const view = renderBlock(cardFixture(), HR, undefined, <p data-testid="notice-slot">n</p>)
    const heading = screen.getByRole('heading', { level: 3 })
    const notice = screen.getByTestId('notice-slot')
    const list = screen.getByTestId('job-queue-seniors-list')
    expect(heading.compareDocumentPosition(notice)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(notice.compareDocumentPosition(list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    view.unmount()
    renderBlock(
      cardFixture({ eligibility: 'TRIAGE', noMatchReason: 'TRIAGE', seniors: none }),
      HR,
      undefined,
      <p data-testid="notice-slot">n</p>,
    )
    expect(screen.queryByTestId('notice-slot')).toBeNull()
  })

  it('UX-L-4: with no matched senior the heading carries no count', () => {
    renderBlock(
      cardFixture({
        eligibility: 'TRIAGE',
        noMatchReason: 'TRIAGE',
        seniors: { items: [], totalCount: 0, nextCursor: null },
      }),
    )
    expect(screen.getByRole('heading', { name: 'Сеньйори зі збігом' })).toBeVisible()
  })

  it.each([
    ['two words', 'Олена Коваль', 'ОК'],
    ['one word', 'Ігор', 'І'],
    ['three words, lower case, extra whitespace', '  ivan   petro  kovalenko ', 'IP'],
  ])('the avatar shows initials: %s', (_case, displayName, expected) => {
    renderBlock(
      cardFixture({
        seniors: { items: [senior({ displayName })], totalCount: 1, nextCursor: null },
      }),
    )
    const avatar = within(screen.getByTestId(`job-queue-senior-${S1}`)).getByText(expected)
    expect(avatar).toHaveAttribute('aria-hidden', 'true')
    expect(avatar.textContent).toBe(expected)
  })

  it('a senior with no matched tokens has no «Збіг за:» line', () => {
    renderBlock(
      cardFixture({
        seniors: { items: [senior({ matchedKeywords: [] })], totalCount: 1, nextCursor: null },
      }),
    )
    expect(screen.queryByText('Збіг за:')).toBeNull()
  })

  // ---------------------------------------------------------------------------
  // Task 5.4 — skills-overlap indicator (spec §7, plan Task 5.4). Display only:
  // it never sorts, filters or hides a card.
  // ---------------------------------------------------------------------------

  it('OVERLAP: the count label and one chip per matched skill', () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [
            senior({
              skillOverlap: { kind: 'OVERLAP', matched: ['React', 'Node.js'], total: 7 },
            }),
          ],
          totalCount: 1,
          nextCursor: null,
        },
      }),
    )
    const row = screen.getByTestId(`job-queue-senior-overlap-${S1}`)
    expect(row).toHaveTextContent('2 з 7 навичок')
    expect(within(row).getByText('React')).toBeVisible()
    expect(within(row).getByText('Node.js')).toBeVisible()
    // A long skill must wrap inside the card instead of widening it (spec §13), so the chip
    // keeps its own width cap and break rule on top of HIT_CHIP.
    expect(within(row).getByText('Node.js')).toHaveClass('max-w-full', '[overflow-wrap:anywhere]')
  })

  it('OVERLAP with nothing matched: «0 з N навичок» and no chip', () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [senior({ skillOverlap: { kind: 'OVERLAP', matched: [], total: 7 } })],
          totalCount: 1,
          nextCursor: null,
        },
      }),
    )
    const row = screen.getByTestId(`job-queue-senior-overlap-${S1}`)
    // The whole row is the label: a chip would add its own text.
    expect(row.textContent).toBe('0 з 7 навичок')
  })

  // After «з» the count phrase is genitive: 1 takes «навички», 2-4 and 5+ both take
  // «навичок» («з трьох навичок»), so `few` and `many` share one form.
  it.each([
    [1, '1 з 1 навички'],
    [3, '1 з 3 навичок'],
    [5, '1 з 5 навичок'],
  ])('total %i reads «%s»', (total, label) => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [senior({ skillOverlap: { kind: 'OVERLAP', matched: ['React'], total } })],
          totalCount: 1,
          nextCursor: null,
        },
      }),
    )
    expect(screen.getByTestId(`job-queue-senior-overlap-${S1}`)).toHaveTextContent(label)
  })

  it('NO_RESUME says «немає резюме», never «0 з N»', () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [senior({ skillOverlap: { kind: 'NO_RESUME' } })],
          totalCount: 1,
          nextCursor: null,
        },
      }),
    )
    expect(screen.getByTestId(`job-queue-senior-no-resume-${S1}`)).toHaveTextContent('немає резюме')
    expect(screen.queryByTestId(`job-queue-senior-overlap-${S1}`)).toBeNull()
    expect(screen.queryByText(/з 7 навичок/)).toBeNull()
  })

  it('null renders no indicator at all', () => {
    renderBlock(
      cardFixture({
        seniors: { items: [senior({ skillOverlap: null })], totalCount: 1, nextCursor: null },
      }),
    )
    expect(screen.queryByTestId(`job-queue-senior-overlap-${S1}`)).toBeNull()
    expect(screen.queryByTestId(`job-queue-senior-no-resume-${S1}`)).toBeNull()
  })

  it('the matched skills are plain text, reachable without hover', () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [senior({ skillOverlap: { kind: 'OVERLAP', matched: ['React'], total: 2 } })],
          totalCount: 1,
          nextCursor: null,
        },
      }),
    )
    const row = screen.getByTestId(`job-queue-senior-overlap-${S1}`)
    const chip = within(row).getByText('React')
    expect(chip).toBeVisible()
    // No tooltip or disclosure carries the list (design decision 4): no control, no `title`.
    expect(within(row).queryByRole('button')).toBeNull()
    expect(chip).not.toHaveAttribute('title')
  })

  it('two seniors on one card each show their own overlap', () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [
            senior({ skillOverlap: { kind: 'OVERLAP', matched: ['React'], total: 3 } }),
            senior({
              seniorId: S2,
              displayName: 'Ігор Шевченко',
              skillOverlap: { kind: 'NO_RESUME' },
            }),
          ],
          totalCount: 2,
          nextCursor: null,
        },
      }),
    )
    expect(screen.getByTestId(`job-queue-senior-overlap-${S1}`)).toHaveTextContent('1 з 3 навичок')
    expect(screen.queryByTestId(`job-queue-senior-overlap-${S2}`)).toBeNull()
    expect(screen.getByTestId(`job-queue-senior-no-resume-${S2}`)).toBeVisible()
  })

  it('the «Збіг за:» list is not rendered when skillOverlap is present', () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [
            senior({
              matchedKeywords: ['React', 'Node.js'],
              skillOverlap: { kind: 'OVERLAP', matched: ['React'], total: 4 },
            }),
          ],
          totalCount: 1,
          nextCursor: null,
        },
      }),
    )
    expect(screen.queryByText('Збіг за:')).toBeNull()
    expect(screen.getByTestId(`job-queue-senior-overlap-${S1}`)).toHaveTextContent('1 з 4 навичок')
  })

  it('NO_RESUME also hides the «Збіг за:» list', () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [senior({ matchedKeywords: ['React'], skillOverlap: { kind: 'NO_RESUME' } })],
          totalCount: 1,
          nextCursor: null,
        },
      }),
    )
    expect(screen.queryByText('Збіг за:')).toBeNull()
  })

  it('an approximate match says so in text, not colour alone', () => {
    renderBlock(
      cardFixture({
        seniors: { items: [senior({ matchApproximate: true })], totalCount: 1, nextCursor: null },
      }),
    )
    expect(
      within(screen.getByTestId(`job-queue-senior-${S1}`)).getByText('Збіг неточний'),
    ).toBeVisible()
  })

  it('availability (§5.2): «Вільно з {day}», «Зайнято», nothing when unset', () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [
            senior({ availability: { status: 'FREE', availableFrom: '2099-11-01' } }),
            senior({ seniorId: S2, displayName: 'Ігор', availability: { status: 'BUSY' } }),
            senior({ seniorId: S3, displayName: 'Олена', availability: null }),
          ],
          totalCount: 3,
          nextCursor: null,
        },
      }),
    )
    const free = screen.getByTestId(`job-queue-senior-availability-${S1}`)
    // §5.2: a short month (SPEC-L-1); a far-future day so it never turns into «free now»
    expect(free).toHaveTextContent(/^Вільно з 1 лист\.$/)
    expect(free).toHaveAttribute('data-availability', 'FREE')
    const busy = screen.getByTestId(`job-queue-senior-availability-${S2}`)
    expect(busy).toHaveTextContent('Зайнято')
    expect(busy).toHaveAttribute('data-availability', 'BUSY')
    expect(screen.queryByTestId(`job-queue-senior-availability-${S3}`)).toBeNull()
    expect(screen.getByTestId(`job-queue-senior-${S3}`)).not.toHaveTextContent('Зайнято')
  })

  it('an own submission shows «Подано · …», with the submitter when the API names one', () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [
            senior({ submission: submission() }),
            senior({
              seniorId: S2,
              displayName: 'Ігор',
              submission: submission({ seniorId: S2, submittedByName: 'Ірина' }),
            }),
          ],
          totalCount: 2,
          nextCursor: null,
        },
      }),
    )
    expect(screen.getByTestId(`job-queue-senior-submitted-${S1}`)).toHaveTextContent(
      /^Подано · 2 год(ини)? тому$/,
    )
    expect(screen.getByTestId(`job-queue-senior-submitted-${S2}`)).toHaveTextContent(
      /^Хто подав: Ірина · 2 год(ини)? тому$/,
    )
  })

  it('a released submission reads as not submitted', () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [senior({ submission: submission({ state: 'RELEASED' }) })],
          totalCount: 1,
          nextCursor: null,
        },
      }),
    )
    expect(screen.queryByTestId(`job-queue-senior-submitted-${S1}`)).toBeNull()
    expect(screen.queryByText(/Подано/)).toBeNull()
  })

  // QA-LOW-1. Plan r5 (Task 6.x, A3 option (a)): "a submission is a fact about the senior: it is
  // shown to every team the senior belongs to, without a name". Design §3's «submitted by another
  // team» row is about a vacancy, not a shared senior, so the marker is shown, with nothing more.
  it('a shared senior submitted by another team (bare marker) reads «Подано», with no name, time or place', () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [senior({ submission: { submittedElsewhere: true } })],
          totalCount: 1,
          nextCursor: null,
        },
      }),
    )
    const state = screen.getByTestId(`job-queue-senior-submitted-${S1}`)
    expect(state.textContent).toBe('Подано')
    // §3 leak pattern: no team, actor, time or vacancy appears next to the marker
    expect(screen.getByTestId(`job-queue-senior-${S1}`)).not.toHaveTextContent(
      /команд|тому|зараз|Подано:|·/,
    )
  })

  it('the action slot (Task 7.4 seam) renders inside each senior block with that senior', () => {
    const renderAction = vi.fn((s: { seniorId: string }) => <span>slot-{s.seniorId}</span>)
    renderBlock(cardFixture(), HR, renderAction)
    expect(
      within(screen.getByTestId(`job-queue-senior-${S1}`)).getByText(`slot-${S1}`),
    ).toBeVisible()
  })

  it('partial stop-list: the count and the reason under the list, never a name', () => {
    renderBlock(cardFixture({ stopListedSeniorCount: 2 }))
    const note = screen.getByTestId('job-queue-stop-some')
    expect(note).toHaveTextContent(
      'Виключено за стоп-листом: 2Ці сеньйори внесли компанію до власного стоп-листа, тому вакансія їм не пропонується.',
    )
    expect(screen.getByTestId(`job-queue-senior-${S1}`)).toBeVisible()
  })

  it('all stop-listed (HR): the scoped empty state, no list', () => {
    renderBlock(
      cardFixture({
        noMatchReason: 'STOP_LISTED',
        matchedSeniorCount: 0,
        stopListedSeniorCount: 3,
        seniors: none,
      }),
    )
    const empty = screen.getByTestId('job-queue-seniors-stop-all')
    expect(empty).toHaveTextContent(
      'Усі сеньйори ваших команд зі збігом внесли компанію до стоп-листаСтек збігається, проте вакансію їм не пропонують.',
    )
    expect(screen.queryByTestId('job-queue-stop-some')).toBeNull()
    expect(screen.queryByRole('list')).toBeNull()
    expect(empty).toHaveClass('rounded-lg', 'border', 'p-4')
    expect(empty).not.toHaveClass('border-dashed')
    expect(empty).not.toHaveClass('border-yellow-muted')
  })

  it('all stop-listed (ADMIN): the studio sentence', () => {
    renderBlock(
      cardFixture({
        noMatchReason: 'STOP_LISTED',
        matchedSeniorCount: 0,
        stopListedSeniorCount: 3,
        seniors: none,
      }),
      ADMIN,
    )
    expect(screen.getByTestId('job-queue-seniors-stop-all')).toHaveTextContent(
      /^Усі сеньйори зі збігом внесли компанію до стоп-листа/,
    )
  })

  it('QA-MED-1: all stop-listed in the shape the API sends (TRIAGE, 0 seniors) is the stop-all state, not triage', () => {
    renderBlock(
      cardFixture({
        eligibility: 'TRIAGE',
        noMatchReason: 'STOP_LISTED',
        matchedSeniorCount: 0,
        stopListedSeniorCount: 2,
        seniors: none,
      }),
    )
    expect(screen.getByTestId('job-queue-seniors-stop-all')).toHaveTextContent(
      'Усі сеньйори ваших команд зі збігом внесли компанію до стоп-листаСтек збігається, проте вакансію їм не пропонують.',
    )
    expect(screen.queryByTestId('job-queue-seniors-triage')).toBeNull()
    expect(screen.queryByText('Сеньйорів не підібрано автоматично')).toBeNull()
  })

  it('zero matches (HR / ADMIN): a different headline and scoped body', () => {
    const hr = renderBlock(
      cardFixture({ noMatchReason: 'NO_MATCH', matchedSeniorCount: 0, seniors: none }),
    )
    expect(screen.getByTestId('job-queue-seniors-none')).toHaveTextContent(
      'Немає сеньйорів зі збігом стекуВакансія лишається в черзі, але жоден сеньйор із ваших команд не збігається за стеком.',
    )
    hr.unmount()
    renderBlock(
      cardFixture({ noMatchReason: 'NO_MATCH', matchedSeniorCount: 0, seniors: none }),
      ADMIN,
    )
    expect(screen.getByTestId('job-queue-seniors-none')).toHaveTextContent(
      'Немає сеньйорів зі збігом стекуВакансія лишається в черзі, але жоден сеньйор не збігається за стеком.',
    )
  })

  it('triage: the manual-review empty state, no names, no team wording', () => {
    renderBlock(
      cardFixture({
        eligibility: 'TRIAGE',
        noMatchReason: 'TRIAGE',
        matchedSeniorCount: 0,
        seniors: none,
      }),
    )
    const empty = screen.getByTestId('job-queue-seniors-triage')
    expect(empty).toHaveClass('rounded-lg', 'border', 'border-dashed', 'border-yellow-muted')
    expect(empty).toHaveTextContent(
      'Сеньйорів не підібрано автоматичноЦю вакансію не вдалося перевірити, тому система не пропонує її конкретним сеньйорам. Оцініть її вручну за описом.',
    )
    expect(screen.queryByTestId('job-queue-seniors-none')).toBeNull()
    expect(screen.queryByTestId('job-queue-seniors-stop-all')).toBeNull()
  })

  it('CR2-M-1: a card the funnel excluded says so, neither triage nor a zero match', () => {
    renderBlock(
      cardFixture({
        eligibility: 'TRIAGE',
        noMatchReason: 'EXCLUDED',
        matchedSeniorCount: 0,
        seniors: none,
      }),
    )
    const empty = screen.getByTestId('job-queue-seniors-excluded')
    expect(empty).toHaveClass('rounded-lg', 'border')
    expect(empty).not.toHaveClass('border-dashed')
    expect(empty).toHaveTextContent(
      'Вакансію відсіяно автоматичним відборомСистема не пропонує її сеньйорам: вакансія не пройшла автоматичний відбір. Відкрийте опис, якщо хочете оцінити її вручну.',
    )
    expect(screen.queryByTestId('job-queue-seniors-triage')).toBeNull()
    expect(screen.queryByTestId('job-queue-seniors-none')).toBeNull()
    expect(screen.queryByTestId('job-queue-seniors-stop-all')).toBeNull()
  })

  it('AC 5: a manual card nobody matches reads as a zero match, not as triage', () => {
    // the API marks every zero-match card TRIAGE by eligibility; the reason tells them apart
    renderBlock(
      cardFixture({
        eligibility: 'TRIAGE',
        noMatchReason: 'NO_MATCH',
        matchedSeniorCount: 0,
        seniors: none,
      }),
    )
    expect(screen.getByTestId('job-queue-seniors-none')).toBeVisible()
    expect(screen.queryByTestId('job-queue-seniors-triage')).toBeNull()
    expect(screen.queryByTestId('job-queue-seniors-stop-all')).toBeNull()
  })

  it('«Чому збіг» opens the evidence: required and nice-to-have keywords, ≥44 px target', async () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [
            senior({
              matchEvidence: [
                { keyword: 'React', strength: 'CORE' },
                { keyword: 'TypeScript', strength: 'CORE' },
                { keyword: 'GraphQL', strength: 'OPTIONAL' },
              ],
            }),
          ],
          totalCount: 1,
          nextCursor: null,
        },
      }),
    )
    const block = screen.getByTestId(`job-queue-senior-${S1}`)
    const toggle = within(block).getByRole('button', { name: 'Чому збіг' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    // QA-LOW-1: ≥44 px at every width, no `sm:` override
    expect(toggle).toHaveClass('min-h-11')
    expect(toggle.className).not.toMatch(/\bsm:min-h-/)
    // UX-L-3: the label is the accent colour, the chevron trails it
    expect(toggle).toHaveClass('text-primary')
    expect(within(block).queryByTestId(`job-queue-senior-evidence-${S1}`)).toBeNull()
    const chevron = within(toggle).getByTestId('job-queue-senior-evidence-chevron')
    // the label text is a bare text node, so order is read off the markup: text first, icon last
    expect(toggle.innerHTML).toMatch(/^Чому збіг<svg\b[\s\S]*<\/svg>$/)
    expect(chevron).toHaveClass('size-3.5', 'shrink-0', 'transition-transform')
    expect(chevron).not.toHaveClass('rotate-180')

    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(chevron).toHaveClass('size-3.5', 'shrink-0', 'transition-transform', 'rotate-180')
    const evidence = within(block).getByTestId(`job-queue-senior-evidence-${S1}`)
    expect(toggle).toHaveAttribute('aria-controls', evidence.id)
    // UX-L-3: the evidence reads as an indented quote
    expect(evidence).toHaveClass('border-l-2', 'pl-3')
    expect(evidence).toHaveTextContent(/^Обов’язкові: React, TypeScriptБажані: GraphQL$/)

    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(within(block).queryByTestId(`job-queue-senior-evidence-${S1}`)).toBeNull()
  })

  it('«Чому збіг» shows only the strengths present, and is absent without evidence', async () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [
            senior({ matchEvidence: [{ keyword: 'Go', strength: 'OPTIONAL' }] }),
            senior({ seniorId: S2, displayName: 'Ігор', matchEvidence: [] }),
          ],
          totalCount: 2,
          nextCursor: null,
        },
      }),
    )
    await userEvent.click(
      within(screen.getByTestId(`job-queue-senior-${S1}`)).getByRole('button', {
        name: 'Чому збіг',
      }),
    )
    expect(screen.getByTestId(`job-queue-senior-evidence-${S1}`)).toHaveTextContent(/^Бажані: Go$/)
    expect(within(screen.getByTestId(`job-queue-senior-${S2}`)).queryByRole('button')).toBeNull()
  })

  it('reads «Чому збіг» in English', async () => {
    await loadCatalog('en')
    renderBlock(cardFixture())
    const toggle = screen.getByRole('button', { name: 'Why it matches' })
    await userEvent.click(toggle)
    expect(screen.getByTestId(`job-queue-senior-evidence-${S1}`)).toHaveTextContent(
      /^Required: React$/,
    )
  })

  // CR-M-1 / SPEC-M-2: a `kind: 'ROLE'` item carries a `TechnicalRole` id, not display text, so it
  // renders from the `technical-role.*` catalog every other surface uses; a skill item is untouched.
  const roleEvidence = {
    items: [
      senior({
        matchEvidence: [
          { keyword: 'BACKEND_ENGINEER', strength: 'CORE' as const, kind: 'ROLE' as const },
          { keyword: 'React', strength: 'CORE' as const },
          {
            keyword: 'SITE_RELIABILITY_ENGINEER',
            strength: 'OPTIONAL' as const,
            kind: 'ROLE' as const,
          },
        ],
      }),
    ],
    totalCount: 1,
    nextCursor: null,
  }

  it('renders a matched role through the technical-role catalog, not as its enum id', async () => {
    renderBlock(cardFixture({ seniors: roleEvidence }))
    await userEvent.click(screen.getByRole('button', { name: 'Чому збіг' }))
    const evidence = screen.getByTestId(`job-queue-senior-evidence-${S1}`)
    expect(evidence).toHaveTextContent(
      /^Обов’язкові: Бекенд-розробник, ReactБажані: Інженер з надійності \(SRE\)$/,
    )
    expect(evidence.textContent).not.toMatch(/BACKEND_ENGINEER|SITE_RELIABILITY_ENGINEER/)
  })

  it('two spellings of one skill are one chip and one name in the evidence', async () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [
            senior({
              matchedKeywords: ['k8s', 'kubernetes', 'csharp'],
              matchEvidence: [
                { keyword: 'k8s', strength: 'CORE' },
                { keyword: 'kubernetes', strength: 'CORE' },
                { keyword: 'csharp', strength: 'CORE' },
              ],
            }),
          ],
          totalCount: 1,
          nextCursor: null,
        },
      }),
    )
    expect(screen.getAllByTitle('Kubernetes')).toHaveLength(1)
    expect(screen.getByTitle('C#')).toHaveTextContent('C#')
    await userEvent.click(screen.getByRole('button', { name: 'Чому збіг' }))
    expect(screen.getByTestId(`job-queue-senior-evidence-${S1}`)).toHaveTextContent(
      /^Обов’язкові: Kubernetes, C#$/,
    )
  })

  it('renders a matched role in English too (the label is read, not the descriptor default)', async () => {
    await loadCatalog('en')
    renderBlock(cardFixture({ seniors: roleEvidence }))
    await userEvent.click(screen.getByRole('button', { name: 'Why it matches' }))
    expect(screen.getByTestId(`job-queue-senior-evidence-${S1}`)).toHaveTextContent(
      /^Required: Back-end Engineer, ReactNice to have: Site Reliability Engineer$/,
    )
  })

  it('leaves an unmarked keyword alone even when it reads like a role id', async () => {
    // `kind` is what decides, not the shape of the string: a technology keyword is already display
    // text, and looking it up would rewrite a skill named like a role into a role label.
    renderBlock(
      cardFixture({
        seniors: {
          items: [senior({ matchEvidence: [{ keyword: 'BACKEND_ENGINEER', strength: 'CORE' }] })],
          totalCount: 1,
          nextCursor: null,
        },
      }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Чому збіг' }))
    expect(screen.getByTestId(`job-queue-senior-evidence-${S1}`)).toHaveTextContent(
      /^Обов’язкові: BACKEND_ENGINEER$/,
    )
  })

  it('shows a role id the catalog does not know as it came, rather than nothing', async () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [
            senior({ matchEvidence: [{ keyword: 'NOT_A_ROLE', strength: 'CORE', kind: 'ROLE' }] }),
          ],
          totalCount: 1,
          nextCursor: null,
        },
      }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Чому збіг' }))
    expect(screen.getByTestId(`job-queue-senior-evidence-${S1}`)).toHaveTextContent(
      /^Обов’язкові: NOT_A_ROLE$/,
    )
  })

  const ALPHA = { teamId: 'bbbbbbbb-0000-4000-8000-00000000000a', teamName: 'Альфа' }
  const BETA = { teamId: 'bbbbbbbb-0000-4000-8000-00000000000b', teamName: 'Команда Бета' }

  it('ADMIN: seniors grouped under team headings, teams in first-seen order (§5.6)', () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [
            senior({ team: ALPHA }),
            senior({ seniorId: S2, displayName: 'Ігор', team: BETA }),
            senior({ seniorId: S3, displayName: 'Марта', team: ALPHA }),
          ],
          totalCount: 3,
          nextCursor: null,
        },
      }),
      ADMIN,
    )
    const headings = screen.getAllByRole('heading', { level: 4 })
    expect(headings.map((h) => h.textContent)).toEqual(['Альфа', 'Команда Бета'])
    const rows = within(screen.getByTestId('job-queue-seniors-list')).getAllByRole('listitem')
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      `job-queue-senior-${S1}`,
      `job-queue-senior-${S3}`,
      `job-queue-senior-${S2}`,
    ])
    expect(within(rows[0] as HTMLElement).getByRole('heading')).toBe(headings[0])
    expect(within(rows[1] as HTMLElement).queryByRole('heading')).toBeNull()
    expect(within(rows[2] as HTMLElement).getByRole('heading')).toBe(headings[1])
  })

  it('ADMIN: a senior with no live team leads the list without a heading', () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [
            senior({ team: ALPHA }),
            senior({ seniorId: S2, displayName: 'Ігор', team: null }),
          ],
          totalCount: 2,
          nextCursor: null,
        },
      }),
      ADMIN,
    )
    const rows = within(screen.getByTestId('job-queue-seniors-list')).getAllByRole('listitem')
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      `job-queue-senior-${S2}`,
      `job-queue-senior-${S1}`,
    ])
    expect(within(rows[0]!).queryByRole('heading')).toBeNull()
    expect(within(rows[1]!).getByRole('heading', { name: 'Альфа' })).toBeVisible()
  })

  it('HR: no team headings, even if a team were present', () => {
    renderBlock(
      cardFixture({
        seniors: { items: [senior({ team: ALPHA })], totalCount: 1, nextCursor: null },
      }),
    )
    expect(screen.queryByRole('heading', { level: 4 })).toBeNull()
    expect(screen.queryByText(/Команда/)).toBeNull()
  })

  it('ADMIN grouping: the keyboard hand-off lands on the new senior, not on its list index', async () => {
    renderBlock(
      cardFixture({
        seniors: {
          items: [
            senior({ team: ALPHA }),
            senior({ seniorId: S2, displayName: 'Ігор', team: BETA }),
          ],
          totalCount: 3,
          nextCursor: 's-1',
        },
      }),
      ADMIN,
    )
    seniorsHook.mockReturnValue(
      idleContinuation([
        {
          items: [senior({ seniorId: S3, displayName: 'Марта', team: ALPHA })],
          totalCount: 3,
          nextCursor: null,
        },
      ]) as never,
    )
    screen.getByRole('button', { name: 'Показати ще (1)' }).focus()
    await userEvent.keyboard('{Enter}')
    // grouped, Марта sits second (under «Альфа»); index 2 is Ігор, who was already shown
    expect(screen.getByTestId(`job-queue-senior-${S3}`)).toHaveFocus()
  })

  it('continues past the preview by its cursor, then page by page', async () => {
    const fetchNextPage = vi.fn()
    renderBlock(cardFixture({ seniors: { items: [senior()], totalCount: 3, nextCursor: 's-1' } }))
    expect(seniorsHook).toHaveBeenLastCalledWith(HR, OPP, null)
    expect(screen.getByTestId('job-queue-seniors-shown')).toHaveTextContent('Показано 1 із 3')

    seniorsHook.mockReturnValue(
      idleContinuation(
        [
          {
            items: [senior({ seniorId: S2, displayName: 'Ігор' })],
            totalCount: 3,
            nextCursor: 's-2',
          },
        ],
        { hasNextPage: true, fetchNextPage },
      ) as never,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Показати ще (2)' }))
    expect(seniorsHook).toHaveBeenLastCalledWith(HR, OPP, 's-1')
    expect(screen.getByTestId(`job-queue-senior-${S2}`)).toBeVisible()
    expect(screen.getByTestId('job-queue-seniors-shown')).toHaveTextContent('Показано 2 із 3')
    expect(fetchNextPage).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'Показати ще (1)' }))
    expect(fetchNextPage).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId(`job-queue-senior-${S3}`)).toBeNull()
  })

  it('UX-M-2 / QA-LOW-2: the last page by keyboard hands focus to the first new senior, not the dialog', async () => {
    renderBlock(cardFixture({ seniors: { items: [senior()], totalCount: 2, nextCursor: 's-1' } }))
    seniorsHook.mockReturnValue(
      idleContinuation([
        { items: [senior({ seniorId: S2, displayName: 'Ігор' })], totalCount: 2, nextCursor: null },
      ]) as never,
    )
    screen.getByRole('button', { name: 'Показати ще (1)' }).focus()
    await userEvent.keyboard('{Enter}')
    expect(screen.queryByRole('button', { name: /Показати ще/ })).toBeNull()
    const first = screen.getByTestId(`job-queue-senior-${S2}`)
    expect(first).toHaveFocus()
    expect(first).toHaveAttribute('tabindex', '-1')
    expect(first).toHaveClass(
      'flex',
      'flex-col',
      'gap-2',
      'p-3',
      'focus-visible:outline-none',
      'focus-visible:ring-2',
      'focus-visible:ring-ring',
      'focus-visible:ring-inset',
    )
  })

  it('focus handed to the new senior is not taken again on a later render', async () => {
    const card = cardFixture({ seniors: { items: [senior()], totalCount: 2, nextCursor: 's-1' } })
    const { rerender } = renderBlock(card)
    seniorsHook.mockReturnValue(
      idleContinuation([
        { items: [senior({ seniorId: S2, displayName: 'Ігор' })], totalCount: 2, nextCursor: null },
      ]) as never,
    )
    screen.getByRole('button', { name: 'Показати ще (1)' }).focus()
    await userEvent.keyboard('{Enter}')
    const own = screen.getByTestId(`job-queue-senior-${S1}`)
    own.focus()
    rerender(<MatchedSeniors scope={HR} card={card} onAccessLost={onAccessLost} />)
    expect(own).toHaveFocus()
  })

  it('a last page with nothing new leaves focus to the browser without an error', async () => {
    renderBlock(cardFixture({ seniors: { items: [senior()], totalCount: 2, nextCursor: 's-1' } }))
    seniorsHook.mockReturnValue(
      idleContinuation([{ items: [], totalCount: 2, nextCursor: null }]) as never,
    )
    screen.getByRole('button', { name: 'Показати ще (1)' }).focus()
    await userEvent.keyboard('{Enter}')
    expect(screen.queryByRole('button', { name: /Показати ще/ })).toBeNull()
    expect(document.body).toHaveFocus()
  })

  it('everything listed: no totals line and no continuation button', () => {
    renderBlock()
    expect(screen.queryByTestId('job-queue-seniors-shown')).toBeNull()
    expect(screen.queryByRole('button', { name: /Показати ще/ })).toBeNull()
    // no stop-listed senior: no stop-list note under the list
    expect(screen.queryByTestId('job-queue-stop-some')).toBeNull()
  })

  it('SO-1: the continuation reports a lost access to the card and offers a retry on any other failure', async () => {
    onAccessLost.mockClear()
    const fetchNextPage = vi.fn()
    seniorsHook.mockReturnValue(idleContinuation([], { isError: true, fetchNextPage }) as never)
    renderBlock(cardFixture({ seniors: { items: [senior()], totalCount: 3, nextCursor: 's-1' } }))
    expect(screen.getByTestId(`job-queue-senior-${S1}`)).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('Не вдалося завантажити ще')
    expect(onAccessLost).not.toHaveBeenCalled()

    seniorsHook.mockReturnValue(idleContinuation([], { isError: true, accessLost: true }) as never)
    await userEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }))
    expect(onAccessLost).toHaveBeenCalledTimes(1)
  })
})

describe('Jev relevance percent per senior (PR3)', () => {
  beforeEach(async () => {
    seniorsHook.mockReset()
    seniorsHook.mockReturnValue(idleContinuation() as never)
    await loadCatalog('uk')
  })

  const withSeniors = (items: JobQueueCardResponseDto['seniors']['items']) =>
    cardFixture({ seniors: { items, totalCount: items.length, nextCursor: null } })

  it('shows "Відповідність 87%" for a graded senior', () => {
    renderBlock(withSeniors([gradedSenior({ relevancePercent: 87 })]))
    expect(screen.getByTestId(`job-queue-senior-relevance-${GRADED_SENIOR_ID}`)).toHaveTextContent(
      /^Відповідність 87%$/,
    )
  })

  it('shows "Відповідність 0%" for a graded zero', () => {
    renderBlock(withSeniors([gradedSenior({ relevancePercent: 0 })]))
    expect(screen.getByTestId(`job-queue-senior-relevance-${GRADED_SENIOR_ID}`)).toHaveTextContent(
      /^Відповідність 0%$/,
    )
  })

  it('renders no relevance node when relevancePercent is null', () => {
    renderBlock(withSeniors([senior({ relevancePercent: null })]))
    const block = screen.getByTestId(`job-queue-senior-${S1}`)
    expect(screen.queryByTestId(`job-queue-senior-relevance-${S1}`)).toBeNull()
    expect(block.textContent).not.toMatch(/%/)
  })

  it('each senior shows only their own percent', () => {
    renderBlock(
      withSeniors([senior({ relevancePercent: 87 }), gradedSenior({ relevancePercent: 0 })]),
    )
    expect(screen.getByTestId(`job-queue-senior-relevance-${S1}`)).toHaveTextContent(
      /^Відповідність 87%$/,
    )
    expect(screen.getByTestId(`job-queue-senior-relevance-${GRADED_SENIOR_ID}`)).toHaveTextContent(
      /^Відповідність 0%$/,
    )
  })

  it('shows "Fit 87%" under the en catalog', async () => {
    await loadCatalog('en')
    renderBlock(withSeniors([gradedSenior({ relevancePercent: 87 })]))
    expect(screen.getByTestId(`job-queue-senior-relevance-${GRADED_SENIOR_ID}`)).toHaveTextContent(
      /^Fit 87%$/,
    )
  })

  it('ungraded senior with skill overlap: no relevance node, overlap still renders', () => {
    renderBlock(
      withSeniors([
        senior({
          relevancePercent: null,
          skillOverlap: { kind: 'OVERLAP', matched: ['React'], total: 2 },
        }),
      ]),
    )
    expect(screen.queryByTestId(`job-queue-senior-relevance-${S1}`)).toBeNull()
    expect(screen.getByTestId(`job-queue-senior-overlap-${S1}`)).toHaveTextContent('React')
  })
})

describe('ownSubmission', () => {
  it("CR-M-1: another team's bare marker is not an own submission row", () => {
    type Senior = Parameters<typeof ownSubmission>[0]
    const marker = { submission: { submittedElsewhere: true } } as unknown as Senior
    expect(ownSubmission(marker)).toBeNull()
    expect(ownSubmission({ submission: null } as unknown as Senior)).toBeNull()
    const own = { state: 'RELEASED', version: 2 }
    expect(ownSubmission({ submission: own } as unknown as Senior)).toBe(own)
  })
})
