/**
 * A link that arrives after the click has expired: the browser would block a new tab, and
 * `window.open` cannot report it (with `noopener` it returns null for an opened tab too). The
 * other cases of the hook are in components/documents/__tests__/document-download.test.tsx.
 */
import { act, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Document } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))

import { api } from '@/lib/axios'
import { useDocumentDownload } from '../use-document-download'

const LINK = 'https://files.test/scan'
const doc = { id: 'doc-1' } as Document
const open = vi.fn(() => null)
const saved: [href: string, name: string][] = []

function wrapper({ children }: { children: ReactNode }) {
  return (
    <I18nTestProvider>
      <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
    </I18nTestProvider>
  )
}

beforeEach(async () => {
  vi.clearAllMocks()
  saved.length = 0
  await loadCatalog('uk')
  vi.stubGlobal('open', open)
  vi.mocked(api.get).mockResolvedValue({ data: { url: LINK } })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push([this.href, this.download])
  })
})

afterEach(() => {
  Reflect.deleteProperty(navigator, 'userActivation')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([
  ['has expired: saves the file from this tab', { isActive: false }, 0, [[LINK, 'Scan.png']]],
  ['still counts: opens a tab once, though the result is null', { isActive: true }, 1, []],
  ['is unknown to the browser: opens a tab', undefined, 1, []],
])('the click %s', async (_case, userActivation, opened, files) => {
  Object.defineProperty(navigator, 'userActivation', { value: userActivation, configurable: true })
  const { result } = renderHook(() => useDocumentDownload(doc, 'Scan.png'), { wrapper })
  await act(() => result.current.download())

  expect(open).toHaveBeenCalledTimes(opened)
  expect(saved).toEqual(files)
})
