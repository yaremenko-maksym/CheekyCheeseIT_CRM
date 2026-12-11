import { eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { lockUserRowFirst } from './lock-order'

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
