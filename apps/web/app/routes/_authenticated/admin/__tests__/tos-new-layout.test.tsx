/**
 * tos-new-layout.test.tsx: the full-width editor of a new ToS version, its preview dialog and its
 * publish confirm. The contract template editor has its own `contracts.editor.test.tsx`.
 */

import { render, screen, act, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { expectRoutePendingPhases } from '@/test/route-pending'

// ─── Mocks ────────────────────────────────────────────────────────────────────

// CodeMirror — heavy lazy dep, replace with simple textarea
vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange }: { value: string; onChange?: (val: string) => void }) => (
    <textarea
      data-testid="mock-codemirror"
      value={value}
      onChange={(e) => onChange?.(e.target.value)}
    />
  ),
}))
vi.mock('@codemirror/lang-markdown', () => ({ markdown: () => ({}) }))
vi.mock('@codemirror/theme-one-dark', () => ({ oneDark: {} }))

// MarkdownDiff — stub to avoid heavy diffing in unit tests
vi.mock('@/components/admin/MarkdownDiff', () => ({
  MarkdownDiff: () => <div data-testid="markdown-diff-stub" />,
}))

// TanStack Router — stub createFileRoute so Route.options.component is accessible.
// createFileRoute(path) → returns a function that accepts { component } config
// and stores it in `.options`. useNavigate returns a no-op stub.
vi.mock('@tanstack/react-router', async (importActual) => {
  const actual = await importActual<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    createFileRoute: (_path: string) => (opts: { component: React.ComponentType }) => ({
      options: opts,
      useParams: vi.fn(() => ({ role: 'senior' })),
    }),
    useNavigate: () => vi.fn(),
  }
})

// TanStack Query — stub useQuery/useMutation for contracts editor
vi.mock('@tanstack/react-query', async (importActual) => {
  const actual = await importActual<typeof import('@tanstack/react-query')>()
  return {
    ...actual,
    useQuery: vi.fn(() => ({
      data: {
        id: 'tpl-1',
        targetRole: 'SENIOR',
        version: 3,
        bodyMarkdown: '# Шаблон\n\nТекст контракта',
        isActive: true,
        customVariables: [],
      },
      isLoading: false,
    })),
    useMutation: vi.fn(() => ({
      mutate: vi.fn(),
      isPending: false,
    })),
    useQueryClient: vi.fn(() => ({
      invalidateQueries: vi.fn(),
    })),
  }
})

// axios API — the contracts editor preview now POSTs to /preview-pdf and renders
// the returned PDF blob via PdfPreview. Default the mock to resolve a blob so the
// preview flow succeeds; individual tests can override.
const apiPostMock = vi.fn()
vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: (...args: unknown[]) => apiPostMock(...args) },
}))

// task-i18n-stage3a (Task 1), fix-round 2 (MUT-1/MUT-2): TosNewPage's publish
// success/error toasts (its OWN catalog strings) are only reachable if
// `sonner` is mockable — real `toast` is a no-op-ish singleton with no
// jsdom rendering target, so asserting "was called with X" needs the mock.
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

// URL.createObjectURL / revokeObjectURL are not in happy-dom — stub them so the
// PdfPreview blob flow works in tests.
const FAKE_BLOB_URL = 'blob:preview-pdf'
beforeEach(() => {
  apiPostMock.mockReset()
  apiPostMock.mockResolvedValue({ data: new Blob(['%PDF-1.4'], { type: 'application/pdf' }) })
  URL.createObjectURL = vi.fn(() => FAKE_BLOB_URL)
  URL.revokeObjectURL = vi.fn()
})

function resolveFlushPromises() {
  return act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

// ─── TosNewPage layout tests ──────────────────────────────────────────────────

describe('TosNewPage layout', () => {
  // task-i18n-stage3a (Task 1): tos.new.tsx now calls `useLingui()` —
  // every render needs an `I18nProvider` ancestor (SPEC-H-1).
  async function renderTosPage() {
    // TosNewPage is not exported directly; access via Route.options.component
    const mod = await import('../tos.new')
    const TosPage = mod.Route.options?.component as React.ComponentType | undefined
    if (!TosPage) throw new Error('TosNewPage component not found on Route')
    return render(<TosPage />, { wrapper: I18nTestProvider })
  }

  beforeEach(async () => {
    await loadCatalog('uk')
    const { useQuery } = vi.mocked(await import('@tanstack/react-query'))
    useQuery.mockReturnValue({
      data: {
        id: 'tos-1',
        version: 2,
        bodyMarkdown: '# Terms of Service\n\nТекст ToS.',
        isActive: true,
        createdAt: '2024-01-01T00:00:00.000Z',
      },
      isLoading: false,
    } as ReturnType<typeof useQuery>)
  })

  it('shows no skeleton before the pending delay, then the skeleton while the current ToS loads', async () => {
    const { useQuery } = vi.mocked(await import('@tanstack/react-query'))
    useQuery.mockReturnValue({ data: undefined, isLoading: true } as ReturnType<typeof useQuery>)
    await renderTosPage()
    await expectRoutePendingPhases()
    expect(screen.queryByTestId('tos-editor-wrapper')).not.toBeInTheDocument()
  })

  it('renders full-width editor wrapper for ToS', async () => {
    await renderTosPage()
    await resolveFlushPromises()

    const wrapper = screen.getByTestId('tos-editor-wrapper')
    expect(wrapper).toBeInTheDocument()
    expect(wrapper.closest('.grid-cols-2')).toBeNull()
  })

  it('renders «Предпросмотр» button in ToS header', async () => {
    await renderTosPage()
    await resolveFlushPromises()

    expect(screen.getByTestId('preview-tos-button')).toBeInTheDocument()
  })

  it('ToS preview dialog opens on button click', async () => {
    const user = userEvent.setup()
    await renderTosPage()
    await resolveFlushPromises()

    await user.click(screen.getByTestId('preview-tos-button'))

    await waitFor(() => {
      expect(screen.getByTestId('preview-tos-dialog-document')).toBeInTheDocument()
    })
  })

  it('ToS preview dialog closes on «Закрыть» click', async () => {
    const user = userEvent.setup()
    await renderTosPage()
    await resolveFlushPromises()

    await user.click(screen.getByTestId('preview-tos-button'))
    await waitFor(() => {
      expect(screen.getByTestId('preview-tos-dialog-document')).toBeInTheDocument()
    })

    // Close — shadcn Dialog removes content from DOM
    await user.click(screen.getByTestId('preview-tos-dialog-close'))
    await waitFor(() => {
      expect(screen.queryByTestId('preview-tos-dialog-document')).not.toBeInTheDocument()
    })
  })

  // MUT-1 (fix-round 2): the back button's aria-label was only ever
  // rendered, never asserted, by the four tests above.
  it('back button carries the catalog aria-label', async () => {
    await renderTosPage()
    await resolveFlushPromises()

    expect(screen.getByRole('button', { name: 'Назад до умов використання' })).toBeInTheDocument()
  })

  // MUT-1: pins the ArithmeticOperator on the header's OWN "next version"
  // line (`currentTos.version + 1`, unguarded — this branch only renders
  // when `currentTos` exists) — exact text catches +1 flipped to -1 (fixture
  // version is 2, so this must read exactly "v3 (поточна — v2)").
  it('shows the next/current version numbers in the header when a current ToS exists', async () => {
    await renderTosPage()
    await resolveFlushPromises()

    expect(
      screen.getByText(
        (_content, element) =>
          element?.tagName === 'P' && element.textContent === 'Наступна версія: v3 (поточна — v2)',
      ),
    ).toBeInTheDocument()
  })

  // MUT-1: the publish-confirm dialog's OWN version arithmetic
  // (`(currentTos?.version ?? 0) + 1`) has THREE survivors — `??`→`&&`,
  // `?.`→`.`, `+1`→`-1` — none reachable by the fixture above, which always
  // supplies a non-null `currentTos` (so `?.` vs `.` never differs there).
  // Rendering with NO current ToS at all is what makes every one of them
  // observable: `?.` becomes required (a bare `.` on null throws), `?? 0`
  // is the only thing keeping the number defined, and the result (v1, not
  // v-1 or v(NaN)) pins the arithmetic.
  it('publish-confirm dialog shows "v1" when there is no current ToS yet (?? / ?. / +1 all exercised)', async () => {
    const user = userEvent.setup()
    const { useQuery } = vi.mocked(await import('@tanstack/react-query'))
    // `mockReturnValue` (persistent), not `-Once` — TosNewPage re-renders
    // more than once before the dialog check (typing into the mock editor
    // triggers a state update), and `useQuery` is called again on every
    // render; a `-Once` override is consumed by the FIRST render and later
    // renders fall back to the shared version:2 default, silently
    // re-defining `currentTos` out from under the assertion. Restored at
    // the end so later tests in this file get the shared default back.
    useQuery.mockReturnValue({
      data: null,
      isLoading: false,
    } as ReturnType<typeof useQuery>)

    try {
      await renderTosPage()
      await resolveFlushPromises()

      expect(screen.getByText('Перша версія')).toBeInTheDocument()

      // No `currentTos.bodyMarkdown` to fall back to here — the publish
      // button stays `disabled` (`currentBody.trim() === ''`) until the
      // editor itself has content.
      await user.type(screen.getByTestId('mock-codemirror'), 'Draft text')

      await user.click(screen.getByTestId('publish-tos-button'))
      await waitFor(() => {
        expect(
          screen.getByRole('heading', { name: 'Опублікувати нову версію умов (v1)?' }),
        ).toBeInTheDocument()
      })
    } finally {
      useQuery.mockReturnValue({
        data: {
          id: 'tos-1',
          version: 2,
          bodyMarkdown: '# Terms of Service\n\nТекст ToS.',
          isActive: true,
          createdAt: '2024-01-01T00:00:00.000Z',
        },
        isLoading: false,
      } as ReturnType<typeof useQuery>)
    }
  })

  // MUT-1: the publish mutation's `onSuccess` toast — never fires under the
  // file's shared static `useMutation` mock (`mutate: vi.fn()`, no-op).
  // This test overrides it to actually invoke the callback the real hook
  // would. `mockImplementation` (not `-Once`) — TosNewPage re-renders more
  // than once before the click (state updates, Suspense settling), and each
  // render calls `useMutation` again; a `-Once` override gets consumed by
  // an earlier render and the click ends up back on the no-op default.
  // Restored to the shared default at the end so later tests in this file
  // aren't affected.
  it('publish success shows the catalog toast', async () => {
    const user = userEvent.setup()
    const { useMutation } = vi.mocked(await import('@tanstack/react-query'))
    const { toast } = vi.mocked(await import('sonner'))
    useMutation.mockImplementation(
      (opts) =>
        ({
          mutate: () => opts.onSuccess?.(undefined, undefined, undefined, undefined as never),
          isPending: false,
        }) as unknown as ReturnType<typeof useMutation>,
    )

    try {
      await renderTosPage()
      await resolveFlushPromises()

      await user.click(screen.getByTestId('publish-tos-button'))
      await waitFor(() => {
        expect(screen.getByTestId('confirm-publish-tos-button')).toBeInTheDocument()
      })
      await user.click(screen.getByTestId('confirm-publish-tos-button'))

      expect(toast.success).toHaveBeenCalledWith(
        'Нову версію умов використання опубліковано. Користувачі побачать сповіщення.',
      )
    } finally {
      useMutation.mockImplementation(
        () => ({ mutate: vi.fn(), isPending: false }) as unknown as ReturnType<typeof useMutation>,
      )
    }
  })

  // MUT-1: mirrors the success test above for the `onError` branch.
  it('publish failure shows the catalog error toast', async () => {
    const user = userEvent.setup()
    const { useMutation } = vi.mocked(await import('@tanstack/react-query'))
    const { toast } = vi.mocked(await import('sonner'))
    useMutation.mockImplementation(
      (opts) =>
        ({
          mutate: () => opts.onError?.(new Error('boom'), undefined, undefined, undefined as never),
          isPending: false,
        }) as unknown as ReturnType<typeof useMutation>,
    )

    try {
      await renderTosPage()
      await resolveFlushPromises()

      await user.click(screen.getByTestId('publish-tos-button'))
      await waitFor(() => {
        expect(screen.getByTestId('confirm-publish-tos-button')).toBeInTheDocument()
      })
      await user.click(screen.getByTestId('confirm-publish-tos-button'))

      expect(toast.error).toHaveBeenCalledWith(
        'Помилка під час публікації версії умов використання',
      )
    } finally {
      useMutation.mockImplementation(
        () => ({ mutate: vi.fn(), isPending: false }) as unknown as ReturnType<typeof useMutation>,
      )
    }
  })
})
