/**
 * "Download" of a document on the card and in the details, against a mocked HTTP client: which
 * endpoint is asked, what is saved or opened, and that a failure says so. The menu of a row and the
 * preview of the documents screen: `documents/__tests__/DocumentsPage.preview.test.tsx`.
 */
import { useState } from 'react'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from '@tanstack/react-query'
import type { Document, SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }))
// The preview panes load files too; they have their own tests.
vi.mock('../pdf-preview', () => ({ PdfPreview: () => null }))
vi.mock('../document-image', () => ({ DocumentImage: () => null }))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { DocumentCard } from '../document-card'
import { DocumentDetailDialog } from '../document-detail-dialog'
import { useDocumentDownload } from '@/hooks/use-document-download'

const OWNER_ID = '00000000-0000-0000-0000-000000000002'
const DOC_ID = '00000000-0000-0000-0000-000000000003'
const FAILED = 'Файл не завантажено. Спробуйте ще раз'

const admin: SessionUser = {
  id: '00000000-0000-0000-0000-000000000001',
  email: 'admin@example.com',
  displayName: 'Admin',
  role: 'ADMIN',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

const image: Document = {
  id: DOC_ID,
  ownerId: OWNER_ID,
  projectId: null,
  category: 'SCAN',
  name: 'scan.png',
  originalName: 'Scan.png',
  thumbnailS3Key: null,
  sizeBytes: 1024,
  mimeType: 'image/png',
  uploadedBy: OWNER_ID,
  uploadedByDisplayName: 'Owner',
  deletedAt: null,
  deletedBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
}
const contract: Document = {
  ...image,
  category: 'CONTRACT',
  name: 'contract.pdf',
  originalName: 'Contract.pdf',
  mimeType: 'application/pdf',
  source: 'employee_contract',
}
const pdf: Document = { ...image, originalName: 'Act.pdf', mimeType: 'application/pdf' }

const VIEWS = [
  ['card', 'document-download', (doc: Document) => <DocumentCard doc={doc} viewer={admin} />],
  [
    'details',
    'document-detail-download',
    (doc: Document) => (
      <DocumentDetailDialog open onOpenChange={() => undefined} doc={doc} viewer={admin} />
    ),
  ],
] as const

const get = vi.mocked(api.get)
const open = vi.fn()
const saved: string[] = []

beforeEach(async () => {
  vi.clearAllMocks()
  vi.spyOn(globalThis, 'setTimeout')
  saved.length = 0
  await loadCatalog('uk')
  vi.stubGlobal('open', open)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no network in tests')))
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:contract')
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined)
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(`${this.getAttribute('href')} ${this.download}`)
  })
})
afterEach(() => {
  vi.useRealTimers()
  // A saved file lets its URL go a second later: not into the next test.
  for (const timer of vi.mocked(setTimeout).mock.results) clearTimeout(timer.value)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function show(view: React.ReactElement, testId: string) {
  // The details ask for a link twice before they give up; the test does not wait between.
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })
  const router = createRouter({
    routeTree: createRootRoute({ component: () => view }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <I18nTestProvider>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  return screen.findByTestId(testId)
}

async function clickDownload(view: React.ReactElement, testId: string, before = () => {}) {
  const button = await show(view, testId)
  await waitFor(() => {
    expect(button).toBeEnabled()
    expect(button).not.toHaveAttribute('aria-disabled')
  })
  before()
  await act(async () => fireEvent.click(button))
  return button
}

describe.each(VIEWS)('download from the %s', (_name, testId, view) => {
  it('saves the PDF of an employee contract, asked for by its owner', async () => {
    get.mockResolvedValue({ data: new Blob(['%PDF']) })
    await clickDownload(view(contract), testId)

    await waitFor(() => expect(saved).toEqual(['blob:contract Contract.pdf']))
    expect(get.mock.calls.map(([url]) => url)).toEqual([`/users/${OWNER_ID}/contract/pdf`])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('opens the file of any other document', async () => {
    get.mockResolvedValue({ data: { url: 'https://files.test/scan', expiresAt: '' } })
    await clickDownload(view(image), testId)

    await waitFor(() =>
      expect(open).toHaveBeenCalledWith('https://files.test/scan', '_blank', 'noopener,noreferrer'),
    )
    expect(get).toHaveBeenLastCalledWith(`/documents/${DOC_ID}/download`)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each([
    ['contract', contract],
    ['document', image],
  ])('says so when the %s cannot be downloaded, and lets try again', async (_kind, doc) => {
    get.mockRejectedValue(new Error('404'))
    const button = await clickDownload(view(doc), testId)

    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(FAILED))
    expect(open).not.toHaveBeenCalled()
    expect(saved).toEqual([])
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
  })

  it('a refusal after a success opens nothing, the old link neither', async () => {
    const link = {
      url: 'https://files.test/scan',
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    }
    get.mockResolvedValue({ data: link })
    const button = await clickDownload(view(image), testId)
    await waitFor(() => expect(open).toHaveBeenCalledOnce())
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
    get.mockRejectedValue(new Error('404'))
    fireEvent.click(button)

    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(FAILED))
    expect(open).toHaveBeenCalledOnce()
  })

  it('sends one request while it waits, and the button can keep the focus', async () => {
    get.mockResolvedValue({ data: { url: 'https://files.test/scan', expiresAt: '' } })
    const button = await clickDownload(view(image), testId, () => {
      get.mockReset().mockReturnValue(new Promise(() => undefined))
    })
    act(() => button.focus())
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    expect(button).toBeEnabled()
    // The pointer stays on the button too: a second click lands here, not on what lies behind.
    expect(button).toHaveClass('aria-disabled:cursor-not-allowed', 'aria-disabled:opacity-50')
    expect(button).not.toHaveClass('aria-disabled:pointer-events-none')
    fireEvent.click(button)
    expect(get).toHaveBeenCalledTimes(1)
    expect(button).toHaveFocus()
  })
})

it('keeps the contract in memory until the download has started, then lets it go', async () => {
  get.mockResolvedValue({ data: new Blob(['%PDF']) })
  // An address of its own: the downloads of the tests above are let go a second later, maybe now.
  vi.mocked(URL.createObjectURL).mockReturnValue('blob:kept')
  await clickDownload(<DocumentCard doc={contract} viewer={admin} />, VIEWS[0][1], () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
  })
  await vi.advanceTimersByTimeAsync(999)
  expect(saved).toEqual(['blob:kept Contract.pdf'])
  expect(URL.revokeObjectURL).not.toHaveBeenCalledWith('blob:kept')
  await vi.advanceTimersByTimeAsync(1)
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:kept')
})

it('a contract cannot be asked for twice while it is on its way', async () => {
  get.mockReturnValue(new Promise(() => undefined))
  const button = await clickDownload(<DocumentCard doc={contract} viewer={admin} />, VIEWS[0][1])
  expect(button).toHaveAttribute('aria-disabled', 'true')
  expect(button).toBeEnabled()
  fireEvent.click(button)
  expect(get).toHaveBeenCalledTimes(1)
})

it('two clicks before the button can look busy open the file once', async () => {
  get.mockResolvedValue({ data: { url: 'https://files.test/scan', expiresAt: '' } })
  const button = await show(<DocumentCard doc={image} viewer={admin} />, VIEWS[0][1])
  await act(async () => {
    button.click()
    button.click()
  })
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
  expect(open).toHaveBeenCalledOnce()
})

describe('another document is shown while the link of the first is on its way', () => {
  const other: Document = { ...image, id: '00000000-0000-0000-0000-000000000004' }
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <I18nTestProvider>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </I18nTestProvider>
  )
  let client: QueryClient
  let answers: Record<string, (value: unknown) => void>

  async function switchDuringDownload() {
    answers = {}
    get.mockImplementation((url) => new Promise((resolve) => (answers[url] = resolve)))
    client = new QueryClient()
    // The second one was opened before: its link is in the cache, still good, and never reused.
    client.setQueryData(['document-url', other.id], {
      url: 'https://files.test/b',
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    })
    const hook = renderHook(({ doc }) => useDocumentDownload(doc, 'x'), {
      wrapper,
      initialProps: { doc: image },
    })
    act(() => void hook.result.current.download())
    expect(hook.result.current.isDownloading).toBe(true)
    hook.rerender({ doc: other })
    return hook
  }
  const answer = (doc: Document, url: string) =>
    act(async () => answers[`/documents/${doc.id}/download`]?.({ data: { url, expiresAt: '' } }))

  it('the file of the first opens', async () => {
    const { result } = await switchDuringDownload()
    expect(result.current.isDownloading).toBe(false)
    await answer(image, 'https://files.test/a')
    expect(open.mock.calls.map(([url]) => url)).toEqual(['https://files.test/a'])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('the second has a download of its own, which the end of the first does not end', async () => {
    const { result } = await switchDuringDownload()
    act(() => void result.current.download())
    await answer(image, 'https://files.test/a')
    expect(result.current.isDownloading).toBe(true)
    await answer(other, 'https://files.test/b2')
    expect(result.current.isDownloading).toBe(false)
    expect(open.mock.calls.map(([url]) => url)).toEqual([
      'https://files.test/a',
      'https://files.test/b2',
    ])
  })

  it('back at the first while both run: it is still busy and is not asked for again', async () => {
    const { result, rerender } = await switchDuringDownload()
    act(() => void result.current.download())
    rerender({ doc: image })
    expect(result.current.isDownloading).toBe(true)
    act(() => void result.current.download())
    expect(get).toHaveBeenCalledTimes(2)
  })
})

it.each(VIEWS)('the %s offers no download of an archived document', async (_name, testId, view) => {
  const archived = { ...pdf, deletedAt: '2026-01-02T00:00:00.000Z' }
  await show(view(archived), testId.replace(/download$/, 'restore'))
  expect(screen.queryByTestId(testId)).not.toBeInTheDocument()
})

it.each([
  ['in front', true],
  ['hidden right after the click', false],
])(
  'offline the failure is told at once, and nothing opens later: the tab is %s',
  async (_case, inFront) => {
    onlineManager.setOnline(false)
    try {
      let answer = () => {}
      const answered = new Promise<void>((resolve) => (answer = resolve))
      get.mockImplementation(async () => {
        await answered
        if (!onlineManager.isOnline()) throw new Error('Network Error')
        return { data: { url: 'https://files.test/late', expiresAt: '' } }
      })
      const button = await clickDownload(<DocumentCard doc={image} viewer={admin} />, VIEWS[0][1])
      focusManager.setFocused(inFront)
      await act(async () => answer())
      await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(FAILED))
      expect(button).not.toHaveAttribute('aria-disabled')

      await act(async () => {
        onlineManager.setOnline(true)
        focusManager.setFocused(true)
      })
      expect(open).not.toHaveBeenCalled()
    } finally {
      onlineManager.setOnline(true)
      focusManager.setFocused(undefined)
    }
  },
)

describe('the link the details ask for on their own does not hold a download', () => {
  const [, detailsButton, details] = VIEWS[1]

  afterEach(() => onlineManager.setOnline(true))

  async function toldNotBusyAndOnline(button: HTMLElement) {
    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(FAILED))
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
    // Back online the details may get their link; the file must not open by itself.
    get.mockResolvedValue({ data: { url: 'https://files.test/file', expiresAt: '' } })
    await act(async () => onlineManager.setOnline(true))
  }

  it.each([
    ['a scan', image],
    ['a PDF', pdf],
  ])('details of %s, opened offline', async (_kind, doc) => {
    onlineManager.setOnline(false)
    get.mockRejectedValue(new Error('Network Error'))
    await toldNotBusyAndOnline(await clickDownload(details(doc), detailsButton))
    expect(open).not.toHaveBeenCalled()
  })

  it('the card, after its details were opened offline and closed', async () => {
    function CardAndDetails() {
      const [detailsOpen, setDetailsOpen] = useState(true)
      return (
        <>
          <DocumentCard doc={image} viewer={admin} />
          <DocumentDetailDialog
            open={detailsOpen}
            onOpenChange={setDetailsOpen}
            doc={image}
            viewer={admin}
          />
        </>
      )
    }
    onlineManager.setOnline(false)
    get.mockRejectedValue(new Error('Network Error'))
    const button = await clickDownload(<CardAndDetails />, VIEWS[0][1], () => {
      fireEvent.click(screen.getByTestId('document-detail-close'))
    })
    await toldNotBusyAndOnline(button)
    expect(open).not.toHaveBeenCalled()
  })

  it('the network goes while the details wait for their link', async () => {
    let drop: (error: Error) => void = () => undefined
    get.mockReturnValueOnce(new Promise((_resolve, reject) => (drop = reject)))
    const button = await show(details(image), detailsButton)
    await waitFor(() => expect(get).toHaveBeenCalledOnce())
    get.mockRejectedValue(new Error('Network Error'))
    onlineManager.setOnline(false)
    await act(async () => fireEvent.click(button))
    await act(async () => drop(new Error('Network Error')))
    await toldNotBusyAndOnline(button)
    expect(open).not.toHaveBeenCalled()
  })
})

it.each([
  ['a refusal', Object.assign(new Error('403'), { response: { status: 403 } }), 'error'],
  // It may be restored already, so the outcome is told as unknown.
  ['no answer', new Error('500'), 'warning'],
] as const)(
  'a document restored from its details after %s can be downloaded there',
  async (_name, failure, told) => {
    const [, testId, details] = VIEWS[1]
    get.mockResolvedValue({ data: { url: 'https://files.test/scan', expiresAt: '' } })
    vi.mocked(api.post).mockRejectedValueOnce(failure).mockResolvedValue({ data: image })
    const restore = await show(
      details({ ...image, deletedAt: '2026-01-02T00:00:00.000Z' }),
      'document-detail-restore',
    )
    await act(async () => fireEvent.click(restore))
    await waitFor(() => expect(toast[told]).toHaveBeenCalledOnce())
    expect(screen.queryByTestId(testId)).not.toBeInTheDocument()

    await act(async () => fireEvent.click(restore))
    fireEvent.click(await screen.findByTestId(testId))
    await waitFor(() => expect(open).toHaveBeenCalledOnce())
    expect(restore).not.toBeInTheDocument()
  },
)

it('archived again after a restore, it offers no download', async () => {
  const [, testId] = VIEWS[1]
  vi.mocked(api.post).mockResolvedValue({ data: image })
  get.mockResolvedValue({ data: { url: 'https://files.test/scan', expiresAt: '' } })
  let setDoc: (doc: Document) => void = () => undefined
  function Details() {
    const [doc, change] = useState<Document>({ ...image, deletedAt: '2026-01-02T00:00:00.000Z' })
    setDoc = change
    return <DocumentDetailDialog open onOpenChange={() => undefined} doc={doc} viewer={admin} />
  }
  const restore = await show(<Details />, 'document-detail-restore')
  await act(async () => fireEvent.click(restore))
  await screen.findByTestId(testId)
  act(() => setDoc({ ...image, deletedAt: '2026-01-03T00:00:00.000Z' }))
  expect(screen.queryByTestId(testId)).not.toBeInTheDocument()
})

it('the card asks for no file before a click', async () => {
  const [, testId, view] = VIEWS[0]
  await show(view(image), testId)
  expect(get).not.toHaveBeenCalled()
})

it('without a document there is nothing to ask for', async () => {
  const { result } = renderHook(() => useDocumentDownload(null, ''), {
    wrapper: ({ children }) => (
      <I18nTestProvider>
        <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
      </I18nTestProvider>
    ),
  })
  await act(() => result.current.download())
  expect(get).not.toHaveBeenCalled()
  expect(toast.error).not.toHaveBeenCalled()
})

describe('details with a preview', () => {
  const [, testId, details] = VIEWS[1]

  beforeEach(() => {
    get.mockResolvedValue({ data: { url: 'https://files.test/file', expiresAt: '' } })
  })

  it.each([
    ['a PDF is saved from it', pdf, ['blob:contract Act.pdf'], 0],
    ['an image is asked for again', image, [], 1],
  ])('loaded: %s', async (_case, doc, files, opened) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('file')))
    await clickDownload(details(doc), testId, () => {
      expect(URL.createObjectURL).toHaveBeenCalledOnce()
    })

    await waitFor(() => expect(open).toHaveBeenCalledTimes(opened))
    expect(saved).toEqual(files)
  })

  it.each([
    ['the download of a PDF waits for it', pdf, true],
    ['the download of an image does not', image, false],
  ])('still loading: %s', async (_case, doc, waits) => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => undefined)))
    const button = await show(details(doc), testId)
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce())
    expect(button.getAttribute('aria-disabled')).toBe(waits ? 'true' : null)
    get.mockClear()
    await act(async () => fireEvent.click(button))
    expect(get).toHaveBeenCalledTimes(waits ? 0 : 1)
  })

  it('a download after a failed preview loads it again, and the button can keep the focus', async () => {
    const button = await clickDownload(details(pdf), testId, () => {
      expect(fetch).toHaveBeenCalled()
      get.mockResolvedValue({ data: { url: 'https://files.test/new', expiresAt: '' } })
      vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => undefined)))
    })
    await waitFor(() => expect(open).toHaveBeenCalledOnce())
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toBeEnabled()
  })
})

describe('the details show another document', () => {
  /** The open details, with a way to put another document into them. */
  async function openDetails(first: Document) {
    let showDoc: (doc: Document) => void = () => undefined
    function Details() {
      const [doc, setDoc] = useState(first)
      showDoc = setDoc
      return <DocumentDetailDialog open onOpenChange={() => undefined} doc={doc} viewer={admin} />
    }
    await show(<Details />, 'document-detail-download')
    return (doc: Document) => act(async () => showDoc(doc))
  }
  const button = () => screen.getByTestId('document-detail-download')
  const ready = () => waitFor(() => expect(button()).not.toHaveAttribute('aria-disabled'))

  beforeEach(() => {
    let n = 0
    vi.mocked(URL.createObjectURL).mockImplementation(() => `blob:${++n}`)
  })

  it('the file of the previous one is not saved under the new name', async () => {
    const other = { ...pdf, id: OWNER_ID, originalName: 'Other.pdf' }
    let answer: (value: unknown) => void = () => undefined
    get.mockImplementation((url) =>
      url.includes(DOC_ID)
        ? Promise.resolve({ data: { url: 'https://files.test/a', expiresAt: '' } })
        : new Promise((resolve) => (answer = resolve)),
    )
    vi.mocked(fetch).mockImplementation(async () => new Response('%PDF'))
    const switchTo = await openDetails(pdf)
    await ready()
    await switchTo(other)
    fireEvent.click(button())
    expect(saved).toEqual([])
    expect(button()).toHaveAttribute('aria-disabled', 'true')

    await act(async () => answer({ data: { url: 'https://files.test/b', expiresAt: '' } }))
    await ready()
    fireEvent.click(button())
    expect(saved).toEqual(['blob:2 Other.pdf'])
  })

  it('back at the first after the second failed: its file is loaded again', async () => {
    get.mockImplementation(async (url) => ({
      data: { url: `https://files.test${url}`, expiresAt: '' },
    }))
    const other = { ...pdf, id: OWNER_ID }
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (String(url).includes(OWNER_ID)) throw new Error('gone')
      return new Response('%PDF')
    })
    const switchTo = await openDetails(pdf)
    await ready()
    await switchTo(other)
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    let answer: (value: Response) => void = () => undefined
    vi.mocked(fetch).mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await switchTo(pdf)
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
    fireEvent.click(button())
    expect(saved).toEqual([])
    await act(async () => answer(new Response('%PDF')))
    await ready()
    fireEvent.click(button())
    expect(saved).toEqual(['blob:2 Act.pdf'])
  })

  it('the same for the contract of another person', async () => {
    const answers: ((value: unknown) => void)[] = []
    get.mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
    const other = { ...contract, id: OWNER_ID, ownerId: DOC_ID, originalName: 'Other.pdf' }
    const switchTo = await openDetails(contract)
    await act(async () => answers[0]?.({ data: new Blob(['%PDF']) }))
    await ready()
    await switchTo(other)
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:1')
    fireEvent.click(button())
    expect(saved).toEqual([])

    await act(async () => answers[1]?.({ data: new Blob(['%PDF']) }))
    await ready()
    fireEvent.click(button())
    expect(saved).toEqual(['blob:2 Other.pdf'])
  })

  it.each(['arrives', 'fails'])(
    'a contract that %s after the switch changes nothing',
    async (how) => {
      const answers: { resolve: (value: unknown) => void; reject: (error: Error) => void }[] = []
      get.mockImplementation(
        () => new Promise((resolve, reject) => answers.push({ resolve, reject })),
      )
      const switchTo = await openDetails(contract)
      await switchTo({ ...contract, id: OWNER_ID, ownerId: DOC_ID })
      await act(async () => {
        if (how === 'arrives') answers[0]?.resolve({ data: new Blob(['%PDF']) })
        else answers[0]?.reject(new Error('canceled'))
      })
      expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual(
        how === 'arrives' ? [['blob:1']] : [],
      )
      expect(button()).toHaveAttribute('aria-disabled', 'true')
    },
  )
})
