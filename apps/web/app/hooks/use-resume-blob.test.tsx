/**
 * use-resume-blob.ts — unit tests (task-candidate-card-resume AC2).
 *
 * Pins:
 * 1. Happy path: presigned URL -> fetch -> application/pdf -> blobUrl set.
 * 2. Unsupported format: fetch resolves but Content-Type isn't
 *    application/pdf -> isUnsupportedFormat=true, blobUrl stays null (the
 *    ACTUAL branch AC2's "unsupported format" test targets — there is no
 *    stored mimeType field, so this hook is the only place that decides it).
 * 3. Network/HTTP failure -> hasError=true.
 * 4. `open=false` never fetches (query stays disabled).
 * 5. Close, another application and unmount stop the load and revoke the file at once.
 * 6. A link request that fails again later leaves the loaded file on the screen.
 * 7. Offline, a first link request that only waits is an error; a later one is not.
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { useApplicationResumeBlob } from './use-resume-blob'

const apiGet = vi.fn()
vi.mock('@/lib/axios', () => ({
  api: { get: (...args: unknown[]) => apiGet(...args) },
}))

const FAKE_BLOB_URL = 'blob:http://localhost/fake-resume-uuid'
const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL
const fetchMock = vi.fn()

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>
}

beforeEach(() => {
  apiGet.mockReset()
  apiGet.mockResolvedValue({
    data: { url: 'https://r2.example/resume.pdf', expiresAt: '2026-01-01T00:10:00.000Z' },
  })
  URL.createObjectURL = vi.fn().mockReturnValue(FAKE_BLOB_URL)
  URL.revokeObjectURL = vi.fn()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  URL.createObjectURL = originalCreateObjectURL
  URL.revokeObjectURL = originalRevokeObjectURL
  vi.unstubAllGlobals()
})

describe('useApplicationResumeBlob', () => {
  it('happy path: application/pdf response -> blobUrl set, no error, not unsupported', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      headers: { get: () => 'application/pdf' },
      blob: async () => new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
    })

    const { result } = renderHook(() => useApplicationResumeBlob('vac-1', 'app-1', true), {
      wrapper,
    })

    await waitFor(() => expect(result.current.blobUrl).toBe(FAKE_BLOB_URL))
    expect(result.current.hasError).toBe(false)
    expect(result.current.isUnsupportedFormat).toBe(false)
    expect(fetchMock).toHaveBeenCalledWith('https://r2.example/resume.pdf', {
      signal: expect.any(AbortSignal),
      mode: 'cors',
    })
  })

  // AC2 — the actual "unsupported format" scenario: no stored mimeType field
  // exists for a vacancy-application resume, so this hook infers it from the
  // Content-Type header on the SAME fetch() response used to build the blob.
  it('non-PDF Content-Type -> isUnsupportedFormat=true, blobUrl stays null', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      headers: { get: () => 'application/msword' },
      arrayBuffer: async () => new ArrayBuffer(8),
    })

    const { result } = renderHook(() => useApplicationResumeBlob('vac-1', 'app-1', true), {
      wrapper,
    })

    await waitFor(() => expect(result.current.isUnsupportedFormat).toBe(true))
    expect(result.current.blobUrl).toBeNull()
    expect(result.current.hasError).toBe(false)
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it('missing Content-Type header -> treated as unsupported (not silently rendered as PDF)', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      arrayBuffer: async () => new ArrayBuffer(8),
    })

    const { result } = renderHook(() => useApplicationResumeBlob('vac-1', 'app-1', true), {
      wrapper,
    })

    await waitFor(() => expect(result.current.isUnsupportedFormat).toBe(true))
  })

  it('fetch HTTP error (e.g. expired presign) -> hasError=true', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 403 })

    const { result } = renderHook(() => useApplicationResumeBlob('vac-1', 'app-1', true), {
      wrapper,
    })

    await waitFor(() => expect(result.current.hasError).toBe(true))
    expect(result.current.blobUrl).toBeNull()
  })

  it('fetch network rejection -> hasError=true', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))

    const { result } = renderHook(() => useApplicationResumeBlob('vac-1', 'app-1', true), {
      wrapper,
    })

    await waitFor(() => expect(result.current.hasError).toBe(true))
  })

  it('open=false never fetches the presigned URL or the blob', async () => {
    renderHook(() => useApplicationResumeBlob('vac-1', 'app-1', false), { wrapper })

    // Give any stray microtask a chance to run, then assert nothing fired.
    await act(async () => {
      await Promise.resolve()
    })
    expect(apiGet).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('revokes the previous blob URL when the dialog closes', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      headers: { get: () => 'application/pdf' },
      blob: async () => new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
    })

    const { result, rerender } = renderHook(
      ({ open }: { open: boolean }) => useApplicationResumeBlob('vac-1', 'app-1', open),
      { wrapper, initialProps: { open: true } },
    )

    await waitFor(() => expect(result.current.blobUrl).toBe(FAKE_BLOB_URL))

    rerender({ open: false })

    expect(URL.revokeObjectURL).toHaveBeenCalledWith(FAKE_BLOB_URL)
    expect(result.current.blobUrl).toBeNull()
  })
})

describe('useApplicationResumeBlob — reset and release', () => {
  type Props = { appId: string | undefined; open: boolean }
  const OPEN: Props = { appId: 'app-1', open: true }
  const CLOSED: Props = { appId: 'app-1', open: false }
  const NO_APPLICATION: Props = { appId: undefined, open: true }
  const NEXT: Props = { appId: 'app-2', open: true }

  const LINK = { url: 'https://r2.example/resume.pdf', expiresAt: '2026-01-01T00:10:00.000Z' }
  const pdf = () => new Response('pdf', { headers: { 'content-type': 'application/pdf' } })
  const word = () => new Response('doc', { headers: { 'content-type': 'application/msword' } })
  const signalOfCall = (index: number) => fetchMock.mock.calls[index]?.[1]?.signal as AbortSignal
  const revoked = () => vi.mocked(URL.revokeObjectURL).mock.calls

  const setup = () => {
    // The hook's own `retry: 1` stays, without its one-second pause.
    const qc = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })
    const view = renderHook(
      ({ appId, open }: Props) => useApplicationResumeBlob('vac-1', appId, open),
      {
        initialProps: OPEN,
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={qc}>{children}</QueryClientProvider>
        ),
      },
    )
    return { ...view, qc }
  }

  /** app-1 has a link; the link of app-2 is loading or fails. */
  const withoutNextLink = (failed: boolean) =>
    apiGet.mockImplementation((path: string) => {
      if (!path.includes('app-2')) return Promise.resolve({ data: LINK })
      return failed ? Promise.reject(new Error('no link')) : new Promise(() => undefined)
    })

  beforeEach(() => {
    let n = 0
    vi.mocked(URL.createObjectURL).mockImplementation(() => `blob:${++n}`)
  })

  it('loads the file again after close and reopen', async () => {
    fetchMock.mockImplementation(async () => pdf())
    const { result, rerender } = setup()
    await waitFor(() => expect(result.current.blobUrl).toBe('blob:1'))

    rerender(CLOSED)
    expect(result.current.blobUrl).toBeNull()
    expect(revoked()).toEqual([['blob:1']])

    rerender(OPEN)
    expect(result.current.blobUrl).toBeNull()
    await waitFor(() => expect(result.current.blobUrl).toBe('blob:2'))
  })

  it.each([
    ['the dialog closes', CLOSED],
    ['the application goes away', NO_APPLICATION],
  ])('aborts a load in progress when %s, and ignores its late answer', async (_name, next) => {
    let answer: (response: Response) => void = () => undefined
    fetchMock.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const { result, rerender } = setup()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

    rerender(next)
    expect(signalOfCall(0).aborted).toBe(true)
    expect(result.current.isLoading).toBe(false)

    await act(async () => answer(pdf()))
    expect(result.current).toEqual({
      blobUrl: null,
      isLoading: false,
      hasError: false,
      isUnsupportedFormat: false,
    })
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it('clears a failed load on close', async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 500 }))
    const { result, rerender } = setup()
    await waitFor(() => expect(result.current.hasError).toBe(true))

    rerender(CLOSED)
    expect(result.current.hasError).toBe(false)
  })

  it('clears the unsupported format on close', async () => {
    fetchMock.mockImplementation(async () => word())
    const { result, rerender } = setup()
    await waitFor(() => expect(result.current.isUnsupportedFormat).toBe(true))

    rerender(CLOSED)
    expect(result.current.isUnsupportedFormat).toBe(false)
  })

  it.each([
    ['is loading', false],
    ['fails', true],
  ])('revokes the file at once for another application whose link %s', async (_name, failed) => {
    withoutNextLink(failed)
    fetchMock.mockImplementation(async () => pdf())
    const { result, rerender } = setup()
    await waitFor(() => expect(result.current.blobUrl).toBe('blob:1'))

    rerender(NEXT)
    expect(revoked()).toEqual([['blob:1']])
    expect(result.current.blobUrl).toBeNull()
    await waitFor(() => expect(result.current.hasError).toBe(failed))
    expect(result.current.isLoading).toBe(!failed)

    // Back to the first application: its revoked file is not shown, it loads again.
    rerender(OPEN)
    expect(result.current.blobUrl).toBeNull()
    await waitFor(() => expect(result.current.blobUrl).toBe('blob:2'))
  })

  it('aborts a load in progress at once for another application whose link is loading', async () => {
    withoutNextLink(false)
    fetchMock.mockImplementation(() => new Promise(() => undefined))
    const { rerender } = setup()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(signalOfCall(0).aborted).toBe(false)

    rerender(NEXT)
    expect(signalOfCall(0).aborted).toBe(true)
  })

  it('reports a link that failed to load only while open', async () => {
    apiGet.mockRejectedValue(new Error('no link'))
    const { result, rerender } = setup()
    await waitFor(() => expect(result.current.hasError).toBe(true))

    rerender(CLOSED)
    expect(result.current.hasError).toBe(false)
  })

  describe('offline', () => {
    afterEach(() => onlineManager.setOnline(true))

    it('reports a link that waits for the network, until the network is back', async () => {
      onlineManager.setOnline(false)
      fetchMock.mockImplementation(async () => pdf())
      const { result, rerender } = setup()
      expect(result.current).toMatchObject({ blobUrl: null, isLoading: false, hasError: true })
      expect(apiGet).not.toHaveBeenCalled()

      rerender(CLOSED)
      expect(result.current.hasError).toBe(false)

      rerender(OPEN)
      act(() => onlineManager.setOnline(true))
      await waitFor(() => expect(result.current.blobUrl).toBe('blob:1'))
      expect(result.current.hasError).toBe(false)
    })

    it('keeps the loaded file when asking for the link again waits', async () => {
      fetchMock.mockImplementation(async () => pdf())
      const { result, qc } = setup()
      await waitFor(() => expect(result.current.blobUrl).toBe('blob:1'))

      onlineManager.setOnline(false)
      await act(async () => {
        void qc.refetchQueries()
        // The query tells its hook about the pause on the next tick.
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(qc.getQueryCache().getAll()[0]?.state.fetchStatus).toBe('paused')
      expect(result.current).toMatchObject({ blobUrl: 'blob:1', hasError: false })
    })
  })

  it('a link that is still loading is not an error', () => {
    apiGet.mockReturnValue(new Promise(() => undefined))
    const { result } = setup()
    expect(result.current).toMatchObject({ isLoading: true, hasError: false })
  })

  it('keeps the loaded file when asking for the link again fails', async () => {
    fetchMock.mockImplementation(async () => pdf())
    const { result, qc } = setup()
    await waitFor(() => expect(result.current.blobUrl).toBe('blob:1'))

    apiGet.mockRejectedValue(new Error('no link'))
    await act(async () => {
      await qc.refetchQueries()
      // The query tells its hook about the failure on the next tick.
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(qc.getQueryCache().getAll()[0]?.state.status).toBe('error')
    expect(result.current).toMatchObject({ blobUrl: 'blob:1', hasError: false })
  })

  it('aborts a load in progress on unmount', async () => {
    fetchMock.mockImplementation(() => new Promise(() => undefined))
    const { unmount } = setup()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(signalOfCall(0).aborted).toBe(false)

    unmount()
    expect(signalOfCall(0).aborted).toBe(true)
  })

  it('revokes the loaded file once on unmount, and not before', async () => {
    fetchMock.mockImplementation(async () => pdf())
    const { result, rerender, unmount } = setup()
    await waitFor(() => expect(result.current.blobUrl).toBe('blob:1'))
    rerender({ ...OPEN })
    expect(revoked()).toEqual([])

    unmount()
    expect(revoked()).toEqual([['blob:1']])
  })
})
