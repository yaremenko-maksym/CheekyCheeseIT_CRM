import { describe, expect, it } from 'vitest'
import { trackOperations } from './lock-race'

describe('trackOperations', () => {
  it('returns how each operation ended, in the order of their start', async () => {
    const { start, settle } = trackOperations()
    const refused = new Error('refused')
    const settled = await settle(async () => {
      void start(Promise.resolve(1))
      void start(Promise.reject(refused))
    })
    expect(settled).toEqual([
      { status: 'fulfilled', value: 1 },
      { status: 'rejected', reason: refused },
    ])
    expect(await settle(async () => undefined)).toEqual([])
  })

  it('a failed race waits for its operations and names the one that never queued', async () => {
    const { start, settle } = trackOperations()
    const timeout = new Error('1 session(s) never queued behind a lock')
    let ended = false
    const failed = settle(async () => {
      void start(Promise.reject(new Error('insert failed', { cause: 'no such column' })))
      void start(new Promise((resolve) => setTimeout(resolve, 20)).then(() => (ended = true)))
      throw timeout
    })
    await expect(failed).rejects.toMatchObject({
      message: `${String(timeout)}. The operations ended: Error: insert failed no such column; ok`,
      cause: timeout,
    })
    expect(ended).toBe(true)
  })
})
