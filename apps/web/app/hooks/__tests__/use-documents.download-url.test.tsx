/** When `useDocumentDownloadUrl` asks for a link, and when it must not. */
import type { ReactNode } from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))

import { api } from '@/lib/axios'
import { useDocumentDownloadUrl } from '../use-documents'

const DOC_ID = 'd0c00000-0000-4000-8000-000000000001'
const LINK = { url: 'https://files.example/a.pdf', expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() }

function renderUrl(...args: Parameters<typeof useDocumentDownloadUrl>) {
  const client = new QueryClient()
  const { result } = renderHook(() => useDocumentDownloadUrl(...args), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
  const [query] = client.getQueryCache().getAll()
  return { result, key: query?.queryKey, enabled: query?.observers[0]?.options.enabled }
}

beforeEach(() => {
  vi.mocked(api.get).mockReset().mockResolvedValue({ data: LINK })
})

describe('useDocumentDownloadUrl', () => {
  it('loads the link when it is called without options', async () => {
    const { result, key, enabled } = renderUrl(DOC_ID)

    await waitFor(() => expect(result.current.data).toEqual(LINK))
    expect(api.get).toHaveBeenCalledExactlyOnceWith(`/documents/${DOC_ID}/download`)
    expect(key).toEqual(['document-url', DOC_ID])
    // The query would also load with `undefined`; the hook says yes itself.
    expect(enabled).toBe(true)
  })

  it('asks for nothing while the caller has switched it off', () => {
    const { result } = renderUrl(DOC_ID, { enabled: false })

    expect(result.current.fetchStatus).toBe('idle')
    expect(api.get).not.toHaveBeenCalled()
  })

  it.each([undefined, { enabled: true }])('asks for nothing without a document (%o)', (options) => {
    const { result, key } = renderUrl(undefined, options)

    expect(result.current.fetchStatus).toBe('idle')
    expect(api.get).not.toHaveBeenCalled()
    expect(key).toEqual(['document-url', ''])
  })
})
