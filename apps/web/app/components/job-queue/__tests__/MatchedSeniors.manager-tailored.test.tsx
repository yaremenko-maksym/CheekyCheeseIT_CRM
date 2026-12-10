/**
 * Issue #1615 group 1: `GET /job-queue/:id/tailored` is open to a MANAGER (scoped by the API to
 * the teams he manages), so a MANAGER who opens a card reads the batch once, as an HR does, and
 * sees the tailored resume controls of the rows it answers. (Before the grant, SPEC-M-2 of
 * PR #1593 kept the MANAGER from firing a read the API refused.)
 */
import { useState, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import settle from 'axios/unsafe/core/settle.js'
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import type { TailoredResumeRowDto } from '@crm/shared'
import { api } from '@/lib/axios'
import { I18nTestProvider } from '@/test/i18n'
import { useJobQueueSeniors } from '@/hooks/use-job-queue'
import { MatchedSeniors } from '../MatchedSeniors'
import { cardFixture, idleContinuation, senior } from './card-fixtures'

vi.mock('@/hooks/use-job-queue', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-job-queue')>()),
  useJobQueueSeniors: vi.fn(),
}))

const MANAGER = { actorId: 'actor', role: 'MANAGER' as const, teamId: null }
const HR = { actorId: 'actor', role: 'HR' as const, teamId: null }
const SENIOR_ID = senior().seniorId

const ROW: TailoredResumeRowDto = {
  seniorId: SENIOR_ID,
  eligibility: 'READY',
  runStatus: null,
  runStage: null,
  runErrorCode: null,
  published: false,
  pdfStatus: 'IDLE',
  pdfRenderId: null,
  baseChanged: false,
}

const answer =
  (data: unknown): AxiosAdapter =>
  (config) =>
    new Promise((resolve, reject) =>
      settle(resolve, reject, {
        data,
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

function open(scope: typeof MANAGER | typeof HR, rows: TailoredResumeRowDto[] = []) {
  vi.mocked(useJobQueueSeniors).mockReturnValue(idleContinuation() as never)
  const calls = vi.fn(answer(rows))
  api.defaults.adapter = calls
  render(<MatchedSeniors scope={scope} card={cardFixture()} onAccessLost={vi.fn()} />, {
    wrapper: Wrapper,
  })
  const tailoredCalls = () =>
    calls.mock.calls.filter(([c]: [InternalAxiosRequestConfig]) => c.url?.endsWith('/tailored'))
  return { tailoredCalls }
}

// One wait window for both roles: the list rendered, then a few macrotasks flushed inside `act`
// so every query the render scheduled reaches the adapter.
async function settleWindow() {
  await screen.findAllByRole('listitem')
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0))
  })
}

describe('MatchedSeniors — the tailored batch read by role', () => {
  it('HR opens a card: one /tailored request within the window', async () => {
    const { tailoredCalls } = open(HR)
    await settleWindow()
    expect(tailoredCalls()).toHaveLength(1)
  })

  it('MANAGER opens the same card: one /tailored request for the listed seniors', async () => {
    const { tailoredCalls } = open(MANAGER)
    await settleWindow()
    expect(tailoredCalls()).toHaveLength(1)
    const [[config]] = tailoredCalls() as [[InternalAxiosRequestConfig]]
    expect(JSON.stringify(config.params)).toContain(SENIOR_ID)
  })

  it('MANAGER sees the tailored resume controls of a row the API answers', async () => {
    open(MANAGER, [ROW])
    expect(await screen.findByTestId(`tailored-${SENIOR_ID}`)).toBeInTheDocument()
  })
})
