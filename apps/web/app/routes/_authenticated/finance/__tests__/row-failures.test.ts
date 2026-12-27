import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'

const user = vi.hoisted(() => ({ current: { id: 'me' } as { id: string } | undefined }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: user.current }) }))

import { setSessionCheck } from '@/lib/session-check'
import {
  addRowFailure,
  forgetRowFailures,
  resetRowFailures,
  useRowFailure,
  useRowFailures,
} from '../row-failures'
import { resetRowWrites, trackRowWrite } from '../row-writes'

const row = (id: string) => ({ id, status: 'PENDING', deletedAt: null }) as TransactionDto
const refuse = (sentAt: number, ids: string[], userId = 'me') =>
  addRowFailure({ action: 'delete', rows: ids.map(row), sentAt, userId, error: null })
const told = () => renderHook(() => useRowFailures()).result.current.map((f) => f.sentAt)
const mark = (id: string) => renderHook(() => useRowFailure(id)).result.current?.sentAt

beforeEach(() => {
  user.current = { id: 'me' }
  resetRowFailures()
  resetRowWrites()
  setSessionCheck({
    knownUserId: () => user.current?.id,
    confirmUserId: () => Promise.resolve(user.current?.id),
  })
})

describe('what was refused', () => {
  it('is told for every row it covers, the newest first', () => {
    const { result } = renderHook(() => useRowFailures())
    act(() => refuse(1, ['a', 'b']))
    act(() => refuse(2, ['b', 'c']))
    expect(result.current.map((f) => f.sentAt)).toEqual([2, 1])
    expect(['a', 'b', 'c', 'd'].map(mark)).toEqual([1, 2, 2, undefined])
  })

  it('is forgotten with any of its rows, and only that', () => {
    refuse(1, ['a', 'b'])
    refuse(2, ['c'])
    forgetRowFailures(['x', 'b'])
    expect(told()).toEqual([2])
  })

  it('of another person is told to nobody else', () => {
    refuse(1, ['a'], 'somebody')
    refuse(2, ['b'])
    expect(told()).toEqual([2])
  })
})

describe('a write that is refused', () => {
  const NO = Object.assign(new Error('no'), { response: { status: 400, data: {} } })
  const send = (ids: string[], isOpen = false) =>
    trackRowWrite(ids.map(row), () => Promise.reject(NO), {
      form: { action: 'delete', rows: ids.map(row), isCurrent: () => isOpen },
    })

  it.each([
    ['its form is closed: the row tells it', ['a'], false, 'me', 1],
    ['its form says it itself', ['a'], true, 'me', 0],
    ['there is no row to tell it', [], false, 'me', 0],
    ['nobody is signed in any more', ['a'], false, undefined, 0],
  ])('%s', async (_name, ids, isOpen, id, count) => {
    user.current = id ? { id } : undefined
    await expect(send(ids, isOpen)).rejects.toBe(NO)
    expect(told()).toHaveLength(count)
  })

  it('without a form it only tells its caller', async () => {
    await expect(trackRowWrite(row('a'), () => Promise.reject(NO))).rejects.toBe(NO)
    expect(told()).toEqual([])
  })

  it('the next write on the row makes it old news', async () => {
    refuse(1, ['a'])
    refuse(2, ['b'])
    await trackRowWrite(row('a'), () => Promise.resolve())
    expect(told()).toEqual([2])
  })
})
