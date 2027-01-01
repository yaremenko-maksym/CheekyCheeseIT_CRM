/** r5 Task 7.3 — the vacancy card dialog (spec §5.1, §5.7, §11). */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import type { JobQueueCardResponseDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { api } from '@/lib/axios'
import { useJobQueueCard, useJobQueueSeniors, useJobQueueSources } from '@/hooks/use-job-queue'
import { JobQueueCard } from '../JobQueueCard'
import { cardFixture, idleContinuation, OPP, PRIMARY, senior, source } from './card-fixtures'

// the card mounts its own write actions, which need a query client
function Wrapper({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient())
  return (
    <QueryClientProvider client={client}>
      <I18nTestProvider>{children}</I18nTestProvider>
    </QueryClientProvider>
  )
}

// the tailored resume controls have their own spec (TailoredResumeControls.test); none here
vi.mock('../useTailoredResumes', async (orig) => ({
  ...(await orig<typeof import('../useTailoredResumes')>()),
  useTailoredRows: () => new Map(),
  useOpenForDetail: () => undefined,
}))
vi.mock('@/hooks/use-job-queue', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-job-queue')>()),
  useJobQueueCard: vi.fn(),
  useJobQueueSeniors: vi.fn(),
  useJobQueueSources: vi.fn(),
}))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

const SCOPE = { actorId: 'actor', role: 'HR' as const, teamId: null }
const cardHook = vi.mocked(useJobQueueCard)

function cardResult(over: Record<string, unknown> = {}) {
  return {
    data: cardFixture(),
    accessLost: false,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
    ...over,
  } as never
}

function withCard(card: JobQueueCardResponseDto) {
  cardHook.mockReturnValue(cardResult({ data: card }))
}

/** One card, rendered: a fresh mount per call, so a test can unmount and show another. */
function show(card: JobQueueCardResponseDto) {
  withCard(card)
  return render(<JobQueueCard scope={SCOPE} opportunityId={OPP} onClose={vi.fn()} />, {
    wrapper: Wrapper,
  })
}

function renderCard(onClose = vi.fn()) {
  render(<JobQueueCard scope={SCOPE} opportunityId={OPP} onClose={onClose} />, {
    wrapper: Wrapper,
  })
  return onClose
}

describe('JobQueueCard', () => {
  beforeEach(async () => {
    vi.mocked(toast.error).mockClear()
    cardHook.mockReset()
    cardHook.mockReturnValue(cardResult())
    vi.mocked(useJobQueueSeniors).mockReturnValue(idleContinuation() as never)
    vi.mocked(useJobQueueSources).mockReturnValue(idleContinuation() as never)
    await loadCatalog('uk')
  })

  it('shows the stated salary under the company, and no salary line when none is stated (sources-17)', () => {
    const { unmount } = show(
      cardFixture({ salary: { min: 4000, max: null, currency: 'EUR', period: 'MONTH' } }),
    )
    expect(screen.getByTestId('job-queue-card-salary').textContent).toMatch(/^від .+ \/ міс$/)
    unmount()
    show(cardFixture())
    expect(screen.queryByTestId('job-queue-card-salary')).toBeNull()
  })

  it('is a modal dialog named by its h2 title, for the requested vacancy', () => {
    renderCard()
    expect(cardHook).toHaveBeenCalledWith(SCOPE, OPP)
    const dialog = screen.getByRole('dialog', { name: 'Senior React Engineer' })
    expect(
      within(dialog).getByRole('heading', { level: 2, name: 'Senior React Engineer' }),
    ).toBeVisible()
    // focus can be put on the title, and Tab never stops there
    expect(within(dialog).getByText('Senior React Engineer')).toHaveAttribute('tabindex', '-1')
    expect(dialog).toHaveAttribute(
      'aria-labelledby',
      within(dialog).getByRole('heading', { level: 2 }).id,
    )
  })

  it.each([
    [375, 'bottom'],
    [1024, 'side'],
    [1440, 'docked'],
  ])('at %i px it opens as: %s', (width, presentation) => {
    const happyDOM = (window as unknown as { happyDOM: { setViewport: (v: object) => void } })
      .happyDOM
    happyDOM.setViewport({ width, height: 900 })
    try {
      renderCard()
      const dialog = screen.getByRole('dialog')
      expect(dialog.getAttribute('data-presentation')).toBe(presentation)
      expect(within(dialog).getByRole('heading', { level: 2 })).toHaveTextContent(
        'Senior React Engineer',
      )
    } finally {
      happyDOM.setViewport({ width: 1024, height: 768 })
    }
  })

  it('the close button is labelled «Закрити» and closes', async () => {
    const onClose = renderCard()
    const close = screen.getByRole('button', { name: 'Закрити' })
    await userEvent.click(close)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a pending write of another screen does not hold Escape (backlog 402)', async () => {
    const client = new QueryClient()
    void client
      .getMutationCache()
      .build(client, { mutationFn: () => new Promise(() => undefined) })
      .execute(undefined)
    const onClose = vi.fn()
    render(
      <QueryClientProvider client={client}>
        <I18nTestProvider>
          <JobQueueCard scope={SCOPE} opportunityId={OPP} onClose={onClose} />
        </I18nTestProvider>
      </QueryClientProvider>,
    )
    expect(client.isMutating()).toBe(1)
    await userEvent.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape closes', async () => {
    const onClose = renderCard()
    await userEvent.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledExactlyOnceWith()
  })

  it('traps focus inside the dialog', async () => {
    const [s1, s2] = [source(1), source(2)]
    withCard(
      cardFixture({ sources: { items: [PRIMARY, s1, s2], totalCount: 3, nextCursor: null } }),
    )
    renderCard()
    const close = screen.getByRole('button', { name: 'Закрити' })
    const first = screen.getByTestId(`job-queue-source-${s1.sourceRecordId}`)
    const second = screen.getByTestId(`job-queue-source-${s2.sourceRecordId}`)
    // the last control is the footer's «Приховати» (HR has no admin menu); Tab wraps both ways
    const last = screen.getByRole('button', { name: 'Приховати' })
    // eslint-disable-next-line testing-library/no-node-access -- the focus is anywhere in the panel
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement)
    act(() => close.focus())
    await userEvent.tab({ shift: true })
    expect(last).toHaveFocus()
    await userEvent.tab()
    expect(close).toHaveFocus()
    act(() => first.focus())
    await userEvent.tab()
    expect(second).toHaveFocus()
  })

  it('names every fact, and only the ones it has', () => {
    const terms = () => screen.getAllByRole('term').map((one) => one.textContent)
    const full = show(
      cardFixture({
        salary: { min: 4000, max: null, currency: 'EUR', period: 'MONTH' },
        sources: { items: [PRIMARY, source(1)], totalCount: 2, nextCursor: null },
      }),
    )
    expect(terms()).toEqual([
      'Компанія',
      'Джерело',
      'Рівень',
      'Зарплата',
      'Форма співпраці',
      'Опубліковано',
      'Востаннє бачили',
      'Також на',
    ])
    full.unmount()
    show(cardFixture({ seniority: 'UNKNOWN' }))
    expect(terms()).toEqual([
      'Компанія',
      'Джерело',
      'Форма співпраці',
      'Опубліковано',
      'Востаннє бачили',
    ])
  })

  it('«Приховати» hides this vacancy, against the version the card was read with', async () => {
    vi.mocked(api.post).mockReset()
    vi.mocked(api.post).mockReturnValue(new Promise(() => {}))
    show(
      cardFixture({
        dismissal: {
          scope: 'TEAM',
          hidden: false,
          version: 4,
        } as JobQueueCardResponseDto['dismissal'],
      }),
    )
    await userEvent.click(screen.getByTestId('job-queue-card-hide'))
    await userEvent.click(await screen.findByTestId('job-queue-hide-act'))
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        `/job-queue/${OPP}/dismiss`,
        expect.objectContaining({ expectedVersion: 4 }),
      ),
    )
    expect(api.get).not.toHaveBeenCalled()
  })

  it('another vacancy in the open panel: focus returns to the row of the last one', async () => {
    const OTHER = '99999999-1111-4111-8111-111111111111'
    function Harness() {
      const [id, setId] = useState<string | null>(null)
      return (
        <>
          <button type="button" onClick={() => setId(OPP)}>
            first
          </button>
          <button type="button" onClick={() => setId(OTHER)}>
            second
          </button>
          {id && <JobQueueCard scope={SCOPE} opportunityId={id} onClose={() => setId(null)} />}
        </>
      )
    }
    const happyDOM = (window as unknown as { happyDOM: { setViewport: (v: object) => void } })
      .happyDOM
    happyDOM.setViewport({ width: 1440, height: 900 })
    try {
      render(<Harness />, { wrapper: Wrapper })
      await userEvent.click(screen.getByRole('button', { name: 'first' }))
      const second = screen.getByRole('button', { name: 'second' })
      await userEvent.click(second)
      expect(cardHook).toHaveBeenLastCalledWith(SCOPE, OTHER)
      await userEvent.click(screen.getByRole('button', { name: 'Закрити' }))
      await waitFor(() => expect(second).toHaveFocus())
    } finally {
      happyDOM.setViewport({ width: 1024, height: 768 })
    }
  })

  it('returns focus to the control that opened it', async () => {
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            open-row
          </button>
          {open && (
            <JobQueueCard scope={SCOPE} opportunityId={OPP} onClose={() => setOpen(false)} />
          )}
        </>
      )
    }
    render(<Harness />, { wrapper: Wrapper })
    const opener = screen.getByRole('button', { name: 'open-row' })
    await userEvent.click(opener)
    await userEvent.click(screen.getByRole('button', { name: 'Закрити' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(opener).toHaveFocus()
  })

  describe('CR-L-1: focus on close when the opening row is gone or about to go', () => {
    let lose: () => void = () => {}
    function Harness({ dropOpener = false }: { dropOpener?: boolean }) {
      // `lose` must reach the card: its hooks are mocks, so a memoized card would not read them again.
      'use no memo'
      const [open, setOpen] = useState(false)
      const [opener, setOpener] = useState(true)
      const [, rerender] = useState(0)
      const park = useRef<HTMLDivElement>(null)
      useEffect(() => {
        lose = () => rerender((n) => n + 1)
      }, [])
      return (
        <div ref={park} tabIndex={-1} data-testid="park">
          {opener && (
            <button type="button" onClick={() => setOpen(true)}>
              open-row
            </button>
          )}
          {open && (
            <JobQueueCard
              scope={SCOPE}
              opportunityId={OPP}
              focusFallback={park}
              onClose={() => {
                setOpen(false)
                if (dropOpener) setOpener(false)
              }}
            />
          )}
        </div>
      )
    }

    it('an ordinary close still returns to a connected opener, not the fallback', async () => {
      render(<Harness />, { wrapper: Wrapper })
      const opener = screen.getByRole('button', { name: 'open-row' })
      await userEvent.click(opener)
      await userEvent.click(screen.getByRole('button', { name: 'Закрити' }))
      await waitFor(() => expect(opener).toHaveFocus())
    })

    it('an opener no longer in the document: focus goes to the fallback, not <body>', async () => {
      render(<Harness dropOpener />, { wrapper: Wrapper })
      await userEvent.click(screen.getByRole('button', { name: 'open-row' }))
      await userEvent.click(screen.getByRole('button', { name: 'Закрити' }))
      expect(screen.queryByRole('button', { name: 'open-row' })).toBeNull()
      await waitFor(() => expect(screen.getByTestId('park')).toHaveFocus())
    })

    it('QA-LOW-3: a card opened by URL (no opener, <body> active) closes onto the fallback, not <body>', async () => {
      function DeepLink() {
        const [open, setOpen] = useState(true)
        const park = useRef<HTMLDivElement>(null)
        return (
          <div ref={park} tabIndex={-1} data-testid="park">
            {open && (
              <JobQueueCard
                scope={SCOPE}
                opportunityId={OPP}
                focusFallback={park}
                onClose={() => setOpen(false)}
              />
            )}
          </div>
        )
      }
      expect(document.body).toHaveFocus()
      render(<DeepLink />, { wrapper: Wrapper })
      await userEvent.keyboard('{Escape}')
      expect(screen.queryByRole('dialog')).toBeNull()
      await waitFor(() => expect(screen.getByTestId('park')).toHaveFocus())
    })

    it.each([
      [
        'the card',
        () =>
          cardHook.mockReturnValue(
            cardResult({ data: undefined, accessLost: true, isError: true }),
          ),
      ],
      [
        'a continuation',
        () =>
          vi
            .mocked(useJobQueueSeniors)
            .mockReturnValue(idleContinuation([], { isError: true, accessLost: true }) as never),
      ],
    ] as const)(
      'a loss on %s: focus goes to the fallback, though the row is still there',
      async (_what, fail) => {
        withCard(
          cardFixture({ seniors: { items: [senior()], totalCount: 300, nextCursor: 's-1' } }),
        )
        render(<Harness />, { wrapper: Wrapper })
        const opener = screen.getByRole('button', { name: 'open-row' })
        await userEvent.click(opener)
        fail()
        act(() => lose())
        expect(screen.queryByRole('dialog')).toBeNull()
        await waitFor(() => expect(screen.getByTestId('park')).toHaveFocus())
        expect(opener).toBeInTheDocument()
        expect(opener).not.toHaveFocus()
      },
    )
  })

  it('badges: triage, and «Закрита» for a closed vacancy; the level is a fact, not a badge', () => {
    withCard(cardFixture({ eligibility: 'TRIAGE', availability: 'CLOSED', seniority: 'LEAD' }))
    renderCard()
    expect(screen.getByTestId('job-queue-card-badges')).toHaveTextContent(
      /^Потребує розглядуЗакрита$/,
    )
    expect(screen.getByTestId('job-queue-card-level')).toHaveTextContent(/^Лід$/)
  })

  it.each([
    ['triage alone', { eligibility: 'TRIAGE' as const }, 'Потребує розгляду'],
    ['closed alone', { availability: 'CLOSED' as const }, 'Закрита'],
  ])('the badge row shows for %s', (_name, over, text) => {
    withCard(cardFixture({ ...over, seniority: 'UNKNOWN' }))
    renderCard()
    expect(screen.getByTestId('job-queue-card-badges').textContent).toBe(text)
    // an unknown level is no fact at all
    expect(screen.queryByTestId('job-queue-card-level')).toBeNull()
  })

  it('an expired vacancy reads «Прострочена», not «Закрита»; an open one has no status chip', () => {
    withCard(cardFixture({ availability: 'EXPIRED' }))
    const first = render(<JobQueueCard scope={SCOPE} opportunityId={OPP} onClose={vi.fn()} />, {
      wrapper: Wrapper,
    })
    expect(screen.getByTestId('job-queue-card-closed')).toHaveTextContent(/^Прострочена$/)
    first.unmount()
    withCard(cardFixture({ availability: 'UNKNOWN', seniority: 'UNKNOWN' }))
    renderCard()
    expect(screen.queryByTestId('job-queue-card-closed')).toBeNull()
    expect(screen.queryByTestId('job-queue-card-badges')).toBeNull()
  })

  it('a missing company and an unknown publication date are said in words', () => {
    withCard(cardFixture({ companyName: null, publishedAt: null }))
    renderCard()
    expect(screen.getByTestId('job-queue-card-company')).toHaveTextContent('Компанію не вказано')
    expect(screen.getByTestId('job-queue-card-published')).toHaveTextContent(
      /^Дата невідома, вперше побачено \S/,
    )
  })

  it('names the source, and the other sites of the vacancy once each', () => {
    const others = [source(1), source(2, { sourceType: 'LEVER_ATS' }), source(3)]
    const first = show(
      cardFixture({ sources: { items: [PRIMARY, ...others], totalCount: 4, nextCursor: null } }),
    )
    expect(screen.getByTestId('job-queue-card-source')).toHaveTextContent(/^DOU$/)
    expect(screen.getByTestId('job-queue-card-also-on')).toHaveTextContent(/^Djinni, Lever$/)
    first.unmount()
    show(
      cardFixture({
        primarySource: null,
        sources: { items: [], totalCount: 0, nextCursor: null },
      }),
    )
    expect(screen.getByTestId('job-queue-card-source')).toHaveTextContent(/^Додано вручну$/)
    expect(screen.queryByTestId('job-queue-card-also-on')).toBeNull()
  })

  it('says the employer is undisclosed, not merely unknown, when the source withholds it', () => {
    withCard(cardFixture({ companyName: null, employerDisclosure: 'WITHHELD_AT_SOURCE' }))
    renderCard()
    expect(screen.getByText('Роботодавця не розкрито джерелом')).toBeVisible()
    expect(screen.queryByText('Компанію не вказано')).toBeNull()
  })

  it('shows the informational note only when the card is newer than the list', () => {
    withCard(cardFixture({ newerThanList: true }))
    const first = render(<JobQueueCard scope={SCOPE} opportunityId={OPP} onClose={vi.fn()} />, {
      wrapper: Wrapper,
    })
    expect(screen.getByTestId('job-queue-card-updated')).toHaveTextContent(
      'Вакансію оновлено після побудови спискуНижче актуальні дані.',
    )
    first.unmount()
    withCard(cardFixture())
    renderCard()
    expect(screen.queryByTestId('job-queue-card-updated')).toBeNull()
  })

  it('renders the untrusted description inert', () => {
    withCard(
      cardFixture({
        descriptionMd: ['<script>alert(1)</script>', '[x](javascript:alert(1)) **ok**'].join(
          '\n\n',
        ),
      }),
    )
    renderCard()
    const desc = screen.getByTestId('job-queue-card-description')
    expect(screen.getByRole('heading', { name: 'Опис' })).toBeVisible()
    expect(desc.innerHTML).not.toMatch(/<script/i)
    expect(within(desc).queryByRole('link')).toBeNull()
    expect(within(desc).getByText('ok', { selector: 'strong' })).toBeVisible()
  })

  it.each(['', '  \n\t '])(
    'backlog 417: an empty description (%j) renders no «Опис» heading',
    (descriptionMd) => {
      withCard(cardFixture({ descriptionMd }))
      renderCard()
      expect(screen.queryByRole('heading', { name: 'Опис' })).toBeNull()
      expect(screen.queryByTestId('job-queue-card-description')).toBeNull()
    },
  )

  it('«Збіг за стеком»: the vacancy stack, hit style on the matched tokens only', () => {
    withCard(cardFixture({ stackKeywords: ['react', 'TypeScript', 'GraphQL'] }))
    renderCard()
    const stack = screen.getByTestId('job-queue-card-stack')
    expect(screen.getByRole('heading', { name: 'Збіг за стеком' })).toBeVisible()
    const chips = within(stack).getAllByTestId('job-queue-card-stack-chip')
    expect(chips.map((c) => c.textContent)).toEqual(['React', 'TypeScript', 'GraphQL'])
    const hit = within(stack).getByText('TypeScript')
    expect(hit).toHaveClass(
      'bg-yellow-subtle',
      'text-primary',
      'max-w-full',
      '[overflow-wrap:anywhere]',
    )
    expect(hit).toHaveAttribute('title', 'TypeScript')
    expect(hit).toHaveAttribute('data-hit', 'true')
    // matched case-insensitively: the API lowercases the vacancy stack, not the senior's tokens
    expect(within(stack).getByText('React')).toHaveAttribute('data-hit', 'true')
    const plain = within(stack).getByText('GraphQL')
    expect(plain).toHaveAttribute('data-hit', 'false')
    expect(plain).not.toHaveClass('bg-yellow-subtle')
    expect(plain).toHaveClass(
      'rounded-md',
      'border',
      'px-1.5',
      'py-0.5',
      'text-xs',
      'text-muted-foreground',
      'max-w-full',
      '[overflow-wrap:anywhere]',
    )
    // a hit is not told by its style alone: a screen reader hears it after the token (SC 1.4.1)
    expect(stack).toHaveTextContent(/React, збігаєтьсяTypeScript, збігаєтьсяGraphQL$/)
    const marks = within(stack).getAllByText(', збігається')
    expect(marks).toHaveLength(2)
    for (const mark of marks) expect(mark).toHaveClass('sr-only')
  })

  it.each([
    ['nodejs', 'Node.js', 'true'],
    ['aws', 'Amazon Web Services (AWS)', 'true'],
    ['gcp', 'Google Cloud Platform (GCP)', 'true'],
    ['k8s', 'Kubernetes', 'true'],
    ['golang', 'Go', 'true'],
    ['postgres', 'PostgreSQL', 'true'],
    ['vue', 'Vue.js', 'true'],
    ['c', 'C#', 'false'],
  ])('the vacancy token %s with %s in a resume: marked %s (backlog 572)', (tag, skill, hit) => {
    withCard(cardFixture({ stackKeywords: [tag], matchedKeywords: [skill] }))
    renderCard()
    expect(screen.getByTestId('job-queue-card-stack-chip')).toHaveAttribute('data-hit', hit)
  })

  it('two spellings of one skill are one chip', () => {
    withCard(cardFixture({ stackKeywords: ['nodejs', 'Node.js', 'react'], matchedKeywords: [] }))
    renderCard()
    const chips = screen.getAllByTestId('job-queue-card-stack-chip')
    expect(chips.map((chip) => chip.textContent)).toEqual(['Node.js', 'React'])
  })

  it('UX-M-1: a matched stack chip carries a decorative check, a plain one does not (SC 1.4.1)', () => {
    withCard(cardFixture({ stackKeywords: ['react', 'GraphQL'] }))
    renderCard()
    const stack = screen.getByTestId('job-queue-card-stack')
    // exactly one check, on the matched chip: it sits inside it, not on the plain one
    const icon = within(stack).getByTestId('job-queue-card-stack-hit-icon')
    expect(icon).toHaveAttribute('aria-hidden', 'true')
    expect(within(stack).getByText('React')).toContainElement(icon)
    expect(within(stack).getByText('GraphQL')).not.toContainElement(icon)
    // the check and the token share one line: a flex row, centred, with a gap
    expect(within(stack).getByText('React')).toHaveClass('inline-flex', 'items-center', 'gap-1')
    expect(within(stack).getByText('GraphQL')).not.toHaveClass('inline-flex')
  })

  it('UX-L-5: a long stack token wraps inside the chip instead of an ellipsis', () => {
    withCard(
      cardFixture({
        matchedKeywords: [],
        stackKeywords: ['averyveryverylongstacktokenwithoutanybreakpointswhatsoever'],
      }),
    )
    renderCard()
    const chip = screen.getByTestId('job-queue-card-stack-chip')
    expect(chip).toHaveClass('max-w-full', '[overflow-wrap:anywhere]')
    expect(chip).not.toHaveClass('truncate')
  })

  it('no stack at all: no «Збіг за стеком» block; a stack with no hit still shows', () => {
    const first = show(cardFixture({ matchedKeywords: [], stackKeywords: [] }))
    expect(screen.queryByTestId('job-queue-card-stack')).toBeNull()
    first.unmount()
    show(cardFixture({ matchedKeywords: [], stackKeywords: ['Go'] }))
    expect(screen.getByText('Go')).toHaveAttribute('data-hit', 'false')
  })

  it('a pre-7.3b row with no stored stack falls back to the matched tokens', () => {
    show(cardFixture({ stackKeywords: [] }))
    const chips = screen.getAllByTestId('job-queue-card-stack-chip')
    expect(chips.map((c) => c.textContent)).toEqual(['React', 'TypeScript'])
  })

  it('«Востаннє бачили» always, however recent (SPEC-L-1: the design has no threshold)', () => {
    const now = Date.now()
    const old = show(
      cardFixture({
        publishedAt: new Date(now - 5 * 86_400_000).toISOString(),
        lastSeenAt: new Date(now - 3 * 86_400_000).toISOString(),
      }),
    )
    expect(screen.getByTestId('job-queue-card-published')).toHaveTextContent(/^5 днів тому$/)
    expect(screen.getByTestId('job-queue-card-last-seen')).toHaveTextContent(/^3 дні тому$/)
    old.unmount()
    show(cardFixture({ lastSeenAt: new Date(now - 60_000).toISOString() }))
    expect(screen.getByTestId('job-queue-card-last-seen')).toHaveTextContent(/хвилин/)
  })

  it.each([
    ['B2B' as const, 'B2B'],
    ['EMPLOYMENT' as const, 'Трудовий договір'],
    // design §5.1: the engagement form stays visible even when the posting states none
    [null, 'Не вказано'],
  ])('terms: «Форма співпраці» of %s reads «%s»', (form, value) => {
    show(cardFixture({ engagementForm: form }))
    expect(screen.getByText('Форма співпраці')).toBeVisible()
    expect(screen.getByTestId('job-queue-terms').textContent).toBe(value)
  })

  it('the terms line reads in English', async () => {
    await loadCatalog('en')
    show(cardFixture({ engagementForm: 'EMPLOYMENT' }))
    expect(screen.getByText('Contract type')).toBeVisible()
    expect(screen.getByTestId('job-queue-terms').textContent).toBe('Employment contract')
  })

  it('UX-M-2: an excluded vacancy has no «Потребує розгляду» badge; a triage one does', () => {
    const excluded = show(
      cardFixture({ eligibility: 'TRIAGE', noMatchReason: 'EXCLUDED', seniority: 'UNKNOWN' }),
    )
    expect(screen.queryByTestId('job-queue-card-badges')).toBeNull()
    excluded.unmount()
    show(cardFixture({ eligibility: 'TRIAGE', noMatchReason: 'TRIAGE', seniority: 'UNKNOWN' }))
    expect(screen.getByTestId('job-queue-card-badges')).toHaveTextContent('Потребує розгляду')
  })

  it('the seniors come before the description (the decision surface first)', () => {
    renderCard()
    const seniors = screen.getByTestId(`job-queue-senior-${senior().seniorId}`)
    const desc = screen.getByTestId('job-queue-card-description')
    expect(seniors.compareDocumentPosition(desc) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('403/404: closes once, toasts the one neutral text, shows no stale data', () => {
    cardHook.mockReturnValue(cardResult({ data: undefined, accessLost: true, isError: true }))
    const onClose = vi.fn()
    const view = render(<JobQueueCard scope={SCOPE} opportunityId={OPP} onClose={onClose} />, {
      wrapper: Wrapper,
    })
    view.rerender(<JobQueueCard scope={SCOPE} opportunityId={OPP} onClose={() => onClose()} />)
    expect(onClose).toHaveBeenCalledExactlyOnceWith({ replace: true })
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith('Цю вакансію не знайдено')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText('Олена Коваль')).toBeNull()
  })

  it('403/404 arriving after the card opened: the latest onClose runs once, with the one toast', () => {
    const first = vi.fn()
    const latest = vi.fn()
    const view = render(<JobQueueCard scope={SCOPE} opportunityId={OPP} onClose={first} />, {
      wrapper: Wrapper,
    })
    expect(toast.error).not.toHaveBeenCalled()
    cardHook.mockReturnValue(cardResult({ data: undefined, accessLost: true, isError: true }))
    view.rerender(<JobQueueCard scope={SCOPE} opportunityId={OPP} onClose={latest} />)
    expect(first).not.toHaveBeenCalled()
    expect(latest).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith('Цю вакансію не знайдено')
  })

  it.each([
    ['seniors', useJobQueueSeniors],
    ['sources', useJobQueueSources],
  ] as const)(
    'SO-1a: a 403/404 on the %s continuation takes the card path: one toast, one close',
    (_part, hook) => {
      withCard(
        cardFixture({
          seniors: { items: [senior()], totalCount: 300, nextCursor: 's-1' },
          sources: { items: [PRIMARY, source(1)], totalCount: 30, nextCursor: 'c-1' },
        }),
      )
      const onClose = vi.fn()
      const view = render(<JobQueueCard scope={SCOPE} opportunityId={OPP} onClose={onClose} />, {
        wrapper: Wrapper,
      })
      expect(onClose).not.toHaveBeenCalled()
      vi.mocked(hook).mockReturnValue(
        idleContinuation([], { isError: true, accessLost: true }) as never,
      )
      view.rerender(<JobQueueCard scope={SCOPE} opportunityId={OPP} onClose={() => onClose()} />)
      view.rerender(<JobQueueCard scope={SCOPE} opportunityId={OPP} onClose={() => onClose()} />)
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(toast.error).toHaveBeenCalledTimes(1)
      expect(toast.error).toHaveBeenCalledWith('Цю вакансію не знайдено')
      expect(screen.queryByRole('alert')).toBeNull()
    },
  )

  it('does not move focus back to an opener that is not an HTML element', async () => {
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <svg data-testid="svg-opener" tabIndex={0} onKeyDown={() => setOpen(true)} />
          {open && (
            <JobQueueCard scope={SCOPE} opportunityId={OPP} onClose={() => setOpen(false)} />
          )}
        </>
      )
    }
    render(<Harness />, { wrapper: Wrapper })
    const opener = screen.getByTestId('svg-opener')
    opener.focus()
    expect(opener).toHaveFocus()
    fireEvent.keyDown(opener, { key: 'Enter' })
    await userEvent.click(screen.getByRole('button', { name: 'Закрити' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(opener).not.toHaveFocus()
  })

  it('loading: a busy dialog that says so, over the lines of the facts', () => {
    cardHook.mockReturnValue(cardResult({ data: undefined, isPending: true }))
    renderCard()
    const dialog = screen.getByRole('dialog', { name: 'Завантажуємо вакансію' })
    expect(dialog).toHaveAttribute('aria-busy', 'true')
    // eslint-disable-next-line testing-library/no-node-access -- the lines of a skeleton have no role or name
    expect(within(dialog).getByTestId('job-queue-card-skeleton').children).toHaveLength(6)
    expect(screen.queryByTestId('job-queue-card-error')).toBeNull()
  })

  it('without a connection it says so instead of loading for ever', () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    cardHook.mockReturnValue(cardResult({ data: undefined, isPending: true }))
    renderCard()
    expect(screen.getByTestId('job-queue-card-error')).toHaveTextContent('Немає з’єднання')
    expect(screen.queryByTestId('job-queue-card-skeleton')).toBeNull()
    expect(screen.getByRole('dialog')).not.toHaveAttribute('aria-busy')
    online.mockRestore()
  })

  it('a failed refresh keeps the card and says it is not fresh, with a retry', async () => {
    const refetch = vi.fn()
    cardHook.mockReturnValue(cardResult({ isError: true, refetch }))
    renderCard()
    expect(screen.getByTestId('job-queue-card-company')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('loaded: not busy', () => {
    renderCard()
    expect(screen.getByRole('dialog')).not.toHaveAttribute('aria-busy')
  })

  it('another error: says so and retries', async () => {
    const refetch = vi.fn()
    cardHook.mockReturnValue(cardResult({ data: undefined, isError: true, refetch }))
    renderCard()
    expect(screen.getByRole('dialog', { name: 'Вакансія' })).toBeVisible()
    expect(screen.getByTestId('job-queue-card-error')).toHaveTextContent(
      'Не вдалося завантажити вакансію',
    )
    expect(screen.getByRole('dialog')).not.toHaveAttribute('aria-busy')
    await userEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(refetch).toHaveBeenCalledTimes(1)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('mounts the vacancy actions in the footer and «Записати подачу» per untouched senior', () => {
    renderCard()
    const footer = screen.getByTestId('job-queue-card-footer')
    expect(within(footer).getByRole('button', { name: 'Відкрити на DOU' })).toBeVisible()
    expect(within(footer).getByRole('button', { name: 'Приховати' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Записати подачу: Олена Коваль' })).toBeVisible()
  })

  it('the footer waits for the card: none while it loads', () => {
    cardHook.mockReturnValue(cardResult({ data: undefined, isPending: true }))
    renderCard()
    expect(screen.queryByTestId('job-queue-card-footer')).toBeNull()
  })
})
