import { eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { makeJoinLock } from '../test/__test-helpers__/join-lock'
import { lockUserRowFirst, lockUserRowsFirst } from './lock-order'

describe('lockUserRowFirst', () => {
  it("takes FOR KEY SHARE on exactly that user's row", async () => {
    const forMode = vi.fn().mockResolvedValue([{ id: 'u1' }])
    const where = vi.fn(() => ({ for: forMode }))
    const from = vi.fn(() => ({ where }))
    const select = vi.fn(() => ({ from }))
    await lockUserRowFirst({ select } as unknown as DrizzleTx, 'u1')
    expect(select).toHaveBeenCalledWith({ id: users.id })
    expect(from).toHaveBeenCalledWith(users)
    expect(where).toHaveBeenCalledWith(eq(users.id, 'u1'))
    expect(forMode).toHaveBeenCalledWith('key share')
  })
})

describe('lockUserRowsFirst', () => {
  const ORDER = ['key share', 'share', 'no key update', 'update'] as const
  const pairs = ORDER.flatMap((weak, i) => ORDER.slice(i + 1).map((strong) => [weak, strong]))

  it.each(pairs)(
    'an id given as %s and as %s is locked once, in the second',
    async (weak, strong) => {
      for (const given of [
        [weak, strong],
        [strong, weak],
      ]) {
        const lock = makeJoinLock({ b: 'SENIOR' })
        await lockUserRowsFirst(
          lock as unknown as DrizzleTx,
          given.map((strength, i) => [i ? 'B' : 'b', strength!] as const),
        )
        expect(lock.locks).toEqual([[strong, 'b']])
      }
    },
  )

  it('locks by ascending id, whatever the strengths', async () => {
    const lock = makeJoinLock({})
    await lockUserRowsFirst(lock as unknown as DrizzleTx, [
      ['c', 'key share'],
      ['a', 'update'],
      ['b', 'share'],
    ])
    expect(lock.locks).toEqual([
      ['update', 'a'],
      ['share', 'b'],
      ['key share', 'c'],
    ])
  })
})
