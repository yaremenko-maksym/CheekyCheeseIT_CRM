/** /admin/sources/$sourceId: on a phone the bar carries the way back, so the page has no second one. */
import type { PropsWithChildren } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installMatchMedia } from '@/components/shell/__tests__/shell-test-utils'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children, to }: PropsWithChildren<{ to: string }>) => <a href={to}>{children}</a>,
}))
vi.mock('@/lib/axios', () => ({ api: { get: () => Promise.reject(new Error('down')) } }))

import { Route } from '../sources.$sourceId'

const Page = Route.options.component!

beforeEach(() => loadCatalog('uk'))
afterEach(() => {
  installMatchMedia(1440)
  vi.restoreAllMocks()
})

it.each([
  [375, 0],
  [639, 0],
  [640, 1],
  [1440, 1],
])('at %i px the page has %i links back to the list', async (width, links) => {
  installMatchMedia(width)
  vi.spyOn(Route, 'useParams').mockReturnValue({ sourceId: 'any' })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <I18nTestProvider>
      <QueryClientProvider client={client}>
        <Page />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  const back = screen.queryAllByRole('link', { name: 'Усі джерела' })
  expect(back.map((link) => link.getAttribute('href'))).toEqual(
    Array.from({ length: links }, () => '/admin/sources'),
  )
})
