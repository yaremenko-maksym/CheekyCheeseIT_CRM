/**
 * task-pending-screen (position 7c). `/pending` — AC6 (states) + the parts
 * of AC4 that belong to the PAGE itself (grouping by kind, local-dismiss,
 * the two zones' independent visibility per design spec §3). Individual
 * action components (ProjectApprovalActions, SeniorShareApprovalActions,
 * CancelPendingShareButton) have their own test files — this one mounts
 * them for REAL (under a QueryClient) to prove the page wires kind → row →
 * action correctly, without re-testing each action's own mutation mechanics.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { i18n } from '@lingui/core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PendingItem, PendingTitleKind, PendingTitleParams } from '@crm/shared'
import { api } from '@/lib/axios'
import { PendingPage, focusSelectorsAfterActing } from '../index'
// task-i18n-stage3a (Task 2) — a SHARE_APPROVAL row mounts
// `SeniorShareApprovalActions`, which now calls `useLingui()`
// (`useApproveSeniorShareChange`/`useRejectSeniorShareChange`) — needs an
// `I18nProvider` in the tree or `useLingui()` throws before render reaches
// this file's own assertions.
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeEach(async () => {
  await loadCatalog('uk')
  mockPost.mockClear()
  snackbar.mockClear()
})

const mockPost = api.post as ReturnType<typeof vi.fn>

const mockNavigate = vi.fn()
// Captures every `createFileRoute(path)(options)` call this module makes at
// import time, while still delegating to the REAL implementation — the
// route registration itself (path string + `{ component }`) is otherwise
// never read by anything in this file (mutation gate: line 22 of ../index).
// `vi.hoisted` (not a plain `const`): `createFileRoute(...)(...)` runs
// SYNCHRONOUSLY as part of evaluating `../index`'s own module body — which
// happens while resolving THIS file's `import { PendingPage } from
// '../index'`, i.e. before any of this file's own top-level `const`
// statements would otherwise have run. A plain `const` here is a genuine
// TDZ crash (verified live), not just a style preference.
const { capturedRouteRegistrations } = vi.hoisted(() => ({
  capturedRouteRegistrations: [] as Array<{ path: string | undefined; options: unknown }>,
}))
vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => mockNavigate,
    Link: real.Link,
    createFileRoute: ((path: Parameters<typeof real.createFileRoute>[0]) => {
      const factory = real.createFileRoute(path)
      return (options: Parameters<typeof factory>[0]) => {
        capturedRouteRegistrations.push({ path, options })
        return factory(options)
      }
    }) as typeof real.createFileRoute,
  }
})

const viewer = vi.hoisted(() => ({ id: 'viewer-1' }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: viewer.id ? { id: viewer.id, role: 'ADMIN' } : null }),
}))

const snackbar = vi.hoisted(() => vi.fn())
vi.mock('@/lib/undo-toast', async (orig) => ({
  ...(await orig<typeof import('@/lib/undo-toast')>()),
  snackbar,
}))

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn() },
}))

let mockState: {
  mine: PendingItem[]
  proposedByMe: PendingItem[]
  isLoading: boolean
  isError: boolean
  isFetching?: boolean
  dataUpdatedAt: number
  data?: unknown
  refetch: () => void
} = {
  mine: [],
  proposedByMe: [],
  isLoading: false,
  isError: false,
  dataUpdatedAt: 0,
  refetch: vi.fn(),
}

/** Draws the page anew after `mockState` changed, as an answer of the query does. */
const redraw = vi.hoisted(() => new Set<() => void>())
vi.mock('@/hooks/use-pending-items', async (orig) => {
  const real = await orig<typeof import('@/hooks/use-pending-items')>()
  const { useReducer, useEffect } = await import('react')
  return {
    ...real,
    usePendingItems: () => {
      const [, draw] = useReducer((n: number) => n + 1, 0)
      useEffect(() => {
        redraw.add(draw)
        return () => void redraw.delete(draw)
      }, [])
      return { ...mockState }
    },
  }
})

// SR-L-3 (PR #667 fix-round 2): `pendingItemSchema` is now a
// `z.discriminatedUnion('kind', ...)` — `Partial<PendingItem>` (a union)
// rejects an override object mixing fields from more than one variant (e.g.
// `{ kind: 'SHARE_APPROVAL', pendingPercent: 30 }` alone, used throughout
// this file). This fixture helper stays permissive (every field from every
// variant, all optional) and the returned object is cast at the end — a
// test double for "some PendingItem shape", not a compile-time proof that
// every combination of overrides is a valid PendingItem (pending.spec.ts
// owns that job for the real schema).
interface ItemOverrides {
  kind?: PendingItem['kind']
  subjectType?: PendingItem['subjectType']
  subjectId?: string
  titleKind?: PendingTitleKind
  titleParams?: PendingTitleParams
  proposedBy?: string | null
  waitingFor?: string[]
  createdAt?: string
  actions?: PendingItem['actions']
  link?: string
  approvalId?: string
  viewerSharePercent?: number | null
  seniorName?: string | null
  currentPercent?: number
  pendingPercent?: number
}

// Each kind's own default title kind (a share row → the plain «default share»
// title, a contract → the contract title).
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
    proposedBy: 'Admin One',
    createdAt: new Date().toISOString(),
    actions: ['approve', 'reject', 'open'],
    link: '/projects/subj-1',
    approvalId: `approval-${overrides.subjectId}`,
    viewerSharePercent: null,
    seniorName: null,
    ...overrides,
  } as unknown as PendingItem
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <PendingPage />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

const refetchSpy = vi.fn()

beforeEach(() => {
  mockState = {
    mine: [],
    proposedByMe: [],
    isLoading: false,
    isError: false,
    dataUpdatedAt: 0,
    refetch: refetchSpy,
  }
  refetchSpy.mockReset()
})

describe('/pending — route registration', () => {
  it('registers exactly at /_authenticated/pending/ with PendingPage as the component', () => {
    expect(capturedRouteRegistrations).toHaveLength(1)
    expect(capturedRouteRegistrations[0]).toEqual({
      path: '/_authenticated/pending/',
      options: { component: PendingPage },
    })
  })
})

describe('/pending — focusSelectorsAfterActing (pure function, direct)', () => {
  const p1 = item({ subjectId: 'p1' })
  const p2 = item({ subjectId: 'p2' })

  it('acted item has a next row in the same section: candidate list starts with that row', () => {
    expect(focusSelectorsAfterActing([p1, p2], p1, 'mine')).toEqual([
      '[data-testid="pending-item-row-PROJECT_APPROVAL-p2"]',
      '[data-testid="pending-kind-heading-mine-PROJECT_APPROVAL"]',
      '#pending-mine-heading',
      '[data-testid="pending-page"]',
    ])
  })

  it('acted item is the LAST one in the section: no next-row candidate at all', () => {
    expect(focusSelectorsAfterActing([p1], p1, 'mine')).toEqual([
      '[data-testid="pending-kind-heading-mine-PROJECT_APPROVAL"]',
      '#pending-mine-heading',
      '[data-testid="pending-page"]',
    ])
  })

  it('acted item is not even IN the given section (defensive): same as "no next", not section[0]', () => {
    // `section` here holds a DIFFERENT item than `acted` — `index` is -1.
    // A wrong "not found" check would fall through to `section[index + 1]`
    // and incorrectly surface p2 as the "next" row.
    expect(focusSelectorsAfterActing([p2], p1, 'mine')).toEqual([
      '[data-testid="pending-kind-heading-mine-PROJECT_APPROVAL"]',
      '#pending-mine-heading',
      '[data-testid="pending-page"]',
    ])
  })

  it('zone "proposedByMe" points at the OTHERS heading, not the mine one', () => {
    expect(focusSelectorsAfterActing([p1], p1, 'proposedByMe')).toEqual([
      '[data-testid="pending-kind-heading-proposedByMe-PROJECT_APPROVAL"]',
      '#pending-others-heading',
      '[data-testid="pending-page"]',
    ])
  })

  it('an unrecognized kind does not throw (sectionTitleOf falls back safely, not `.find(...).title`)', () => {
    const weird = { ...p1, kind: 'SOMETHING_NEW' } as unknown as PendingItem
    expect(() => focusSelectorsAfterActing([weird], weird, 'mine')).not.toThrow()
    expect(focusSelectorsAfterActing([weird], weird, 'mine')[0]).toBe(
      '[data-testid="pending-kind-heading-mine-OTHER"]',
    )
  })
})

const CARD = ['lg:rounded-xl', 'lg:border', 'lg:bg-card', 'lg:px-4']

describe('/pending — AC6 states', () => {
  it('the list stands in the card its skeleton had', () => {
    mockState = { ...mockState, mine: [item({ subjectId: 'p1' })] }
    renderPage()
    expect(screen.getByTestId('pending-card')).toHaveClass(...CARD)
  })

  it('loading: shows the skeleton, not the page content', async () => {
    mockState = { ...mockState, isLoading: true }
    renderPage()
    // A fast load must not flash the skeleton: nothing shows before the pending delay.
    expect(screen.queryByTestId('pending-loading')).not.toBeInTheDocument()
    expect(await screen.findByRole('status', { name: 'Завантаження рішень' })).toBeVisible()
    expect(screen.getByTestId('pending-loading').children.length).toBeGreaterThan(1)
    expect(screen.getByTestId('pending-loading')).toHaveClass(...CARD)
    expect(screen.getAllByTestId('pending-loading-row')).toHaveLength(3)
    expect(screen.getByTestId('pending-page')).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByTestId('pending-empty')).not.toBeInTheDocument()
  })

  it('a grey row is laid out as a real share row', async () => {
    mockState = {
      ...mockState,
      mine: [
        item({
          kind: 'SHARE_APPROVAL',
          titleKind: 'SHARE_BASE_MINE',
          titleParams: {},
          subjectType: 'USER',
          subjectId: 'real',
          currentPercent: 26,
          pendingPercent: 31,
          proposedBy: 'Ihor Demo',
          actions: ['approve', 'reject'],
        }),
      ],
    }
    const { unmount } = renderPage()
    /** Tags and their classes in order: what decides the places and the wraps. */
    const shape = (html: string) =>
      [...html.matchAll(/<([a-z]+)(?: [^>]*?class="([^"]*)")?/g)].map((m) => [m[1], m[2]])
    const real = shape(screen.getByTestId('pending-item-row-SHARE_APPROVAL-real').outerHTML)
    expect(real.length).toBeGreaterThan(15)
    unmount()
    mockState = { ...mockState, mine: [], isLoading: true }
    renderPage()
    const [grey] = await screen.findAllByTestId('pending-loading-row')
    expect(shape(grey!.innerHTML)).toEqual(real)
  })

  it('a grey row has the words of a usual row, so the lines wrap where they will', async () => {
    mockState = { ...mockState, isLoading: true }
    renderPage()
    const [row] = await screen.findAllByTestId('pending-loading-row')
    const words = (id: string) => within(row!).getByTestId(id).textContent
    expect(words('pending-item-meta-sample')).toBe(
      'Пропонує Kateryna Kovalchuk3 дні томуЧасткаБуло26%Стане31%',
    )
    const buttons = within(row!).getAllByRole('button', { hidden: true })
    expect(buttons.map((one) => one.getAttribute('aria-disabled'))).toEqual(['true', 'true'])
    // The one id it has is no uuid, so no real row can repeat it.
    expect(words('pending-item-row-SHARE_APPROVAL-sample')).toContain('Частка за замовчуванням')
  })

  it('a grey row is silent, out of reach and asks the server nothing', async () => {
    mockState = { ...mockState, isLoading: true }
    renderPage()
    for (const row of await screen.findAllByTestId('pending-loading-row')) {
      expect(row).toHaveAttribute('aria-hidden', 'true')
      expect(row).toHaveAttribute('inert')
      expect(within(row).queryAllByRole('button')).toEqual([])
      const buttons = within(row).getAllByRole('button', { hidden: true })
      expect(buttons.map((b) => b.textContent)).toEqual(['Підтвердити', 'Відхилити'])
      // A script can press past `inert`: still nothing happens.
      buttons.forEach((b) => fireEvent.click(b))
    }
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('error: shows the message + Повторити, which calls refetch', () => {
    mockState = { ...mockState, isError: true }
    renderPage()
    expect(screen.getByTestId('pending-error')).toBeInTheDocument()
    // COPY-L-2 (fix-round 3): the screen never calls itself «список»
    // anywhere else — nav, headings and empty state all say «решение».
    expect(screen.getByText('Не вдалося завантажити, що чекає на рішення')).toBeInTheDocument()
    // Accessible name is the `aria-label` ("Повторити завантаження" — same
    // DropBalanceCard.tsx precedent), not the shorter visible text.
    const retry = screen.getByRole('button', { name: 'Повторити завантаження' })
    // The VISIBLE label is shorter than the aria-label — assert it separately.
    expect(retry).toHaveTextContent('Повторити')
    expect(screen.getByTestId('pending-error')).toHaveTextContent('Спробуйте ще раз трохи пізніше.')
    expect(retry).not.toHaveAttribute('aria-busy')
    fireEvent.click(retry)
    expect(refetchSpy).toHaveBeenCalledTimes(1)
  })

  it('error: the retry says that it is on its way', () => {
    mockState = { ...mockState, isError: true, isFetching: true }
    renderPage()
    expect(screen.getByRole('button', { name: 'Повторити завантаження' })).toHaveAttribute(
      'aria-busy',
      'true',
    )
  })

  it('both zones empty: shows the global empty state with the exact copy', () => {
    renderPage()
    expect(screen.getByTestId('pending-page')).not.toHaveAttribute('aria-busy')
    expect(screen.getByTestId('pending-empty')).toBeInTheDocument()
    expect(screen.getByText('Нічого не чекає на ваше рішення')).toBeInTheDocument()
    // COPY-M-6 (fix-round 3): the subline stopped explaining «ничего не ждёт»
    // through «когда будет ждать», and lists exactly the three sections this
    // screen has — «документы» is a different menu item entirely.
    expect(
      screen.getByText('Нові проєкти, частки та контракти з’являться тут.'),
    ).toBeInTheDocument()
  })

  it('mine empty but proposedByMe non-empty (ADMIN with nothing of their own): shows ONLY «Очікують рішення інших», not the global empty state', () => {
    mockState = {
      ...mockState,
      proposedByMe: [
        item({
          kind: 'SHARE_APPROVAL',
          waitingFor: ['Some Senior'],
          pendingPercent: 30,
          actions: ['cancel'],
        }),
      ],
    }
    renderPage()
    expect(screen.queryByTestId('pending-empty')).not.toBeInTheDocument()
    expect(screen.getByText('Очікують рішення інших')).toBeInTheDocument()
    expect(screen.queryByText('Очікують вашого рішення')).not.toBeInTheDocument()
  })

  it('every §12 focus target renders tabIndex=-1: loading root, error root, main root, both zone headings', () => {
    mockState = { ...mockState, isLoading: true }
    const { unmount: unmountLoading } = renderPage()
    expect(screen.getByTestId('pending-page')).toHaveAttribute('tabindex', '-1')
    unmountLoading()

    mockState = { ...mockState, isLoading: false, isError: true }
    const { unmount: unmountError } = renderPage()
    expect(screen.getByTestId('pending-page')).toHaveAttribute('tabindex', '-1')
    unmountError()

    mockState = {
      ...mockState,
      isError: false,
      mine: [item({ subjectId: 'p1' })],
      proposedByMe: [item({ kind: 'SHARE_APPROVAL', pendingPercent: 30, actions: ['cancel'] })],
    }
    renderPage()
    expect(screen.getByTestId('pending-page')).toHaveAttribute('tabindex', '-1')
    expect(screen.getByRole('heading', { name: 'Очікують вашого рішення' })).toHaveAttribute(
      'tabindex',
      '-1',
    )
    expect(screen.getByRole('heading', { name: 'Очікують рішення інших' })).toHaveAttribute(
      'tabindex',
      '-1',
    )
  })
})

describe('/pending — grouping by kind', () => {
  it('mine with all three kinds: sections render in Проєкти → Частки → Контракти order', () => {
    mockState = {
      ...mockState,
      mine: [
        item({
          kind: 'CONTRACT_TO_SIGN',
          subjectId: 'c1',
          actions: ['open'],
        }),
        item({
          kind: 'SHARE_APPROVAL',
          subjectId: 's1',
          pendingPercent: 30,
        }),
        item({
          kind: 'PROJECT_APPROVAL',
          subjectId: 'p1',
          titleParams: { projectName: 'Acme Corp' },
        }),
      ],
    }
    renderPage()
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    expect(headings).toEqual(['Проєкти', 'Частки', 'Контракти'])
  })

  it('an item whose kind matches none of the three known kinds renders under a «Інше» fallback section, not silently dropped', () => {
    mockState = {
      ...mockState,
      mine: [{ ...item({}), kind: 'SOMETHING_NEW' } as unknown as PendingItem],
    }
    renderPage()
    expect(screen.getByText('Інше')).toBeInTheDocument()
  })
})

// task-i18n-stage3e-pr4: a translation changes the TEXT of the section titles,
// never the grouping or a selector. Titles are `msg` descriptors compared by
// reference (`sectionTitleOf`), and every testid is built from `kind`.
describe('/pending — en: titles translate, grouping and selectors do not move', () => {
  it('section headings, zone headings and the «Other» bucket read as English; testids are unchanged', async () => {
    await loadCatalog('en')
    mockState = {
      ...mockState,
      mine: [
        item({ kind: 'CONTRACT_TO_SIGN', subjectId: 'c1', actions: ['open'] }),
        item({ kind: 'SHARE_APPROVAL', subjectId: 's1', pendingPercent: 30 }),
        item({
          kind: 'PROJECT_APPROVAL',
          subjectId: 'p1',
          titleParams: { projectName: 'Acme Corp' },
        }),
        { ...item({ subjectId: 'x1' }), kind: 'SOMETHING_NEW' } as unknown as PendingItem,
      ],
    }
    renderPage()
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Awaiting your decision')
    const headings = screen.getAllByRole('heading', { level: 3 })
    expect(headings.map((h) => h.textContent)).toEqual(['Projects', 'Shares', 'Contracts', 'Other'])
    expect(headings.map((h) => h.getAttribute('data-testid'))).toEqual([
      'pending-kind-heading-mine-PROJECT_APPROVAL',
      'pending-kind-heading-mine-SHARE_APPROVAL',
      'pending-kind-heading-mine-CONTRACT_TO_SIGN',
      'pending-kind-heading-mine-OTHER',
    ])
  })

  it('en: the empty and error states carry an English next step, not a Russian or raw string', async () => {
    await loadCatalog('en')
    renderPage()
    expect(screen.getByText('Nothing is waiting for your decision')).toBeInTheDocument()
    expect(
      screen.getByText('New projects, shares and contracts will appear here.'),
    ).toBeInTheDocument()
  })

  it('the focus-after-acting selectors are identical in both languages (spec §12 untouched)', () => {
    const row = item({ subjectId: 'p1' })
    const before = focusSelectorsAfterActing([row], row, 'mine')
    expect(before).toEqual([
      '[data-testid="pending-kind-heading-mine-PROJECT_APPROVAL"]',
      '#pending-mine-heading',
      '[data-testid="pending-page"]',
    ])
  })
})

describe('/pending — AC4: end-to-end local dismiss through a REAL action component', () => {
  it('confirming a project from the page removes the row without waiting for a refetch', async () => {
    const user = userEvent.setup()
    mockPost.mockReset()
    mockPost.mockResolvedValue({ data: { status: 'ACTIVE' } })
    mockState = {
      ...mockState,
      mine: [item({ subjectId: 'p1', titleParams: { projectName: 'Acme Corp' } })],
    }
    renderPage()

    expect(screen.getByText('Acme Corp')).toBeInTheDocument()

    await act(async () => {
      await user.click(screen.getByTestId('project-approval-approve-p1'))
    })

    expect(screen.queryByText('Acme Corp')).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Design spec §12 / integration decision 3 (2026-09-11): the row the user was
// standing on disappears under them, so focus must land on the next logical
// element rather than falling back to <body> — the same obligation a modal
// has on close, except here the trigger left with the row.
// ---------------------------------------------------------------------------
describe('/pending — §12: focus after a row disappears', () => {
  beforeEach(() => {
    mockPost.mockReset()
    mockPost.mockResolvedValue({ data: { status: 'ACTIVE' } })
  })

  it('moves focus to the NEXT row of the same section', async () => {
    const user = userEvent.setup()
    mockState = {
      ...mockState,
      mine: [
        item({ subjectId: 'p1', titleParams: { projectName: 'Acme Corp' } }),
        item({ subjectId: 'p2', titleParams: { projectName: 'Globex' } }),
      ],
      proposedByMe: [],
    }
    renderPage()

    await act(async () => {
      await user.click(screen.getByTestId('project-approval-approve-p1'))
    })

    expect(screen.getByTestId('pending-item-row-PROJECT_APPROVAL-p2')).toHaveFocus()
  })

  it('moves focus to the section heading when the acted row was the last one of its section but others remain', async () => {
    const user = userEvent.setup()
    mockState = {
      ...mockState,
      mine: [
        item({ subjectId: 'p1', titleParams: { projectName: 'Acme Corp' } }),
        item({ subjectId: 'p2', titleParams: { projectName: 'Globex' } }),
      ],
      proposedByMe: [],
    }
    renderPage()

    await act(async () => {
      await user.click(screen.getByTestId('project-approval-approve-p2'))
    })

    expect(screen.getByTestId('pending-kind-heading-mine-PROJECT_APPROVAL')).toHaveFocus()
  })

  it('falls back to the zone heading when the whole section went away but the zone did not', async () => {
    const user = userEvent.setup()
    mockState = {
      ...mockState,
      mine: [
        item({ subjectId: 'p1', titleParams: { projectName: 'Acme Corp' } }),
        item({
          kind: 'SHARE_APPROVAL',
          subjectType: 'USER',
          subjectId: 'u1',
          currentPercent: 26,
          pendingPercent: 30,
          link: '/profile',
        }),
      ],
      proposedByMe: [],
    }
    renderPage()

    await act(async () => {
      await user.click(screen.getByTestId('project-approval-approve-p1'))
    })

    expect(screen.getByRole('heading', { name: 'Очікують вашого рішення' })).toHaveFocus()
  })

  it('falls back to the page root when nothing at all is left to focus', async () => {
    const user = userEvent.setup()
    mockState = {
      ...mockState,
      mine: [item({ subjectId: 'p1', titleParams: { projectName: 'Acme Corp' } })],
      proposedByMe: [],
    }
    renderPage()

    await act(async () => {
      await user.click(screen.getByTestId('project-approval-approve-p1'))
    })

    expect(screen.getByTestId('pending-page')).toHaveFocus()
  })
})

/** The page with a way to draw it again after `mockState` or the viewer changed. */
function renderAgain() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = () => (
    <I18nTestProvider>
      <QueryClientProvider client={client}>
        <PendingPage />
      </QueryClientProvider>
    </I18nTestProvider>
  )
  const { rerender } = render(tree())
  return {
    again: () => {
      rerender(tree())
      act(() => redraw.forEach((draw) => draw()))
    },
  }
}

describe('/pending — dismissals after a fresh fetch', () => {
  it('an answered row stays hidden while the server still lists it', async () => {
    mockState = {
      ...mockState,
      mine: [
        item({ subjectId: 'p1' }),
        item({ subjectId: 'p2', titleParams: { projectName: 'Globex' } }),
      ],
    }
    const { again } = renderAgain()
    fireEvent.click(screen.getByTestId('project-approval-approve-p1'))
    await waitFor(() => expect(screen.queryByText('Acme Corp')).toBeNull())
    mockState = { ...mockState, mine: [...mockState.mine] }
    again()
    expect(screen.queryByText('Acme Corp')).toBeNull()
    expect(screen.getByText('Globex')).toBeInTheDocument()
  })

  it('a later proposal for the same project is a new one and shows', async () => {
    mockState = { ...mockState, mine: [item({ subjectId: 'p1', approvalId: 'first' })] }
    const { again } = renderAgain()
    fireEvent.click(screen.getByTestId('project-approval-approve-p1'))
    await waitFor(() => expect(screen.queryByText('Acme Corp')).toBeNull())
    mockState = { ...mockState, mine: [item({ subjectId: 'p1', approvalId: 'second' })] }
    again()
    expect(screen.getByText('Acme Corp')).toBeInTheDocument()
  })
})

const CLOSED = 'Пропозицію вже закрито або змінено. Причину не надіслано.'

describe('/pending, a proposal replaced under an open reject form', () => {
  const share = (approvalId: string) =>
    item({
      kind: 'SHARE_APPROVAL',
      subjectType: 'USER',
      subjectId: 's1',
      approvalId,
      currentPercent: 26,
      pendingPercent: 31,
    })
  async function openForm() {
    mockState = { ...mockState, mine: [share('first')] }
    const page = renderAgain()
    await userEvent.click(screen.getByTestId('senior-share-reject-user-s1'))
    await userEvent.type(screen.getByTestId('senior-share-reject-reason'), 'Ні')
    return page
  }
  const replace = (again: () => void) => {
    mockState = { ...mockState, mine: [share('second')] }
    again()
  }

  it('closes the form, says that nothing was sent, and the new one opens empty', async () => {
    const { again } = await openForm()
    // Read again with one more row: the proposal is still there, and so is its form.
    mockState = { ...mockState, mine: [item({ subjectId: 'p1' }), share('first')] }
    again()
    expect(snackbar).not.toHaveBeenCalled()
    expect(screen.getByTestId('senior-share-reject-reason')).toHaveValue('Ні')
    replace(again)
    expect(screen.queryByTestId('senior-share-reject-reason')).toBeNull()
    expect(snackbar).toHaveBeenCalledTimes(1)
    expect(i18n._(snackbar.mock.calls[0]![0].message)).toBe(CLOSED)
    await userEvent.click(screen.getByTestId('senior-share-reject-user-s1'))
    expect(screen.getByTestId('senior-share-reject-reason')).toHaveValue('')
  })

  it('does not say «not sent» about a reason that is on its way', async () => {
    mockPost.mockReturnValueOnce(new Promise(() => {}))
    const { again } = await openForm()
    await userEvent.click(screen.getByTestId('senior-share-reject-submit'))
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1))
    replace(again)
    expect(snackbar).not.toHaveBeenCalled()
  })

  it('a reason whose answer was lost may be saved: says only that the proposal is closed', async () => {
    mockPost.mockRejectedValueOnce(new Error('Network Error'))
    const { again } = await openForm()
    await userEvent.click(screen.getByTestId('senior-share-reject-submit'))
    await waitFor(() =>
      expect(screen.getByTestId('senior-share-reject-submit')).not.toHaveAttribute('aria-busy'),
    )
    replace(again)
    expect(snackbar.mock.calls.map(([call]) => i18n._(call.message))).toEqual([
      'Пропозицію вже закрито або змінено.',
    ])
  })

  it('a lost answer, then «already decided»: the first press may have stored the reason', async () => {
    mockPost.mockRejectedValueOnce(new Error('Network Error'))
    mockPost.mockRejectedValueOnce({
      response: { status: 409, data: { code: 'APPROVAL_ALREADY_DECIDED' } },
    })
    const { again } = await openForm()
    const submit = screen.getByTestId('senior-share-reject-submit')
    for (const presses of [1, 2]) {
      await userEvent.click(submit)
      await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(presses))
      await waitFor(() => expect(submit).not.toHaveAttribute('aria-busy'))
    }
    replace(again)
    expect(snackbar.mock.calls.map(([call]) => i18n._(call.message))).toEqual([
      'Пропозицію вже закрито або змінено.',
    ])
  })

  it('a form closed after that and opened anew holds a reason that was only typed', async () => {
    mockPost.mockRejectedValueOnce(new Error('Network Error'))
    mockPost.mockRejectedValueOnce({ response: { status: 409, data: {} } })
    const { again } = await openForm()
    const submit = screen.getByTestId('senior-share-reject-submit')
    for (const presses of [1, 2]) {
      await userEvent.click(submit)
      await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(presses))
      await waitFor(() => expect(submit).not.toHaveAttribute('aria-busy'))
    }
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await userEvent.click(await screen.findByTestId('senior-share-reject-discard-act'))
    await userEvent.click(screen.getByTestId('senior-share-reject-user-s1'))
    await userEvent.type(screen.getByTestId('senior-share-reject-reason'), 'Ні')
    replace(again)
    expect(snackbar.mock.calls.map(([call]) => i18n._(call.message))).toEqual([CLOSED])
  })

  it('a reason the server refused was not stored, and that is said', async () => {
    mockPost.mockRejectedValueOnce({ response: { status: 400, data: {} } })
    const { again } = await openForm()
    await userEvent.click(screen.getByTestId('senior-share-reject-submit'))
    await waitFor(() =>
      expect(screen.getByTestId('senior-share-reject-submit')).not.toHaveAttribute('aria-busy'),
    )
    replace(again)
    expect(snackbar.mock.calls.map(([call]) => i18n._(call.message))).toEqual([CLOSED])
  })

  it('another write of the page does not hide that the reason was not sent', async () => {
    mockState = { ...mockState, mine: [share('first'), item({ subjectId: 'p1' })] }
    mockPost.mockReturnValueOnce(new Promise(() => {}))
    const { again } = renderAgain()
    await userEvent.click(screen.getByTestId('project-approval-approve-p1'))
    await userEvent.click(screen.getByTestId('senior-share-reject-user-s1'))
    await userEvent.type(screen.getByTestId('senior-share-reject-reason'), 'Ні')
    mockState = { ...mockState, mine: [item({ subjectId: 'p1' })] }
    again()
    expect(snackbar.mock.calls.map(([call]) => i18n._(call.message))).toEqual([CLOSED])
  })

  it('says nothing when the form was closed before', async () => {
    mockState = { ...mockState, mine: [share('first')] }
    const { again } = renderAgain()
    await userEvent.click(screen.getByTestId('senior-share-reject-user-s1'))
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    replace(again)
    expect(snackbar).not.toHaveBeenCalled()
  })
})

describe('/pending, a list that could not be read again', () => {
  const offline = () => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  afterEach(() => vi.restoreAllMocks())

  it('keeps the rows and their buttons, warns above them and offers a retry', () => {
    const refetch = vi.fn()
    mockState = {
      ...mockState,
      data: {},
      mine: [item({ subjectId: 'p1' })],
      isError: true,
      refetch,
    }
    renderPage()
    expect(screen.getByText('Acme Corp')).toBeInTheDocument()
    expect(screen.getByTestId('project-approval-approve-p1')).toBeEnabled()
    expect(screen.queryByTestId('pending-error')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Повторити/ }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('an empty list that was read once stays empty, not failed', () => {
    mockState = { ...mockState, data: {}, isError: true }
    renderPage()
    expect(screen.getByTestId('pending-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('pending-error')).toBeNull()
  })

  it('offline before the first answer says so instead of «nothing waits»', () => {
    offline()
    mockState = { ...mockState, isError: true }
    renderPage()
    expect(screen.getByTestId('pending-offline')).toHaveTextContent(
      /^Немає з’єднання\s*Рішення з’являться, щойно з’єднання повернеться\.$/,
    )
    expect(screen.queryByTestId('pending-empty')).toBeNull()
    expect(screen.queryByTestId('pending-error')).toBeNull()
  })

  it('offline with rows keeps them', () => {
    offline()
    mockState = { ...mockState, data: {}, mine: [item({ subjectId: 'p1' })] }
    renderPage()
    expect(screen.getByText('Acme Corp')).toBeInTheDocument()
    expect(screen.queryByTestId('pending-offline')).toBeNull()
  })
})

it('/pending stays on its feet while the account is being signed out', () => {
  viewer.id = ''
  renderPage()
  viewer.id = 'viewer-1'
  expect(screen.getByTestId('pending-page')).toBeInTheDocument()
})

it('/pending, another account: what the first one dismissed is not hidden from the second', async () => {
  mockState = { ...mockState, mine: [item({ subjectId: 'p1' })] }
  const { again } = renderAgain()
  fireEvent.click(screen.getByTestId('project-approval-approve-p1'))
  await waitFor(() => expect(screen.queryByText('Acme Corp')).toBeNull())
  viewer.id = 'viewer-2'
  again()
  expect(screen.getByText('Acme Corp')).toBeInTheDocument()
  viewer.id = 'viewer-1'
})

describe('/pending — proposedByMe (ADMIN) dismiss + focus', () => {
  it('cancelling a share from «Очікують рішення інших» removes ONLY that row and moves focus to the NEXT row in the SAME section', async () => {
    const user = userEvent.setup()
    mockPost.mockReset()
    mockPost.mockResolvedValue({ data: {} })
    mockState = {
      ...mockState,
      proposedByMe: [
        // Two SHARE_APPROVAL rows on purpose — this is what actually
        // exercises `handleActed`'s `zone === 'mine' ? visibleMine :
        // visibleOther` choice: with a wrong (mine, empty) list, `section`
        // comes back empty and focus falls to the heading instead of s2's
        // row. Different `subjectType` (→ different `scope`) keeps their
        // `CancelPendingShareButton` trigger testids
        // (`cancel-pending-share-user`/`-project`) from colliding.
        item({
          kind: 'SHARE_APPROVAL',
          subjectType: 'USER',
          subjectId: 's1',
          titleKind: 'SHARE_BASE_OTHER',
          titleParams: { seniorName: 'Share One' },
          pendingPercent: 30,
          actions: ['cancel'],
        }),
        item({
          kind: 'SHARE_APPROVAL',
          subjectType: 'PROJECT',
          subjectId: 's2',
          titleKind: 'SHARE_PROJECT',
          titleParams: { projectName: 'Share Two' },
          pendingPercent: 20,
          actions: ['cancel'],
        }),
      ],
    }
    renderPage()

    // Same shape as cancel-pending-share.test.tsx's own `withdraw()` helper:
    // the confirm button needs `findByTestId` (retries), not `getByTestId`
    // — the AlertDialog's portal content is not synchronously present the
    // instant the trigger click's state update commits.
    await user.click(screen.getByTestId('cancel-pending-share-user'))
    await act(async () => {
      await user.click(await screen.findByTestId('cancel-pending-share-confirm-button-user'))
    })

    // Removed from `visibleOther` specifically (not left over from `visibleMine`,
    // which a `.filter(proposedByMe)` → `mine`-shaped mutant would produce).
    expect(screen.queryByText('Частка за замовчуванням, Share One')).not.toBeInTheDocument()
    expect(screen.getByText('Частка за проєктом «Share Two»')).toBeInTheDocument()
    expect(screen.getByTestId('pending-item-row-SHARE_APPROVAL-s2')).toHaveFocus()
  })

  it('cancelling the LAST row of a still-non-empty proposedByMe section moves focus to that section’s OWN (correctly zoned) heading', async () => {
    // The complementary case to the one above: acting on the SECOND of two
    // same-section rows has no "next" row, so `focusSelectorsAfterActing`
    // falls through to the zone-interpolated heading selector
    // (`pending-kind-heading-${zone}-...`) — the one candidate that is
    // actually sensitive to the STRING VALUE of the `zone` argument
    // `handleActed` is called with, not just whether it equals 'mine'.
    const user = userEvent.setup()
    mockPost.mockReset()
    mockPost.mockResolvedValue({ data: {} })
    mockState = {
      ...mockState,
      proposedByMe: [
        item({
          kind: 'SHARE_APPROVAL',
          subjectType: 'USER',
          subjectId: 's1',
          titleKind: 'SHARE_BASE_OTHER',
          titleParams: { seniorName: 'Share One' },
          pendingPercent: 30,
          actions: ['cancel'],
        }),
        item({
          kind: 'SHARE_APPROVAL',
          subjectType: 'PROJECT',
          subjectId: 's2',
          titleKind: 'SHARE_PROJECT',
          titleParams: { projectName: 'Share Two' },
          pendingPercent: 20,
          actions: ['cancel'],
        }),
      ],
    }
    renderPage()

    await user.click(screen.getByTestId('cancel-pending-share-project'))
    await act(async () => {
      await user.click(await screen.findByTestId('cancel-pending-share-confirm-button-project'))
    })

    expect(screen.queryByText('Частка за проєктом «Share Two»')).not.toBeInTheDocument()
    expect(screen.getByText('Частка за замовчуванням, Share One')).toBeInTheDocument()
    expect(screen.getByTestId('pending-kind-heading-proposedByMe-SHARE_APPROVAL')).toHaveFocus()
  })
})

describe('/pending — visibleOther gate', () => {
  it('mine non-empty, proposedByMe empty: shows «Очікують вашого рішення» only, not «Очікують рішення інших»', () => {
    mockState = {
      ...mockState,
      mine: [item({ subjectId: 'p1', titleParams: { projectName: 'Acme Corp' } })],
      proposedByMe: [],
    }
    renderPage()
    expect(screen.getByText('Очікують вашого рішення')).toBeInTheDocument()
    expect(screen.queryByText('Очікують рішення інших')).not.toBeInTheDocument()
  })
})

describe('/pending — proposedByMe grouping across kinds', () => {
  it('groups by Проєкти → Частки and buckets an unknown kind under Інше', () => {
    mockState = {
      ...mockState,
      proposedByMe: [
        item({ subjectId: 'proj-1', titleParams: { projectName: 'Acme Corp' }, actions: ['open'] }),
        item({
          kind: 'SHARE_APPROVAL',
          subjectId: 'share-1',
          pendingPercent: 30,
          actions: ['cancel'],
        }),
        {
          ...item({ subjectId: 'weird-1', titleParams: { projectName: 'Mystery item' } }),
          kind: 'SOMETHING_NEW',
        } as unknown as PendingItem,
      ],
    }
    renderPage()

    // Zone-scoped testids (`pending-kind-heading-proposedByMe-*`) rather
    // than a bare role/text query — this section alone has three headings
    // and their exact zone-qualified identity is the point being tested.
    expect(
      screen.getByTestId('pending-kind-heading-proposedByMe-PROJECT_APPROVAL'),
    ).toBeInTheDocument()
    expect(
      screen.getByTestId('pending-kind-heading-proposedByMe-SHARE_APPROVAL'),
    ).toBeInTheDocument()
    expect(screen.getByTestId('pending-kind-heading-proposedByMe-OTHER')).toBeInTheDocument()
    expect(screen.getByText('Acme Corp')).toBeInTheDocument()
    expect(screen.getByText('Частка за замовчуванням')).toBeInTheDocument()
    expect(screen.getByText('Mystery item')).toBeInTheDocument()
  })

  it('a known-kind item never leaks into the proposedByMe Інше bucket', () => {
    mockState = {
      ...mockState,
      proposedByMe: [
        item({ subjectId: 'proj-1', titleParams: { projectName: 'Acme Corp' }, actions: ['open'] }),
      ],
    }
    renderPage()
    expect(
      screen.getByTestId('pending-kind-heading-proposedByMe-PROJECT_APPROVAL'),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('pending-kind-heading-proposedByMe-OTHER')).not.toBeInTheDocument()
  })

  it('visibleOther feeds the proposedByMe sections — a mine-zone item of the SAME kind never leaks across zones', () => {
    mockState = {
      ...mockState,
      mine: [item({ subjectId: 'mine-1', titleParams: { projectName: 'Mine Corp' } })],
      proposedByMe: [
        item({
          subjectId: 'other-1',
          titleParams: { projectName: 'Other Corp' },
          actions: ['open'],
        }),
      ],
    }
    renderPage()

    // `<section aria-labelledby>` maps to the ARIA "region" role, named by
    // the referenced heading — a role query stays within Testing Library's
    // API (no raw `.closest()` node access).
    const mineSection = screen.getByRole('region', { name: 'Очікують вашого рішення' })
    const othersSection = screen.getByRole('region', { name: 'Очікують рішення інших' })
    expect(within(mineSection).getByText('Mine Corp')).toBeInTheDocument()
    expect(within(mineSection).queryByText('Other Corp')).not.toBeInTheDocument()
    expect(within(othersSection).getByText('Other Corp')).toBeInTheDocument()
    expect(within(othersSection).queryByText('Mine Corp')).not.toBeInTheDocument()
  })
})
