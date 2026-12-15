import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_SEND_ATTEMPTS,
  RETRY_BACKOFF_MS,
  safeErrorReason,
  sendWithRetry,
  sleep,
} from './mailer-retry.util'

describe('safeErrorReason', () => {
  it('extracts only the HTTP status and drops the provider body', () => {
    const err = new Error(
      'Resend API HTTP 422: {"message":"invalid recipient victim@example.com","long":"' +
        'x'.repeat(500) +
        '"}',
    )
    expect(safeErrorReason(err)).toBe('Resend API HTTP 422')
  })

  it('falls back to the constructor name for non-Status Error messages', () => {
    expect(safeErrorReason(new Error('socket hang up'))).toBe('Error')
    expect(safeErrorReason(new TypeError('fetch failed'))).toBe('TypeError')
  })

  it('matches the status only at the start of the message', () => {
    expect(safeErrorReason(new Error('wrapped: Resend API HTTP 422'))).toBe('Error')
  })

  it('returns "unknown" for every non-Error value', () => {
    expect(safeErrorReason('Resend API HTTP 500: body')).toBe('unknown')
    expect(safeErrorReason(undefined)).toBe('unknown')
    expect(safeErrorReason(null)).toBe('unknown')
    expect(safeErrorReason({ message: 'Resend API HTTP 500' })).toBe('unknown')
  })
})

describe('sleep', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('resolves only once the requested delay has elapsed', async () => {
    vi.useFakeTimers()
    let resolved = false
    const pending = sleep(500).then(() => {
      resolved = true
    })

    await vi.advanceTimersByTimeAsync(499)
    expect(resolved).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(resolved).toBe(true)
  })

  it('resolves immediately for a zero delay', async () => {
    vi.useFakeTimers()
    const pending = sleep(0)
    await vi.advanceTimersByTimeAsync(0)
    await expect(pending).resolves.toBeUndefined()
  })
})

describe('sendWithRetry', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const providerError = (): Error =>
    new Error('Resend API HTTP 422: {"message":"invalid recipient victim@example.com"}')

  it('is two attempts with a 500 ms backoff (first send + one retry)', () => {
    expect(MAX_SEND_ATTEMPTS).toBe(2)
    expect(RETRY_BACKOFF_MS).toBe(500)
  })

  it('returns null after a first-try delivery, without logging or retrying', async () => {
    const send = vi.fn().mockResolvedValue(undefined)
    const logger = { warn: vi.fn() }

    await expect(sendWithRetry(send, logger, 'submit()')).resolves.toBeNull()
    expect(send).toHaveBeenCalledTimes(1)
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('retries once after the backoff and returns null when the retry delivers', async () => {
    vi.useFakeTimers()
    const send = vi.fn().mockRejectedValueOnce(providerError()).mockResolvedValueOnce(undefined)
    const logger = { warn: vi.fn() }

    const pending = sendWithRetry(send, logger, 'sendInvite()')
    await vi.advanceTimersByTimeAsync(RETRY_BACKOFF_MS - 1)
    expect(send).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)

    await expect(pending).resolves.toBeNull()
    expect(send).toHaveBeenCalledTimes(2)
    expect(logger.warn.mock.calls).toEqual([
      ['sendInvite(): Resend send attempt 1/2 failed: Resend API HTTP 422'],
    ])
  })

  it('returns the body-free reason of the last failure once every attempt failed, with no backoff after the last one', async () => {
    vi.useFakeTimers()
    const send = vi.fn().mockRejectedValue(providerError())
    const logger = { warn: vi.fn() }

    const pending = sendWithRetry(send, logger, 'submit()')
    await vi.advanceTimersByTimeAsync(RETRY_BACKOFF_MS)

    await expect(pending).resolves.toBe('Resend API HTTP 422')
    expect(send).toHaveBeenCalledTimes(MAX_SEND_ATTEMPTS)
    expect(logger.warn.mock.calls).toEqual([
      ['submit(): Resend send attempt 1/2 failed: Resend API HTTP 422'],
      ['submit(): Resend send attempt 2/2 failed: Resend API HTTP 422'],
    ])
    expect(vi.getTimerCount()).toBe(0)
  })
})
