/** The page-kill marker: what a closed tab leaves behind of a create it had sent. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const stopped = vi.hoisted(() => ({ value: false }))
vi.mock('@/lib/persister', async (original) => ({
  ...(await original<object>()),
  isPersistingStopped: () => stopped.value,
}))

import {
  dropSendMarker,
  forgetOwnSends,
  lostSends,
  writeSendMarker,
  type SendMarker,
} from '../create-send-markers'

const KEY = 'crm:new-transaction-sent:adm'
const PAGE = expect.stringMatching(/^crm:page:.{36}$/) as string
const sent = (t: number, over: Partial<SendMarker> = {}) => ({
  t,
  phase: 'sent' as const,
  amount: -12.5,
  currency: 'USD' as const,
  ...over,
})

beforeEach(() => {
  localStorage.clear()
  stopped.value = false
  forgetOwnSends()
})

describe('what the next page load finds', () => {
  it('the creates of this person, oldest first; those of this load are not lost', async () => {
    writeSendMarker('adm', 'late', sent(2))
    writeSendMarker('adm', 'early', sent(1, { phase: 'failed' }))
    writeSendMarker('other', 'foreign', sent(0))
    expect(await lostSends('adm')).toEqual([])
    forgetOwnSends()
    writeSendMarker('adm', 'own', sent(3))
    expect(await lostSends('adm')).toEqual([
      { id: 'early', ...sent(1, { phase: 'failed' }), page: PAGE },
      { id: 'late', ...sent(2), page: PAGE },
    ])
  })

  it('holds the money, the time, the phase and its page load, nothing else', () => {
    writeSendMarker('adm', 'a', sent(1))
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({
      a: { t: 1, phase: 'sent', amount: -12.5, currency: 'USD', page: PAGE },
    })
  })

  it.each([
    ['broken JSON', '{'],
    ['another shape', '{"a":{"t":"1"}}'],
    ['an unknown currency', '{"a":{"t":1,"phase":"sent","amount":1,"currency":"XXX"}}'],
  ])('%s in the storage is nothing lost', async (_what, stored) => {
    localStorage.setItem(KEY, stored)
    expect(await lostSends('adm')).toEqual([])
  })
})

describe('an answered create', () => {
  it('takes its marker away, the last one takes the key', () => {
    writeSendMarker('adm', 'a', sent(1))
    writeSendMarker('adm', 'b', sent(2))
    dropSendMarker('adm', 'a')
    expect(Object.keys(JSON.parse(localStorage.getItem(KEY)!) as object)).toEqual(['b'])
    dropSendMarker('adm', 'b')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('a marker that is not there writes nothing', () => {
    localStorage.setItem(KEY, 'not ours to repair')
    dropSendMarker('adm', 'a')
    expect(localStorage.getItem(KEY)).toBe('not ours to repair')
  })
})

it('nothing is written once the user was switched', () => {
  writeSendMarker('adm', 'a', sent(1))
  stopped.value = true
  writeSendMarker('adm', 'b', sent(2))
  dropSendMarker('adm', 'a')
  expect(Object.keys(JSON.parse(localStorage.getItem(KEY)!) as object)).toEqual(['a'])
})

it('a full or forbidden storage does not break the send', () => {
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('quota')
  })
  try {
    expect(() => writeSendMarker('adm', 'a', sent(1))).not.toThrow()
  } finally {
    full.mockRestore()
  }
})

describe('another tab that is still open', () => {
  /** The lock manager all tabs of the browser share. */
  function browserLocks() {
    const held = new Set<string>()
    const locks = {
      request: vi.fn((name: string, hold: () => Promise<unknown>) => {
        held.add(name)
        return hold()
      }),
      query: vi.fn(() =>
        Promise.resolve({ held: [...held].map((name) => ({ name })), pending: [] as object[] }),
      ),
    }
    vi.stubGlobal('navigator', { locks })
    return { held, locks }
  }
  const ids = async () => (await lostSends('adm')).map((m) => m.id)
  const pageOf = (id: string) =>
    (JSON.parse(localStorage.getItem(KEY)!) as Record<string, SendMarker>)[id]!.page!
  afterEach(() => vi.unstubAllGlobals())

  it('its send is not lost while it lives, and lost once it is closed', async () => {
    const { held, locks } = browserLocks()
    writeSendMarker('adm', 'a', sent(1))
    writeSendMarker('adm', 'b', sent(2))
    // One lock for the page load, whatever it sends, held for as long as the page lives.
    expect(locks.request).toHaveBeenCalledTimes(1)
    expect([...held]).toEqual([pageOf('a')])
    forgetOwnSends()
    expect(await ids()).toEqual([])
    held.clear()
    expect(await ids()).toEqual(['a', 'b'])
  })

  it('a lock that is only asked for counts too, that of another page does not', async () => {
    const { locks } = browserLocks()
    writeSendMarker('adm', 'a', sent(1))
    forgetOwnSends()
    locks.query.mockResolvedValue({ held: [{ name: 'crm:page:other' }], pending: [] })
    expect(await ids()).toEqual(['a'])
    locks.query.mockResolvedValue({ held: [], pending: [{ name: pageOf('a') }] })
    expect(await ids()).toEqual([])
  })

  it('a marker of an older version, without a page, is lost as before', async () => {
    browserLocks()
    localStorage.setItem(KEY, JSON.stringify({ old: sent(1) }))
    expect(await ids()).toEqual(['old'])
  })

  it('without locks, or with locks that fail, everything of another page load is lost', async () => {
    vi.stubGlobal('navigator', {})
    writeSendMarker('adm', 'a', sent(1))
    forgetOwnSends()
    expect(await ids()).toEqual(['a'])
    const { locks } = browserLocks()
    locks.request.mockRejectedValue(new Error('denied'))
    locks.query.mockRejectedValue(new Error('denied'))
    writeSendMarker('adm', 'b', sent(2))
    forgetOwnSends()
    expect(await ids()).toEqual(['a', 'b'])
  })
})
