import { afterEach, describe, expect, it, vi } from 'vitest'
import axios from 'axios'
import settle from 'axios/unsafe/core/settle.js'
import { api } from './axios'
import type { AxiosRequestConfig, AxiosResponse } from 'axios'

/**
 * security-review round 2, HIGH-1 — permanent regression coverage.
 *
 * Repro-confirmed (not reasoned) against the REAL installed axios (1.17.0):
 * `Error.prototype.stack` is materialized LAZILY by V8 — the header line
 * ("AxiosError: <message>") is built from whatever `.message` holds at the
 * moment something FIRST reads `.stack`, not at throw time. Axios's own
 * `Axios.prototype.request` reads `.stack` (to append call-site frames)
 * AFTER our response interceptor runs. Before the fix, mutating
 * `error.message` first meant that later read froze the header with the
 * (possibly backend-echoed, PII-carrying) humanized text — permanently,
 * since V8 caches the string after first access. The fix is a `void
 * error.stack` read BEFORE the `.message` mutation in `axios.ts`.
 *
 * This spec exercises 100% real axios internals via a custom `adapter`
 * (axios's own official extensibility point — no mocking library, no new
 * dependency) that calls the REAL `settle()` (the function real adapters
 * use to turn a raw HTTP response into resolve/reject), so
 * `Axios.prototype.request`'s stack-enhancement code actually runs, exactly
 * as it does against a real network response.
 */
function fakeAdapter(data: unknown, status: number) {
  return (config: AxiosRequestConfig): Promise<AxiosResponse> =>
    new Promise((resolve, reject) => {
      settle(resolve, reject, {
        data,
        status,
        statusText: 'error',
        headers: {},
        config,
        request: {},
      } as AxiosResponse)
    })
}

describe('axios.ts interceptor — HIGH-1: .stack never carries the backend-echoed message', () => {
  it('freezes the stack header with the ORIGINAL axios text, even though .message becomes the translated backend error', async () => {
    // A code with a text parameter: the one way backend data still reaches `.message`.
    const body = {
      statusCode: 409,
      code: 'CONTRACT_UNKNOWN_CUSTOM_VARIABLE_KEYS',
      params: { keys: 'vasya@example.com' },
      message: 'raw',
    }

    let caught: { message?: string; stack?: string } | undefined
    try {
      await api.get('/users', { adapter: fakeAdapter(body, 409) })
    } catch (err) {
      caught = err as { message?: string; stack?: string }
    }

    expect(caught).toBeDefined()
    // .message carries the backend data — that's the intended, unrelated fix
    // (task fix/api-error-messages) letting the SAME user see it in a toast.
    expect(caught?.message).toContain('vasya@example.com')
    // .stack's header must stay the safe, generic axios-generated text —
    // never the backend-echoed one, regardless of what .message became.
    expect(caught?.stack?.split('\n')[0]).toBe('AxiosError: Request failed with status code 409')
    expect(caught?.stack).not.toContain('vasya@example.com')
  })

  it('freezes the header safely for a status with NO backend message too (pure status-code text)', async () => {
    let caught: { message?: string; stack?: string } | undefined
    try {
      await api.get('/documents', { adapter: fakeAdapter({ message: '' }, 415) })
    } catch (err) {
      caught = err as { message?: string; stack?: string }
    }

    expect(caught?.message).toBe('Формат файлу не підтримується.')
    expect(caught?.stack?.split('\n')[0]).toBe('AxiosError: Request failed with status code 415')
  })
})

describe('axios.ts interceptor — the console line (QA-9)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('does not log a request its caller cancelled (a StrictMode re-run aborts the first fetch)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const controller = new AbortController()
    controller.abort()
    const err = await api
      .get('/users/u-1/resume/staged-pdf', {
        signal: controller.signal,
        adapter: fakeAdapter({ message: '' }, 200),
      })
      .then(
        () => null,
        (e: unknown) => e,
      )
    expect(axios.isCancel(err)).toBe(true)
    expect(log).not.toHaveBeenCalled()
  })

  it('still logs a request that failed', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await api
      .get('/users/u-1/resume/staged-pdf', { adapter: fakeAdapter({ message: '' }, 500) })
      .catch(() => {})
    expect(log).toHaveBeenCalledWith(
      '[api]',
      'GET',
      '/users/u-1/resume/staged-pdf',
      '→',
      500,
      '—',
      'Request failed with status code 500',
    )
  })
})
