/**
 * task-receipts-frontend — `ReceiptInput.explorerOnly` interaction tests
 * (design-spec §4.1).
 *
 * Pins:
 * 1. Default (explorerOnly=false): tab-toggle («Файл»/«Ссылка») renders.
 * 2. explorerOnly=true: tab-toggle is GONE entirely (not disabled — a single
 *    remaining tab in a 2-way toggle reads as broken); only the url field +
 *    explorer hint render.
 * 3. Switching explorerOnly true→false→true doesn't crash and correctly
 *    toggles the tab-toggle's presence.
 * 4. Auto-normalization: when explorerOnly flips to true while state.mode is
 *    'file', the component resets to an empty url-mode state (no orphaned
 *    file-chosen state hidden behind a currency switch).
 * 5. `error` prop renders a destructive ring on the url input (no text —
 *    callers own the error text, existing `fieldErrors.receipt` pattern).
 */
import { useState } from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
// task-i18n-stage3a (Task 2) — `ReceiptInput` mounts the shared
// `UploadProgress`/`useUploadDocument`-adjacent surface which now calls
// `useLingui()`, which needs an `I18nProvider` in the tree.
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeEach(async () => {
  await loadCatalog('uk')
})

// The "file already selected" harness below seeds a documentId, which makes
// `useDocumentDownloadUrl` (inside ReceiptInput) fire — mock the API boundary
// so that never hits the real network in this unit test.
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockResolvedValue({ data: { url: 'https://cdn.example.com/receipt.png' } }),
    post: vi.fn().mockResolvedValue({ data: { id: 'doc-1' } }),
  },
}))

// SO-4: the field reads the viewer's role; undefined = no signed-in user (the default context).
let authRole: string | undefined
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: authRole ? { id: 'u-1', role: authRole } : null }),
}))

import { ReceiptInput, emptyReceiptState, type ReceiptState } from '../ReceiptInput'

function Harness({ initialExplorerOnly = false }: { initialExplorerOnly?: boolean }) {
  const [state, setState] = useState<ReceiptState>(emptyReceiptState())
  const [explorerOnly, setExplorerOnly] = useState(initialExplorerOnly)
  return (
    <div>
      <button
        type="button"
        onClick={() => setExplorerOnly((v) => !v)}
        data-testid="toggle-explorer"
      >
        toggle
      </button>
      <ReceiptInput state={state} onChange={setState} explorerOnly={explorerOnly} />
    </div>
  )
}

function renderHarness(initialExplorerOnly = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <Harness initialExplorerOnly={initialExplorerOnly} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

describe('ReceiptInput — explorerOnly rendering', () => {
  it('default (explorerOnly=false): tab-toggle renders with both modes', () => {
    renderHarness(false)
    expect(screen.getByTestId('receipt-input-mode-file')).toHaveTextContent('Файл')
    expect(screen.getByTestId('receipt-input-mode-url')).toHaveTextContent('Посилання')
    expect(screen.queryByTestId('receipt-input-explorer-hint')).not.toBeInTheDocument()
    // task-i18n-stage3d-pr2 (mutation gate): the default `label` prop —
    // resolved via `label ?? t\`...\`` since a module-level default would
    // freeze before the macro can run — was never asserted anywhere.
    expect(screen.getByText('Чек / підтвердження')).toBeInTheDocument()
    // Empty-state picker CTA (both lines) — also unasserted before this wave.
    expect(screen.getByText('Натисніть, щоб вибрати файл')).toBeInTheDocument()
    expect(screen.getByText('JPG, PNG, PDF — до 10 МБ')).toBeInTheDocument()
  })

  it('explorerOnly=true: tab-toggle is entirely absent, only the url field + hint render', () => {
    renderHarness(true)
    expect(screen.queryByTestId('receipt-input-mode-file')).not.toBeInTheDocument()
    expect(screen.queryByTestId('receipt-input-mode-url')).not.toBeInTheDocument()
    expect(screen.getByTestId('receipt-input-url-field')).toBeInTheDocument()
    expect(screen.getByTestId('receipt-input-explorer-hint')).toHaveTextContent(
      'Посилання на blockchain-explorer (etherscan.io, tronscan.org, bscscan.com та ін.)',
    )
  })

  it('toggling explorerOnly back off restores the tab-toggle', () => {
    renderHarness(true)
    fireEvent.click(screen.getByTestId('toggle-explorer'))
    expect(screen.getByTestId('receipt-input-mode-file')).toBeInTheDocument()
    expect(screen.getByTestId('receipt-input-mode-url')).toBeInTheDocument()
  })

  it('typing an explorer url in explorerOnly mode updates the field value', () => {
    renderHarness(true)
    const field = screen.getByTestId('receipt-input-url-field')
    fireEvent.change(field, { target: { value: 'https://etherscan.io/tx/0xabc' } })
    expect(field).toHaveValue('https://etherscan.io/tx/0xabc')
  })

  it('error prop renders a destructive ring on the url input', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const state = emptyReceiptState()
    render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <ReceiptInput state={state} onChange={() => {}} explorerOnly error="Неверный домен" />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    expect(screen.getByTestId('receipt-input-url-field')).toHaveClass('border-destructive')
  })
})

describe('ReceiptInput — explorerOnly auto-normalization (file → url)', () => {
  it('switching explorerOnly to true while a file is "selected" resets to an empty url state', () => {
    // Start in a file-mode state with a documentId (simulating an already
    // uploaded file), then flip explorerOnly on — the component must reset
    // the state to url-mode with an EMPTY externalUrl (not leave the stale
    // file attached behind the newly-hidden tab-toggle).
    function FileHarness() {
      const [state, setState] = useState<ReceiptState>({
        mode: 'file',
        documentId: 'doc-1',
        externalUrl: '',
        fileName: 'receipt.png',
        previewUrl: null,
        mimeType: 'image/png',
      })
      const [explorerOnly, setExplorerOnly] = useState(false)
      return (
        <div>
          <button type="button" onClick={() => setExplorerOnly(true)} data-testid="force-explorer">
            force
          </button>
          <ReceiptInput state={state} onChange={setState} explorerOnly={explorerOnly} />
          <span data-testid="mode-probe">{state.mode}</span>
          <span data-testid="doc-probe">{state.documentId ?? ''}</span>
        </div>
      )
    }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <FileHarness />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    expect(screen.getByTestId('mode-probe')).toHaveTextContent('file')
    fireEvent.click(screen.getByTestId('force-explorer'))
    expect(screen.getByTestId('mode-probe')).toHaveTextContent('url')
    expect(screen.getByTestId('doc-probe')).toHaveTextContent('')
    expect(screen.getByTestId('receipt-input-url-field')).toHaveValue('')
  })
})

// task-i18n-stage3d-pr2 (mutation gate, AC10). The three file-selected
// sub-branches (image-with-preview / pdf / anything else) and the
// delete/replace controls were never rendered by any existing test — none
// of them seed `state.previewUrl`, and the FileHarness above only reaches
// the fallback ("Файл завантажено") branch without asserting its text.
describe('ReceiptInput — file-selected preview branches (mutation-gate coverage)', () => {
  function renderWithState(state: ReceiptState) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <ReceiptInput state={state} onChange={() => {}} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
  }

  it('image mimetype with a previewUrl renders the <img> preview (no fallback text)', () => {
    renderWithState({
      mode: 'file',
      documentId: null,
      externalUrl: '',
      fileName: 'photo.png',
      previewUrl: 'blob:local-preview',
      mimeType: 'image/png',
    })
    expect(screen.getByAltText('Прев’ю чека')).toBeInTheDocument()
    expect(screen.queryByText('Файл завантажено')).not.toBeInTheDocument()
    expect(screen.queryByText('PDF-документ')).not.toBeInTheDocument()
  })

  it('pdf mimetype (no previewUrl) renders the fileName + "PDF-документ" caption', () => {
    renderWithState({
      mode: 'file',
      documentId: 'doc-1',
      externalUrl: '',
      fileName: 'contract.pdf',
      previewUrl: null,
      mimeType: 'application/pdf',
    })
    expect(screen.getByText('contract.pdf')).toBeInTheDocument()
    expect(screen.getByText('PDF-документ')).toBeInTheDocument()
  })

  it('an unrecognised mimetype falls back to fileName + "Файл завантажено"', () => {
    renderWithState({
      mode: 'file',
      documentId: 'doc-1',
      externalUrl: '',
      fileName: 'archive.zip',
      previewUrl: null,
      mimeType: 'application/zip',
    })
    expect(screen.getByText('archive.zip')).toBeInTheDocument()
    expect(screen.getByText('Файл завантажено')).toBeInTheDocument()
  })

  it('a nameless file falls back to the generic "Документ" caption', () => {
    renderWithState({
      mode: 'file',
      documentId: 'doc-1',
      externalUrl: '',
      fileName: '',
      previewUrl: null,
      mimeType: 'application/zip',
    })
    expect(screen.getByText('Документ')).toBeInTheDocument()
  })

  it('delete and replace controls carry their localised labels', () => {
    renderWithState({
      mode: 'file',
      documentId: 'doc-1',
      externalUrl: '',
      fileName: 'contract.pdf',
      previewUrl: null,
      mimeType: 'application/pdf',
    })
    expect(screen.getByLabelText('Видалити файл')).toBeInTheDocument()
    expect(screen.getByText('Замінити')).toBeInTheDocument()
  })
})

// Owner D-RECEIPT (PR 7b): the API lets a MANAGER upload a RECEIPT only for a cash row in his scope,
// so without a row id the field is link mode only — no file picker, and no explorer wording (that
// belongs to `explorerOnly`). With a row id he gets the file / link toggle back.
describe('ReceiptInput — MANAGER without a cash row gets a link field only', () => {
  afterEach(() => {
    authRole = undefined
  })

  function renderWithRole(
    role: string,
    state: ReceiptState,
    onChange: (s: ReceiptState) => void = () => {},
    transactionId?: string,
  ) {
    authRole = role
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <ReceiptInput state={state} onChange={onChange} transactionId={transactionId} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
  }

  it('renders only the url field: no mode toggle, no file picker, no explorer hint', () => {
    renderWithRole('MANAGER', { ...emptyReceiptState(), mode: 'url' })
    expect(screen.queryByTestId('receipt-input-mode-file')).not.toBeInTheDocument()
    expect(screen.queryByTestId('receipt-input-mode-url')).not.toBeInTheDocument()
    expect(screen.queryByText('Натисніть, щоб вибрати файл')).not.toBeInTheDocument()
    expect(screen.getByTestId('receipt-input-url-field')).toBeInTheDocument()
    expect(screen.queryByTestId('receipt-input-explorer-hint')).not.toBeInTheDocument()
  })

  it('normalises a file-mode state to an empty url state', () => {
    const onChange = vi.fn()
    renderWithRole('MANAGER', emptyReceiptState(), onChange)
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'url', documentId: null }),
    )
  })

  it('shows the url field, never the file picker, even for a file-mode state not yet normalised', () => {
    renderWithRole('MANAGER', emptyReceiptState())
    expect(screen.queryByTestId('receipt-input-file')).not.toBeInTheDocument()
    expect(screen.getByTestId('receipt-input-url-field')).toBeInTheDocument()
  })

  it('a MANAGER with a cash row gets the file / link toggle and the file picker back', () => {
    const onChange = vi.fn()
    renderWithRole('MANAGER', emptyReceiptState(), onChange, 'tx-1')
    expect(screen.getByTestId('receipt-input-mode-file')).toBeInTheDocument()
    expect(screen.getByTestId('receipt-input-file')).toBeInTheDocument()
    expect(onChange).not.toHaveBeenCalled()
  })

  it.each(['ADMIN', 'SENIOR'])('%s keeps the file / link toggle', (role) => {
    renderWithRole(role, emptyReceiptState())
    expect(screen.getByTestId('receipt-input-mode-file')).toBeInTheDocument()
  })

  it('ADMIN in file mode gets the file picker and no url field', () => {
    renderWithRole('ADMIN', emptyReceiptState())
    expect(screen.getByTestId('receipt-input-file')).toBeInTheDocument()
    expect(screen.queryByTestId('receipt-input-url-field')).not.toBeInTheDocument()
  })

  it('ADMIN in url mode gets the url field and no file picker', () => {
    renderWithRole('ADMIN', { ...emptyReceiptState(), mode: 'url' })
    expect(screen.getByTestId('receipt-input-url-field')).toBeInTheDocument()
    expect(screen.queryByTestId('receipt-input-file')).not.toBeInTheDocument()
  })

  // The API scopes a MANAGER's RECEIPT by this id, so the upload must carry it.
  it('the picked file is uploaded with the cash row id', async () => {
    const { api } = await import('@/lib/axios')
    const post = vi.mocked(api.post)
    post.mockClear()
    renderWithRole('MANAGER', emptyReceiptState(), vi.fn(), 'tx-1')
    const file = new File(['%PDF-1.4'], 'receipt.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByTestId('receipt-input-file'), { target: { files: [file] } })
    await waitFor(() => expect(post).toHaveBeenCalled())
    const [url, form] = post.mock.calls[0] as [string, FormData]
    expect(url).toBe('/documents')
    expect(form.get('category')).toBe('RECEIPT')
    expect(form.get('transactionId')).toBe('tx-1')
  })
})
