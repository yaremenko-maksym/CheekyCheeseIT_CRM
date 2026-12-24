import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  checkWrite,
  clearWrites,
  editLanded,
  sendWrite,
  SERVER_LIMIT_MS,
  useProjectWrite,
  writeKey,
} from '../project-writes'
import { detail } from './project-fixture'

const KEY = writeKey('viewer-1', 'p-1')
const http = (status: number) => ({ response: { status } })
const done = () => Promise.resolve(true)
const notDone = () => Promise.resolve(false)
const lost = () => Promise.reject(new Error('Network Error'))
const stateOf = (key: string) => renderHook(() => useProjectWrite(key)).result.current?.state

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
})
afterEach(() => {
  clearWrites()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('sendWrite', () => {
  it('one press is one request: a second one sends nothing until the first is over', async () => {
    const first = deferred<string>()
    const second = vi.fn()
    const saved = sendWrite(KEY, () => first.promise, done)
    expect(stateOf(KEY)).toBe('pending')
    expect(await sendWrite(KEY, second, done)).toEqual({ kind: 'blocked' })
    expect(second).not.toHaveBeenCalled()
    first.resolve('answer')
    expect(await saved).toEqual({ kind: 'saved', data: 'answer' })
    expect(stateOf(KEY)).toBeUndefined()
  })

  it('another project and another account are free meanwhile', async () => {
    void sendWrite(KEY, () => new Promise(() => {}), done)
    const send = () => Promise.resolve(1)
    expect(await sendWrite(writeKey('viewer-1', 'p-2'), send, done)).toMatchObject({
      kind: 'saved',
    })
    expect(await sendWrite(writeKey('viewer-2', 'p-1'), send, done)).toMatchObject({
      kind: 'saved',
    })
  })

  it('a refusal is an answer: the next press may be sent', async () => {
    const error = http(409)
    expect(await sendWrite(KEY, () => Promise.reject(error), done)).toEqual({
      kind: 'refused',
      error,
    })
    expect(stateOf(KEY)).toBeUndefined()
  })

  it.each([
    ['no answer', new Error('Network Error')],
    ['a failure of the server', http(502)],
  ])('%s is neither success nor failure, and blocks the next write', async (_, error) => {
    expect(await sendWrite(KEY, () => Promise.reject(error), done)).toEqual({ kind: 'unknown' })
    expect(stateOf(KEY)).toBe('unknown')
    expect(await sendWrite(KEY, vi.fn(), done)).toEqual({ kind: 'blocked' })
  })

  it('offline: nothing is sent and nothing is blocked', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const send = vi.fn()
    expect(await sendWrite(KEY, send, done)).toEqual({ kind: 'offline' })
    expect(send).not.toHaveBeenCalled()
    expect(stateOf(KEY)).toBeUndefined()
  })
})

describe('checkWrite', () => {
  it('the project carries the write: saved, and the block is lifted', async () => {
    await sendWrite(KEY, lost, done)
    expect(await checkWrite(KEY)).toBe('saved')
    expect(stateOf(KEY)).toBeUndefined()
  })

  it('it does not yet, and the server may still be busy: the block stays', async () => {
    await sendWrite(KEY, lost, notDone)
    vi.advanceTimersByTime(SERVER_LIMIT_MS - 1)
    expect(await checkWrite(KEY)).toBe('running')
    expect(stateOf(KEY)).toBe('unknown')
  })

  it('it does not, and the time of the server is over: nothing was saved', async () => {
    await sendWrite(KEY, lost, notDone)
    vi.advanceTimersByTime(SERVER_LIMIT_MS)
    expect(await checkWrite(KEY)).toBe('unchanged')
    expect(stateOf(KEY)).toBeUndefined()
  })

  it('a read asked for before the limit proves nothing after it', async () => {
    const answer = deferred<boolean>()
    await sendWrite(KEY, lost, () => answer.promise)
    vi.advanceTimersByTime(SERVER_LIMIT_MS - 1)
    const checked = checkWrite(KEY)
    vi.advanceTimersByTime(10)
    answer.resolve(false)
    expect(await checked).toBe('running')
  })

  it('a check without an answer says nothing about the write', async () => {
    await sendWrite(KEY, lost, lost)
    expect(await checkWrite(KEY)).toBe('failed')
    expect(stateOf(KEY)).toBe('unknown')
  })

  it('one check at a time, and none of a write that is on its way', async () => {
    const ask = vi.fn(() => new Promise<boolean>(() => {}))
    const first = deferred<never>()
    const sent = sendWrite(KEY, () => first.promise, ask)
    expect(await checkWrite(KEY)).toBe('running')
    expect(ask).not.toHaveBeenCalled()
    first.reject(new Error('Network Error'))
    await sent
    void checkWrite(KEY)
    expect(stateOf(KEY)).toBe('checking')
    expect(await checkWrite(KEY)).toBe('running')
    expect(ask).toHaveBeenCalledTimes(1)
  })
})

it('useProjectWrite follows the write', async () => {
  const { result } = renderHook(() => useProjectWrite(KEY))
  expect(result.current).toBeUndefined()
  const first = deferred<string>()
  act(() => void sendWrite(KEY, () => first.promise, done))
  expect(result.current?.state).toBe('pending')
  await act(async () => {
    first.resolve('answer')
    await first.promise
  })
  expect(result.current).toBeUndefined()
})

describe('editLanded', () => {
  const proposal = (percent: number | null) => ({
    percent,
    effectivePercentAfterApproval: percent ?? 26,
    approverId: 'senior-anna',
    approverName: 'Anna Kit',
  })

  it('every field that was sent has to be there', () => {
    const project = detail({ name: 'New', rate: 3000 })
    expect(editLanded({ name: 'New', rate: 3000 }, project)).toBe(true)
    expect(editLanded({ name: 'New', rate: 2000 }, project)).toBe(false)
    expect(editLanded({ name: 'New', rate: undefined }, project)).toBe(true)
  })

  it('an emptied field is an absent one', () => {
    expect(editLanded({ techStack: null }, detail({ techStack: null }))).toBe(true)
    expect(editLanded({ techStack: null }, detail({ techStack: 'Go' }))).toBe(false)
  })

  it.each([
    ['the proposal that waits', 30, { pendingSeniorShare: proposal(30) }, true],
    ['another proposal', 30, { pendingSeniorShare: proposal(35) }, false],
    [
      'the old value under another proposal',
      30,
      { pendingSeniorShare: proposal(35), seniorSharePercentOverride: 30 },
      false,
    ],
    ['the share in force', 30, { seniorSharePercentOverride: 30 }, true],
    ['no trace of it', 30, { seniorSharePercentOverride: null }, false],
    ['the usual share, stored as none', 26, { seniorSharePercentOverride: null }, true],
    ['a proposal to go back to the usual share', 26, { pendingSeniorShare: proposal(null) }, true],
  ] as const)('a senior share: %s', (_, wanted, project, landed) => {
    expect(
      editLanded(
        { seniorSharePercentOverride: wanted },
        detail({ seniorSharePercentDefault: 26, pendingSeniorShare: null, ...project }),
      ),
    ).toBe(landed)
  })
})
