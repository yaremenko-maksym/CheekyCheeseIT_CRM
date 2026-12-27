/**
 * task-pending-screen design spec §6. `PendingItemRow` is the switch on
 * `item.kind` — tested in isolation from the real action components (each
 * has its own test file: ProjectApprovalActions.test.tsx,
 * SeniorShareApprovalActions.test.tsx, cancel-pending-share.test.tsx), so
 * these tests mock them as thin stand-ins and assert WHICH one gets
 * rendered with WHICH props, plus the title/meta text this file itself
 * owns (§6.1-6.5).
 */
import { fireEvent, render as rtlRender, screen } from '@testing-library/react'
import type { RenderOptions } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PendingItem, PendingTitleKind, PendingTitleParams } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { PendingItemRow } from '../PendingItemRow'

// task-i18n-stage3e-pr4: the row reads `useLingui()`/`useLocale()`, so every
// mount goes through the provider on the SAME `i18n` singleton `loadCatalog`
// activates; assertions below are INDEPENDENT uk/en literals, not the code's
// own `i18n._()` output.
function render(ui: ReactElement, options?: RenderOptions) {
  return rtlRender(ui, { wrapper: I18nTestProvider, ...options })
}

beforeEach(async () => {
  await loadCatalog('uk')
})

const mockNavigate = vi.fn()
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
}))

vi.mock('@/components/projects/ProjectApprovalActions', () => ({
  ProjectApprovalActions: (props: { projectId: string; companyName: string }) => (
    <div data-testid="stub-project-approval-actions">
      {props.projectId}:{props.companyName}
    </div>
  ),
}))

vi.mock('@/components/pending/SeniorShareApprovalActions', () => ({
  SeniorShareApprovalActions: (props: { scope: string; id: string }) => (
    <div data-testid="stub-senior-share-approval-actions">
      {props.scope}:{props.id}
    </div>
  ),
}))

vi.mock('@/components/pending-share/cancel-pending-share', () => ({
  CancelPendingShareButton: (props: { scope: string; id: string; pendingPercent: number }) => (
    <div data-testid="stub-cancel-pending-share">
      {props.scope}:{props.id}:{props.pendingPercent}
    </div>
  ),
}))

// SR-L-3 (PR #667 fix-round 2): `pendingItemSchema` is now a
// `z.discriminatedUnion('kind', ...)` — `Partial<PendingItem>` (a union)
// distributes over the three variants and rejects an override object that
// mixes fields from more than one (e.g. `{ kind: 'SHARE_APPROVAL',
// pendingPercent: 30 }` alone). This fixture helper deliberately stays
// permissive (every field from every variant, all optional) and the
// returned object is cast at the end — it is a test double for "some
// PendingItem shape", not a compile-time proof that every combination of
// overrides is a valid PendingItem (the real schema tests, pending.spec.ts,
// own that job).
interface ItemOverrides {
  kind?: PendingItem['kind']
  subjectType?: PendingItem['subjectType']
  subjectId?: string
  titleKind?: PendingTitleKind
  titleParams?: PendingTitleParams
  proposedBy?: string | null
  /** `| undefined` explicitly (the project runs `exactOptionalPropertyTypes`):
   * one case below passes the KEY with an undefined VALUE, which is a shape
   * the row has to survive and a different one from omitting the key. */
  waitingFor?: string[] | undefined
  createdAt?: string
  actions?: PendingItem['actions']
  link?: string
  approvalId?: string
  viewerSharePercent?: number | null
  seniorName?: string | null
  currentPercent?: number
  pendingPercent?: number
}

// Each kind's own default title kind — a share row defaults to the plain
// «default share» title, a contract to the contract title; tests that care
// about a specific wording pass `titleKind`/`titleParams` explicitly.
const DEFAULT_TITLE_KIND: Record<string, PendingTitleKind> = {
  PROJECT_APPROVAL: 'PROJECT_APPROVAL',
  SHARE_APPROVAL: 'SHARE_BASE_MINE',
  CONTRACT_TO_SIGN: 'CONTRACT',
}

function item(overrides: ItemOverrides): PendingItem {
  return {
    kind: 'PROJECT_APPROVAL',
    subjectType: 'PROJECT',
    subjectId: 'subj-1',
    titleKind: DEFAULT_TITLE_KIND[overrides.kind ?? 'PROJECT_APPROVAL'] ?? 'PROJECT_APPROVAL',
    titleParams: { projectName: 'Acme Corp' },
    createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(), // ~3 days ago
    actions: ['approve', 'reject', 'open'],
    link: '/projects/subj-1',
    approvalId: '00000000-0000-4000-8000-0000000000a1',
    viewerSharePercent: null,
    seniorName: null,
    ...overrides,
  } as unknown as PendingItem
}

/** The shape of a row this bundle cannot title: no `titleKind` at all (what
 * COPY-L-6's degraded unknown-kind row carries). */
function noTitleItem(overrides: ItemOverrides): PendingItem {
  const { titleKind: _k, titleParams: _p, ...rest } = item(overrides)
  return rest as unknown as PendingItem
}

/**
 * COPY-M-5 (fix-round 3): the meta is no longer one flat `<p>` — a
 * `proposedByMe` share row renders TWO lines, and the segments that must not
 * break mid-phrase («26% → запропоновано 30%», «1 день тому») sit in their own
 * `whitespace-nowrap` spans. RTL's `getByText` reads only an element's DIRECT
 * text children, so a per-line regex would silently stop matching once the
 * text moved into spans — this reads the whole meta block instead.
 */
function metaText(subjectId = 'subj-1'): string {
  return screen.getByTestId(`pending-item-meta-${subjectId}`).textContent ?? ''
}

function metaLines(subjectId = 'subj-1'): string[] {
  return Array.from(screen.getByTestId(`pending-item-meta-${subjectId}`).querySelectorAll('p')).map(
    (p) => (p.textContent ?? '').replace(/\s+/g, ' ').trim(),
  )
}

describe('PendingItemRow — PROJECT_APPROVAL', () => {
  it('mine: title + "Пропонує X · давность", renders ProjectApprovalActions', () => {
    render(
      <PendingItemRow
        item={item({ proposedBy: 'Олексій Коваленко' })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByText('Acme Corp')).toBeInTheDocument()
    // COPY-H-1: present tense — `proposedBy` is a displayName with no
    // gender attached, and «Предложил Ірина Савенко» is wrong for half the
    // names the field can hold. Same form #648 settled on («Подтверждает X»).
    expect(metaText()).toMatch(/^Пропонує Олексій Коваленко ·/)
    expect(screen.getByTestId('stub-project-approval-actions')).toHaveTextContent(
      'subj-1:Acme Corp',
    )
  })

  it('mine, no proposedBy (fail-safe): renders only давность, no "Пропонує"', () => {
    // `exactOptionalPropertyTypes` rejects `{ proposedBy: undefined }` (an
    // explicit undefined value differs from the key being absent) —
    // destructuring it off is what actually omits the key.
    const { proposedBy: _unused, ...withoutProposedBy } = item({})
    render(<PendingItemRow item={withoutProposedBy} zone="mine" onActed={vi.fn()} />)
    expect(metaText()).not.toMatch(/Пропонує/)
    expect(metaText()).toMatch(/тому$/)
  })

  it('proposedByMe: "Чекаємо: X · давность", renders only Відкрити (no revoke endpoint for a project draft)', () => {
    render(
      <PendingItemRow
        item={item({ waitingFor: ['Ірина Савенко'], actions: ['open'] })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    expect(metaText()).toMatch(/^Чекаємо: Ірина Савенко ·/)
    expect(screen.queryByTestId('stub-project-approval-actions')).not.toBeInTheDocument()
    expect(screen.getByTestId(`pending-item-open-subj-1`)).toBeInTheDocument()
  })

  it('actions missing approve/reject falls back to Відкрити-only, even in `mine`', () => {
    render(<PendingItemRow item={item({ actions: ['open'] })} zone="mine" onActed={vi.fn()} />)
    expect(screen.queryByTestId('stub-project-approval-actions')).not.toBeInTheDocument()
    expect(screen.getByTestId('pending-item-open-subj-1')).toBeInTheDocument()
  })

  it('proposedByMe with no waitingFor at all (defensive — should not happen): давность only, no "Чекаємо:"', () => {
    render(
      <PendingItemRow item={item({ actions: ['open'] })} zone="proposedByMe" onActed={vi.fn()} />,
    )
    expect(metaText()).not.toMatch(/Чекаємо:/)
    // Positive half: the line still EXISTS and carries the давность. Without
    // this, an empty meta would satisfy the negative above just as well.
    expect(metaLines()).toEqual([expect.stringMatching(/^.+тому$/)])
  })

  it('multiple names in waitingFor are joined with ", " — not concatenated bare', () => {
    render(
      <PendingItemRow
        item={item({ waitingFor: ['Ірина Савенко', 'Олексій Коваленко'], actions: ['open'] })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    expect(metaText()).toMatch(/^Чекаємо: Ірина Савенко, Олексій Коваленко ·/)
  })

  it('has approve but not reject: still falls back to Відкрити-only (both are required, not either)', () => {
    render(
      <PendingItemRow
        item={item({ actions: ['approve', 'open'] })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.queryByTestId('stub-project-approval-actions')).not.toBeInTheDocument()
    expect(screen.getByTestId('pending-item-open-subj-1')).toBeInTheDocument()
  })

  it('has BOTH approve and reject but is in the WRONG zone (proposedByMe): still falls back to Відкрити-only', () => {
    // Complements the "approve but not reject" case above — together they
    // pin BOTH `&&` links of `zone==='mine' && has('approve') && has('reject')`
    // against being widened to `||` at either position.
    render(
      <PendingItemRow
        item={item({ actions: ['approve', 'reject', 'open'] })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    expect(screen.queryByTestId('stub-project-approval-actions')).not.toBeInTheDocument()
    expect(screen.getByTestId('pending-item-open-subj-1')).toBeInTheDocument()
  })
})

describe('PendingItemRow — SHARE_APPROVAL', () => {
  it('mine, with currentPercent: "Зараз X% → пропонують Y% · давность", renders SeniorShareApprovalActions', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          titleKind: 'SHARE_BASE_MINE',
          currentPercent: 26,
          pendingPercent: 30,
          subjectType: 'USER',
        })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    // COPY-M-3: «пропонують» stays in `mine` — there somebody really is
    // proposing something TO the reader (the wording `PendingBaseShareBanner`
    // already uses).
    expect(metaText()).toMatch(/^Зараз 26% → пропонують 30% ·/)
    expect(screen.getByTestId('stub-senior-share-approval-actions')).toHaveTextContent(
      'user:subj-1',
    )
  })

  it('mine, currentPercent absent (defensive): "Пропонують Y% · давность", no "Зараз … →"', () => {
    const shareItem = item({
      kind: 'SHARE_APPROVAL',
      pendingPercent: 30,
    }) as Extract<PendingItem, { kind: 'SHARE_APPROVAL' }>
    const { currentPercent: _unused, ...withoutCurrentPercent } = shareItem
    render(
      <PendingItemRow
        item={withoutCurrentPercent as unknown as PendingItem}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(metaText()).toMatch(/^Пропонують 30% ·/)
    expect(metaText()).not.toMatch(/Зараз/)
  })

  it('subjectType PROJECT maps to scope="project"', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          pendingPercent: 30,
          subjectType: 'PROJECT',
        })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByTestId('stub-senior-share-approval-actions')).toHaveTextContent(
      'project:subj-1',
    )
  })

  it('proposedByMe: two lines — "Зараз X% → запропоновано Y%" then "Чекаємо: NAME · давность" — renders CancelPendingShareButton with the resolved percent', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          currentPercent: 26,
          pendingPercent: 30,
          waitingFor: ['Олексій Коваленко'],
          actions: ['cancel'],
        })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    // COPY-M-3: the ADMIN reading this zone proposed it himself — «пропонують»
    // spoke about his own action in an impersonal third person.
    // COPY-M-5: and it is two lines now, which is what keeps the longest
    // string on the screen from breaking mid-phrase at 320px.
    expect(metaLines()).toEqual([
      'Зараз 26% → запропоновано 30%',
      expect.stringMatching(/^Чекаємо: Олексій Коваленко · .+тому$/),
    ])
    expect(screen.getByTestId('stub-cancel-pending-share')).toHaveTextContent('project:subj-1:30')
  })

  it('proposedByMe with no waitingFor at all (defensive): "Зараз X% → пропонують Y% · давность", no "чекаємо:" segment', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          currentPercent: 26,
          pendingPercent: 30,
          actions: ['cancel'],
        })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    // COPY-M-8 (fix-round 4): with «Чекаємо: …» gone there are two segments
    // left, not three — and two segments share ONE line, exactly as the
    // neighbouring row in the same zone prints them. The two-line split
    // (COPY-M-5) exists to keep a THREE-segment meta from breaking
    // mid-phrase, not to give давность a line of its own.
    expect(metaText()).not.toMatch(/чекаємо:|Чекаємо:/)
    expect(metaLines()).toEqual([expect.stringMatching(/^Зараз 26% → запропоновано 30% · .+тому$/)])
  })

  // COPY-L-6 (fix-round 4) widened the row's input type to include a
  // degraded `kind: 'UNKNOWN'` item, which carries NO `waitingFor` key at
  // all — hence the `'waitingFor' in item &&` guard. These two pin the other
  // two shapes the field can arrive in, which the guard must treat as "no
  // one is waiting" rather than as "print an empty list".
  it('an EMPTY waitingFor prints no «Чекаємо:» segment — a label with nothing after it is worse than no label', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          subjectType: 'PROJECT',
          currentPercent: 26,
          pendingPercent: 30,
          waitingFor: [],
          actions: ['cancel'],
        })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    expect(metaText()).not.toMatch(/Чекаємо/)
    expect(metaLines()).toEqual([expect.stringMatching(/^Зараз 26% → запропоновано 30% · .+тому$/)])
  })

  it('a waitingFor key present but undefined renders the row instead of crashing it', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          subjectType: 'PROJECT',
          currentPercent: 26,
          pendingPercent: 30,
          waitingFor: undefined,
          actions: ['cancel'],
        })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    expect(metaText()).not.toMatch(/Чекаємо/)
    expect(metaLines()).toEqual([expect.stringMatching(/^Зараз 26% → запропоновано 30% · .+тому$/)])
  })

  it('multiple names in waitingFor are joined with ", "', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          pendingPercent: 30,
          waitingFor: ['Олексій Коваленко', 'Ірина Савенко'],
          actions: ['cancel'],
        })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    expect(metaText()).toMatch(/Чекаємо: Олексій Коваленко, Ірина Савенко ·/)
  })

  it('zone "mine" never enters the proposedByMe branch, even when waitingFor happens to be set', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          pendingPercent: 30,
          waitingFor: ['Should be ignored in mine'],
        })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(metaText()).not.toMatch(/чекаємо:|Чекаємо:/)
    expect(metaText()).toMatch(/^Пропонують 30% ·/)
  })

  it('has approve but not reject: still falls back to Відкрити-only', () => {
    render(
      <PendingItemRow
        item={item({ kind: 'SHARE_APPROVAL', pendingPercent: 30, actions: ['approve', 'open'] })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.queryByTestId('stub-senior-share-approval-actions')).not.toBeInTheDocument()
    expect(screen.getByTestId('pending-item-open-subj-1')).toBeInTheDocument()
  })

  it('has BOTH approve and reject but is in the WRONG zone (proposedByMe): still falls back to Відкрити-only', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          pendingPercent: 30,
          actions: ['approve', 'reject', 'open'],
        })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    expect(screen.queryByTestId('stub-senior-share-approval-actions')).not.toBeInTheDocument()
    expect(screen.getByTestId('pending-item-open-subj-1')).toBeInTheDocument()
  })

  it('has cancel but is in the WRONG zone (mine): falls back to Відкрити-only, does not render CancelPendingShareButton', () => {
    render(
      <PendingItemRow
        item={item({ kind: 'SHARE_APPROVAL', pendingPercent: 30, actions: ['cancel', 'open'] })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.queryByTestId('stub-cancel-pending-share')).not.toBeInTheDocument()
    expect(screen.getByTestId('pending-item-open-subj-1')).toBeInTheDocument()
  })
})

describe('PendingItemRow — CONTRACT_TO_SIGN', () => {
  it('title + "Готовий до підписання" badge as SEPARATE flex items, meta is давность only, single primary Відкрити, no approve/reject', () => {
    render(
      <PendingItemRow
        item={item({ kind: 'CONTRACT_TO_SIGN', titleKind: 'CONTRACT', actions: ['open'] })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByText('Ваш контракт')).toBeInTheDocument()
    expect(screen.getByText('Ваш контракт')).toHaveAttribute('title', 'Ваш контракт')
    // COPY-M-2: same capitalisation as the same status in `ContractTab`
    // («Готовий до підписання») — one status, one spelling.
    expect(screen.getByText('Готовий до підписання')).toBeInTheDocument()
    expect(metaText()).not.toMatch(/Пропонує/)
    expect(screen.getByTestId('pending-item-open-subj-1')).toBeInTheDocument()
    expect(screen.queryByTestId('stub-project-approval-actions')).not.toBeInTheDocument()
  })

  it('meta is давность ONLY — never enters the SHARE_APPROVAL "Пропонують X%" branch', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'CONTRACT_TO_SIGN',
          titleKind: 'CONTRACT',
          actions: ['open'],
          createdAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
        })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(metaText()).toBe('5 хвилин тому')
    expect(metaText()).not.toMatch(/Пропонують/)
  })

  it('neither PROJECT_APPROVAL nor SHARE_APPROVAL ever shows the CONTRACT_TO_SIGN "Готовий до підписання" badge', () => {
    const { unmount } = render(<PendingItemRow item={item({})} zone="mine" onActed={vi.fn()} />)
    expect(screen.queryByText('Готовий до підписання')).not.toBeInTheDocument()
    unmount()

    render(
      <PendingItemRow
        item={item({ kind: 'SHARE_APPROVAL', pendingPercent: 30 })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.queryByText('Готовий до підписання')).not.toBeInTheDocument()
  })
})

describe('PendingItemRow — OpenLink (Відкрити) navigation', () => {
  afterEach(() => {
    mockNavigate.mockReset()
  })

  it('clicking Відкрити navigates to item.link via the typed router', () => {
    render(
      <PendingItemRow
        item={item({ waitingFor: ['Ірина Савенко'], actions: ['open'] })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByTestId('pending-item-open-subj-1'))
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/projects/subj-1' })
  })

  it('when navigate() throws (item.link is server data, not a route literal the router validated), falls back to a hard navigation', () => {
    const assignSpy = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
    mockNavigate.mockImplementation(() => {
      throw new Error('not a route this build knows about')
    })
    render(
      <PendingItemRow
        item={item({ waitingFor: ['Ірина Савенко'], actions: ['open'] })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByTestId('pending-item-open-subj-1'))
    expect(assignSpy).toHaveBeenCalledWith('/projects/subj-1')
    assignSpy.mockRestore()
  })

  it('CONTRACT_TO_SIGN renders Відкрити as the PRIMARY (filled) button; every other kind renders it secondary (ghost)', () => {
    const { unmount } = render(
      <PendingItemRow
        item={item({ kind: 'CONTRACT_TO_SIGN', actions: ['open'] })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByTestId('pending-item-open-subj-1')).toHaveClass('bg-primary')
    unmount()

    render(
      <PendingItemRow
        item={item({ waitingFor: ['X'], actions: ['open'] })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByTestId('pending-item-open-subj-1')).not.toHaveClass('bg-primary')
  })
})

describe('PendingItemRow — fmtRelative fallback', () => {
  it('an unparsable createdAt renders the raw string instead of "Invalid Date" or crashing', () => {
    render(
      <PendingItemRow
        item={item({ createdAt: 'not-a-real-date' })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByText(/not-a-real-date$/)).toBeInTheDocument()
  })

  it('a valid createdAt renders in UKRAINIAN with the "ago" suffix', () => {
    // `Intl.RelativeTimeFormat('uk-UA')`, verified directly: -5 minutes is
    // "5 хвилин тому"; the same instant is "5 minutes ago" in `en`.
    render(
      <PendingItemRow
        item={item({ createdAt: new Date(Date.now() - 5 * 60 * 1000).toISOString() })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByText(/5 хвилин тому$/)).toBeInTheDocument()
  })

  it('the same createdAt renders in ENGLISH once the active locale is en (no date-fns/ru left)', async () => {
    await loadCatalog('en')
    render(
      <PendingItemRow
        item={item({ createdAt: new Date(Date.now() - 5 * 60 * 1000).toISOString() })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByText(/5 minutes ago$/)).toBeInTheDocument()
  })
})

// task-i18n-stage3e-pr4 (K-docs): the four wordings of the share phrase are ONE
// ICU `select`; each variant × each language, with independent literals. The
// percentages 1/2/5 are plain placeholders — a `%` figure takes no plural form.
describe('PendingItemRow — share phrase: four variants × uk/en', () => {
  const CASES: Array<[string, 'mine' | 'proposedByMe', number | undefined, string, string]> = [
    ['mine + current', 'mine', 1, 'Зараз 1% → пропонують 2%', 'Now 1% → they propose 2%'],
    ['mine, no current', 'mine', undefined, 'Пропонують 2%', 'They propose 2%'],
    [
      'proposedByMe + current',
      'proposedByMe',
      5,
      'Зараз 5% → запропоновано 2%',
      'Now 5% → proposed 2%',
    ],
    ['proposedByMe, no current', 'proposedByMe', undefined, 'Запропоновано 2%', 'Proposed 2%'],
  ]
  for (const [name, zone, currentPercent, uk, en] of CASES) {
    for (const [locale, expected] of [
      ['uk', uk],
      ['en', en],
    ] as const) {
      it(`${locale}: ${name} → «${expected}»`, async () => {
        await loadCatalog(locale)
        render(
          <PendingItemRow
            item={item({
              kind: 'SHARE_APPROVAL',
              subjectType: 'USER',
              pendingPercent: 2,
              ...(currentPercent !== undefined ? { currentPercent } : {}),
              actions: ['approve', 'reject', 'cancel'],
            })}
            zone={zone}
            onActed={vi.fn()}
          />,
        )
        expect(screen.getByText(expected)).toBeInTheDocument()
      })
    }
  }
})

describe('PendingItemRow — M-14 / H-4 copy in both languages', () => {
  it('uk + en: an unknown share names the next step, never a bare «refresh»', async () => {
    const mine = item({ kind: 'PROJECT_APPROVAL', viewerSharePercent: null, actions: ['open'] })
    const { unmount } = render(<PendingItemRow item={mine} zone="mine" onActed={vi.fn()} />)
    expect(
      screen.getByText('Частка не прийшла із сервера. Не підтверджуйте наосліп — запитайте адміна'),
    ).toBeInTheDocument()
    unmount()
    await loadCatalog('en')
    render(<PendingItemRow item={mine} zone="mine" onActed={vi.fn()} />)
    expect(
      screen.getByText(
        'Your share didn’t arrive from the server. Don’t confirm blindly — ask an admin',
      ),
    ).toBeInTheDocument()
  })

  it('uk + en: the contract status is the ONE canon from the documents hub', async () => {
    const contract = item({ kind: 'CONTRACT_TO_SIGN', titleKind: 'CONTRACT', actions: ['open'] })
    const { unmount } = render(<PendingItemRow item={contract} zone="mine" onActed={vi.fn()} />)
    expect(screen.getByText('Готовий до підписання')).toBeInTheDocument()
    unmount()
    await loadCatalog('en')
    render(<PendingItemRow item={contract} zone="mine" onActed={vi.fn()} />)
    expect(screen.getByText('Ready to sign')).toBeInTheDocument()
  })

  it('en: waiting-for, proposes, and the untitled-row fallback read as English', async () => {
    await loadCatalog('en')
    render(
      <PendingItemRow
        item={noTitleItem({ waitingFor: ['Iryna'], actions: ['open'] })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByText('Action required')).toBeInTheDocument()
    expect(screen.getByText('Waiting for: Iryna')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument()
  })
})

describe('PendingItemRow — AC6: unknown kind never crashes', () => {
  it('renders a generic row (title or fallback text, давность, Відкрити if offered) instead of throwing', () => {
    const weirdItem = {
      ...item({ actions: ['open'] }),
      kind: 'SOMETHING_NEW',
    } as unknown as PendingItem
    expect(() =>
      render(<PendingItemRow item={weirdItem} zone="mine" onActed={vi.fn()} />),
    ).not.toThrow()
    expect(screen.getByTestId('pending-item-open-subj-1')).toBeInTheDocument()
    // An unrecognized kind never gets the CONTRACT_TO_SIGN branch's PRIMARY
    // (filled) button — only CONTRACT_TO_SIGN itself is `primary`.
    expect(screen.getByTestId('pending-item-open-subj-1')).not.toHaveClass('bg-primary')
  })

  it.each([
    ['uk', 'Оновіть сторінку, щоб побачити подробиці.'],
    ['en', 'Refresh the page to see the details.'],
  ] as const)('%s: an unknown kind says what to do next (backlog 199)', async (locale, hint) => {
    await loadCatalog(locale)
    const weirdItem = { ...item({ actions: ['open'] }), kind: 'UNKNOWN' } as unknown as PendingItem
    render(<PendingItemRow item={weirdItem} zone="mine" onActed={vi.fn()} />)
    expect(screen.getByText(hint)).toBeInTheDocument()
  })

  it('a contract row carries no refresh hint', () => {
    const contract = item({ kind: 'CONTRACT_TO_SIGN', titleKind: 'CONTRACT', actions: ['open'] })
    render(<PendingItemRow item={contract} zone="mine" onActed={vi.fn()} />)
    expect(screen.queryByText('Оновіть сторінку, щоб побачити подробиці.')).not.toBeInTheDocument()
  })

  it('unknown kind with no actions renders no action at all (does not guess)', () => {
    const weirdItem = {
      ...item({ actions: [] }),
      kind: 'SOMETHING_NEW',
    } as unknown as PendingItem
    render(<PendingItemRow item={weirdItem} zone="mine" onActed={vi.fn()} />)
    expect(screen.queryByTestId('pending-item-open-subj-1')).not.toBeInTheDocument()
  })
})

describe('PendingItemRow — row wrapper: shared base classes, zone-specific classes, tabIndex', () => {
  it('mine zone: base layout classes present AND the mine-specific border/bg classes (not just "no amber")', () => {
    render(<PendingItemRow item={item({})} zone="mine" onActed={vi.fn()} />)
    const row = screen.getByTestId('pending-item-row-PROJECT_APPROVAL-subj-1')
    expect(row).toHaveClass('flex', 'rounded-md', 'border')
    expect(row).toHaveClass('border-border/40', 'bg-muted/20')
  })

  it('the row itself is tabIndex=-1 (focusable programmatically, not in the Tab order — design spec §12)', () => {
    render(<PendingItemRow item={item({})} zone="mine" onActed={vi.fn()} />)
    expect(screen.getByTestId('pending-item-row-PROJECT_APPROVAL-subj-1')).toHaveAttribute(
      'tabindex',
      '-1',
    )
  })
})

describe('PendingItemRow — COPY-M-3: «запропоновано» also covers the defensive no-currentPercent shape', () => {
  it('proposedByMe without currentPercent: «Запропоновано Y%», never the `mine` form «Пропонують Y%»', () => {
    const shareItem = item({
      kind: 'SHARE_APPROVAL',
      subjectType: 'PROJECT',
      pendingPercent: 30,
      waitingFor: ['Олексій Коваленко'],
      actions: ['cancel'],
    }) as Extract<PendingItem, { kind: 'SHARE_APPROVAL' }>
    const { currentPercent: _unused, ...withoutCurrentPercent } = shareItem
    render(
      <PendingItemRow
        item={withoutCurrentPercent as unknown as PendingItem}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    expect(metaLines()).toEqual([
      'Запропоновано 30%',
      expect.stringMatching(/^Чекаємо: Олексій Коваленко · .+тому$/),
    ])
    expect(metaText()).not.toMatch(/Пропонують/)
  })
})

describe('PendingItemRow — COPY-M-4: a USER-scope share in `proposedByMe` does not repeat the name', () => {
  it('drops the «Чекаємо: …» segment — the title already names the senior («Частка за замовчуванням — Ім’я»)', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          subjectType: 'USER',
          titleKind: 'SHARE_BASE_OTHER',
          titleParams: { seniorName: 'Олексій Коваленко' },
          currentPercent: 26,
          pendingPercent: 30,
          waitingFor: ['Олексій Коваленко'],
          actions: ['cancel'],
        })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByText('Частка за замовчуванням — Олексій Коваленко')).toBeInTheDocument()
    expect(metaText()).not.toMatch(/Чекаємо/)
    // UX-M-1: the title is truncated on one line from 640px — the native
    // tooltip carries the full string so the senior's name stays reachable.
    expect(screen.getByText('Частка за замовчуванням — Олексій Коваленко')).toHaveAttribute(
      'title',
      'Частка за замовчуванням — Олексій Коваленко',
    )
    // COPY-M-8 (fix-round 4): and what is left collapses back onto ONE line —
    // dropping «Чекаємо» left two segments, and a third text line for the
    // relative time alone weighed a timestamp the same as the percentages.
    expect(metaLines()).toEqual([expect.stringMatching(/^Зараз 26% → запропоновано 30% · .+тому$/)])
  })

  it('a PROJECT-scope share in the same zone DOES keep «Чекаємо: …» — nothing else names the approver there', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          subjectType: 'PROJECT',
          titleKind: 'SHARE_PROJECT',
          titleParams: { projectName: 'TechFlow' },
          currentPercent: 26,
          pendingPercent: 30,
          waitingFor: ['Олексій Коваленко'],
          actions: ['cancel'],
        })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    expect(metaText()).toMatch(/Чекаємо: Олексій Коваленко/)
  })

  it('a USER-scope share in `mine` is untouched — that zone never printed «Чекаємо» at all', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          subjectType: 'USER',
          titleKind: 'SHARE_BASE_MINE',
          currentPercent: 26,
          pendingPercent: 30,
          actions: ['approve', 'reject'],
        })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(metaLines()).toEqual([expect.stringMatching(/^Зараз 26% → пропонують 30% · .+тому$/)])
  })
})

describe('PendingItemRow — COPY-M-5: the segments that must not break mid-phrase', () => {
  it('wraps the relative-time segment in whitespace-nowrap («щойно» broke across lines at 320px)', () => {
    render(<PendingItemRow item={item({ proposedBy: 'Maksym' })} zone="mine" onActed={vi.fn()} />)

    // The phrase is its own element precisely so that it can carry the class
    // — `getByText` lands on that element, not on the paragraph around it.
    expect(screen.getByText('3 дні тому')).toHaveClass('whitespace-nowrap')
  })

  it('wraps the «X% → Y%» pair too — the other break point on the longest row of the screen', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          subjectType: 'PROJECT',
          currentPercent: 26,
          pendingPercent: 30,
          waitingFor: ['Олексій Коваленко'],
          actions: ['cancel'],
        })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )

    expect(screen.getByText('Зараз 26% → запропоновано 30%')).toHaveClass('whitespace-nowrap')
  })

  it('the `mine` «X% → Y%» pair is nowrapped too — same phrase, same rule, other zone', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          subjectType: 'USER',
          currentPercent: 26,
          pendingPercent: 30,
        })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )

    expect(screen.getByText('Зараз 26% → пропонують 30%')).toHaveClass('whitespace-nowrap')
  })

  it('the name in «Чекаємо: …» is NOT nowrapped — a long list of names still has to wrap somewhere', () => {
    render(
      <PendingItemRow
        item={item({
          waitingFor: ['Ірина Савенко', 'Олексій Коваленко'],
          actions: ['open'],
        })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )

    expect(screen.getByText('Чекаємо: Ірина Савенко, Олексій Коваленко')).not.toHaveClass(
      'whitespace-nowrap',
    )
  })
})

describe('PendingItemRow — COPY-L-4: an unknown kind never renders a mute row', () => {
  it('falls back to «Запит на дію» when the row carries no title kind', () => {
    render(
      <PendingItemRow
        item={noTitleItem({ kind: 'SOMETHING_NEW' as PendingItem['kind'], actions: ['open'] })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByText('Запит на дію')).toBeInTheDocument()
  })

  it('the fallback is a fallback, not a replacement — a row WITH a title kind renders its catalog title', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          titleKind: 'SHARE_PROJECT',
          titleParams: { projectName: 'TechFlow' },
          subjectType: 'PROJECT',
          currentPercent: 26,
          pendingPercent: 30,
        })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByText('Частка за проєктом «TechFlow»')).toBeInTheDocument()
    expect(screen.queryByText('Запит на дію')).not.toBeInTheDocument()
  })
})

describe('PendingItemRow — i18n server-text PR1: the title is rendered from kind + params in the viewer locale', () => {
  const shareBaseOther = item({
    kind: 'SHARE_APPROVAL',
    subjectType: 'USER',
    titleKind: 'SHARE_BASE_OTHER',
    titleParams: { seniorName: 'Олексій' },
    currentPercent: 26,
    pendingPercent: 30,
    actions: ['cancel'],
  })

  it('uk: SHARE_BASE_OTHER reads «Частка за замовчуванням — Олексій» (the name is substituted, nominative, untouched)', () => {
    render(<PendingItemRow item={shareBaseOther} zone="proposedByMe" onActed={vi.fn()} />)
    expect(screen.getByText('Частка за замовчуванням — Олексій')).toBeInTheDocument()
  })

  it('en: the same row reads «Default share — Олексій» — a second original, not the uk text', async () => {
    await loadCatalog('en')
    render(<PendingItemRow item={shareBaseOther} zone="proposedByMe" onActed={vi.fn()} />)
    expect(screen.getByText('Default share — Олексій')).toBeInTheDocument()
  })

  it('en: the contract and project-approval titles read in English too', async () => {
    await loadCatalog('en')
    const { unmount } = render(
      <PendingItemRow
        item={item({ kind: 'CONTRACT_TO_SIGN', titleKind: 'CONTRACT', actions: ['open'] })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByText('Your contract')).toBeInTheDocument()
    unmount()
    render(<PendingItemRow item={item({})} zone="mine" onActed={vi.fn()} />)
    expect(screen.getByText('Acme Corp')).toBeInTheDocument()
  })

  it('PROJECT_APPROVAL hands the project name from titleParams — not a composed title — to the approval actions', () => {
    render(
      <PendingItemRow
        item={item({ titleParams: { projectName: 'TechFlow Solutions' } })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByTestId('stub-project-approval-actions')).toHaveTextContent(
      'subj-1:TechFlow Solutions',
    )
  })

  it('uk: an unknown proposer (proposedBy: null) renders the localized «Невідомо», never the old Russian placeholder', () => {
    render(<PendingItemRow item={item({ proposedBy: null })} zone="mine" onActed={vi.fn()} />)
    expect(metaText()).toMatch(/^Пропонує Невідомо ·/)
    expect(metaText()).not.toMatch(/Неизвестно/)
  })

  it('en: an unknown proposer reads «Proposed by Unknown»', async () => {
    await loadCatalog('en')
    render(<PendingItemRow item={item({ proposedBy: null })} zone="mine" onActed={vi.fn()} />)
    expect(metaText()).toMatch(/^Proposed by Unknown ·/)
  })
})

describe('PendingItemRow — UX-H-1: the share line on a PROJECT_APPROVAL row of `mine`', () => {
  it('DROP sees their share and who they would work under — the one number needed to answer «да» here', () => {
    render(
      <PendingItemRow
        item={item({
          proposedBy: 'Maksym Yaremenko',
          viewerSharePercent: 9,
          seniorName: 'Oleksiy Kovalenko',
        })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    // Verbatim the widget's own line (PendingProjectApprovalsPanel) — the
    // two surfaces are one click apart, so one wording, not two.
    expect(screen.getByText(/^Ваша частка: 9% · сеньйор: Oleksiy Kovalenko$/)).toBeInTheDocument()
  })

  it('SENIOR sees the percent without a «сеньйор:» tail — they are the senior', () => {
    render(
      <PendingItemRow
        item={item({ proposedBy: 'Maksym Yaremenko', viewerSharePercent: 12, seniorName: null })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByText('Ваша частка: 12%')).toBeInTheDocument()
    expect(screen.queryByText(/сеньйор:/)).not.toBeInTheDocument()
  })

  it('COPY-M-12: an unknown share says so — the same whole sentence the widget shows, never silence next to a «Подтвердить»', () => {
    render(
      <PendingItemRow
        item={item({ proposedBy: 'Maksym Yaremenko', viewerSharePercent: null })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    // Verbatim `PendingProjectApprovalsPanel`'s own `else` branch: these are
    // literally the same rows (the widget is `mine` filtered to
    // PROJECT_APPROVAL), so a DROP must not read «Доля неизвестна» on the
    // dashboard and nothing at all one click away, with the same
    // «Подтвердить» under both.
    expect(
      screen.getByText('Частка не прийшла із сервера. Не підтверджуйте наосліп — запитайте адміна'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Ваша частка/)).not.toBeInTheDocument()
  })

  it('the observer zone never shows it — the widget never did either', () => {
    render(
      <PendingItemRow
        item={item({ viewerSharePercent: 12, seniorName: 'Oleksiy Kovalenko', actions: ['open'] })}
        zone="proposedByMe"
        onActed={vi.fn()}
      />,
    )
    expect(screen.queryByText(/Ваша частка/)).not.toBeInTheDocument()
  })

  it('a SHARE_APPROVAL row never shows it — there the percent IS the decision, not context for one', () => {
    render(
      <PendingItemRow
        item={item({
          kind: 'SHARE_APPROVAL',
          subjectType: 'PROJECT',
          currentPercent: 26,
          pendingPercent: 30,
          viewerSharePercent: 12,
        })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.queryByText(/Ваша частка/)).not.toBeInTheDocument()
  })

  it('0% is a real answer and must be shown, not swallowed as falsy', () => {
    render(
      <PendingItemRow
        item={item({ proposedBy: 'Maksym Yaremenko', viewerSharePercent: 0 })}
        zone="mine"
        onActed={vi.fn()}
      />,
    )
    expect(screen.getByText('Ваша частка: 0%')).toBeInTheDocument()
  })
})
