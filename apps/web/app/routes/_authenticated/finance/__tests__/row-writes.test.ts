import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getApiErrorMessage } from '@/lib/axios-utils'
import {
  OfflineWriteError,
  RowWriteHeldError,
  acknowledgeRowWrite,
  classifyWriteError,
  getRowWrite,
  isUnknownOutcome,
  resetRowWrites,
  rowWriteKey,
  settleRowWrites,
  trackRowWrite,
} from '../row-writes'

const axiosErr = (status?: number, data?: unknown, code?: string) =>
  Object.assign(new Error('x'), {
    isAxiosError: true,
    ...(code ? { code } : {}),
    ...(status !== undefined ? { response: { status, data } } : {}),
  })

const envelope = { statusCode: 409, code: 'GENERIC', message: 'no' }

describe('classifyWriteError (§9.2 definite vs unknown)', () => {
  it('a 4xx is definite', () => {
    expect(classifyWriteError(axiosErr(400))).toBe('definite')
    expect(classifyWriteError(axiosErr(409, envelope))).toBe('definite')
  })
  it('502 / 504 / 524 are unknown even with a body', () => {
    for (const s of [502, 504, 524])
      expect(classifyWriteError(axiosErr(s, envelope))).toBe('unknown')
  })
  it('a 5xx without the app envelope is unknown, with it definite', () => {
    expect(classifyWriteError(axiosErr(500, { statusCode: 500 }))).toBe('unknown')
    expect(classifyWriteError(axiosErr(500, envelope))).toBe('definite')
  })
  it('a timeout or a dropped connection after sending is unknown', () => {
    expect(classifyWriteError(axiosErr(undefined, undefined, 'ECONNABORTED'))).toBe('unknown')
    expect(classifyWriteError(axiosErr())).toBe('unknown')
  })
  it('offline before sending is definite', () => {
    expect(classifyWriteError(new OfflineWriteError())).toBe('definite')
  })
})

describe('trackRowWrite', () => {
  const tx = { id: 't1', status: 'PENDING', deletedAt: null }
  let online = true
  beforeEach(() => {
    resetRowWrites()
    online = true
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
  })
  afterEach(() => vi.restoreAllMocks())

  it('marks the row pending while the request runs, clears it on success', async () => {
    let resolve!: (v: string) => void
    const p = trackRowWrite(tx, () => new Promise<string>((r) => (resolve = r)))
    expect(getRowWrite('t1')?.phase).toBe('pending')
    resolve('ok')
    await expect(p).resolves.toBe('ok')
    expect(getRowWrite('t1')).toBeUndefined()
  })

  it('a definite failure leaves nothing on the row', async () => {
    await expect(trackRowWrite(tx, () => Promise.reject(axiosErr(400)))).rejects.toThrow()
    expect(getRowWrite('t1')).toBeUndefined()
  })

  it('an unknown outcome leaves a persistent marker with the pre-write key', async () => {
    const err = await trackRowWrite(tx, () => Promise.reject(axiosErr(504))).catch((e) => e)
    expect(isUnknownOutcome(err)).toBe(true)
    expect(getRowWrite('t1')).toMatchObject({ phase: 'unknown', prevKey: rowWriteKey(tx) })
  })

  it('offline: never sends, rejects with the definite offline message', async () => {
    online = false
    const run = vi.fn(() => Promise.resolve('x'))
    const err = await trackRowWrite(tx, run).catch((e) => e)
    expect(run).not.toHaveBeenCalled()
    expect(isUnknownOutcome(err)).toBe(false)
    expect(getApiErrorMessage(err)).toBe(
      'Немає з’єднання. Нічого не змінено, дані у формі залишились.',
    )
    expect(getRowWrite('t1')).toBeUndefined()
  })
})

describe('SOL3-H-2: one write per row', () => {
  const tx = { id: 't1', status: 'PENDING', deletedAt: null }
  beforeEach(() => resetRowWrites())

  it('refuses a second write while the first is pending; the first keeps its marker', async () => {
    let resolve!: () => void
    const first = trackRowWrite(tx, () => new Promise<void>((r) => (resolve = r)))
    const run = vi.fn(() => Promise.resolve())
    const err = await trackRowWrite(tx, run).catch((e: unknown) => e)
    expect(run).not.toHaveBeenCalled()
    expect(err).toBeInstanceOf(RowWriteHeldError)
    expect(classifyWriteError(err)).toBe('definite')
    expect(getRowWrite('t1')?.phase).toBe('pending')
    resolve()
    await first
    expect(getRowWrite('t1')).toBeUndefined()
  })

  it('refuses a write while the outcome is unknown, with the §9.2 reason', async () => {
    await trackRowWrite(tx, () => Promise.reject(axiosErr(504))).catch(() => undefined)
    const run = vi.fn(() => Promise.resolve())
    const err = await trackRowWrite(tx, run).catch((e: unknown) => e)
    expect(run).not.toHaveBeenCalled()
    expect(getApiErrorMessage(err)).toBe('Недоступно: результат попередньої дії ще невідомий')
    expect(getRowWrite('t1')?.phase).toBe('unknown')
  })
})

describe('a write over several rows (company share payout)', () => {
  const a = { id: 'r1', status: 'VALIDATED', deletedAt: null }
  const b = { id: 'r2', status: 'VALIDATED', deletedAt: null }
  beforeEach(() => resetRowWrites())

  it('marks every row pending, then unknown together', async () => {
    let reject!: (e: unknown) => void
    const p = trackRowWrite([a, b], () => new Promise((_, r) => (reject = r)))
    expect(getRowWrite('r1')?.phase).toBe('pending')
    expect(getRowWrite('r2')?.phase).toBe('pending')
    reject(axiosErr(504))
    await p.catch(() => undefined)
    expect(getRowWrite('r1')?.phase).toBe('unknown')
    expect(getRowWrite('r2')?.phase).toBe('unknown')
  })

  it('is refused when any row is held; nothing is marked anew', async () => {
    await trackRowWrite(b, () => Promise.reject(axiosErr(504))).catch(() => undefined)
    const run = vi.fn(() => Promise.resolve())
    await expect(trackRowWrite([a, b], run)).rejects.toBeInstanceOf(RowWriteHeldError)
    expect(run).not.toHaveBeenCalled()
    expect(getRowWrite('r1')).toBeUndefined()
  })
})

describe('marker end (§9.2 «Marker ends»)', () => {
  const tx = { id: 't1', status: 'PENDING', deletedAt: null }
  beforeEach(async () => {
    resetRowWrites()
    await trackRowWrite(tx, () => Promise.reject(axiosErr(504))).catch(() => undefined)
  })

  it('a refetch with the same status keeps the marker', () => {
    settleRowWrites([tx], Date.now() + 1)
    expect(getRowWrite('t1')?.phase).toBe('unknown')
  })
  it('a refetch with another status ends it', () => {
    settleRowWrites([{ ...tx, status: 'VALIDATED' }], Date.now() + 1)
    expect(getRowWrite('t1')).toBeUndefined()
  })
  it('a delete that landed (deletedAt set) ends it', () => {
    settleRowWrites([{ ...tx, deletedAt: '2026-12-05T10:00:00Z' }], Date.now() + 1)
    expect(getRowWrite('t1')).toBeUndefined()
  })
  it('a row missing from the refetch keeps it (another filter may hide it)', () => {
    settleRowWrites([], Date.now() + 1)
    expect(getRowWrite('t1')?.phase).toBe('unknown')
  })
  it('SOL3-M-3: data fetched before the marker (hydrated / other-filter cache) never ends it', () => {
    settleRowWrites([{ ...tx, status: 'VALIDATED' }], getRowWrite('t1')!.at - 1)
    expect(getRowWrite('t1')?.phase).toBe('unknown')
  })
  it("SOL3-M-5: another tab's marker in storage survives this tab's change", () => {
    const KEY = 'crm.finance.row-writes.v1'
    const stored = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown[]
    localStorage.setItem(
      KEY,
      JSON.stringify([...stored, ['t2', { phase: 'unknown', prevKey: 'PAID|', at: 1 }]]),
    )
    acknowledgeRowWrite('t1')
    const after = JSON.parse(localStorage.getItem(KEY) ?? '[]') as [string, unknown][]
    expect(after.map(([id]) => id)).toEqual(['t2'])
  })
  it('«Зрозуміло» ends it', () => {
    acknowledgeRowWrite('t1')
    expect(getRowWrite('t1')).toBeUndefined()
  })
  it('survives a reload through storage', async () => {
    vi.resetModules()
    const fresh = await import('../row-writes')
    expect(fresh.getRowWrite('t1')).toMatchObject({ phase: 'unknown', prevKey: 'PENDING|' })
    fresh.resetRowWrites()
  })
})
