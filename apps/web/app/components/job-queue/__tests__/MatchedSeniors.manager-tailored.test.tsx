/**
 * SPEC-M-2 (PR #1593 round 1): `GET /job-queue/:id/tailored` is ADMIN/HR-only, so a MANAGER who
 * opens a card fires no batch read (a 403 must not be the only gate). HR keeps its one read.
 */
import { useState, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import settle from 'axios/unsafe/core/settle.js'
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import { api } from '@/lib/axios'
import { I18nTestProvider } from '@/test/i18n'
import { useJobQueueSeniors } from '@/hooks/use-job-queue'
import { MatchedSeniors } from '../MatchedSeniors'
import { cardFixture, idleContinuation } from './card-fixtures'

vi.mock('@/hooks/use-job-queue', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-job-queue')>()),
  useJobQueueSeniors: vi.fn(),
}))

const MANAGER = { actorId: 'actor', role: 'MANAGER' as const, teamId: null }
const HR = { actorId: 'actor', role: 'HR' as const, teamId: null }

const ok: AxiosAdapter = (config) =>
  new Promise((resolve, reject) =>
    settle(resolve, reject, {
      data: [],
      status: 200,
      statusText: '',
      headers: {},
      config,
      request: {},
    } as AxiosResponse),
  )

function Wrapper({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient())
  return (
    <QueryClientProvider client={client}>
      <I18nTestProvider>{children}</I18nTestProvider>
    </QueryClientProvider>
  )
}

const adapter = api.defaults.adapter!
afterEach(() => {
  api.defaults.adapter = adapter
  vi.restoreAllMocks()
})

function open(scope: typeof MANAGER | typeof HR) {
  vi.mocked(useJobQueueSeniors).mockReturnValue(idleContinuation() as never)
  const calls = vi.fn(ok)
  api.defaults.adapter = calls
  render(<MatchedSeniors scope={scope} card={cardFixture()} onAccessLost={vi.fn()} />, {
    wrapper: Wrapper,
  })
  const tailoredCalls = () =>
    calls.mock.calls.filter(([c]: [InternalAxiosRequestConfig]) => c.url?.endsWith('/tailored'))
  return { tailoredCalls }
}

// One wait window for both roles: the list rendered, then a few macrotasks flushed inside `act`
// so every query the render scheduled reaches the adapter. HR proves the window is long enough.
async function settleWindow() {
  await screen.findAllByRole('listitem')
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0))
  })
}

describe('MatchedSeniors — the tailored batch read by role', () => {
  it('HR opens a card: one /tailored request within the window (the control for MANAGER)', async () => {
    const { tailoredCalls } = open(HR)
    await settleWindow()
    expect(tailoredCalls()).toHaveLength(1)
  })

  it('MANAGER opens the same card: no /tailored request within the same window', async () => {
    const { tailoredCalls } = open(MANAGER)
    await settleWindow()
    expect(tailoredCalls()).toHaveLength(0)
  })
})
