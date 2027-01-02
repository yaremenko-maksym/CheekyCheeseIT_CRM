/**
 * contracts-editor-layout.test.tsx
 *
 * Tests for the full-width admin contract template editor layout (feat: full-width refactor).
 *
 * Covers:
 *   1. ContractPreview — custom variable substitution (defaultValue / key fallback)
 *   2. ContractPreview — system token highlighted (mark.preview-token-system)
 *   3. ContractPreview — unknown token highlighted (mark.preview-token-unknown)
 *   4. ContractPreview — GFM table rendered (thead/tbody/th/td)
 *   5. ContractPreview — custom vars substituted inside table cells
 *   6. ContractEditorPage — full-width editor wrapper present (no 2-column grid)
 *   7. ContractEditorPage — variables panel below editor
 *   8. ContractEditorPage — «Предпросмотр» button present in header
 *   9. ContractEditorPage — preview dialog opens on button click
 *  10. ContractEditorPage — preview dialog closes on «Закрыть» click
 *  11. ContractEditorPage — «Опубликовать» button leads to confirm dialog
 *  12. TosNewPage — full-width editor wrapper present
 *  13. TosNewPage — «Предпросмотр» button present in header
 *  14. TosNewPage — preview dialog opens on button click
 *  15. TosNewPage — preview dialog closes on «Закрыть» click
 */

import { render, screen, act, waitFor, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { CustomVariable } from '@crm/shared'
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

// contractTokenHighlight — no-op in tests (no real CM view)
vi.mock('@/components/contracts/contractTokenHighlight', () => ({
  buildTokenHighlightExtension: () => [],
  injectTokenHighlightStyles: () => undefined,
}))

// VariablesPanel — lightweight stub (we test integration of position, not panel internals)
vi.mock('@/components/contracts/VariablesPanel', () => ({
  VariablesPanel: ({ companyDetails }: { companyDetails?: { companyName: string } }) => (
    <div data-testid="variables-panel-stub">VariablesPanel {companyDetails?.companyName}</div>
  ),
}))

vi.mock('@/hooks/use-company-details', () => ({
  useCompanyDetails: () => ({ data: { companyName: 'Test Company' } }),
}))

// MarkdownDiff — stub to avoid heavy diffing in unit tests
vi.mock('@/components/admin/MarkdownDiff', () => ({
  MarkdownDiff: () => <div data-testid="markdown-diff-stub" />,
}))

// TanStack Router — stub createFileRoute so Route.options.component is accessible.
// createFileRoute(path) → returns a function that accepts { component } config
// and stores it in `.options`. useNavigate returns one shared stub.
const navigate = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', async (importActual) => {
  const actual = await importActual<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    createFileRoute: (_path: string) => (opts: { component: React.ComponentType }) => ({
      options: opts,
      useParams: vi.fn(() => ({ role: 'senior' })),
    }),
    useNavigate: () => navigate,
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

// ─── Imports after mocks ──────────────────────────────────────────────────────

import { ContractPreview } from '../contracts.$role'

// ─── ContractPreview unit tests ───────────────────────────────────────────────

const BODY_WITH_CUSTOM = 'Привет, {{clientName}}! Город: {{city}}.'
const BODY_WITH_SYSTEM = 'Имя: {{employeeName}}, дата: {{onboardingDate}}.'
const BODY_WITH_UNKNOWN = 'Ссылка: {{unknownField123}}.'
const BODY_WITH_TABLE = `
| Параметр | Значение |
|----------|----------|
| Имя | {{employeeName}} |
| Город | {{city}} |
`

const CUSTOM_VARS: CustomVariable[] = [
  { key: 'clientName', label: 'Имя клиента', defaultValue: 'Иван Петров' },
  { key: 'city', label: 'Город', defaultValue: 'Київ' },
]

function resolveFlushPromises() {
  return act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

describe('ContractPreview', () => {
  it('substitutes custom variables using their defaultValue', async () => {
    render(<ContractPreview body={BODY_WITH_CUSTOM} customVariables={CUSTOM_VARS} />)
    await resolveFlushPromises()

    // Custom vars with defaultValue should appear as plain text
    expect(screen.getByText(/Иван Петров/)).toBeInTheDocument()
    expect(screen.getByText(/Київ/)).toBeInTheDocument()
  })

  it('falls back to key when custom variable has no defaultValue', async () => {
    const vars: CustomVariable[] = [{ key: 'noDefault', label: 'Без значения' }]
    render(<ContractPreview body="Привет, {{noDefault}}!" customVariables={vars} />)
    await resolveFlushPromises()

    // fallback = key itself
    expect(screen.getByText(/noDefault/)).toBeInTheDocument()
  })

  it('highlights system tokens with mark.preview-token-system', async () => {
    render(<ContractPreview body={BODY_WITH_SYSTEM} customVariables={[]} />)
    await resolveFlushPromises()

    const marks = document.querySelectorAll('mark.preview-token-system')
    expect(marks.length).toBeGreaterThan(0)

    // At least one mark should contain the system token text
    const markTexts = Array.from(marks).map((m) => m.textContent)
    expect(markTexts.some((t) => t?.includes('employeeName'))).toBe(true)
  })

  it('highlights unknown tokens with mark.preview-token-unknown', async () => {
    render(<ContractPreview body={BODY_WITH_UNKNOWN} customVariables={[]} />)
    await resolveFlushPromises()

    const marks = document.querySelectorAll('mark.preview-token-unknown')
    expect(marks.length).toBeGreaterThan(0)
    expect(marks[0]?.textContent).toContain('unknownField123')
  })

  it('renders GFM table with thead/tbody structure (remarkGfm)', async () => {
    render(<ContractPreview body={BODY_WITH_TABLE} customVariables={CUSTOM_VARS} />)
    await resolveFlushPromises()

    expect(document.querySelector('table')).toBeInTheDocument()
    expect(document.querySelector('thead')).toBeInTheDocument()
    expect(document.querySelector('tbody')).toBeInTheDocument()
  })

  it('substitutes custom vars inside table cells', async () => {
    render(<ContractPreview body={BODY_WITH_TABLE} customVariables={CUSTOM_VARS} />)
    await resolveFlushPromises()

    // {{city}} is a custom var → should render as "Київ" in table cell
    const cells = Array.from(document.querySelectorAll('td'))
    const cityCell = cells.find((c) => c.textContent?.includes('Київ'))
    expect(cityCell).toBeInTheDocument()
  })

  it('highlights system tokens inside table cells', async () => {
    render(<ContractPreview body={BODY_WITH_TABLE} customVariables={CUSTOM_VARS} />)
    await resolveFlushPromises()

    // {{employeeName}} is system → mark.preview-token-system inside td
    const marks = document.querySelectorAll('td mark.preview-token-system')
    expect(marks.length).toBeGreaterThan(0)
  })
})

// ─── ContractEditorPage layout tests ─────────────────────────────────────────

// We import the page component directly — Route.useParams() returns the mocked role
describe('ContractEditorPage layout', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    // Mock useParams to return role=SENIOR for the route component
    const { useQuery } = vi.mocked(await import('@tanstack/react-query'))
    useQuery.mockReturnValue({
      data: {
        id: 'tpl-1',
        targetRole: 'SENIOR',
        version: 3,
        bodyMarkdown: '# Template body',
        isActive: true,
        customVariables: [],
      },
      isLoading: false,
    } as ReturnType<typeof useQuery>)
  })

  async function renderContractEditor(role = 'senior') {
    // Dynamically import to get the component after mocks are in place
    const mod = await import('../contracts.$role')

    // Patch Route.useParams inside the module (TanStack Router mock doesn't
    // provide params at unit-test level — we inject directly)
    const { Route } = mod
    vi.spyOn(Route, 'useParams').mockReturnValue({ role })

    // ContractEditorPage is not exported — access via Route.options.component
    const Page = mod.Route.options?.component as React.ComponentType | undefined
    if (!Page) throw new Error('ContractEditorPage component not found on Route')
    // task-i18n-stage3a (Task 1) blast-radius: renders the shared
    // `DialogContent`/`DatePickerField` (`components/ui/`), which now call
    // `useLingui()` — outside this describe block's own perimeter
    // (`admin/contracts.$role.tsx` migrates in a later wave), so only the
    // render wrapper changes here.
    return render(<Page />, { wrapper: I18nTestProvider })
  }

  // The `:role` URL segment is user-editable, so an unparseable value must
  // render nothing rather than fall through to the editor. That guard moved
  // BELOW every hook in this PR (Rules of Hooks — see the comment at its new
  // site); this pins that relocating it did not defang it. Without the guard
  // the page renders the SENIOR editor — `role` falls back to 'SENIOR' so the
  // hooks can be declared unconditionally — which would silently serve the
  // wrong template for a bogus URL.
  // `manager` is a real role that signs no contract: its template would have no reader.
  it.each(['bogus', 'admin', '', 'manager'])(
    'goes back to the list when the :role param names no template (%j)',
    async (badRole) => {
      navigate.mockClear()
      await renderContractEditor(badRole)
      await resolveFlushPromises()

      expect(screen.queryByTestId('contract-editor-wrapper')).not.toBeInTheDocument()
      expect(screen.queryByTestId('variables-panel-wrapper')).not.toBeInTheDocument()
      expect(navigate).toHaveBeenCalledWith({ to: '/admin/contracts', replace: true })
    },
  )

  it('shows no skeleton before the pending delay, then the skeleton while the template loads', async () => {
    const { useQuery } = vi.mocked(await import('@tanstack/react-query'))
    useQuery.mockReturnValue({ data: undefined, isLoading: true } as ReturnType<typeof useQuery>)
    await renderContractEditor()
    await expectRoutePendingPhases()
    expect(screen.queryByTestId('contract-editor-wrapper')).not.toBeInTheDocument()
  })

  it('renders full-width editor wrapper (not 2-column grid)', async () => {
    await renderContractEditor()
    await resolveFlushPromises()

    const wrapper = screen.getByTestId('contract-editor-wrapper')
    expect(wrapper).toBeInTheDocument()
    // Must NOT be inside a grid-cols-2 element
    expect(wrapper.closest('.grid-cols-2')).toBeNull()
  })

  it('hands the saved company details to the variables panel', async () => {
    await renderContractEditor()
    await resolveFlushPromises()

    expect(screen.getByTestId('variables-panel-stub')).toHaveTextContent('Test Company')
  })

  it('renders variables panel below editor', async () => {
    await renderContractEditor()
    await resolveFlushPromises()

    const editorWrapper = screen.getByTestId('contract-editor-wrapper')
    const varsWrapper = screen.getByTestId('variables-panel-wrapper')
    expect(editorWrapper).toBeInTheDocument()
    expect(varsWrapper).toBeInTheDocument()

    // variables-panel-wrapper must come AFTER contract-editor-wrapper in DOM
    const position =
      editorWrapper.compareDocumentPosition(varsWrapper) & Node.DOCUMENT_POSITION_FOLLOWING
    expect(position).toBeTruthy()
  })

  it('renders «Предпросмотр» button in header', async () => {
    await renderContractEditor()
    await resolveFlushPromises()

    expect(screen.getByTestId('preview-template-button')).toBeInTheDocument()
  })

  it('preview dialog is not in DOM initially (Dialog unmounts when closed)', async () => {
    await renderContractEditor()
    await resolveFlushPromises()

    // shadcn Dialog removes DialogContent from DOM when closed
    expect(screen.queryByTestId('preview-dialog-document')).not.toBeInTheDocument()
  })

  it('preview dialog opens on «Предпросмотр» button click', async () => {
    const user = userEvent.setup()
    await renderContractEditor()
    await resolveFlushPromises()

    const btn = screen.getByTestId('preview-template-button')
    await user.click(btn)

    await waitFor(() => {
      expect(screen.getByTestId('preview-dialog-document')).toBeInTheDocument()
    })
  })

  it('preview drives the PDF flow: POSTs to /preview-pdf and renders PdfPreview (not HTML mock)', async () => {
    const user = userEvent.setup()
    await renderContractEditor()
    await resolveFlushPromises()

    await user.click(screen.getByTestId('preview-template-button'))

    // The dialog now contains the PdfPreview component (PDF iframe), not the old
    // ReactMarkdown HTML document (contract-preview-content).
    await waitFor(() => {
      expect(screen.getByTestId('contract-preview-pdf')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('contract-preview-content')).not.toBeInTheDocument()

    // It fetched the PDF from the new endpoint with the editor markdown + role.
    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith(
        '/contracts/templates/preview-pdf',
        expect.objectContaining({ role: 'SENIOR' }),
        expect.objectContaining({ responseType: 'blob' }),
      )
    })
  })

  it('preview dialog closes on «Закрыть» button click', async () => {
    const user = userEvent.setup()
    await renderContractEditor()
    await resolveFlushPromises()

    // Open
    await user.click(screen.getByTestId('preview-template-button'))
    await waitFor(() => {
      expect(screen.getByTestId('preview-dialog-document')).toBeInTheDocument()
    })

    // Close — shadcn Dialog removes content from DOM
    await user.click(screen.getByTestId('preview-dialog-close'))
    await waitFor(() => {
      expect(screen.queryByTestId('preview-dialog-document')).not.toBeInTheDocument()
    })
  })

  it('«Опубликовать» button opens publish-confirm-dialog', async () => {
    const user = userEvent.setup()
    await renderContractEditor()
    await resolveFlushPromises()

    await user.click(screen.getByTestId('publish-template-button'))

    await waitFor(() => {
      expect(screen.getByTestId('publish-confirm-dialog')).toBeVisible()
    })
  })

  // task-i18n-stage3c-pr4 — the mutation gate flagged all four of these:
  // back-button's own aria-label, the confirm dialog's `template.version + 1`
  // arithmetic, and both states of the publish button's label were never
  // asserted before this migration.
  it('preview dialog titles the role and names the appended requisites block', async () => {
    const user = userEvent.setup()
    await renderContractEditor()
    await resolveFlushPromises()

    await user.click(screen.getByTestId('preview-template-button'))

    await waitFor(() => {
      expect(screen.getByText('Попередній перегляд PDF — Сеньйор')).toBeInTheDocument()
    })
    const description = screen.getByTestId('preview-dialog').textContent ?? ''
    expect(description).toContain('Так виглядатиме договір у PDF')
    expect(description).toContain('{{...}}')
    expect(description).toContain('підставляться автоматично під час підписання')
    // Company-account removal S2: contracts carry no company requisites block.
    expect(description).not.toContain('Реквізити компанії')
  })

  it('back-button has an accessible name', async () => {
    await renderContractEditor()
    await resolveFlushPromises()

    expect(screen.getByRole('button', { name: 'Назад до списку' })).toBeInTheDocument()
  })

  it('publish-confirm-dialog titles the NEXT version (template.version + 1)', async () => {
    const user = userEvent.setup()
    await renderContractEditor()
    await resolveFlushPromises()

    await user.click(screen.getByTestId('publish-template-button'))

    // Mocked template.version is 3 — the dialog proposes v4, not v3 or v2.
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Опублікувати нову версію (v4)?' }),
      ).toBeInTheDocument()
    })
  })

  it('confirm-publish-button reads "Публікація…" once the mutation is pending', async () => {
    const user = userEvent.setup()
    // `useMutation` is mocked module-wide (default: `isPending: false`) —
    // start idle so the dialog can open (the OUTER "publish-template-button"
    // is itself disabled while `isPending`, per its own `disabled` prop), then
    // flip the mock and re-render — the same override pattern the TosNewPage
    // tests below use for their own mutation. Restored at the end so later
    // tests in this file are unaffected.
    const { useMutation } = vi.mocked(await import('@tanstack/react-query'))
    try {
      const { rerender } = await renderContractEditor()
      await resolveFlushPromises()

      await user.click(screen.getByTestId('publish-template-button'))
      const confirmBtn = await screen.findByTestId('confirm-publish-button')
      expect(confirmBtn).toHaveTextContent('Опублікувати')

      useMutation.mockImplementation(
        () => ({ mutate: vi.fn(), isPending: true }) as unknown as ReturnType<typeof useMutation>,
      )
      const mod = await import('../contracts.$role')
      const Page = mod.Route.options?.component as React.ComponentType
      rerender(<Page />)

      expect(screen.getByTestId('confirm-publish-button')).toHaveTextContent('Публікація…')
    } finally {
      useMutation.mockImplementation(
        () => ({ mutate: vi.fn(), isPending: false }) as unknown as ReturnType<typeof useMutation>,
      )
    }
  })

  it('publish-confirm-dialog proposes v1 when there is no active template yet (template is null)', async () => {
    const user = userEvent.setup()
    // `template?.version` — a role with no active template ever published
    // yet (a real state: `useQuery` returns `data: null`, see
    // `contracts.$role.tsx`'s own `ContractTemplateRow | null` type). The
    // body still needs typed content for the publish button to enable.
    const { useQuery } = vi.mocked(await import('@tanstack/react-query'))
    useQuery.mockReturnValue({ data: null, isLoading: false } as ReturnType<typeof useQuery>)

    await renderContractEditor()
    await resolveFlushPromises()
    fireEvent.change(screen.getByTestId('mock-codemirror'), {
      target: { value: '# First version' },
    })

    await user.click(screen.getByTestId('publish-template-button'))
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Опублікувати нову версію (v1)?' }),
      ).toBeInTheDocument()
    })
  })

  it('confirm-publish-button reads "Опублікувати" when idle', async () => {
    const user = userEvent.setup()
    await renderContractEditor()
    await resolveFlushPromises()

    await user.click(screen.getByTestId('publish-template-button'))
    const confirmBtn = await screen.findByTestId('confirm-publish-button')
    expect(confirmBtn).toHaveTextContent('Опублікувати')
  })
})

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
  it.each([
    [
      'any other failure: the catalog error toast',
      new Error('boom'),
      'Помилка під час публікації версії умов використання',
    ],
    [
      'the same text: the text of the refusal',
      {
        response: {
          status: 409,
          data: { statusCode: 409, code: 'TOS_TEXT_UNCHANGED', message: 'x' },
        },
      },
      'Не вдалося опублікувати умови: текст не змінено',
    ],
  ])('publish failure, %s', async (_name, error, text) => {
    const user = userEvent.setup()
    const { useMutation } = vi.mocked(await import('@tanstack/react-query'))
    const { toast } = vi.mocked(await import('sonner'))
    useMutation.mockImplementation(
      (opts) =>
        ({
          mutate: () => opts.onError?.(error as Error, undefined, undefined, undefined as never),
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

      expect(toast.error).toHaveBeenCalledWith(text)
    } finally {
      useMutation.mockImplementation(
        () => ({ mutate: vi.fn(), isPending: false }) as unknown as ReturnType<typeof useMutation>,
      )
    }
  })
})
