/**
 * "Download" of a document on the card, the row and in the details, against a mocked HTTP client:
 * which endpoint is asked, what is saved or opened, and that a failure says so.
 */
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Document, SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
// The preview panes load files too; they have their own tests.
vi.mock('../pdf-preview', () => ({ PdfPreview: () => null }))
vi.mock('../document-image', () => ({ DocumentImage: () => null }))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { DocumentCard } from '../document-card'
import { DocumentRow } from '../document-row'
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
  ['row', 'document-row-download', (doc: Document) => <DocumentRow doc={doc} viewer={admin} />],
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function show(view: React.ReactElement, testId: string) {
  // The hook asks for a URL twice before it gives up; the test does not wait between.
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
    get.mockResolvedValue({ data: { url: 'https://files.test/scan', expiresAt: '' } })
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
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    expect(button).toBeEnabled()
    fireEvent.click(button)
    expect(get).toHaveBeenCalledTimes(1)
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
      expiresAt: '2999-01-01T00:00:00.000Z',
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
})

it.each([VIEWS[0], VIEWS[1]])(
  'the %s asks for no file before a click',
  async (_name, testId, view) => {
    await show(view(image), testId)
    expect(get).not.toHaveBeenCalled()
  },
)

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
  const [, testId, details] = VIEWS[2]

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
