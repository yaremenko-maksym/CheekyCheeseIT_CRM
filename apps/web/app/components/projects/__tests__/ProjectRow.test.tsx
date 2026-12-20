/**
 * ProjectRow — inner-link interaction tests.
 *
 * Covers task-fix-pr34-user-testing-round8 acceptance criteria:
 *   AC-1. Senior name renders as <a href="/profile/<seniorId>"> с hover:underline.
 *   AC-2. First active junior name renders as <a href="/profile/<juniorId>"> когда есть джун.
 *   AC-3. Клик по имени синьора/джуна НЕ переходит на детальку проекта (stopPropagation).
 *   AC-4. Когда джунов нет — junior-link отсутствует, отображается «Немає джуніора».
 *
 * Setup: minimal in-memory TanStack Router (one __root__ route only) so the
 * `<Link>` component can render valid <a href="…"> tags without spinning up
 * the real generated route tree. The router resolves the initial route
 * asynchronously after first render, so all queries use `findBy*` (await) or
 * `await waitFor` to let Suspense + Transitioner settle.
 */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { formatDate } from '@crm/shared'
import type { ProjectDto, ProjectMemberDto } from '@crm/shared'
import type { Role } from '@/lib/route-access'

import { ProjectRow } from '../ProjectRow'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

// task-i18n-stage3c-pr3 fix-round A (CI-MUT, third pass): `formatDate` is
// spied (delegating to the REAL implementation — every other assertion in
// this file that reads rendered date text stays exactly as-is) so the
// "renders the start date" test below can assert the exact `style` argument
// ProjectRow.tsx passes, rather than inferring it from rendered OUTPUT. A
// `process.env.TZ` override (tried first) passed locally but the mutant
// SURVIVED on CI's runner — ICU's default-timezone resolution is cached
// per-process on first use in some Node builds, and by the time this test
// ran, an earlier test in the same file/worker had already warmed that
// cache to the runner's own TZ, silently defeating the override. Asserting
// the call argument directly has no such host-dependent failure mode.
vi.mock('@crm/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@crm/shared')>()
  return { ...actual, formatDate: vi.fn(actual.formatDate) }
})

beforeEach(async () => {
  await loadCatalog('uk')
})

// Stable seed values so href assertions can use literal strings.
const PROJECT_ID = '00000000-0000-0000-0000-0000000000a1'
const SENIOR_ID = '00000000-0000-0000-0000-0000000000b1'
const JUNIOR_ID = '00000000-0000-0000-0000-0000000000c1'

function makeJunior(overrides: Partial<ProjectMemberDto> = {}): ProjectMemberDto {
  return {
    id: '00000000-0000-0000-0000-0000000000d1',
    userId: JUNIOR_ID,
    displayName: 'Junior One',
    email: 'junior@example.com',
    avatarUrl: null,
    avatarDocumentId: null,
    role: 'JUNIOR',
    joinedAt: '2026-01-01T00:00:00.000Z',
    leftAt: null,
    ...overrides,
  }
}

function makeProject(overrides: Partial<ProjectDto> = {}): ProjectDto {
  return {
    id: PROJECT_ID,
    name: 'Frontend platform',
    companyName: 'Acme Corp',
    domain: 'SaaS',
    logoDocumentId: null,
    logoExternalUrl: null,
    startDate: '2026-01-01T00:00:00.000Z',
    seniorId: SENIOR_ID,
    seniorName: 'Senior One',
    managerId: null,
    dropId: null,
    dropName: null,
    dropSharePercent: null,
    rate: 4500,
    currency: 'USD',
    seniorSharePercentOverride: null,
    seniorSharePercentDefault: 26,
    members: [makeJunior()],
    techStack: null,
    teamSize: null,
    benefits: null,
    paymentType: null,
    salaryReview: null,
    corpTech: null,
    notesGeneral: null,
    // task-project-draft-status: required field on ProjectDto. This fixture
    // exists to test link/interaction behavior, not status — always active.
    status: 'ACTIVE',
    archivedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

/**
 * Render the row inside a minimal TanStack Router context so `<Link>` resolves.
 * The root route renders the `ProjectRow` directly — we never navigate; we
 * just need a valid router instance so `<Link>` can build href values.
 *
 * task-project-status-filter-ui: also wraps a `QueryClientProvider` —
 * unconditionally, not just when a test expects the Confirm/Reject actions
 * to render — because `ProjectApprovalActions` calls `useMutation()`
 * INTERNALLY the moment it mounts (even before any click), and React throws
 * synchronously without a QueryClient in the tree. Harmless when `canAct`
 * is false (the actions component never mounts at all in that case).
 */
function renderProjectRow(
  project: ProjectDto,
  opts: { viewerRole?: Role; viewerId?: string; reasonPending?: boolean } = {},
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rootRoute = createRootRoute({
    component: () => (
      <ProjectRow
        project={project}
        viewerRole={opts.viewerRole}
        viewerId={opts.viewerId}
        reasonPending={opts.reasonPending}
      />
    ),
  })

  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })

  return render(
    <I18nTestProvider>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

describe('ProjectRow — clickable senior/junior names', () => {
  it('AC-1: renders senior name as a link to /profile/:seniorId', async () => {
    const project = makeProject()
    renderProjectRow(project)

    const link = await screen.findByTestId(`project-row-${project.id}-senior-link`)
    expect(link.tagName).toBe('A')
    expect(link).toHaveAttribute('href', `/profile/${SENIOR_ID}`)
    expect(link).toHaveTextContent('Senior One')
    expect(link.className).toContain('hover:underline')
  })

  it('AC-2: renders first active junior name as a link to /profile/:juniorId', async () => {
    const project = makeProject()
    renderProjectRow(project)

    const link = await screen.findByTestId(`project-row-${project.id}-junior-link`)
    expect(link.tagName).toBe('A')
    expect(link).toHaveAttribute('href', `/profile/${JUNIOR_ID}`)
    expect(link).toHaveTextContent('Junior One')
  })

  it('AC-4: does not render junior link when project has no active juniors', async () => {
    const project = makeProject({ members: [] })
    renderProjectRow(project)

    // Wait for the row itself to render — then assert junior link is absent.
    await screen.findByTestId(`project-row-${project.id}`)
    expect(screen.queryByTestId(`project-row-${project.id}-junior-link`)).not.toBeInTheDocument()
    expect(screen.getByText('Немає джуніора')).toBeInTheDocument()
  })

  it('AC-3: senior link onClick stops synthetic React event propagation', async () => {
    // The row's stretched-link uses a ::before overlay tied to the company-name
    // `<a>` (`/projects/$projectId`). The senior link sits at z-[2] (above
    // the overlay's z-[1]) so it captures the click. Additionally, the onClick
    // handler calls `e.stopPropagation()` as defensive protection — verified
    // by listening on a React-synthetic wrapper and asserting it never fires.
    const user = userEvent.setup()
    const project = makeProject()
    const syntheticSpy = vi.fn()

    const rootRoute = createRootRoute({
      component: () => (
        // A wrapping div with an onClick lets us listen via React's synthetic
        // event system — which is what stopPropagation() actually targets.
        <div data-testid="synthetic-wrapper" onClick={syntheticSpy}>
          <ProjectRow project={project} />
        </div>
      ),
    })

    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ['/'] }),
    })

    render(
      <I18nTestProvider>
        <RouterProvider router={router} />
      </I18nTestProvider>,
    )

    const link = await screen.findByTestId(`project-row-${project.id}-senior-link`)

    await user.click(link)

    // Synthetic propagation must be stopped by the onClick handler in ProjectRow.
    expect(syntheticSpy).not.toHaveBeenCalled()
  })

  it('treats left juniors as inactive — link points to the still-active junior', async () => {
    const activeJunior = makeJunior({
      id: '00000000-0000-0000-0000-0000000000d2',
      userId: '00000000-0000-0000-0000-0000000000c2',
      displayName: 'Junior Two',
      leftAt: null,
    })
    const leftJunior = makeJunior({
      id: '00000000-0000-0000-0000-0000000000d3',
      userId: '00000000-0000-0000-0000-0000000000c3',
      displayName: 'Junior Gone',
      leftAt: '2026-02-01T00:00:00.000Z',
    })

    const project = makeProject({ members: [leftJunior, activeJunior] })
    renderProjectRow(project)

    const link = await screen.findByTestId(`project-row-${project.id}-junior-link`)
    expect(link).toHaveAttribute('href', `/profile/00000000-0000-0000-0000-0000000000c2`)
    expect(link).toHaveTextContent('Junior Two')
  })
})

/**
 * task-i18n-stage3c-pr3 fix-round A (CI-MUT). Closes 5 `StringLiteral`
 * mutation-gate survivors the E2E-only sweep could not reach:
 *  - the `{' '}` join between the formatted rate and its currency code
 *    (mutating it to `''` still passes every existing test, since none of
 *    them asserted the rendered text at all — only that the columns exist);
 *  - `formatDate`'s `'short'` style arg (mutating it to `''` drops the
 *    `timeZone: 'UTC'` option, which only diverges from the real value on a
 *    host running in a negative UTC offset — pinning the EXACT literal
 *    output, independently computed via `Intl` directly rather than by
 *    calling `formatDate` again, is what actually kills this one);
 *  - the sr-only «Сеньйор»/«Джуніор» (×2 branches) column labels, which were
 *    never asserted by content at all — only their PRESENCE via testid on
 *    neighboring elements.
 */
describe('ProjectRow — rate/date column + sr-only role labels (mutation-gate closure)', () => {
  it('renders the rate formatted with a NBSP-joined currency code, not concatenated with no separator', async () => {
    const project = makeProject({ rate: 4500, currency: 'USD' })
    renderProjectRow(project)

    const rateColumn = await screen.findByTestId(`project-row-${project.id}-rate-column`)
    // `Intl.NumberFormat('uk-UA')`'s own grouping separator between the
    // digits is U+00A0 (NBSP) — `toHaveTextContent`'s default whitespace
    // normalization collapses it to a plain space, so match on that
    // normalized form rather than the raw NBSP. Independently computed, not
    // re-derived from the component's own `formatNumber` call. Substring,
    // not exact match: this column also renders the start date right below.
    // `\s+` (not `\s*`) is deliberate: the mutant this test exists to kill
    // removes the `{' '}` join entirely, which would collapse this to
    // "4 500USD" with zero whitespace before the currency code.
    expect(rateColumn).toHaveTextContent(/4 500\s+USD/)
  })

  it('renders the start date via formatDate called with style "short" (UTC-pinned)', async () => {
    // task-i18n-stage3c-pr3 fix-round A (CI-MUT, third pass): asserts the
    // exact `formatDate` call ProjectRow.tsx makes — the `'short'` style arg
    // kills the mutant that turns it into `''` regardless of host timezone
    // (see the `vi.mock` comment above for why a TZ-override approach was
    // tried first and abandoned).
    vi.mocked(formatDate).mockClear()
    const project = makeProject({ startDate: '2026-01-01T00:00:00.000Z' })
    renderProjectRow(project)

    await screen.findByTestId(`project-row-${project.id}-rate-column`)
    expect(formatDate).toHaveBeenCalledWith(project.startDate, expect.any(String), 'short')
    // The real implementation still ran (delegate, not a bare stub) — the
    // rendered text is the byte-identical value it always was.
    const rateColumn = screen.getByTestId(`project-row-${project.id}-rate-column`)
    expect(rateColumn).toHaveTextContent('01.01.2026')
  })

  it('renders the sr-only «Сеньйор» role label alongside the senior link', async () => {
    const project = makeProject()
    renderProjectRow(project)

    await screen.findByTestId(`project-row-${project.id}-senior-link`)
    expect(screen.getByText('Сеньйор')).toBeInTheDocument()
  })

  it('renders the sr-only «Джуніор» role label alongside an active junior link', async () => {
    const project = makeProject()
    renderProjectRow(project)

    await screen.findByTestId(`project-row-${project.id}-junior-link`)
    expect(screen.getByText('Джуніор')).toBeInTheDocument()
  })

  it('renders the sr-only «Джуніор» role label even when there is no active junior (paired with "Немає джуніора")', async () => {
    const project = makeProject({ members: [] })
    renderProjectRow(project)

    await screen.findByTestId(`project-row-${project.id}`)
    expect(screen.getByText('Джуніор')).toBeInTheDocument()
    expect(screen.getByText('Немає джуніора')).toBeInTheDocument()
  })

  it('the company-name link carries an aria-label naming the company (not an empty string)', async () => {
    const project = makeProject({ companyName: 'Acme Corp' })
    renderProjectRow(project)

    await screen.findByTestId(`project-row-${project.id}`)
    const link = screen.getByRole('link', { name: 'Відкрити проєкт Acme Corp' })
    expect(link).toHaveTextContent('Acme Corp')
  })
})

/**
 * task-project-status-filter-ui — the 4-branch status badge (§7/§8) and the
 * Confirm/Reject action gate. Each test targets ONE mutant class the
 * mutation gate reported on `ProjectRow.tsx`'s `isPending`/`isRejected`/
 * `canAct` computation and the row's opacity/ring classes — see the coder's
 * final report for the exact survivor list this suite closes.
 */
const DROP_ID = '00000000-0000-0000-0000-0000000000e1'

describe('ProjectRow — senior share (backlog 156)', () => {
  it('shows the share the API resolved, not the senior default, when the team sets it', async () => {
    renderProjectRow(
      makeProject({ effectiveSeniorSharePercent: 33, effectiveSeniorShareSource: 'TEAM' }),
      { viewerRole: 'SENIOR' },
    )
    expect(await screen.findByText(/33\s*%/)).toBeInTheDocument()
    expect(screen.queryByText(/26\s*%/)).not.toBeInTheDocument()
  })

  it('falls back to the override, then the default, for an older API answer', async () => {
    renderProjectRow(makeProject({ seniorSharePercentOverride: 31 }), { viewerRole: 'SENIOR' })
    expect(await screen.findByText(/31\s*%/)).toBeInTheDocument()
  })

  it.each(['ADMIN', 'MANAGER', 'HR', 'JUNIOR', 'DROP'] as const)(
    'shows no share to %s: only the senior sees it in the list',
    async (viewerRole) => {
      const project = makeProject({
        effectiveSeniorSharePercent: 33,
        effectiveSeniorShareSource: 'TEAM',
      })
      renderProjectRow(project, { viewerRole })
      expect(await screen.findByTestId(`project-row-${project.id}`)).not.toHaveTextContent('%')
    },
  )
})

describe('ProjectRow — status badge (design spec §7/§8)', () => {
  it('mutation-gate (COPY-H-3 overlap-test testids): senior-column and rate-column carry the templated project id, not an empty string — these two testids exist ONLY for the E2E overlap spec, invisible to the mutation gate per mutation-gate-integration-specs.md, so this unit double is what actually kills a StringLiteral mutant on either line', async () => {
    const project = makeProject({ status: 'ACTIVE' })
    renderProjectRow(project)

    await screen.findByTestId(`project-row-${project.id}`)
    expect(screen.getByTestId(`project-row-${project.id}-senior-column`)).toBeInTheDocument()
    expect(screen.getByTestId(`project-row-${project.id}-rate-column`)).toBeInTheDocument()
  })

  it('ACTIVE, non-archived: renders the domain badge, amber/destructive branches absent', async () => {
    const project = makeProject({ status: 'ACTIVE', domain: 'FinTech' })
    renderProjectRow(project)

    await screen.findByTestId(`project-row-${project.id}`)
    expect(screen.getByText('FinTech')).toBeInTheDocument()
    expect(screen.queryByTestId(`project-row-${project.id}-status-pending`)).not.toBeInTheDocument()
    expect(
      screen.queryByTestId(`project-row-${project.id}-status-rejected`),
    ).not.toBeInTheDocument()
    const dot = screen.getByTestId(`project-row-${project.id}-status-dot`)
    expect(dot.className).toContain('bg-emerald-500')
    const row = screen.getByTestId(`project-row-${project.id}`)
    expect(row.className).not.toContain('opacity-60')
    expect(row.className).not.toContain('ring-amber-500/20')
  })

  it('DRAFT: renders the "Очікує рішення" badge (COPY-H-5, PR #646 fix-round 4 — was "Ждёт подтверждения"), amber dot, ring — no opacity dimming', async () => {
    const project = makeProject({ status: 'DRAFT', dropId: null })
    renderProjectRow(project)

    const badge = await screen.findByTestId(`project-row-${project.id}-status-pending`)
    expect(badge).toHaveTextContent('Очікує рішення')
    expect(badge.innerHTML).toContain('lucide-clock')
    // .tagName check (not just getByText) — kills the `pendingCaption && <p>`
    // -> `pendingCaption || <p>` mutant, which getByText alone cannot see
    // (both render the same visible text, just not wrapped in a <p>).
    const caption = screen.getByText(`Підтверджує ${project.seniorName}`)
    expect(caption.tagName).toBe('P')
    expect(caption).toHaveAttribute('title', `Підтверджує ${project.seniorName}`)
    const dot = screen.getByTestId(`project-row-${project.id}-status-dot`)
    expect(dot.className).toContain('bg-amber-500')
    const row = screen.getByTestId(`project-row-${project.id}`)
    expect(row.className).not.toContain('opacity-60')
    expect(row.className).toContain('ring-1')
    expect(row.className).toContain('ring-amber-500/20')
  })

  it('QA-L-2: the «+N» counter after the first junior stays in one piece', async () => {
    renderProjectRow(
      makeProject({
        members: [
          makeJunior(),
          makeJunior({ id: '00000000-0000-0000-0000-0000000000d2', displayName: 'Junior Two' }),
        ],
      }),
    )
    const counter = await screen.findByText(/^\s*\+1$/)
    expect(counter).toHaveClass('whitespace-nowrap', 'shrink-0')
  })

  it('UX-H-1 / SPEC-M-1 (PR #646 fix-round 1): DRAFT with a long approver name — caption is width-capped by max-w-full at every width (no lg: override)', async () => {
    // The finding SPEC-M-1 flagged: the one overflow E2E test only ever grew
    // companyName, never the approver name, so this half of AC4 ("длинные
    // имена не переполняют") had zero coverage. jsdom has no real layout
    // engine, so this pins the FIX (the class that actually caps the width)
    // rather than a pixel measurement — same style as this file's existing
    // `dot.className.toContain(...)` assertions.
    //
    // COPY-H-5 follow-up (PR #646 fix-round 4): the `lg:max-w-40` (160px)
    // this test used to pin was ITSELF a real overlap into the rate/amount
    // column at 1024/1100px — measured live (project-status-filter-ui.spec.ts
    // COPY-H-5 test), confirmed with an A/B re-measurement of the SAME
    // fixture before/after removing it. `max-w-full` (already the base-width
    // rule below `lg:`, per COPY-M-9 fix-round 3) now applies unconditionally
    // — the same plain, no-`lg:`-exception pattern the sibling status badge
    // has always used. Pin the absence of the removed class, not just the
    // presence of the one that remains — a regression that reintroduces
    // `lg:max-w-40` would otherwise still pass this test.
    const longSeniorName = 'Oleksandr Verylongsurnamovych Kovalenkovskyi-Tretiakov'
    const project = makeProject({
      status: 'DRAFT',
      dropId: null,
      seniorName: longSeniorName,
    })
    renderProjectRow(project)

    const caption = await screen.findByText(`Підтверджує ${longSeniorName}`)
    expect(caption.className).toContain('max-w-full')
    expect(caption.className).not.toContain('lg:max-w-40')
    // QA-L-3: the name wraps at every width; `project-status-filter-ui.spec.ts` measures it.
    expect(caption.className).not.toContain('truncate')
    expect(caption.className).toContain('break-words')
    expect(caption).toHaveAttribute('title', `Підтверджує ${longSeniorName}`)

    // COPY-H-5 follow-up (PR #646 fix-round 4, mutation-gate closure). The
    // caption's `data-testid` (project-status-filter-ui.spec.ts's COPY-H-5
    // test relies on it to measure this exact element's box) had zero unit
    // coverage of its own — `findByText` above resolves the element by its
    // CONTENT, never touching the testid attribute, so a mutant that empties
    // out the whole template literal (`` `project-row-${id}-status-caption`
    // `` → `` `` ``) left every existing assertion unaffected. Resolving the
    // SAME element a second way and asserting it IS the same node closes
    // that gap without duplicating the E2E test's own real-browser overlap
    // check (mutation-gate-integration-specs.md: a unit double for the
    // mutation gate to see, not a replacement for the real thing).
    expect(screen.getByTestId(`project-row-${project.id}-status-caption`)).toBe(caption)
  })

  it('DRAFT drop-project, BOTH still pending: caption names both, drop FIRST (COPY-M-1, PR #646 fix-round 2 — the senior name is the one safe to lose to truncation, since it repeats untruncated in the Синьор column)', async () => {
    const project = makeProject({
      status: 'DRAFT',
      dropId: DROP_ID,
      dropName: 'Drop One',
      seniorApprovalPending: true,
      dropApprovalPending: true,
    })
    renderProjectRow(project)

    await screen.findByTestId(`project-row-${project.id}-status-pending`)
    expect(
      screen.getByText(`Підтверджують: ${project.dropName}, ${project.seniorName}`),
    ).toBeInTheDocument()
  })

  it('COPY-M-1: DRAFT drop-project, BOTH still pending, dropName is null (old cached DTO) — falls back to generic "дропа", still drop-first', async () => {
    const project = makeProject({
      status: 'DRAFT',
      dropId: DROP_ID,
      dropName: null,
      seniorApprovalPending: true,
      dropApprovalPending: true,
    })
    renderProjectRow(project)

    await screen.findByTestId(`project-row-${project.id}-status-pending`)
    expect(screen.getByText(`Підтверджують: дропа, ${project.seniorName}`)).toBeInTheDocument()
  })

  it('SPEC-M-2 (PR #646 fix-round 1): DRAFT drop-project, drop ALREADY approved — caption names only the senior, not "и дропа"', async () => {
    const project = makeProject({
      status: 'DRAFT',
      dropId: DROP_ID,
      dropName: 'Drop One',
      seniorApprovalPending: true,
      dropApprovalPending: false,
    })
    renderProjectRow(project)

    await screen.findByTestId(`project-row-${project.id}-status-pending`)
    expect(screen.getByText(`Підтверджує ${project.seniorName}`)).toBeInTheDocument()
    expect(screen.queryByText(/^Підтверджують:/)).not.toBeInTheDocument()
  })

  it('SPEC-M-2: DRAFT drop-project, senior ALREADY approved, dropName known — caption names the drop (COPY-M-2, fix-round 2: symmetric with the "both pending" branch above — no longer drops the name), not the senior', async () => {
    const project = makeProject({
      status: 'DRAFT',
      dropId: DROP_ID,
      dropName: 'Drop One',
      seniorApprovalPending: false,
      dropApprovalPending: true,
    })
    renderProjectRow(project)

    await screen.findByTestId(`project-row-${project.id}-status-pending`)
    expect(screen.getByText(`Підтверджує ${project.dropName}`)).toBeInTheDocument()
    expect(
      screen.queryByText(new RegExp(`^Підтверджує ${project.seniorName}`)),
    ).not.toBeInTheDocument()
  })

  it('COPY-M-2 (fix-round 2): DRAFT drop-project, senior ALREADY approved, dropName masked to null (e.g. SENIOR viewer) — caption falls back to generic "дропа"', async () => {
    const project = makeProject({
      status: 'DRAFT',
      dropId: DROP_ID,
      dropName: null,
      seniorApprovalPending: false,
      dropApprovalPending: true,
    })
    renderProjectRow(project)

    await screen.findByTestId(`project-row-${project.id}-status-pending`)
    expect(screen.getByText('Підтверджує дропа')).toBeInTheDocument()
  })

  it('DRAFT drop-project, approval fields absent (old cached DTO, pre SPEC-M-2): defaults to "both still pending", drop-first order (COPY-M-1)', async () => {
    const project = makeProject({ status: 'DRAFT', dropId: DROP_ID, dropName: 'Drop One' })
    renderProjectRow(project)

    await screen.findByTestId(`project-row-${project.id}-status-pending`)
    expect(
      screen.getByText(`Підтверджують: ${project.dropName}, ${project.seniorName}`),
    ).toBeInTheDocument()
  })

  it('REJECTED: renders the "Відхилений" badge + reason text, destructive dot, opacity dimming (same treatment as archived)', async () => {
    // COPY-M-1 (PR #670 fix-round 2): was "Отклонено" (neuter/impersonal),
    // renamed to "Відхилений" (masculine, agrees with "проект") to match the
    // project detail page header badge (`ProjectStatusBadge.tsx`) — one
    // object, one name across both halves of the same click-through.
    const project = makeProject({ status: 'REJECTED', rejectionReason: 'нет бюджета на Q3' })
    renderProjectRow(project)

    const badge = await screen.findByTestId(`project-row-${project.id}-status-rejected`)
    expect(badge).toHaveTextContent('Відхилений')
    expect(badge.innerHTML).toContain('lucide-circle-x')
    const reason = screen.getByText('«нет бюджета на Q3»')
    expect(reason).toHaveAttribute('title', 'нет бюджета на Q3')
    const dot = screen.getByTestId(`project-row-${project.id}-status-dot`)
    expect(dot.className).toContain('bg-destructive/60')
    const row = screen.getByTestId(`project-row-${project.id}`)
    expect(row.className).toContain('opacity-60')
    expect(row.className).not.toContain('ring-amber-500/20')
  })

  it('UX-H-1 (PR #646 fix-round 1, mechanism switched COPY-M-9/UX-L-2(r3) fix-round 3): REJECTED with a realistic ~90-char reason — width-capped + line-clamped ONLY at lg:, status column shrinks (min-w-0)', async () => {
    // Exact class of text the designer's live repro used (Mode B comment):
    // a normal-length rejection reason, not an edge case. Before the fix
    // this blew out the status column and collapsed columns 0-2 on
    // 768/1024px — unobservable via `document.scrollWidth` (the clip
    // happens on an intermediate ancestor, not the document), which is why
    // this is pinned at the className level, not via a layout measurement
    // jsdom cannot produce anyway.
    //
    // COPY-M-9 = UX-L-2(r3) (fix-round 3): a FIXED `truncate` + `max-w-40`
    // clipped this to ~20 characters even in the full-width second row below
    // `lg:` (68px idle there) — now `line-clamp-2` + `max-w-full` at base,
    // `lg:line-clamp-1` + `lg:max-w-40` only once the column is narrow again.
    // Pinning `truncate`'s ABSENCE too: mixing `truncate` (nowrap-based) with
    // `line-clamp` (webkit-box-based) across a breakpoint leaves stale
    // `display`/`-webkit-line-clamp` active at the larger size — the exact
    // hazard this fix was written to avoid, see the component's own comment.
    const longReason =
      'Немає бюджету на Q3, повернемось до питання на початку наступного кварталу після перегляду плану'
    const project = makeProject({ status: 'REJECTED', rejectionReason: longReason })
    renderProjectRow(project)

    const reason = await screen.findByText(`«${longReason}»`)
    expect(reason.className).toContain('max-w-full')
    expect(reason.className).toContain('lg:max-w-40')
    expect(reason.className).toContain('line-clamp-2')
    expect(reason.className).toContain('lg:line-clamp-1')
    expect(reason.className).not.toContain('truncate')
    expect(reason).toHaveAttribute('title', longReason)
    // Container symmetry with column 1 (ProjectRow.tsx's own "Project info
    // column" div) — without it, a CSS grid item's default min-width: auto
    // is what let the column blow out in the first place.
    const statusColumn = screen.getByTestId(`project-row-${project.id}-status-column`)
    expect(statusColumn.className).toContain('min-w-0')
  })

  it('REJECTED with no reason on the DTO: the badge still renders, no reason paragraph', async () => {
    const project = makeProject({ status: 'REJECTED', rejectionReason: null })
    renderProjectRow(project)

    await screen.findByTestId(`project-row-${project.id}-status-rejected`)
    expect(screen.queryByText(/«.*»/)).not.toBeInTheDocument()
    expect(
      screen.queryByTestId(`project-row-${project.id}-status-reason-loading`),
    ).not.toBeInTheDocument()
  })

  /**
   * SR-L-7 (PR #646 fix-round 5, LOW — security review). manual-qa's own
   * repro needed a real prod build with a service worker to reach
   * `fetchStatus: 'paused'` (persister.ts restores a stripped snapshot,
   * `dataUpdatedAt` is forced to 0, `refetchOnMount` tries to refetch but
   * the browser is offline) — this test models that EXACT `fetchStatus`
   * value directly via the `reasonPending` prop `index.tsx` derives from it
   * (`fetchStatus !== 'idle'`), rather than reproducing the offline/PWA
   * setup live (which an E2E run cannot do either — see the task's own
   * decision on this finding).
   */
  it('SR-L-7: REJECTED + null reason + ADMIN + reasonPending — shows a loading placeholder, not silence', async () => {
    const project = makeProject({ status: 'REJECTED', rejectionReason: null })
    renderProjectRow(project, { viewerRole: 'ADMIN', reasonPending: true })

    await screen.findByTestId(`project-row-${project.id}-status-rejected`)
    // COPY-L-9 (PR #646 fix-round 6, LOW — copy review): "Загрузка <чего>…"
    // is this product's own convention for a loading placeholder (7 other
    // instances) — "Причина загружается…" was the one outlier for this
    // exact fact.
    expect(screen.getByTestId(`project-row-${project.id}-status-reason-loading`)).toHaveTextContent(
      'Завантаження причини…',
    )
    // Not the same slot as a real reason — no quoted text renders at all.
    expect(screen.queryByText(/«.*»/)).not.toBeInTheDocument()
  })

  it('SR-L-7: the loading placeholder never shows for a non-ADMIN viewer — SENIOR/DROP never receive rejectionReason at all (SR-M-5), so "loading" would be a permanent lie for them', async () => {
    const project = makeProject({ status: 'REJECTED', rejectionReason: null })
    renderProjectRow(project, { viewerRole: 'SENIOR', reasonPending: true })

    await screen.findByTestId(`project-row-${project.id}-status-rejected`)
    expect(
      screen.queryByTestId(`project-row-${project.id}-status-reason-loading`),
    ).not.toBeInTheDocument()
  })

  it('SR-L-7: a REAL reason wins over the loading placeholder even if reasonPending is still true (the refetch that just resolved is what supplied it)', async () => {
    const project = makeProject({ status: 'REJECTED', rejectionReason: 'нет бюджета на Q3' })
    renderProjectRow(project, { viewerRole: 'ADMIN', reasonPending: true })

    await screen.findByText('«нет бюджета на Q3»')
    expect(
      screen.queryByTestId(`project-row-${project.id}-status-reason-loading`),
    ).not.toBeInTheDocument()
  })

  it('ARCHIVED still wins over the other branches (mutually exclusive in practice, but the priority order is defensive)', async () => {
    const project = makeProject({ status: 'ACTIVE', archivedAt: '2026-02-01T00:00:00.000Z' })
    renderProjectRow(project)

    await screen.findByText('В архіві')
    expect(screen.queryByTestId(`project-row-${project.id}-status-pending`)).not.toBeInTheDocument()
    const row = screen.getByTestId(`project-row-${project.id}`)
    expect(row.className).toContain('opacity-60')
    const dot = screen.getByTestId(`project-row-${project.id}-status-dot`)
    expect(dot.className).toContain('bg-muted-foreground/40')
  })
})

describe('ProjectRow — Confirm/Reject actions gate (canAct, §Что сделать item 3)', () => {
  it('DRAFT + viewer IS the senior: actions render', async () => {
    const project = makeProject({ status: 'DRAFT' })
    renderProjectRow(project, { viewerRole: 'SENIOR', viewerId: SENIOR_ID })

    expect(await screen.findByTestId(`project-approval-approve-${project.id}`)).toBeInTheDocument()
    expect(screen.getByTestId(`project-approval-reject-${project.id}`)).toBeInTheDocument()
  })

  it('DRAFT + viewer IS the drop: actions render (identity check, not a SENIOR-only gate)', async () => {
    const project = makeProject({ status: 'DRAFT', dropId: DROP_ID, dropName: 'Drop One' })
    renderProjectRow(project, { viewerRole: 'DROP', viewerId: DROP_ID })

    expect(await screen.findByTestId(`project-approval-approve-${project.id}`)).toBeInTheDocument()
  })

  it('DRAFT drop-project + viewer IS the senior (not the drop): actions still render — matching EITHER id is enough, not both', async () => {
    // dropId set + viewerId matches ONLY seniorId (not dropId) — the one
    // combination that distinguishes `a === x || a === y` from a wrongly
    // AND-ed version of the same check.
    const project = makeProject({ status: 'DRAFT', dropId: DROP_ID, dropName: 'Drop One' })
    renderProjectRow(project, { viewerRole: 'SENIOR', viewerId: SENIOR_ID })

    expect(await screen.findByTestId(`project-approval-approve-${project.id}`)).toBeInTheDocument()
  })

  it("DRAFT + viewer is neither senior nor drop (e.g. ADMIN viewing someone else's draft): no actions", async () => {
    const project = makeProject({ status: 'DRAFT' })
    renderProjectRow(project, {
      viewerRole: 'ADMIN',
      viewerId: '00000000-0000-0000-0000-0000000000ff',
    })

    await screen.findByTestId(`project-row-${project.id}-status-pending`)
    expect(screen.queryByTestId(`project-approval-approve-${project.id}`)).not.toBeInTheDocument()
  })

  it('DRAFT + no viewerId supplied: no actions (defensive default)', async () => {
    const project = makeProject({ status: 'DRAFT' })
    renderProjectRow(project)

    await screen.findByTestId(`project-row-${project.id}-status-pending`)
    expect(screen.queryByTestId(`project-approval-approve-${project.id}`)).not.toBeInTheDocument()
  })

  it('ACTIVE project, viewer IS the senior: still no actions — isPending gates canAct regardless of identity', async () => {
    const project = makeProject({ status: 'ACTIVE' })
    renderProjectRow(project, { viewerRole: 'SENIOR', viewerId: SENIOR_ID })

    await screen.findByTestId(`project-row-${project.id}`)
    expect(screen.queryByTestId(`project-approval-approve-${project.id}`)).not.toBeInTheDocument()
  })

  // COPY-H-2 (PR #646 fix-round 2). Every test above either has BOTH
  // approval flags pending (the fixture default via `?? true`) or has the
  // viewer NOT be an invited approver at all — none of them puts the VIEWER
  // specifically on the "already decided, other side still owes a decision"
  // side, which is exactly the shape the old `viewerIsInvitedApprover`-only
  // gate got wrong (button stayed live for a second click that only ever
  // produced a silent 409). These two are the "Тест на оба" the review asked
  // for — one per role.
  it('COPY-H-2: senior already confirmed (their own seniorApprovalPending is false), drop still owes a decision — no actions for the senior, first-person caption instead', async () => {
    const project = makeProject({
      status: 'DRAFT',
      dropId: DROP_ID,
      dropName: 'Drop One',
      seniorApprovalPending: false,
      dropApprovalPending: true,
    })
    renderProjectRow(project, { viewerRole: 'SENIOR', viewerId: SENIOR_ID })

    await screen.findByTestId(`project-row-${project.id}-status-pending`)
    expect(screen.queryByTestId(`project-approval-approve-${project.id}`)).not.toBeInTheDocument()
    expect(screen.queryByTestId(`project-approval-reject-${project.id}`)).not.toBeInTheDocument()
    const caption = screen.getByText('Ви підтвердили. Чекаємо дропа')
    expect(caption.tagName).toBe('P')
    // The generic third-party caption ("от дропа") must NOT also be present
    // — the first-person one replaces it, not sits alongside it.
    expect(screen.queryByText('Підтверджує дропа')).not.toBeInTheDocument()
  })

  it('COPY-H-2: drop already confirmed (their own dropApprovalPending is false), senior still owes a decision — no actions for the drop, first-person caption instead', async () => {
    const project = makeProject({
      status: 'DRAFT',
      dropId: DROP_ID,
      dropName: 'Drop One',
      seniorApprovalPending: true,
      dropApprovalPending: false,
    })
    renderProjectRow(project, { viewerRole: 'DROP', viewerId: DROP_ID })

    await screen.findByTestId(`project-row-${project.id}-status-pending`)
    expect(screen.queryByTestId(`project-approval-approve-${project.id}`)).not.toBeInTheDocument()
    expect(screen.queryByTestId(`project-approval-reject-${project.id}`)).not.toBeInTheDocument()
    const caption = screen.getByText('Ви підтвердили. Чекаємо сеньйора')
    expect(caption.tagName).toBe('P')
    expect(screen.queryByText(`Підтверджує ${project.seniorName}`)).not.toBeInTheDocument()
  })
})
