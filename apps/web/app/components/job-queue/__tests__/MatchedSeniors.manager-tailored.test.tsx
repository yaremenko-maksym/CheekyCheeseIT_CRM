/**
 * SPEC-M-2 (PR #1593 round 1): `GET /job-queue/:id/tailored` is ADMIN/HR-only, so a MANAGER who
 * opens a card fires no batch read (a 403 must not be the only gate). HR keeps its one read.
 */
import { useState, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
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

describe('MatchedSeniors — the tailored batch read by role', () => {
  it('MANAGER opens a card: no /tailored request', async () => {
    const { tailoredCalls } = open(MANAGER)
    await screen.findAllByRole('listitem')
    // let any query the render scheduled reach the adapter before asserting the absence
    await new Promise((r) => setTimeout(r, 0))
    expect(tailoredCalls()).toHaveLength(0)
  })

  it('HR opens the same card: one /tailored request (the control the MANAGER case is measured against)', async () => {
    const { tailoredCalls } = open(HR)
    await waitFor(() => expect(tailoredCalls()).toHaveLength(1))
  })
})
