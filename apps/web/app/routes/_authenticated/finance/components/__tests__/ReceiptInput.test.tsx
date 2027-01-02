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
 * 5. `error` prop renders a destructive ring on the url input and its text
 *    under the field.
 * 6. An explorer TRANSACTION link without a whole hash is reported when the
 *    person leaves the field.
 */
import { useState } from 'react'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
// task-i18n-stage3a (Task 2) — `ReceiptInput` mounts the shared
// `UploadProgress`/`useUploadDocument`-adjacent surface which now calls
// `useLingui()`, which needs an `I18nProvider` in the tree.
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { spyOnScroll } from '@/test/scroll-spy'
import { txLinkError } from '@/lib/tx-hash'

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

import {
  ReceiptInput,
  editedReceiptError,
  emptyReceiptState,
  type ReceiptState,
} from '../ReceiptInput'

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

describe('ReceiptInput — the tab that is already open', () => {
  it.each([
    ['url', { ...emptyReceiptState(), mode: 'url', externalUrl: 'https://files.example/old.pdf' }],
    ['file', { ...emptyReceiptState(), documentId: 'doc-1', previewUrl: 'https://cdn.example/r' }],
  ] as const)('a press on "%s" keeps the receipt', (mode, state) => {
    const onChange = vi.fn()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <ReceiptInput state={state} onChange={onChange} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    fireEvent.click(screen.getByTestId(`receipt-input-mode-${mode}`))
    expect(onChange).not.toHaveBeenCalled()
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

  it.each(['application/zip', 'application/pdf'])(
    'a nameless file (%s) falls back to the generic "Документ" caption',
    (mimeType) => {
      renderWithState({
        mode: 'file',
        documentId: 'doc-1',
        externalUrl: '',
        fileName: '',
        previewUrl: null,
        mimeType,
      })
      expect(screen.getByText('Документ')).toBeInTheDocument()
    },
  )

  it('delete and replace controls carry their localised labels', () => {
    renderWithState({
      mode: 'file',
      documentId: 'doc-1',
      externalUrl: '',
      fileName: 'contract.pdf',
      previewUrl: null,
      mimeType: 'application/pdf',
    })
    // Both are 44 px high and wide for a finger below 1024 px, and at least 24 px from there on.
    expect(screen.getByLabelText('Видалити файл')).toHaveClass('size-11', 'lg:size-6')
    expect(screen.getByText('Замінити')).toHaveClass('min-h-11', 'max-lg:min-w-11', 'lg:min-h-6')
    const openPicker = vi.spyOn(screen.getByTestId('receipt-input-file'), 'click')
    fireEvent.click(screen.getByText('Замінити'))
    expect(openPicker).toHaveBeenCalledTimes(1)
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

describe('ReceiptInput — the error under the field', () => {
  const MALFORMED = 'https://etherscan.io/tx/0xabc'
  const MALFORMED_TEXT = /Вкажіть повне посилання на транзакцію/

  function renderField(props: Partial<Parameters<typeof ReceiptInput>[0]> = {}) {
    function Field() {
      const [state, setState] = useState<ReceiptState>(
        props.state ?? { ...emptyReceiptState(), mode: 'url' },
      )
      return <ReceiptInput {...props} state={state} onChange={setState} />
    }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <Field />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
  }
  const field = () => screen.getByTestId('receipt-input-url-field')
  const type = (value: string) => fireEvent.change(field(), { target: { value } })

  it('a malformed transaction link is reported when the field is left, not while typing', () => {
    renderField()
    expect(field()).toHaveAttribute('aria-invalid', 'false')
    expect(field()).not.toHaveAttribute('aria-describedby')
    type(MALFORMED)
    expect(screen.queryByText(MALFORMED_TEXT)).not.toBeInTheDocument()

    fireEvent.blur(field())
    expect(screen.getByTestId('receipt-input-error')).toHaveTextContent(MALFORMED_TEXT)
    expect(field()).toHaveAttribute('aria-invalid', 'true')
    expect(field()).toHaveAccessibleDescription(MALFORMED_TEXT)
    expect(field()).toHaveClass('border-destructive')

    type(`${MALFORMED}d`)
    expect(screen.queryByText(MALFORMED_TEXT)).not.toBeInTheDocument()
    expect(field()).not.toHaveClass('border-destructive')
  })

  it.each([
    ['a link with a whole hash', `https://etherscan.io/tx/0x${'ab'.repeat(32)}`],
    ['a link to a document', 'https://drive.google.com/file/d/1'],
    ['an explorer link to an address', `https://etherscan.io/address/0x${'ab'.repeat(20)}`],
    ['an explorer of another chain', `https://tronscan.org/#/transaction/${'ab'.repeat(32)}`],
    ['an empty field', ''],
  ])('%s shows no error', (_label, value) => {
    renderField()
    type('x')
    type(value)
    fireEvent.blur(field())
    expect(screen.queryByTestId('receipt-input-error')).not.toBeInTheDocument()
    expect(field()).toHaveAttribute('aria-invalid', 'false')
  })

  it('a stored malformed link that nobody edited shows no error', () => {
    renderField({ state: { ...emptyReceiptState(), mode: 'url', externalUrl: MALFORMED } })
    fireEvent.blur(field())
    expect(screen.queryByText(MALFORMED_TEXT)).not.toBeInTheDocument()
  })

  it('a stored malformed link typed away and back shows no error', () => {
    renderField({ storedUrl: MALFORMED })
    type(`${MALFORMED}1`)
    fireEvent.blur(field())
    expect(screen.getByTestId('receipt-input-error')).toHaveTextContent(MALFORMED_TEXT)
    type(MALFORMED)
    fireEvent.blur(field())
    expect(screen.queryByTestId('receipt-input-error')).not.toBeInTheDocument()
  })

  it('the error of the form is shown once, under its own test id, and wins over the own one', () => {
    renderField({ error: 'Додайте чек', errorTestId: 'form-receipt-error' })
    type(MALFORMED)
    fireEvent.blur(field())
    expect(screen.getByTestId('form-receipt-error')).toHaveTextContent('Додайте чек')
    expect(screen.queryByText(MALFORMED_TEXT)).not.toBeInTheDocument()
    expect(field()).toHaveAccessibleDescription('Додайте чек')
  })

  it('a link pasted with spaces around it is taken without them', () => {
    renderField()
    // A browser keeps the spaces of a url field; happy-dom drops them, so it gets a text field.
    field().setAttribute('type', 'text')
    type(` https://etherscan.io/tx/0x${'ab'.repeat(32)} `)
    expect(field()).toHaveValue(`https://etherscan.io/tx/0x${'ab'.repeat(32)}`)
    fireEvent.blur(field())
    expect(screen.queryByTestId('receipt-input-error')).not.toBeInTheDocument()
    type(' https://etherscan.io/tx/0xabc ')
    fireEvent.blur(field())
    expect(screen.getByTestId('receipt-input-error')).toHaveTextContent(MALFORMED_TEXT)
  })

  it('a link to another site is named as that where only an explorer link is taken', () => {
    renderField({ explorerOnly: true })
    type('https://drive.google.com/file/d/1')
    fireEvent.blur(field())
    expect(screen.getByTestId('receipt-input-error')).toHaveTextContent(
      /Посилання має вести на etherscan.io/,
    )
  })

  // Leaving the field by a press on a button: a scroll between the press and the release moves
  // the button away and the click is lost.
  it('an error shown on blur does not scroll the form', async () => {
    const scrolled = spyOnScroll()
    renderField()
    type(MALFORMED)
    fireEvent.blur(field())
    expect(screen.getByTestId('receipt-input-error')).toBeInTheDocument()
    expect(await scrolled()).toEqual([])
  })

  it('the error of the form is shown in the file mode too', () => {
    renderField({ state: emptyReceiptState(), error: 'Додайте чек' })
    expect(screen.queryByTestId('receipt-input-url-field')).not.toBeInTheDocument()
    const error = screen.getByTestId('receipt-input-error')
    expect(error).toHaveTextContent('Додайте чек')
    // The gap between the error and the footer of the dialog after a scroll.
    expect(error).toHaveClass('scroll-my-3')
  })

  it('a wrong file button is marked, described by the error, and keeps its visible name', () => {
    renderField({ state: emptyReceiptState(), error: 'Додайте чек' })
    const button = screen.getByRole('button', { name: /^Натисніть, щоб вибрати файл/ })
    expect(button).toHaveAttribute('data-invalid-field', 'true')
    expect(button).not.toHaveAttribute('aria-invalid')
    expect(button).toHaveAccessibleDescription('Додайте чек')
    expect(button).toHaveClass('border-destructive')
    expect(button).not.toHaveClass('border-border')
    expect(button).not.toHaveClass('ring-1')
  })

  it('a wrong link field has the red border alone', () => {
    renderField({ error: 'Додайте чек' })
    expect(field()).toHaveClass('border-destructive')
    expect(field()).not.toHaveClass('ring-1')
  })

  const FOCUS_RING = ['focus-visible:ring-1', 'focus-visible:ring-ring']

  it('the tabs and the file button show the keyboard focus', () => {
    renderField({ state: emptyReceiptState() })
    const buttons = screen.getAllByRole('button')
    expect(buttons).toHaveLength(3)
    buttons.forEach((button) => expect(button).toHaveClass(...FOCUS_RING))
  })

  it('the buttons of an attached file show the keyboard focus, and "Замінити" is readable on a phone', () => {
    renderField({ state: { ...emptyReceiptState(), documentId: 'doc-1', fileName: 'a.pdf' } })
    for (const name of ['Видалити файл', 'Замінити']) {
      expect(screen.getByRole('button', { name })).toHaveClass(...FOCUS_RING)
    }
    expect(screen.getByRole('button', { name: 'Замінити' })).toHaveClass('max-lg:text-xs')
  })

  describe('the receipt after a look at the other tab', () => {
    const LINK = 'https://files.example/old.pdf'
    const tab = (mode: 'file' | 'url') =>
      fireEvent.click(screen.getByTestId(`receipt-input-mode-${mode}`))
    const pick = () =>
      fireEvent.change(screen.getByTestId('receipt-input-file'), {
        target: { files: [new File(['x'], 'a.pdf', { type: 'application/pdf' })] },
      })

    it('a link comes back after a file was attached', async () => {
      renderField({ state: { ...emptyReceiptState(), mode: 'url', externalUrl: LINK } })
      tab('file')
      pick()
      await waitFor(() => expect(screen.getByTestId('receipt-input-mode-url')).toBeEnabled())
      tab('url')
      expect(field()).toHaveValue(LINK)
    })

    it('a link comes back after the attached file was taken off', async () => {
      renderField({ state: { ...emptyReceiptState(), mode: 'url', externalUrl: LINK } })
      tab('file')
      pick()
      await waitFor(() => expect(screen.getByTestId('receipt-input-mode-url')).toBeEnabled())
      fireEvent.click(screen.getByLabelText('Видалити файл'))
      tab('url')
      expect(field()).toHaveValue(LINK)
    })

    it.each([
      { name: 'where the row has a stored file', storedDocumentId: 'doc-1' },
      { name: 'in a form without a stored file', storedDocumentId: null },
    ])('a picked file comes back $name', async ({ storedDocumentId }) => {
      const { api } = await import('@/lib/axios')
      vi.mocked(api.post).mockResolvedValueOnce({
        data: { id: 'doc-2', originalName: 'a.pdf', mimeType: 'application/pdf' },
      })
      renderField({ state: emptyReceiptState(), storedDocumentId })
      pick()
      await waitFor(() => expect(screen.getByTestId('receipt-input-mode-url')).toBeEnabled())
      expect(screen.getByText('a.pdf')).toBeInTheDocument()
      tab('url')
      tab('file')
      expect(screen.getByText('a.pdf')).toBeInTheDocument()
    })

    it('a file still uploading is dropped when the currency leaves only the link field', async () => {
      const { api } = await import('@/lib/axios')
      let store!: (answer: unknown) => void
      vi.mocked(api.post).mockReturnValueOnce(new Promise((resolve) => (store = resolve)))
      renderHarness()
      pick()
      await waitFor(() => expect(store).toBeDefined())
      expect(screen.getByText('a.pdf')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('toggle-explorer'))
      store({ data: { id: 'doc-2', originalName: 'a.pdf', mimeType: 'application/pdf' } })
      fireEvent.click(screen.getByTestId('toggle-explorer'))
      await waitFor(() => expect(screen.getByTestId('receipt-input-mode-file')).toBeEnabled())
      tab('file')
      expect(screen.queryByText('a.pdf')).not.toBeInTheDocument()
      expect(screen.getByText('Натисніть, щоб вибрати файл')).toBeInTheDocument()
    })

    it('a link comes back when the currency leaves only the link field', () => {
      renderHarness()
      tab('url')
      type(LINK)
      tab('file')
      fireEvent.click(screen.getByTestId('toggle-explorer'))
      expect(field()).toHaveValue(LINK)
    })
  })

  describe('a file picked over the stored one', () => {
    const STORED = { ...emptyReceiptState(), documentId: 'doc-1' }
    const DISCARD = 'Скасувати заміну файлу'
    const button = (name: string | RegExp) => screen.getByRole('button', { name })
    const choose = () =>
      fireEvent.change(screen.getByTestId('receipt-input-file'), {
        target: { files: [new File(['x'], 'b.pdf', { type: 'application/pdf' })] },
      })

    beforeEach(async () => {
      const { api } = await import('@/lib/axios')
      vi.mocked(api.get).mockImplementation((url: string) =>
        Promise.resolve({ data: { url: `https://cdn.example.com${url}` } }),
      )
      vi.mocked(api.post).mockResolvedValue({
        data: { id: 'doc-2', originalName: 'b.pdf', mimeType: 'application/pdf' },
      })
    })

    it('has its own button, which brings the stored file and its preview back', async () => {
      renderField({ state: STORED, storedDocumentId: 'doc-1', storedUrl: null })
      const preview = (await screen.findByAltText('Прев’ю чека')).getAttribute('src')
      expect(preview).toContain('doc-1')
      expect(screen.queryByRole('button', { name: DISCARD })).not.toBeInTheDocument()

      choose()
      await waitFor(() => expect(button(DISCARD)).toBeInTheDocument())
      expect(screen.queryByRole('button', { name: 'Видалити файл' })).not.toBeInTheDocument()
      fireEvent.click(button(DISCARD))

      expect(screen.queryByText('b.pdf')).not.toBeInTheDocument()
      expect(await screen.findByAltText('Прев’ю чека')).toHaveAttribute('src', preview)
      expect(button('Видалити файл')).toHaveFocus()
    })

    it('keeps the link typed before it', async () => {
      const LINK = 'https://files.example/mine.pdf'
      renderField({ state: { ...STORED, lastUrl: LINK }, storedDocumentId: 'doc-1' })
      choose()
      await waitFor(() => expect(button(DISCARD)).toBeInTheDocument())
      fireEvent.click(button(DISCARD))
      fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
      expect(field()).toHaveValue(LINK)
    })

    it('can be discarded where the stored file itself cannot be taken off', async () => {
      renderField({ state: STORED, storedDocumentId: 'doc-1', removable: false })
      expect(button('Замінити')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Видалити файл' })).not.toBeInTheDocument()
      choose()
      await waitFor(() => expect(button(DISCARD)).toBeInTheDocument())
      fireEvent.click(button(DISCARD))
      expect(screen.queryByRole('button', { name: 'Видалити файл' })).not.toBeInTheDocument()
      expect(button('Замінити')).toHaveFocus()
    })

    it('a file taken off with nothing left moves the focus to the file button', () => {
      renderField({ state: STORED, storedDocumentId: 'doc-1' })
      fireEvent.click(button('Видалити файл'))
      expect(button(/^Натисніть, щоб вибрати файл/)).toHaveFocus()
    })

    it.each(['stored', 'failed'])(
      'an upload that ended (%s) gives the focus back to "Замінити"',
      async (end) => {
        const { api } = await import('@/lib/axios')
        vi.spyOn(console, 'error').mockImplementation(() => {})
        if (end === 'failed') vi.mocked(api.post).mockRejectedValueOnce(new Error('network'))
        renderField({ state: STORED, storedDocumentId: 'doc-1' })
        button('Замінити').focus()
        choose()
        expect(screen.queryByRole('button', { name: 'Замінити' })).not.toBeInTheDocument()
        await waitFor(() => expect(button('Замінити')).toHaveFocus())
        expect(screen.queryAllByText('b.pdf')).toHaveLength(end === 'stored' ? 1 : 0)
      },
    )

    it('an upload that ended gives the focus back once, not at a later render', async () => {
      const { api } = await import('@/lib/axios')
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.mocked(api.post).mockRejectedValueOnce(new Error('network'))
      renderField({ state: STORED, storedDocumentId: 'doc-1' })
      button('Замінити').focus()
      choose()
      await waitFor(() => expect(button('Замінити')).toHaveFocus())
      button('Замінити').blur()
      fireEvent.error(await screen.findByAltText('Прев’ю чека'))
      expect(screen.queryByAltText('Прев’ю чека')).not.toBeInTheDocument()
      expect(document.body).toHaveFocus()
    })

    it('a first upload that failed gives the focus back to the file button', async () => {
      const { api } = await import('@/lib/axios')
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.mocked(api.post).mockRejectedValueOnce(new Error('network'))
      renderField({ state: emptyReceiptState() })
      button(/^Натисніть, щоб вибрати файл/).focus()
      choose()
      await waitFor(() => expect(button(/network/)).toHaveFocus())
    })

    it('an upload that ended leaves the focus in the field the user moved to', async () => {
      renderHarness()
      button(/^Натисніть, щоб вибрати файл/).focus()
      choose()
      screen.getByTestId('toggle-explorer').focus()
      await waitFor(() => expect(button('Замінити')).toBeInTheDocument())
      expect(screen.getByTestId('receipt-input-file')).toBeEnabled()
      expect(screen.getByTestId('toggle-explorer')).toHaveFocus()
    })

    it('an upload that ended takes no focus that was not in the file area', async () => {
      renderField({ state: STORED, storedDocumentId: 'doc-1' })
      choose()
      await waitFor(() => expect(button(DISCARD)).toBeInTheDocument())
      expect(screen.getByTestId('receipt-input-file')).toBeEnabled()
      expect(document.body).toHaveFocus()
    })
  })

  it('the File / Link buttons are a named group and say which one is open', () => {
    renderField({ state: emptyReceiptState() })
    const group = screen.getByRole('group', { name: 'Чек / підтвердження' })
    const pressed = () =>
      within(group)
        .getAllByRole('button')
        .map((tab) => [tab.textContent, tab.getAttribute('aria-pressed')])
    expect(pressed()).toEqual([
      ['Файл', 'true'],
      ['Посилання', 'false'],
    ])
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    expect(pressed()).toEqual([
      ['Файл', 'false'],
      ['Посилання', 'true'],
    ])
  })

  describe('a note of the form', () => {
    const NOTE = 'Чек буде видалено після збереження.'
    const fileButton = () => screen.getByRole('button', { name: /Натисніть, щоб вибрати файл/ })

    it('is a muted status that describes the file button and the link field', () => {
      renderField({ state: emptyReceiptState(), note: NOTE })
      const note = screen.getByText(NOTE)
      expect(note).toHaveAttribute('role', 'status')
      expect(note).toHaveClass('text-[11px]', 'text-muted-foreground')
      expect(fileButton()).toHaveAccessibleDescription(NOTE)
      expect(fileButton()).not.toHaveAttribute('data-invalid-field')
      expect(fileButton()).toHaveClass('border-border')
      fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
      expect(field()).toHaveAccessibleDescription(NOTE)
      expect(field()).toHaveAttribute('aria-invalid', 'false')
    })

    it('gives way to the error of the form', () => {
      renderField({ state: emptyReceiptState(), note: NOTE, error: 'Додайте чек' })
      expect(screen.queryByText(NOTE)).not.toBeInTheDocument()
      expect(fileButton()).toHaveAccessibleDescription('Додайте чек')
    })

    it('gives way to the error of an upload', async () => {
      const { api } = await import('@/lib/axios')
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.mocked(api.post).mockRejectedValueOnce(new Error('network'))
      renderField({ state: emptyReceiptState(), note: NOTE })
      fireEvent.change(screen.getByTestId('receipt-input-file'), {
        target: { files: [new File(['x'], 'b.pdf', { type: 'application/pdf' })] },
      })
      const failed = await screen.findByRole('button', { name: /network/ })
      expect(screen.queryByText(NOTE)).not.toBeInTheDocument()
      expect(failed).not.toHaveAttribute('aria-describedby')
    })
  })

  it('without an error the file button is plain', () => {
    renderField({ state: emptyReceiptState() })
    const button = screen.getByRole('button', { name: /^Натисніть, щоб вибрати файл/ })
    expect(button).not.toHaveAttribute('data-invalid-field')
    expect(button).not.toHaveAttribute('aria-describedby')
    expect(button).toHaveClass('border-border')
    expect(button).not.toHaveClass('border-destructive')
  })
})

describe('ReceiptInput — what an edit dialog needs from it', () => {
  const REQUIRED = 'Чек обов’язковий — додайте файл або посилання'
  const BAD_LINK = 'https://etherscan.io/tx/short'
  const NONE = { receiptDocumentId: null, receiptExternalUrl: null }
  const FILE = { ...NONE, receiptDocumentId: 'doc-1' }
  const LINK = { ...NONE, receiptExternalUrl: BAD_LINK }
  const EMPTY = emptyReceiptState()

  it.each([
    { name: 'nothing on a row with a file', state: EMPTY, row: FILE, error: REQUIRED },
    { name: 'nothing on a row with a link', state: EMPTY, row: LINK, error: REQUIRED },
    { name: 'nothing on a row without a receipt', state: EMPTY, row: NONE, error: null },
    { name: 'nothing without a row', state: EMPTY, row: null, error: null },
    {
      name: 'a picked file that is not uploaded yet',
      state: { ...EMPTY, fileName: 'a.pdf' },
      row: NONE,
      error: REQUIRED,
    },
    {
      name: 'an uploaded file',
      state: { ...EMPTY, documentId: 'doc-2', fileName: 'a.pdf' },
      row: FILE,
      error: null,
    },
    {
      name: 'the stored file taken off',
      state: { ...EMPTY, clearedDocumentId: 'doc-1' },
      row: FILE,
      error: REQUIRED,
    },
    {
      name: 'the stored link emptied',
      state: { ...EMPTY, mode: 'url' as const },
      row: LINK,
      error: REQUIRED,
    },
    {
      name: 'a newly added file taken off again',
      state: { ...EMPTY, clearedDocumentId: 'doc-2' },
      row: FILE,
      error: REQUIRED,
    },
    {
      name: 'the stored link as it was',
      state: { ...EMPTY, mode: 'url' as const, externalUrl: BAD_LINK },
      row: LINK,
      error: null,
    },
  ])('$name', ({ state, row, error }) => {
    expect(editedReceiptError(state, row)).toBe(error)
  })

  it.each([
    {
      name: 'the stored file taken off',
      state: { ...EMPTY, clearedDocumentId: 'doc-1' },
      row: FILE,
      error: null,
    },
    {
      name: 'the stored link emptied',
      state: { ...EMPTY, mode: 'url' as const },
      row: LINK,
      error: null,
    },
    { name: 'an empty File tab over a link', state: EMPTY, row: LINK, error: REQUIRED },
    { name: 'an empty File tab without a row', state: EMPTY, row: null, error: null },
    {
      name: 'an empty Link tab without a row',
      state: { ...EMPTY, mode: 'url' as const },
      row: null,
      error: null,
    },
    {
      name: 'an empty Link tab over a file',
      state: { ...EMPTY, mode: 'url' as const },
      row: FILE,
      error: REQUIRED,
    },
    {
      name: 'a newly added file taken off again',
      state: { ...EMPTY, clearedDocumentId: 'doc-2' },
      row: FILE,
      error: REQUIRED,
    },
    {
      name: 'a file on its way after the stored one was taken off',
      state: { ...EMPTY, clearedDocumentId: 'doc-1', fileName: 'a.pdf' },
      row: FILE,
      error: REQUIRED,
    },
    {
      name: 'a new link without a whole hash',
      state: { ...EMPTY, mode: 'url' as const, externalUrl: BAD_LINK },
      row: FILE,
      error: 'link',
    },
  ])('where the stored receipt may be taken off: $name', ({ state, row, error }) => {
    expect(editedReceiptError(state, row, { mayTakeOff: true })).toBe(
      error === 'link' ? txLinkError(BAD_LINK) : error,
    )
  })

  it.each([NONE, FILE, null])('a new link without a whole hash', (row) => {
    const error = editedReceiptError({ ...EMPTY, mode: 'url', externalUrl: BAD_LINK }, row)
    expect(error).toBe(txLinkError(BAD_LINK))
    expect(error).toEqual(expect.any(String))
  })

  it('says which file its own button took off', () => {
    const onChange = vi.fn()
    render(
      <I18nTestProvider>
        <QueryClientProvider client={new QueryClient()}>
          <ReceiptInput
            state={{
              ...EMPTY,
              documentId: 'doc-1',
              fileName: 'a.pdf',
              mimeType: 'application/pdf',
            }}
            onChange={onChange}
          />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    fireEvent.click(screen.getByLabelText('Видалити файл'))
    expect(onChange).toHaveBeenCalledWith({ ...EMPTY, clearedDocumentId: 'doc-1' })
  })

  it('the File / Link buttons and the link field are 44 px high below 1024 px', () => {
    renderHarness()
    expect(screen.getByTestId('receipt-input-modes')).toHaveClass('flex', 'lg:h-8')
    expect(screen.getByTestId('receipt-input-mode-file')).toHaveClass('max-lg:min-h-11')
    expect(screen.getByTestId('receipt-input-mode-url')).toHaveClass('max-lg:min-h-11')
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    expect(screen.getByTestId('receipt-input-url-field')).toHaveClass('max-lg:min-h-11', 'text-sm')
  })
})
