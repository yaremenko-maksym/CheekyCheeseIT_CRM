import { Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '../config/env'
import { TurnstileService } from './turnstile.service'

function makeConfig(overrides: Partial<Env> = {}): ConfigService<Env, true> {
  const values: Partial<Env> = {
    TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
    NODE_ENV: 'test',
    ...overrides,
  }
  return {
    get: (key: string) => values[key as keyof Env],
  } as unknown as ConfigService<Env, true>
}

describe('TurnstileService', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    global.fetch = vi.fn()
  })

  afterEach(() => {
    global.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('returns true when Cloudflare responds success: true', async () => {
    ;(global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true }),
    })
    const svc = new TurnstileService(makeConfig())
    await expect(svc.verify('valid-token', '1.2.3.4')).resolves.toBe(true)
  })

  it('returns false when Cloudflare responds success: false, without a second request', async () => {
    ;(global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: false, 'error-codes': ['invalid-input-response'] }),
    })
    const svc = new TurnstileService(makeConfig())
    await expect(svc.verify('bad-token', '1.2.3.4')).resolves.toBe(false)
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('returns false on a non-2xx HTTP response, without a second request', async () => {
    ;(global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({}),
    })
    const svc = new TurnstileService(makeConfig())
    await expect(svc.verify('token', '1.2.3.4')).resolves.toBe(false)
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('sends a request that broke off once more, with the same idempotency key', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const fetchMock = vi
      .mocked(global.fetch)
      .mockRejectedValueOnce(
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('socket'), { code: 'ECONNRESET' }),
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true })))

    await expect(new TurnstileService(makeConfig()).verify('token', '1.2.3.4')).resolves.toBe(true)

    const keys = fetchMock.mock.calls.map((call) =>
      (call[1]!.body as URLSearchParams).get('idempotency_key'),
    )
    expect(keys).toEqual([expect.stringMatching(/^[\da-f-]{36}$/), keys[0]])
    expect(warn.mock.calls).toEqual([
      ['Turnstile siteverify request failed, retrying: fetch failed (ECONNRESET)'],
    ])
  })

  it('returns false when the second try fails as well, and does not try a third time', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    vi.mocked(global.fetch).mockRejectedValue(new Error('network down'))

    await expect(new TurnstileService(makeConfig()).verify('token', '1.2.3.4')).resolves.toBe(false)

    expect(global.fetch).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenLastCalledWith('Turnstile siteverify request failed: network down')
  })

  it('does not try again after the time limit', async () => {
    vi.useFakeTimers()
    try {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      vi.mocked(global.fetch).mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init!.signal!.addEventListener('abort', () => reject(new Error('aborted')))
          }),
      )

      const answer = new TurnstileService(makeConfig()).verify('token', '1.2.3.4')
      await vi.advanceTimersByTimeAsync(10_000)

      await expect(answer).resolves.toBe(false)
      expect(global.fetch).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives the second request only what is left of the time limit', async () => {
    vi.useFakeTimers()
    try {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      vi.mocked(global.fetch)
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              setTimeout(() => reject(new Error('socket')), 9_500)
            }),
        )
        .mockImplementationOnce(
          (_url, init) =>
            new Promise((_resolve, reject) => {
              init!.signal!.addEventListener('abort', () => reject(new Error('aborted')))
            }),
        )

      const answered = vi.fn()
      void new TurnstileService(makeConfig()).verify('token', '1.2.3.4').then(answered)
      await vi.advanceTimersByTimeAsync(9_999)
      expect(global.fetch).toHaveBeenCalledTimes(2)
      expect(answered).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(answered).toHaveBeenCalledWith(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends secret + response + remoteip as form-encoded body', async () => {
    let capturedBody: URLSearchParams | undefined
    ;(global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
      async (_url: string, init: RequestInit) => {
        capturedBody = init.body as URLSearchParams
        return { ok: true, status: 200, json: async () => ({ success: true }) }
      },
    )
    const svc = new TurnstileService(makeConfig({ TURNSTILE_SECRET_KEY: 'my-secret' }))
    await svc.verify('the-token', '9.9.9.9')
    expect(capturedBody?.get('secret')).toBe('my-secret')
    expect(capturedBody?.get('response')).toBe('the-token')
    expect(capturedBody?.get('remoteip')).toBe('9.9.9.9')
  })

  it('logs an error at construction time when the dummy secret is used in production', () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    new TurnstileService(makeConfig({ NODE_ENV: 'production' }))
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('dev dummy secret'))
    errorSpy.mockRestore()
  })

  it('does NOT log an error at construction time with a real secret in production', () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    new TurnstileService(
      makeConfig({ NODE_ENV: 'production', TURNSTILE_SECRET_KEY: 'real-secret' }),
    )
    expect(errorSpy).not.toHaveBeenCalled()
    errorSpy.mockRestore()
  })
})
