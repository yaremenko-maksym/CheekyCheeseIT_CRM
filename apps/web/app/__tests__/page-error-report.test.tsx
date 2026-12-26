/** What leaves the browser when a page fails: the router's own options down to the transport. */
import { render, screen } from '@testing-library/react'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter as createTanStackRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { AxiosError } from 'axios'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ReportErrorDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { sendErrorImmediate } = vi.hoisted(() => ({
  sendErrorImmediate: vi.fn<(payload: ReportErrorDto) => void>(),
}))
vi.mock('idb-keyval', () => ({ del: vi.fn(), get: vi.fn(), set: vi.fn() }))
vi.mock('@/lib/telemetry/transport', async (original) => ({
  ...(await original<object>()),
  sendErrorImmediate,
}))
vi.mock('@/lib/telemetry/config', async (original) => ({
  ...(await original<object>()),
  isTelemetryEnabled: () => true,
}))

import { createRouter } from '../router'

async function fail(error: Error) {
  const { defaultErrorComponent, defaultOnCatch } = createRouter().options
  function BrokenPage(): never {
    throw error
  }
  const root = createRootRoute({
    component: () => (
      <I18nTestProvider>
        <Outlet />
      </I18nTestProvider>
    ),
  })
  const router = createTanStackRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/', component: BrokenPage }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    ...({ defaultErrorComponent, defaultOnCatch } as object),
  })
  render(<RouterProvider router={router as never} />)
  await screen.findByRole('alert')
  expect(sendErrorImmediate).toHaveBeenCalledOnce()
  return sendErrorImmediate.mock.calls[0]![0]
}

beforeEach(async () => {
  sendErrorImmediate.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await loadCatalog('uk')
})
afterEach(() => vi.restoreAllMocks())

it('an error of a request is reported once, with the component it broke', async () => {
  const error = new AxiosError('text of the server', 'ERR', {
    method: 'get',
    url: '/teams?q=1',
  } as never)
  const report = await fail(error)
  expect(report.message).toBe('API error: GET /teams → network')
  expect(report.stack).toContain('BrokenPage')
  // The stack of the error itself opens with the text of the server.
  expect(report.stack).not.toContain('text of the server')
})

it('an error with a stack of its own is reported once, with that stack', async () => {
  const error = new Error('broken here')
  error.stack = 'Error: broken here\n    at page (page.tsx:1:1)'
  expect((await fail(error)).stack).toBe(error.stack)
})
