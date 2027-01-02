import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDocumentDownloadUrl } from '../use-documents'
import { useDocumentBlob } from '../use-document-blob'

vi.mock('../use-documents', () => ({ useDocumentDownloadUrl: vi.fn() }))

type Props = { docId: string | null; open: boolean }

const OPEN: Props = { docId: 'doc-1', open: true }
const CLOSED: Props = { docId: 'doc-1', open: false }
const NO_DOCUMENT: Props = { docId: null, open: true }

const fetchMock = vi.fn<typeof fetch>()
const createObjectURL = vi.spyOn(URL, 'createObjectURL')
const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL')

const okResponse = () => new Response('pdf')
const signalOfCall = (index: number) => fetchMock.mock.calls[index]?.[1]?.signal

const setup = (initialProps: Props) =>
  renderHook(({ docId, open }: Props) => useDocumentBlob(docId, open, 'a.pdf'), { initialProps })

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  let n = 0
  createObjectURL.mockImplementation(() => `blob:${++n}`)
  revokeObjectURL.mockImplementation(() => undefined)
  // The link stays cached after the dialog closes, like the real query does.
  vi.mocked(useDocumentDownloadUrl).mockImplementation(
    (id) =>
      ({
        data: id ? { url: `https://s3.test/${id}` } : undefined,
        isLoading: false,
        isLoadingError: false,
        isPending: !id,
        isPaused: false,
      }) as ReturnType<typeof useDocumentDownloadUrl>,
  )
})

afterEach(() => {
  // Before the mocks are reset: the unmount revokes, and the next test must not count it.
  cleanup()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe('useDocumentBlob — reset on close or without a document', () => {
  it('loads nothing while closed', () => {
    const { result } = setup(CLOSED)

    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.current).toEqual({
      blobUrl: null,
      isLoading: false,
      hasError: false,
      filename: 'a.pdf',
    })
  })

  it('drops and revokes the loaded file on close, and loads it again on reopen', async () => {
    fetchMock.mockImplementation(async () => okResponse())
    const { result, rerender } = setup(OPEN)
    await waitFor(() => expect(result.current.blobUrl).toBe('blob:1'))

    rerender(CLOSED)
    expect(result.current.blobUrl).toBeNull()
    expect(revokeObjectURL.mock.calls).toEqual([['blob:1']])

    rerender(OPEN)
    expect(result.current).toMatchObject({ blobUrl: null, isLoading: true })
    await waitFor(() => expect(result.current.blobUrl).toBe('blob:2'))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['the dialog closes', CLOSED],
    ['the document goes away', NO_DOCUMENT],
  ])('aborts a load in progress when %s, and ignores its late answer', async (_name, next) => {
    let answer: (response: Response) => void = () => undefined
    fetchMock.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const { result, rerender } = setup(OPEN)
    expect(result.current.isLoading).toBe(true)

    rerender(next)
    expect(result.current.isLoading).toBe(false)
    expect(signalOfCall(0)?.aborted).toBe(true)

    await act(async () => answer(okResponse()))
    expect(result.current).toMatchObject({ blobUrl: null, isLoading: false, hasError: false })
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('clears a failed load on close, and tries again on reopen', async () => {
    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 500 }))
    fetchMock.mockImplementationOnce(async () => okResponse())
    const { result, rerender } = setup(OPEN)
    await waitFor(() => expect(result.current.hasError).toBe(true))

    rerender(CLOSED)
    expect(result.current.hasError).toBe(false)

    rerender(OPEN)
    await waitFor(() => expect(result.current.blobUrl).toBe('blob:1'))
    expect(result.current.hasError).toBe(false)
  })
})

describe('useDocumentBlob — another document, whose link is not ready', () => {
  const NEXT: Props = { docId: 'doc-2', open: true }

  /** doc-1 has a link; the link of doc-2 is loading or has failed. */
  const withoutNextLink = (isLoadingError: boolean) =>
    vi.mocked(useDocumentDownloadUrl).mockImplementation(
      (id) =>
        ({
          data: id === 'doc-1' ? { url: 'https://s3.test/doc-1' } : undefined,
          isLoading: id !== 'doc-1' && !isLoadingError,
          isLoadingError: id !== 'doc-1' && isLoadingError,
          isPending: id !== 'doc-1' && !isLoadingError,
          isPaused: false,
        }) as ReturnType<typeof useDocumentDownloadUrl>,
    )

  it.each([
    ['is loading', false],
    ['has failed', true],
  ])('revokes the loaded file at once when the link %s', async (_name, failed) => {
    withoutNextLink(failed)
    fetchMock.mockImplementation(async () => okResponse())
    const { result, rerender } = setup(OPEN)
    await waitFor(() => expect(result.current.blobUrl).toBe('blob:1'))

    rerender(NEXT)
    expect(revokeObjectURL.mock.calls).toEqual([['blob:1']])
    expect(result.current).toMatchObject({ blobUrl: null, isLoading: !failed, hasError: failed })

    // Back to the first document: its revoked file is not shown, it loads again.
    rerender(OPEN)
    expect(result.current).toMatchObject({ blobUrl: null, isLoading: true })
    await waitFor(() => expect(result.current.blobUrl).toBe('blob:2'))
  })

  it.each([
    ['is loading', false],
    ['has failed', true],
  ])('aborts a load in progress at once when the link %s', (_name, failed) => {
    withoutNextLink(failed)
    fetchMock.mockImplementation(() => new Promise(() => undefined))
    const { result, rerender } = setup(OPEN)
    expect(signalOfCall(0)?.aborted).toBe(false)

    rerender(NEXT)
    expect(signalOfCall(0)?.aborted).toBe(true)
    expect(result.current).toMatchObject({ isLoading: !failed, hasError: failed })
  })
})

describe('useDocumentBlob — unmount', () => {
  it('aborts a load in progress', () => {
    fetchMock.mockImplementation(() => new Promise(() => undefined))
    const { unmount } = setup(OPEN)
    expect(signalOfCall(0)?.aborted).toBe(false)

    unmount()
    expect(signalOfCall(0)?.aborted).toBe(true)
  })

  it('revokes the loaded file once, and not before', async () => {
    fetchMock.mockImplementation(async () => okResponse())
    const { result, rerender, unmount } = setup(OPEN)
    await waitFor(() => expect(result.current.blobUrl).toBe('blob:1'))
    rerender({ ...OPEN })
    expect(revokeObjectURL).not.toHaveBeenCalled()

    unmount()
    expect(revokeObjectURL.mock.calls).toEqual([['blob:1']])
  })
})
