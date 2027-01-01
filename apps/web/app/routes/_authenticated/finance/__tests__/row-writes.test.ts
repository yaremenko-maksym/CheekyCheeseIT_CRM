import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { QueryClient, QueryObserver, onlineManager } from '@tanstack/react-query'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { i18n } from '@/lib/i18n'
import { ROW_WRITES_STORAGE_KEY } from '@/lib/persister'
import { setSessionCheck } from '@/lib/session-check'
import { resetRowFailures, useRowFailures } from '../row-failures'
import {
  HELD_PENDING,
  HELD_UNKNOWN,
  RowChangedError,
  SERVER_LIMIT_MS,
  afterFailedWrite,
  OfflineWriteError,
  RowWriteHeldError,
  UnknownOutcomeError,
  loadRowWritesFromStorage,
  useRowWrite,
  acknowledgeRowWrite,
  endRowWrite,
  loseRowWrite,
  classifyWriteError,
  getRowWrite,
  isUnknownOutcome,
  resetRowWrites,
  rowWriteKey,
  settleRowWrites,
  readRowAgain,
  refreshRows,
  settleRowWriteWithLists,
  trackRowWrite,
  useRowWritesSnapshot,
  useSettleRowWrites,
} from '../row-writes'

const me = vi.hoisted((): { id: string | undefined } => ({ id: 'me' }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: me }) }))

const axiosErr = (status?: number, data?: unknown, code?: string) =>
  Object.assign(new Error('x'), {
    isAxiosError: true,
    ...(code ? { code } : {}),
    ...(status !== undefined ? { response: { status, data } } : {}),
  })

const envelope = { statusCode: 409, code: 'GENERIC', message: 'no' }

describe('what is read again', () => {
  const ROWS = [['transactions'], ['transaction'], ['drop'], ['admin', 'summary']]
  function setup() {
    const client = new QueryClient()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    return { client, asked: () => invalidate.mock.calls.map(([filter]) => filter?.queryKey) }
  }

  it('after a write that landed: every place that shows its row', () => {
    const { client, asked } = setup()
    refreshRows(client)
    expect(asked()).toEqual(ROWS)
  })

  it.each([
    ['refused by the server: the rows and the debts', () => axiosErr(409, envelope), true, true, 0],
    ['never sent: nothing', () => new OfflineWriteError(), true, false, 0],
    ['unknown: nothing, and the form closes', () => new UnknownOutcomeError(null), true, false, 1],
    [
      'unknown, the form is gone: nothing at all',
      () => new UnknownOutcomeError(null),
      false,
      false,
      0,
    ],
  ])('after a write that is %s', (_name, error, isCurrent, isRead, closes) => {
    const { client, asked } = setup()
    const close = vi.fn()
    afterFailedWrite(error(), client, () => isCurrent, close)
    expect(asked()).toEqual(isRead ? [...ROWS, ['pending-obligations']] : [])
    expect(close).toHaveBeenCalledTimes(closes)
  })

  it('«Оновити»: the lists and the open record, nothing else', async () => {
    const { client, asked } = setup()
    expect(await readRowAgain(client)).toBe(true)
    expect(asked()).toEqual([['transactions'], ['transaction']])
  })

  it('a record read on its own: the lists only', async () => {
    await trackRowWrite({ id: 'r1', status: 'PENDING' }, () => Promise.reject(axiosErr())).catch(
      () => undefined,
    )
    const { client, asked } = setup()
    await settleRowWriteWithLists({ id: 'r1', status: 'PAID' }, Date.now() + 1, client)
    expect(asked()).toEqual([['transactions']])
    expect(getRowWrite('r1')).toBeUndefined()
  })

  // Without a connection a read waits.
  it.each([
    ['the open record', ['transaction', 'r1'], true, false],
    ['a page of something else', ['projects'], true, true],
    ['a list nobody looks at', ['transactions'], false, true],
  ])('«Оновити» while %s waits', async (_name, queryKey, isShown, isRead) => {
    const { client } = setup()
    client.setQueryData(queryKey, 0)
    onlineManager.setOnline(false)
    try {
      const stop = new QueryObserver(client, { queryKey, queryFn: () => 1 }).subscribe(() => {})
      if (!isShown) stop()
      expect(client.getQueryState(queryKey)?.fetchStatus).toBe('paused')
      expect(await readRowAgain(client)).toBe(isRead)
      stop()
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('another list ends the marker of its row once it has read it', async () => {
    await trackRowWrite({ id: 'r1', status: 'PENDING' }, () => Promise.reject(axiosErr())).catch(
      () => undefined,
    )
    type Rows = { id: string; status: string }[] | undefined
    const { rerender } = renderHook(({ rows, at }) => useSettleRowWrites(rows, at), {
      initialProps: { rows: undefined as Rows, at: 0 },
    })
    expect(getRowWrite('r1')?.phase).toBe('unknown')
    act(() => rerender({ rows: [{ id: 'r1', status: 'PAID' }], at: Date.now() + 1 }))
    expect(getRowWrite('r1')).toBeUndefined()
  })

  it('a row that is not the one of the form says that nothing was changed', () => {
    expect(new RowChangedError().message).toBe(
      'Нічого не змінено. Дані у формі залишились. Спробуйте ще раз.',
    )
  })
})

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

  describe('the page takes no press while the form closes', () => {
    const isHeld = () => document.documentElement.hasAttribute('data-presses-held')
    beforeEach(() => delete document.documentElement.dataset['pressesHeld'])
    const write = (run: () => Promise<unknown>, isOpen: boolean) =>
      trackRowWrite(tx, run, {
        form: { action: 'delete', rows: [], isCurrent: () => isOpen },
      }).catch(() => undefined)

    it.each([
      ['a success', () => Promise.resolve(), true, true],
      ['an unknown result', () => Promise.reject(axiosErr(504)), true, true],
      ['a refusal, which leaves it open', () => Promise.reject(axiosErr(400)), true, false],
      ['a success after it was closed', () => Promise.resolve(), false, false],
      ['an unknown result after it was closed', () => Promise.reject(axiosErr(504)), false, false],
    ])('%s', async (_, run, isOpen, held) => {
      await write(run, isOpen)
      expect(isHeld()).toBe(held)
    })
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
  describe('a row read on its own (QA-M-2)', () => {
    const paid = { ...tx, status: 'PAID' }
    const list = (queryFn: () => Promise<unknown>) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      const queryKey = ['transactions', 'active']
      client.setQueryData(queryKey, [tx])
      const stop = new QueryObserver(client, { queryKey, queryFn, staleTime: Infinity }).subscribe(
        () => {},
      )
      return { client, stop }
    }

    it('the marker holds until the list is read again, and ends with it', async () => {
      let answer = (_: unknown) => {}
      const read = vi.fn(() => new Promise((resolve) => (answer = resolve)))
      const { client, stop } = list(read)
      const settled = settleRowWriteWithLists(paid, Date.now() + 1, client)
      expect(read).toHaveBeenCalledTimes(1)
      expect(getRowWrite('t1')?.phase).toBe('unknown')
      answer([paid])
      await settled
      expect(getRowWrite('t1')).toBeUndefined()
      stop()
    })

    it('a list that cannot be read keeps the marker', async () => {
      const { client, stop } = list(() => Promise.reject(new Error('offline')))
      await settleRowWriteWithLists(paid, Date.now() + 1, client)
      expect(getRowWrite('t1')?.phase).toBe('unknown')
      stop()
    })

    it('a list that only waits for the connection keeps the marker', async () => {
      const { client, stop } = list(() => Promise.resolve([paid]))
      onlineManager.setOnline(false)
      try {
        await settleRowWriteWithLists(paid, Date.now() + 1, client)
        expect(getRowWrite('t1')?.phase).toBe('unknown')
        expect(await readRowAgain(client)).toBe(false)
      } finally {
        onlineManager.setOnline(true)
        stop()
      }
    })

    it.each([
      ['read', true, () => Promise.resolve([tx])],
      ['failed', false, () => Promise.reject(new Error('no'))],
    ] as const)('«Оновити» tells whether the lists were read: %s', async (_, isRead, queryFn) => {
      const { client, stop } = list(queryFn)
      expect(await readRowAgain(client)).toBe(isRead)
      stop()
    })

    it('a row in the same state asks for no list', async () => {
      const read = vi.fn(() => Promise.resolve([tx]))
      const { client, stop } = list(read)
      await settleRowWriteWithLists(tx, Date.now() + 1, client)
      expect(read).not.toHaveBeenCalled()
      expect(getRowWrite('t1')?.phase).toBe('unknown')
      stop()
    })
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
  describe('a write over several rows', () => {
    const lost = (ids: string[]) =>
      trackRowWrite(
        ids.map((id) => ({ ...tx, id })),
        () => Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
      ).catch(() => undefined)
    const phases = (...ids: string[]) => ids.map((id) => getRowWrite(id)?.phase)

    it('«Зрозуміло» on one row ends the marks of that write and of no other', async () => {
      await lost(['a1', 'a2'])
      await lost(['b1', 'b2'])
      acknowledgeRowWrite('a2')
      expect(phases('a1', 'a2')).toEqual([undefined, undefined])
      expect(phases('b1', 'b2', 't1')).toEqual(['unknown', 'unknown', 'unknown'])
    })

    it('the same after a reload, and the stored marks go with it', async () => {
      await lost(['a1', 'a2'])
      vi.resetModules()
      const fresh = await import('../row-writes')
      expect(fresh.getRowWrite('a1')?.phase).toBe('unknown')
      fresh.acknowledgeRowWrite('a1')
      expect(fresh.getRowWrite('a2')).toBeUndefined()
      expect(fresh.getRowWrite('t1')?.phase).toBe('unknown')
      const stored = JSON.parse(localStorage.getItem(ROW_WRITES_STORAGE_KEY)!) as [string][]
      expect(stored.map(([id]) => id)).toEqual(['t1'])
    })

    it('marks stored without an id of their write end one by one', () => {
      const old = { phase: 'unknown', prevKey: 'PENDING|', at: 1 }
      localStorage.setItem(
        ROW_WRITES_STORAGE_KEY,
        JSON.stringify([
          ['o1', old],
          ['o2', { ...old, writeId: 7 }],
        ]),
      )
      loadRowWritesFromStorage()
      expect(getRowWrite('o2')).toEqual(old)
      acknowledgeRowWrite('o1')
      expect(phases('o1', 'o2')).toEqual([undefined, 'unknown'])
    })

    describe('another tab has written the same rows since', () => {
      const newer = {
        phase: 'unknown',
        prevKey: 'PENDING|',
        at: Date.now() + 60_000,
        writeId: 'newer',
      }
      const otherTab = (...ids: string[]) =>
        localStorage.setItem(ROW_WRITES_STORAGE_KEY, JSON.stringify(ids.map((id) => [id, newer])))
      const stored = () =>
        JSON.parse(localStorage.getItem(ROW_WRITES_STORAGE_KEY) ?? '[]') as unknown

      it('«Зрозуміло» on the older write leaves the marks of the newer one and shows them', async () => {
        await lost(['a1', 'a2'])
        otherTab('a1', 'a2', 'c1')
        acknowledgeRowWrite('a1')
        expect(stored()).toEqual([
          ['a1', newer],
          ['a2', newer],
          ['c1', newer],
        ])
        expect(getRowWrite('a1')).toEqual(newer)
        expect(getRowWrite('a2')).toEqual(newer)
        // Only the rows that were let go are read again.
        expect(getRowWrite('c1')).toBeUndefined()
        acknowledgeRowWrite('a2')
        expect(phases('a1', 'a2')).toEqual([undefined, undefined])
        expect(stored()).toEqual([['c1', newer]])
      })

      it('a fresh list that ends the older one leaves it too', async () => {
        await lost(['a1'])
        otherTab('a1')
        settleRowWrites([{ ...tx, id: 'a1', status: 'PAID' }], Date.now() + 1)
        expect(stored()).toEqual([['a1', newer]])
        expect(getRowWrite('a1')).toEqual(newer)
      })

      it('a row it has let go already does not keep the others', async () => {
        await lost(['a1', 'a2'])
        const marks = JSON.parse(localStorage.getItem(ROW_WRITES_STORAGE_KEY)!) as [string][]
        localStorage.setItem(
          ROW_WRITES_STORAGE_KEY,
          JSON.stringify(marks.filter(([id]) => id === 'a2')),
        )
        acknowledgeRowWrite('a1')
        expect(stored()).toEqual([])
      })

      it('a mark of it without an id gives way to a write of this tab', () => {
        const { writeId: _, ...old } = newer
        localStorage.setItem(ROW_WRITES_STORAGE_KEY, JSON.stringify([['a1', old]]))
        void trackRowWrite({ ...tx, id: 'a1' }, () => new Promise(() => {}))
        expect(stored()).toEqual([])
      })

      it('so does a write of this tab that is over', async () => {
        await trackRowWrite({ ...tx, id: 'a1' }, async () => otherTab('a1'))
        expect(stored()).toEqual([['a1', newer]])
      })
    })

    it('a fresh list ends the mark of the row that moved on, not of the others', async () => {
      await lost(['a1', 'a2'])
      settleRowWrites(
        [
          { ...tx, id: 'a1', status: 'PAID' },
          { ...tx, id: 'a2' },
        ],
        Date.now() + 1,
      )
      expect(phases('a1', 'a2')).toEqual([undefined, 'unknown'])
      acknowledgeRowWrite('a2')
      expect(getRowWrite('a2')).toBeUndefined()
    })
  })
  it('survives a reload through storage', async () => {
    vi.resetModules()
    const fresh = await import('../row-writes')
    expect(fresh.getRowWrite('t1')).toMatchObject({ phase: 'unknown', prevKey: 'PENDING|' })
    fresh.resetRowWrites()
  })
})

describe('row-writes store edges (mutation gate)', () => {
  const KEY = 'crm.finance.row-writes.v1'
  const tx = { id: 'e1', status: 'PENDING', deletedAt: null }
  beforeEach(() => resetRowWrites())

  it('a reload keeps only well-formed unknown markers; a missing time waits for a fresh fetch', async () => {
    const before = Date.now()
    localStorage.setItem(
      KEY,
      JSON.stringify([
        ['a', { phase: 'unknown', prevKey: 'PENDING|', at: 5 }],
        ['b', { phase: 'pending', prevKey: 'PENDING|', at: 5 }],
        [1, { phase: 'unknown', prevKey: 'PENDING|', at: 5 }],
        ['c', { phase: 'unknown', at: 5 }],
        ['e', null],
        'junk',
        ['d', { phase: 'unknown', prevKey: 'PAID|' }],
      ]),
    )
    vi.resetModules()
    const fresh = await import('../row-writes')
    expect(fresh.getRowWrite('a')).toEqual({ phase: 'unknown', prevKey: 'PENDING|', at: 5 })
    for (const id of ['b', 'c', 'e']) expect(fresh.getRowWrite(id)).toBeUndefined()
    expect(fresh.getRowWrite('d')?.at).toBeGreaterThanOrEqual(before)
    fresh.resetRowWrites()
  })

  it('a non-array storage value loads nothing', async () => {
    localStorage.setItem(KEY, JSON.stringify({ a: 1 }))
    vi.resetModules()
    const fresh = await import('../row-writes')
    expect(fresh.getRowWrite('a')).toBeUndefined()
    fresh.resetRowWrites()
  })

  it('a fetch at the very millisecond the marker was set may end it', async () => {
    await trackRowWrite(tx, () => Promise.reject(axiosErr(504))).catch(() => undefined)
    settleRowWrites([{ ...tx, status: 'VALIDATED' }], getRowWrite('e1')!.at)
    expect(getRowWrite('e1')).toBeUndefined()
  })

  it('the last marker cleared removes the storage key (no empty list left behind)', async () => {
    await trackRowWrite(tx, () => Promise.reject(axiosErr(504))).catch(() => undefined)
    expect(localStorage.getItem(KEY)).not.toBeNull()
    acknowledgeRowWrite('e1')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('nothing to end or acknowledge notifies no subscriber', async () => {
    const { result } = renderHook(() => useRowWritesSnapshot())
    const first = result.current
    settleRowWrites([{ ...tx, status: 'VALIDATED' }], Date.now())
    acknowledgeRowWrite('nope')
    expect(result.current).toBe(first)
  })

  it('useRowWritesSnapshot re-renders with a new snapshot when a marker changes', async () => {
    const { result } = renderHook(() => useRowWritesSnapshot())
    const first = result.current
    await act(async () => {
      await trackRowWrite(tx, () => Promise.reject(axiosErr(504))).catch(() => undefined)
    })
    expect(result.current).not.toBe(first)
    expect(result.current.get('e1')?.phase).toBe('unknown')
  })
})

describe('SEC-FIN2-L-1 follow-up: nothing is stored after the user-switch purge', () => {
  it('a write that ends after the purge (before the reload) leaves no marker in storage', async () => {
    vi.resetModules()
    const persister = await import('@/lib/persister')
    const fresh = await import('../row-writes')
    fresh.resetRowWrites()
    let reject!: (e: unknown) => void
    const p = fresh.trackRowWrite(
      { id: 'late', status: 'PENDING', deletedAt: null },
      () => new Promise((_, r) => (reject = r)),
    )
    await persister.purgePersistedBeforeReload()
    reject(axiosErr(504))
    await p.catch(() => undefined)
    expect(localStorage.getItem(persister.ROW_WRITES_STORAGE_KEY)).toBeNull()
    vi.resetModules()
  })
})

describe('row-writes edges (mutation round 2)', () => {
  const row = (id: string, status = 'PENDING') => ({ id, status, deletedAt: null })
  const unknownWrite = (id: string, status = 'PENDING') =>
    trackRowWrite(row(id, status), () => Promise.reject(axiosErr(504))).catch(() => undefined)
  beforeEach(() => resetRowWrites())
  afterEach(() => resetRowWrites())

  it('the error classes carry their names; a held error names its phase', () => {
    expect(new OfflineWriteError().name).toBe('OfflineWriteError')
    expect(new OfflineWriteError().message).toBe(
      'Немає з’єднання. Нічого не змінено, дані у формі залишились.',
    )
    const unknown = new UnknownOutcomeError('cause')
    expect(unknown.name).toBe('UnknownOutcomeError')
    expect(unknown.message).toBe('unknown write outcome')
    expect(new RowWriteHeldError('pending').name).toBe('RowWriteHeldError')
    expect(new RowWriteHeldError('pending').message).toBe(i18n._(HELD_PENDING))
    expect(new RowWriteHeldError('unknown').message).toBe(i18n._(HELD_UNKNOWN))
  })

  it('a malformed stored entry does not drop the valid ones', () => {
    localStorage.setItem(
      ROW_WRITES_STORAGE_KEY,
      JSON.stringify([
        5,
        [7, { phase: 'unknown', prevKey: 'x' }],
        ['ok', { phase: 'unknown', prevKey: 'PENDING|', at: 1 }],
      ]),
    )
    loadRowWritesFromStorage()
    expect(getRowWrite('ok')).toEqual({ phase: 'unknown', prevKey: 'PENDING|', at: 1 })
    expect(getRowWrite(7 as unknown as string)).toBeUndefined()
    expect([...useRowWritesSnapshotValue().keys()]).toEqual(['ok'])
  })

  it('storage that is not a list is replaced, not kept', async () => {
    localStorage.setItem(ROW_WRITES_STORAGE_KEY, '{}')
    await unknownWrite('r1')
    expect(localStorage.getItem(ROW_WRITES_STORAGE_KEY)).toContain('"r1"')
  })

  it('loading the stored markers tells the rows on screen', () => {
    const { result } = renderHook(() => useRowWrite('r1'))
    localStorage.setItem(
      ROW_WRITES_STORAGE_KEY,
      JSON.stringify([['r1', { phase: 'unknown', prevKey: 'PENDING|', at: 1 }]]),
    )
    act(() => loadRowWritesFromStorage())
    expect(result.current?.phase).toBe('unknown')
  })

  it('a stored marker never replaces the one this tab already holds', async () => {
    await unknownWrite('r1')
    const held = getRowWrite('r1')
    localStorage.setItem(
      ROW_WRITES_STORAGE_KEY,
      JSON.stringify([['r1', { phase: 'unknown', prevKey: 'OTHER|', at: 1 }]]),
    )
    loadRowWritesFromStorage()
    expect(getRowWrite('r1')).toEqual(held)
  })

  it('acknowledging removes the marker from the store, not just its value', async () => {
    await unknownWrite('r1')
    const { result } = renderHook(() => useRowWritesSnapshot())
    act(() => acknowledgeRowWrite('r1'))
    expect(result.current.has('r1')).toBe(false)
  })

  it('reset notifies subscribers', async () => {
    await unknownWrite('r1')
    const { result } = renderHook(() => useRowWrite('r1'))
    expect(result.current?.phase).toBe('unknown')
    act(() => resetRowWrites())
    expect(result.current).toBeUndefined()
  })

  it('acknowledging an unknown id and settling with nothing to end change nothing', async () => {
    await unknownWrite('r1')
    const { result } = renderHook(() => useRowWritesSnapshot())
    const before = result.current
    act(() => acknowledgeRowWrite('nope'))
    act(() => settleRowWrites([row('r1')], Date.now() + 1000))
    act(() => settleRowWrites([], Date.now() + 1000))
    expect(result.current).toBe(before)
  })
})

function useRowWritesSnapshotValue() {
  const { result } = renderHook(() => useRowWritesSnapshot())
  return result.current
}

describe('trackRowWrite without a browser navigator (SSR)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    resetRowWrites()
  })
  it('runs the write instead of throwing', async () => {
    vi.stubGlobal('navigator', undefined)
    await expect(
      trackRowWrite({ id: 'ssr', status: 'PENDING', deletedAt: null }, () => Promise.resolve('ok')),
    ).resolves.toBe('ok')
  })
})

describe('an edit of the values of a row', () => {
  const EDITED = { id: 'e1', status: 'PENDING' }
  const stored = () => JSON.parse(localStorage.getItem(ROW_WRITES_STORAGE_KEY) ?? '[]') as unknown[]
  const lose = () =>
    trackRowWrite(EDITED, () => Promise.reject({ isAxiosError: true }), { isEdit: true }).catch(
      () => undefined,
    )
  beforeEach(() => {
    resetRowWrites()
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
  })
  afterEach(() => vi.useRealTimers())

  it('a reload while it is on its way leaves an unknown marker: the id and the time, no value', () => {
    void trackRowWrite(EDITED, () => new Promise(() => {}), { isEdit: true })
    expect(getRowWrite('e1')).toEqual({
      phase: 'pending',
      prevKey: 'PENDING|',
      at: 1_000_000,
      isEdit: true,
      isHeld: true,
    })
    expect(stored()).toEqual([
      ['e1', { phase: 'unknown', prevKey: 'PENDING|', at: 1_000_000, isEdit: true }],
    ])
  })

  it('any other write on its way leaves none', () => {
    void trackRowWrite(EDITED, () => new Promise(() => {}))
    expect(getRowWrite('e1')).toEqual({
      phase: 'pending',
      prevKey: 'PENDING|',
      at: 1_000_000,
      writeId: expect.any(String),
    })
    expect(stored()).toEqual([])
  })

  it('neither «Зрозуміло» nor another status ends it; the settled edit does', async () => {
    await lose()
    acknowledgeRowWrite('e1')
    settleRowWrites([{ id: 'e1', status: 'PAID' }], 1_000_000 + SERVER_LIMIT_MS)
    expect(getRowWrite('e1')?.phase).toBe('unknown')
    endRowWrite('none')
    endRowWrite('e1')
    expect(getRowWrite('e1')).toBeUndefined()
    expect(stored()).toEqual([])
  })

  it('without its values it ends with the first row read after the server had to be done', async () => {
    await lose()
    loseRowWrite('none')
    loseRowWrite('e1')
    expect(getRowWrite('e1')).toEqual({
      phase: 'unknown',
      prevKey: 'PENDING|',
      at: 1_000_000,
      isEdit: true,
    })
    settleRowWrites([{ id: 'e1', status: 'PAID' }], 1_000_000 + SERVER_LIMIT_MS - 1)
    expect(getRowWrite('e1')?.phase).toBe('unknown')
    settleRowWrites([EDITED], 1_000_000 + SERVER_LIMIT_MS)
    expect(getRowWrite('e1')).toBeUndefined()
  })

  it('without its values the marker is stored again when another tab has cleared it', async () => {
    await lose()
    localStorage.removeItem(ROW_WRITES_STORAGE_KEY)
    loseRowWrite('e1')
    expect(stored()).toEqual([
      ['e1', { phase: 'unknown', prevKey: 'PENDING|', at: 1_000_000, isEdit: true }],
    ])
  })

  it('the marker of another action on the row does not become one of an edit', async () => {
    await trackRowWrite({ id: 'p1', status: 'PENDING' }, () => Promise.reject(axiosErr())).catch(
      () => undefined,
    )
    const before = getRowWrite('p1')
    expect(before).toMatchObject({ phase: 'unknown' })
    loseRowWrite('p1')
    expect(getRowWrite('p1')).toEqual(before)
  })

  it('after a reload the marker is still that of an edit, and its values are gone', async () => {
    await lose()
    const raw = localStorage.getItem(ROW_WRITES_STORAGE_KEY)!
    resetRowWrites()
    localStorage.setItem(ROW_WRITES_STORAGE_KEY, raw)
    loadRowWritesFromStorage()
    expect(getRowWrite('e1')).toEqual({
      phase: 'unknown',
      prevKey: 'PENDING|',
      at: 1_000_000,
      isEdit: true,
    })
  })
})

describe('a refusal that comes after its form was closed', () => {
  const row = { id: 'late', status: 'PENDING' }
  const signIn = (id: string | undefined) => {
    me.id = id
    setSessionCheck({ confirmUserId: () => Promise.resolve(id), knownUserId: () => id })
  }
  const reset = () => {
    resetRowWrites()
    resetRowFailures()
    signIn('me')
  }
  beforeEach(reset)
  afterEach(() => {
    reset()
    signIn(undefined)
  })

  const refused = axiosErr(400, envelope)
  const send = (isOpen: boolean, rows = [row], run = () => Promise.reject(refused)) =>
    trackRowWrite(rows, run, {
      form: { action: 'delete', rows: rows as never, isCurrent: () => isOpen },
    })
  const told = () => {
    const { result, unmount } = renderHook(() => useRowFailures())
    const failures = result.current.map(({ action, rows, error }) => [action, rows, error])
    unmount()
    return failures
  }

  it('is told with its row and its reason', async () => {
    await expect(send(false)).rejects.toBe(refused)
    expect(told()).toEqual([['delete', [row], refused]])
  })

  it('is not told twice: a form that is still open says it itself', async () => {
    await expect(send(true)).rejects.toBe(refused)
    expect(told()).toEqual([])
  })

  it('is not told for a write that covers no row, nor for one without a form', async () => {
    await expect(send(false, [])).rejects.toBe(refused)
    await expect(trackRowWrite(row, () => Promise.reject(refused))).rejects.toBe(refused)
    expect(told()).toEqual([])
  })

  it('is not told while nobody is known to be signed in', async () => {
    signIn(undefined)
    await expect(send(false)).rejects.toBe(refused)
    expect(told()).toEqual([])
  })

  it('goes away with the next write on its row, not with one on another row', async () => {
    await send(false).catch(() => undefined)
    await trackRowWrite({ id: 'other', status: 'PENDING' }, () => Promise.resolve())
    expect(told()).toHaveLength(1)
    await trackRowWrite(row, () => Promise.resolve())
    expect(told()).toEqual([])
  })
})
