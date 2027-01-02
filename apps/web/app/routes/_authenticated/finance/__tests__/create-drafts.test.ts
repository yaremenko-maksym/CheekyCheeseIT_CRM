/**
 * The money-draft model: a sent create owns its request and its key until the server gives a definite
 * answer. The key never comes from comparing data, and the drafts of one person never reach another.
 */
import { act, renderHook } from '@testing-library/react'
import { AxiosError } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ user: { id: 'adm' } as { id: string } | null }))
vi.mock('@/context/auth', () => ({ useAuth: () => auth }))
const release = vi.hoisted(() => vi.fn())
const hold = vi.hoisted(() => vi.fn(() => release))
vi.mock('@/lib/reload-guard', () => ({ holdReload: hold }))

import {
  clearSheetRequest,
  discardDraft,
  forgetForeignFiles,
  useForgetForeignFiles,
  getCreateDraft,
  isRefusedForGood,
  isUnresolved,
  keepDraftEdits,
  openDraft,
  openPrefilled,
  resetCreateDrafts,
  sendAgain,
  sendCorrected,
  sendCreate,
  type CreateContent,
  useCreateDrafts,
  useSheetRequest,
} from '../create-drafts'
import { OfflineWriteError, SessionUncheckedError } from '../row-writes'
import { setSessionCheck } from '@/lib/session-check'
import { enqueueUpload } from '@/lib/upload-queue'
import * as uploads from '@/lib/upload-queue'
import { emptyReceiptState } from '../components/ReceiptInput'
import { answers, content, http, listenersOf, noAnswer } from './draft-fixtures'

const START = Date.parse('2026-12-20T10:00:00Z')
const markers = (userId = 'adm') =>
  JSON.parse(localStorage.getItem(`crm:new-transaction-sent:${userId}`) ?? '{}') as object
const phaseOf = (id: string) => getCreateDraft(id)?.phase
/** What the server says about the session, and what this page last heard. */
const session = {
  confirmUserId: vi.fn<() => Promise<string | null | undefined>>(),
  knownUserId: vi.fn<() => string | null | undefined>(),
}
const settle = () => act(async () => {})
const salaryConflict = () =>
  http(409, {
    statusCode: 409,
    code: 'FINANCE_SALARY_IDEMPOTENCY_CONFLICT',
    params: {},
    message: 'Not saved',
  })
const goOffline = () => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)

beforeEach(() => {
  vi.useFakeTimers({ now: START, toFake: ['Date'] })
  localStorage.clear()
  auth.user = { id: 'adm' }
  resetCreateDrafts()
  vi.clearAllMocks()
  session.confirmUserId.mockReset().mockResolvedValue('adm')
  session.knownUserId.mockReset().mockReturnValue('adm')
  setSessionCheck(session)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the answer decides what becomes of the draft', () => {
  it('saving: the request is out once, under a key of its own, and the reload is held', () => {
    const { send } = answers()
    const id = sendCreate('adm', content({ send }))
    expect(getCreateDraft(id)).toMatchObject({
      id,
      userId: 'adm',
      phase: 'saving',
      sentAt: START,
      firstSentAt: START,
      settledAt: null,
      error: null,
      savedId: null,
    })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(getCreateDraft(id)!.key)
    expect(getCreateDraft(id)!.key).not.toBe(id)
    expect(hold).toHaveBeenCalledWith('mutation')
    expect(markers()).toEqual({
      [id]: {
        t: START,
        last: START,
        phase: 'sent',
        amount: -100,
        currency: 'USD',
        page: expect.any(String),
      },
    })
  })

  it('saved: it stays until the lists are read again, then it is gone with its marker', async () => {
    const { send, ok } = answers()
    let refreshed!: () => void
    const refresh = vi.fn(() => new Promise<void>((done) => (refreshed = done)))
    const onSaved = vi.fn()
    const id = sendCreate('adm', content({ send, refresh, onSaved }))
    vi.setSystemTime(START + 2000)
    await ok(0, { id: 'tx-9' })
    expect(getCreateDraft(id)).toMatchObject({
      phase: 'saved',
      savedId: 'tx-9',
      settledAt: START + 2000,
    })
    expect(onSaved).toHaveBeenCalledWith('tx-9')
    expect(markers()).toEqual({})
    expect(release).not.toHaveBeenCalled()
    await act(async () => refreshed())
    expect(getCreateDraft(id)).toBeUndefined()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('a failed refresh after a save does not keep the draft', async () => {
    const { send, ok } = answers()
    const id = sendCreate('adm', content({ send, refresh: () => Promise.reject(new Error('x')) }))
    await ok()
    expect(getCreateDraft(id)).toBeUndefined()
  })

  it.each([
    ['null', null],
    ['a string', 'tx-9'],
    ['a row without an id', { amount: 1 }],
    ['an id that is no string', { id: 7 }],
  ])('an answer with %s is a success without a row to open', async (_what, value) => {
    const { send, ok } = answers()
    const onSaved = vi.fn()
    sendCreate('adm', content({ send, onSaved }))
    await ok(0, value)
    expect(onSaved).toHaveBeenCalledWith(null)
  })

  it.each([
    ['a 400', http(400), 'failed'],
    ['a 409', http(409), 'failed'],
    ['a 499', http(499), 'failed'],
    ['a 500', http(500), 'unknown'],
    ['a 504', http(504), 'unknown'],
    ['no answer', noAnswer(), 'unknown'],
    [
      'a wait that ran out',
      new AxiosError('timeout of 90000ms exceeded', 'ECONNABORTED'),
      'unknown',
    ],
  ] as const)('%s: the draft is kept', async (_what, error, phase) => {
    const { send, fail } = answers()
    const refresh = vi.fn(() => Promise.reject(new Error('offline by now')))
    const id = sendCreate('adm', content({ send, refresh }))
    vi.setSystemTime(START + 3000)
    await fail(error)
    expect(getCreateDraft(id)).toMatchObject({ phase, error, settledAt: START + 3000 })
    expect(isUnresolved(getCreateDraft(id)!)).toBe(true)
    // The row may be there, or the server knows the key: the list must show it.
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(markers()).toEqual({
      [id]: {
        t: START,
        last: START,
        phase: phase === 'failed' ? 'failed' : 'sent',
        amount: -100,
        currency: 'USD',
        page: expect.any(String),
      },
    })
    expect(release).not.toHaveBeenCalled()
  })

  it('offline is a definite failure: nothing is sent and nothing is read again', async () => {
    goOffline()
    const body = content()
    const id = sendCreate('adm', body)
    await act(async () => {})
    expect(body.send).not.toHaveBeenCalled()
    expect(body.refresh).not.toHaveBeenCalled()
    expect(getCreateDraft(id)).toMatchObject({ phase: 'failed', sentAt: START })
    expect(getCreateDraft(id)!.error).toBeInstanceOf(OfflineWriteError)
    expect(markers()).toMatchObject({ [id]: { phase: 'failed' } })
  })

  it('an answer after everything was forgotten leaves no draft behind', async () => {
    const { send, ok } = answers()
    const id = sendCreate('adm', content({ send }))
    resetCreateDrafts()
    await ok()
    expect(getCreateDraft(id)).toBeUndefined()
  })

  it('only failed and unknown wait for the person', () => {
    const id = sendCreate('adm', content())
    expect(isUnresolved(getCreateDraft(id)!)).toBe(false)
  })
})

describe('the key', () => {
  it('an unknown draft goes again with the same request and the same key', async () => {
    const { send, fail, ok } = answers()
    const id = sendCreate('adm', content({ send }))
    await fail(noAnswer())
    vi.setSystemTime(START + 60_000)
    sendAgain(id)
    await settle()
    // The row may be of the first attempt, so its time is kept beside the one of the latest.
    expect(getCreateDraft(id)).toMatchObject({
      phase: 'saving',
      sentAt: START + 60_000,
      firstSentAt: START,
    })
    expect(markers()).toMatchObject({ [id]: { t: START, last: START + 60_000 } })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
    expect(hold).toHaveBeenCalledTimes(1)
    await ok(1)
    expect(getCreateDraft(id)).toBeUndefined()
  })

  it('a refusal after a lost answer proves nothing about the first attempt: still unknown', async () => {
    const { send, fail } = answers()
    const id = sendCreate('adm', content({ send }))
    await fail(noAnswer())
    vi.setSystemTime(START + 60_000)
    sendAgain(id)
    await settle()
    await fail(http(401), 1)
    expect(getCreateDraft(id)).toMatchObject({
      phase: 'unknown',
      sentAt: START + 60_000,
      firstSentAt: START,
    })
    sendAgain(id)
    await settle()
    expect(send.mock.calls[2]).toEqual(send.mock.calls[0])
  })

  it('an unknown draft sent again offline stays unknown, at the time it really left', async () => {
    const { send, fail } = answers()
    const body = content({ send })
    const id = sendCreate('adm', body)
    await fail(noAnswer())
    goOffline()
    vi.setSystemTime(START + 60_000)
    sendAgain(id)
    await act(async () => {})
    expect(getCreateDraft(id)).toMatchObject({ phase: 'unknown', sentAt: START })
    expect(send).toHaveBeenCalledTimes(1)
    expect(body.refresh).toHaveBeenCalledTimes(1)
  })

  it('a corrected failed draft sends the new request under the same key', async () => {
    const first = answers()
    const id = sendCreate('adm', content({ send: first.send }))
    const oldKey = getCreateDraft(id)!.key
    await first.fail(http(400))
    vi.setSystemTime(START + 60_000)
    const second = answers()
    sendCorrected(id, content({ send: second.send, amount: 120 }))
    await settle()
    // The refused attempt wrote nothing, so the time of the new one counts.
    expect(getCreateDraft(id)).toMatchObject({
      id,
      phase: 'saving',
      amount: 120,
      firstSentAt: START + 60_000,
    })
    expect(first.send).toHaveBeenCalledTimes(1)
    expect(second.send.mock.calls).toEqual([[oldKey]])
  })

  it('a new salary never takes the key of an unknown one, identical data included', async () => {
    const { send, fail } = answers()
    const first = sendCreate('adm', content({ send }))
    await fail(noAnswer())
    const second = sendCreate('adm', content({ send }))
    expect(second).not.toBe(first)
    expect(send.mock.calls[1]![0]).not.toBe(send.mock.calls[0]![0])
    expect(phaseOf(first)).toBe('unknown')
  })

  it.each([
    ['sending again', (id: string) => sendAgain(id)],
    ['a correction', (id: string) => sendCorrected(id, content())],
  ])('%s does nothing while the request is on its way, or for a draft that ended', (_w, run) => {
    const body = content()
    const id = sendCreate('adm', body)
    const before = getCreateDraft(id)
    run(id)
    run('gone')
    expect(getCreateDraft(id)).toBe(before)
    expect(body.send).toHaveBeenCalledTimes(1)
  })

  it('an unknown draft cannot be corrected, a failed one cannot be replayed', async () => {
    const unknown = answers()
    const failed = answers()
    const a = sendCreate('adm', content({ send: unknown.send }))
    const b = sendCreate('adm', content({ send: failed.send }))
    await unknown.fail(noAnswer())
    await failed.fail(http(400))
    sendCorrected(a, content())
    sendAgain(b)
    expect([phaseOf(a), phaseOf(b)]).toEqual(['unknown', 'failed'])
  })
})

/** The rules of the create key on `main` (`CreateTransactionDialog`, Task 1.1 and #1912). */
describe.each(['EXPENSE', 'ADMIN_INCOME', 'MANAGER_PAYOUT'] as const)('the key of %s', (type) => {
  const conflict = (reason = 'INTENT_MISMATCH') =>
    http(409, {
      statusCode: 409,
      code: 'FINANCE_CREATE_IDEMPOTENCY_CONFLICT',
      params: { reason },
      message: 'Not saved',
    })
  const create = (send: CreateContent['send'], over: Parameters<typeof content>[0] = {}) =>
    sendCreate('adm', content({ type, send, ...over }))
  const keys = (server: ReturnType<typeof answers>) => server.send.mock.calls.map(([key]) => key)
  const correct = async (id: string, send: CreateContent['send'], kind: typeof type = type) => {
    sendCorrected(id, content({ type: kind, send }))
    await settle()
  }

  it.each([
    ['no response', noAnswer()],
    ['a 500', http(500)],
    ['a 503', http(503)],
  ])('%s, then a new form: the OLD key', async (_why, failure) => {
    const server = answers()
    create(server.send)
    await server.fail(failure)
    create(server.send, { amount: 7 })
    expect(new Set(keys(server)).size).toBe(1)
  })

  it('a server error with a reason settles nothing either: the draft waits, a new form has the OLD key', async () => {
    const server = answers()
    const id = create(server.send)
    await server.fail(
      http(500, {
        statusCode: 500,
        code: 'FINANCE_TRANSACTION_NOT_FOUND',
        params: {},
        message: 'Failed',
      }),
    )
    expect(phaseOf(id)).toBe('unknown')
    discardDraft(id)
    create(server.send, { amount: 7 })
    expect(keys(server)[1]).toBe(keys(server)[0])
  })

  it('a refused form corrected after a lost create goes under the key of the lost one', async () => {
    const server = answers()
    const refused = create(server.send)
    await server.fail(http(400))
    const lost = create(server.send, { amount: 7 })
    await server.fail(noAnswer(), 1)
    await correct(refused, server.send)
    const [first, second, third] = keys(server)
    expect(second).not.toBe(first)
    expect(third).toBe(second)
    // The server answers with the row it wrote for the lost one: the key is spent.
    await server.ok(2)
    create(server.send)
    expect(keys(server)[3]).not.toBe(second)
    expect(phaseOf(lost)).toBe('unknown')
  })

  it.each([
    ['a success', null],
    ['a conflict', conflict()],
    ['a refusal', http(400)],
  ])('%s that comes late to an old key leaves the newer key alone', async (_what, failure) => {
    const server = answers()
    create(server.send)
    // The second goes under the same key, for the first has no answer yet, and spends it.
    create(server.send, { amount: 7 })
    await server.ok(1)
    create(server.send, { amount: 8 })
    const [old, same, newer] = keys(server)
    expect(same).toBe(old)
    expect(newer).not.toBe(old)
    await (failure ? server.fail(failure, 0) : server.ok(0))
    create(server.send, { amount: 9 })
    expect(keys(server)[3]).toBe(newer)
  })

  it('two lost creates with a key each: a new form tries both before a key of its own', async () => {
    const server = answers()
    const first = create(server.send)
    await server.fail(noAnswer())
    // The server has a row under the first key, so other data gets a key of its own.
    const second = create(server.send, { amount: 7 })
    await server.fail(conflict(), 1)
    await correct(second, server.send)
    await server.fail(noAnswer(), 2)
    // Each lost one repeats its own request, whatever other key is open.
    sendAgain(first)
    await settle()
    await server.fail(noAnswer(), 3)
    sendAgain(second)
    await settle()
    await server.fail(noAnswer(), 4)
    const [a, , b, repeatedA, repeatedB] = keys(server)
    expect(b).not.toBe(a)
    expect([repeatedA, repeatedB]).toEqual([a, b])

    const third = create(server.send, { amount: 9 })
    await server.fail(conflict(), 5)
    await correct(third, server.send)
    await server.fail(conflict(), 6)
    await correct(third, server.send)
    const [, , , , , once, twice, own] = keys(server)
    expect(new Set([once, twice])).toEqual(new Set([a, b]))
    expect([a, b]).not.toContain(own)
  })

  it('a lost answer keeps its key after the draft is deleted', async () => {
    const server = answers()
    const id = create(server.send)
    await server.fail(noAnswer())
    discardDraft(id)
    create(server.send)
    expect(keys(server)[1]).toBe(keys(server)[0])
  })

  it('a create still on its way has no known answer either', () => {
    const server = answers()
    create(server.send)
    create(server.send)
    expect(keys(server)[1]).toBe(keys(server)[0])
  })

  it.each([
    ['a 400', (s: ReturnType<typeof answers>) => s.fail(http(400))],
    ['a 499', (s: ReturnType<typeof answers>) => s.fail(http(499))],
    ['a success', (s: ReturnType<typeof answers>) => s.ok()],
  ])('%s, then a new form: a NEW key', async (_why, answer) => {
    const server = answers()
    create(server.send)
    await answer(server)
    create(server.send)
    expect(keys(server)[1]).not.toBe(keys(server)[0])
  })

  it('offline sent nothing, so a new form has a new key', async () => {
    const offline = goOffline()
    const id = create(answers().send)
    await settle()
    const { key } = getCreateDraft(id)!
    offline.mockRestore()
    const server = answers()
    create(server.send)
    expect(keys(server)).not.toEqual([key])
  })

  it('a refusal after a lost answer does not settle the lost one: the OLD key stays', async () => {
    const server = answers()
    const id = create(server.send)
    await server.fail(noAnswer())
    sendAgain(id)
    await settle()
    await server.fail(http(401), 1)
    create(server.send)
    expect(keys(server)).toEqual([keys(server)[0], keys(server)[0], keys(server)[0]])
  })

  it('the key of one person is never the key of another', async () => {
    const server = answers()
    create(server.send)
    await server.fail(noAnswer())
    sendCreate('other', content({ type, send: server.send }))
    expect(keys(server)[1]).not.toBe(keys(server)[0])
  })

  it.each([400, 403, 409, 422])('a %i, then the corrected form: the SAME key', async (status) => {
    const server = answers()
    const id = create(server.send)
    await server.fail(http(status))
    await correct(id, server.send)
    await server.fail(http(status), 1)
    await correct(id, server.send)
    expect(keys(server)).toEqual([keys(server)[0], keys(server)[0], keys(server)[0]])
  })

  it('each kind of one form has its own key, and finds it again', async () => {
    const other = type === 'EXPENSE' ? 'ADMIN_INCOME' : 'EXPENSE'
    const server = answers()
    const id = create(server.send)
    await server.fail(http(400))
    const { amount, currency, form } = content({ type: other })
    keepDraftEdits(id, { type: other, amount, currency, form })
    await correct(id, server.send, other)
    await server.fail(http(400), 1)
    await correct(id, server.send)
    const [first, second, third] = keys(server)
    expect(second).not.toBe(first)
    expect(third).toBe(first)
  })

  it('a lost answer of one kind says nothing about another', async () => {
    const server = answers()
    create(server.send)
    await server.fail(noAnswer())
    sendCreate(
      'adm',
      content({ type: type === 'EXPENSE' ? 'ADMIN_INCOME' : 'EXPENSE', send: server.send }),
    )
    await server.ok(1)
    create(server.send)
    expect(keys(server)[1]).not.toBe(keys(server)[0])
    expect(keys(server)[2]).toBe(keys(server)[0])
  })

  it.each(['INTENT_MISMATCH', 'DELETED'])(
    'the key is taken (%s): nothing goes by itself, the next submit has a fresh key',
    async (reason) => {
      const server = answers()
      const id = create(server.send)
      await server.fail(conflict(reason))
      expect(phaseOf(id)).toBe('failed')
      expect(server.send).toHaveBeenCalledTimes(1)
      await correct(id, server.send)
      expect(keys(server)[1]).not.toBe(keys(server)[0])
    },
  )

  it('the key of a lost create is taken: that request is refused for good and can be corrected', async () => {
    const server = answers()
    const id = create(server.send)
    await server.fail(noAnswer())
    sendAgain(id)
    await settle()
    await server.fail(conflict(), 1)
    expect(phaseOf(id)).toBe('failed')
    await correct(id, server.send)
    create(server.send)
    const [first, second, third, fourth] = keys(server)
    expect(second).toBe(first)
    expect(third).not.toBe(first)
    // The corrected one is on its way under the renewed key.
    expect(fourth).toBe(third)
  })

  it('and only that key: the form still finds the key of its other kind', async () => {
    const other = type === 'EXPENSE' ? 'ADMIN_INCOME' : 'EXPENSE'
    const server = answers()
    const refused = create(server.send, { type: other })
    await server.fail(http(400))
    const lost = create(server.send)
    await server.fail(noAnswer(), 1)
    const { amount, currency, form } = content({ type })
    keepDraftEdits(refused, { type, amount, currency, form })
    await correct(refused, server.send)
    await server.fail(http(400), 2)
    sendAgain(lost)
    await settle()
    await server.ok(3)
    await correct(refused, server.send, other)
    const [own, shared, third, , last] = keys(server)
    expect(third).toBe(shared)
    expect(last).toBe(own)
  })

  it('a row written under a shared key retires it for the refused form beside it', async () => {
    const server = answers()
    const lost = create(server.send)
    await server.fail(noAnswer())
    const refused = create(server.send, { amount: 7 })
    await server.fail(http(400), 1)
    sendAgain(lost)
    await settle()
    await server.ok(2)
    await correct(refused, server.send)
    const [first, second, third, fourth] = keys(server)
    expect([second, third]).toEqual([first, first])
    expect(fourth).not.toBe(first)
  })
})

it('a salary with a taken key keeps it, as on main', async () => {
  const { send, fail } = answers()
  const refresh = vi.fn(() => Promise.resolve())
  const id = sendCreate('adm', content({ send, refresh }))
  await fail(salaryConflict())
  // Its row exists: the lists are read again, for the person to find it.
  expect(refresh).toHaveBeenCalledTimes(1)
  sendCorrected(id, content({ send }))
  await settle()
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
  // A new form is another salary.
  sendCreate('adm', content({ send }))
  expect(send.mock.calls[2]).not.toEqual(send.mock.calls[0])
})

it('a lost salary whose key is taken is refused for good, under the same key', async () => {
  const { send, fail } = answers()
  const id = sendCreate('adm', content({ send }))
  await fail(noAnswer())
  expect(isRefusedForGood(getCreateDraft(id)!)).toBe(false)
  sendAgain(id)
  await settle()
  await fail(salaryConflict(), 1)
  expect(phaseOf(id)).toBe('failed')
  expect(isRefusedForGood(getCreateDraft(id)!)).toBe(true)
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
})

it('a salary refused for another reason can be corrected', async () => {
  const { send, fail } = answers()
  const id = sendCreate('adm', content({ send }))
  await fail(http(400))
  expect(isRefusedForGood(getCreateDraft(id)!)).toBe(false)
})

it('a server error with a reason leaves a salary open for a correction, as on main', async () => {
  const { send, fail } = answers()
  const id = sendCreate('adm', content({ send }))
  await fail(
    http(500, {
      statusCode: 500,
      code: 'FINANCE_TRANSACTION_NOT_FOUND',
      params: {},
      message: 'Failed',
    }),
  )
  expect(phaseOf(id)).toBe('failed')
})

describe('what the person does with a kept draft', () => {
  it('deletes it: the marker and the reload hold go too, another draft stays', async () => {
    const { send, fail } = answers()
    const id = sendCreate('adm', content({ send }))
    const other = sendCreate('adm', content())
    await fail(noAnswer())
    discardDraft(id)
    expect(getCreateDraft(id)).toBeUndefined()
    expect(phaseOf(other)).toBe('saving')
    expect(Object.keys(markers())).toEqual([other])
    expect(release).toHaveBeenCalledTimes(1)
    resetCreateDrafts()
    // The hold of the deleted draft was let go once, not again.
    expect(release).toHaveBeenCalledTimes(2)
  })

  it('an unclear amount stays in the form; the draft keeps the one it was sent with', async () => {
    const { send, fail } = answers()
    const id = sendCreate('adm', content({ send }))
    await fail(http(400))
    const { form } = content({ form: { amount: '1,000' } })
    keepDraftEdits(id, { type: 'SALARY', amount: Number.NaN, currency: 'USD', form })
    expect(getCreateDraft(id)).toMatchObject({ amount: 100, form: { amount: '1,000' } })
  })

  it('cannot delete one that is on its way', () => {
    const id = sendCreate('adm', content())
    discardDraft(id)
    discardDraft('gone')
    expect(phaseOf(id)).toBe('saving')
  })

  it('minimises a failed one: the corrections are kept in it', async () => {
    const { send, fail } = answers()
    const id = sendCreate('adm', content({ send }))
    const { form } = content({ form: { notes: 'Виправлено' } })
    const edits = { type: 'EXPENSE', amount: 7, currency: 'EUR', form } as const
    keepDraftEdits(id, edits)
    expect(getCreateDraft(id)).toMatchObject({ amount: 100 })
    await fail(http(400))
    keepDraftEdits(id, edits)
    expect(getCreateDraft(id)).toMatchObject({ ...edits, phase: 'failed' })
    keepDraftEdits('gone', edits)
    expect(getCreateDraft('gone')).toBeUndefined()
  })
})

describe('what a person sees', () => {
  const drafts = () => renderHook(() => useCreateDrafts())
  const request = () => renderHook(() => useSheetRequest())

  it('only the own drafts, in the order they were sent, as they change', async () => {
    const { send, fail } = answers()
    const { result, unmount } = drafts()
    expect(result.current).toEqual([])
    let ids: string[] = []
    act(() => {
      ids = [sendCreate('adm', content({ send })), sendCreate('adm', content())]
      sendCreate('other', content())
    })
    expect(result.current.map((d) => d.id)).toEqual(ids)
    await fail(noAnswer())
    expect(result.current.map((d) => d.phase)).toEqual(['unknown', 'saving'])
    unmount()
  })

  it('a signed-out page has none', () => {
    auth.user = null
    expect(drafts().result.current).toEqual([])
  })

  it('a page that is gone is not told any more', () => {
    let view!: ReturnType<typeof drafts>
    const left = listenersOf(() => (view = drafts()))
    expect(left()).toBe(1)
    view.unmount()
    expect(left()).toBe(0)
  })

  it('the next person sees nothing of it, not even a late answer; the first one finds it', async () => {
    const { send, fail } = answers()
    const { result, rerender } = drafts()
    let id = ''
    act(() => {
      id = sendCreate('adm', content({ send }))
    })
    auth.user = { id: 'other' }
    rerender()
    expect(result.current).toEqual([])
    await fail(http(400))
    expect(result.current).toEqual([])
    expect(markers('other')).toEqual({})
    auth.user = { id: 'adm' }
    rerender()
    expect(result.current).toMatchObject([{ id, phase: 'failed' }])
  })

  it('an asked draft opens for its owner only, and closes the sheet once it is saved', async () => {
    const { send, ok } = answers()
    const { result, rerender } = request()
    expect(result.current).toBeNull()
    let id = ''
    act(() => {
      id = sendCreate('adm', content({ send, refresh: () => new Promise(() => {}) }))
      openDraft(id)
    })
    expect(result.current).toEqual({ draftId: id })
    auth.user = { id: 'other' }
    rerender()
    expect(result.current).toBeNull()
    auth.user = null
    rerender()
    expect(result.current).toBeNull()
    auth.user = { id: 'adm' }
    rerender()
    expect(result.current).toEqual({ draftId: id })
    await ok()
    expect(result.current).toBeNull()
  })

  it('a draft that is gone opens nothing, for a signed-out page neither', () => {
    const { result, rerender } = request()
    act(() => void sendCreate('adm', content()))
    act(() => openDraft('gone'))
    expect(result.current).toBeNull()
    auth.user = null
    rerender()
    expect(result.current).toBeNull()
  })

  it('an asked draft is found among those of other people', () => {
    const { result } = request()
    let id = ''
    act(() => {
      sendCreate('other', content())
      id = sendCreate('adm', content())
      openDraft(id)
    })
    expect(result.current).toEqual({ draftId: id })
  })

  it('a prefilled form opens for the person it was asked for', () => {
    const { result, rerender } = request()
    act(() => openPrefilled('adm', { amount: '12', currency: 'EUR' }))
    expect(result.current).toMatchObject({ prefill: { amount: '12', currency: 'EUR' } })
    auth.user = { id: 'other' }
    rerender()
    expect(result.current).toBeNull()
  })

  it('a closed sheet takes its request back; with none, nothing is told', () => {
    let renders = 0
    const { result } = renderHook(() => {
      renders++
      return useSheetRequest()
    })
    act(() => openPrefilled('adm', { amount: '12', currency: 'EUR' }))
    act(() => clearSheetRequest())
    expect(result.current).toBeNull()
    const before = renders
    act(() => clearSheetRequest())
    expect(renders).toBe(before)
  })
})

describe('the file of a receipt stays with the session that picked it', () => {
  const file = new File(['x'], 'IMG_0001.jpg', { type: 'image/jpeg' })
  const withFile = (documentId: string | null = 'doc-1') => ({
    receipt: { ...emptyReceiptState(), file, fileName: file.name, uploadId: 'none', documentId },
  })
  const receiptOf = (id: string) => getCreateDraft(id)!.form.receipt
  const nameOnly = { ...emptyReceiptState(), fileName: 'IMG_0001.jpg' }

  it('the page forgets the files when another person signs in, not at a sign-out', async () => {
    const server = answers()
    const mine = sendCreate('adm', content({ send: server.send, form: withFile() }))
    await server.fail(http(400))
    const { rerender } = renderHook(() => useForgetForeignFiles())
    try {
      auth.user = null
      rerender()
      expect(receiptOf(mine).file).toBe(file)
      auth.user = { id: 'sen' }
      rerender()
      expect(receiptOf(mine)).toEqual(nameOnly)
    } finally {
      auth.user = { id: 'adm' }
    }
  })

  it('another person signs in: the file is gone, the draft and a link stay', async () => {
    const server = answers()
    const mine = sendCreate('adm', content({ send: server.send, form: withFile() }))
    await server.fail(http(400))
    const link = { ...emptyReceiptState(), mode: 'url' as const, externalUrl: 'https://a.example' }
    const other = sendCreate('adm', content({ form: { receipt: link } }))
    forgetForeignFiles('adm')
    expect(receiptOf(mine).file).toBe(file)
    forgetForeignFiles('sen')
    expect(receiptOf(mine)).toEqual(nameOnly)
    expect(getCreateDraft(mine)).toMatchObject({ phase: 'failed', amount: 100 })
    expect(receiptOf(other)).toEqual(link)
  })

  it('its upload leaves the queue, so nobody sends it again', async () => {
    const dismiss = vi.spyOn(uploads, 'dismissUpload')
    const { id: uploadId } = enqueueUpload(file.name, () => new Promise(() => {}))
    const receipt = { ...withFile(null).receipt, uploadId }
    sendCreate('adm', content({ form: { receipt } }))
    forgetForeignFiles('sen')
    const { result } = renderHook(() => uploads.useUploads())
    expect(result.current).toEqual([])
    dismiss.mockRestore()
  })

  it('nobody has said yet who is signed in: the file stays', async () => {
    const server = answers()
    const id = sendCreate('adm', content({ send: server.send, form: withFile() }))
    session.knownUserId.mockReturnValue(undefined)
    await server.fail(http(400))
    expect(phaseOf(id)).toBe('failed')
    expect(receiptOf(id).file).toBe(file)
  })

  it('an answer that comes after the switch does not bring the file back', async () => {
    const server = answers()
    const id = sendCreate('adm', content({ send: server.send, form: withFile() }))
    session.knownUserId.mockReturnValue('sen')
    forgetForeignFiles('sen')
    await server.fail(http(400))
    expect(phaseOf(id)).toBe('failed')
    expect(receiptOf(id)).toEqual(nameOnly)
  })
})

describe('a resend goes out only for the person the server still knows', () => {
  const kept = async (error: unknown) => {
    const server = answers()
    const body = content({ send: server.send })
    const id = sendCreate('adm', body)
    vi.setSystemTime(START + 2000)
    await server.fail(error)
    vi.setSystemTime(START + 60_000)
    vi.mocked(body.refresh).mockClear()
    return { id, before: getCreateDraft(id)!, server, body, marker: markers() }
  }

  it('while the server is asked it says so, not «saving», and a second tap asks nothing more', async () => {
    let answer!: (id: string) => void
    session.confirmUserId.mockReturnValue(new Promise((done) => (answer = done)))
    const { id, server, before } = await kept(noAnswer())
    sendAgain(id)
    sendAgain(id)
    // Nothing has left the device yet, so the time of the send is still the old one.
    expect(getCreateDraft(id)).toEqual({ ...before, isChecking: true })
    // The answer is still to come, so the draft can be neither deleted nor changed.
    discardDraft(id)
    expect(getCreateDraft(id)).toMatchObject({ isChecking: true })
    expect(server.send).toHaveBeenCalledTimes(1)
    await act(async () => answer('adm'))
    expect(getCreateDraft(id)).toMatchObject({ phase: 'saving', isChecking: false })
    expect(session.confirmUserId).toHaveBeenCalledTimes(1)
    expect(server.send).toHaveBeenCalledTimes(2)
    expect(server.send).toHaveBeenLastCalledWith(before.key)
  })

  it.each([
    ['another person', 'other'],
    ['nobody', null],
  ])('%s: nothing is sent, the draft is as it was', async (_who, userId) => {
    session.confirmUserId.mockResolvedValue(userId)
    const { id, before, server, body, marker } = await kept(noAnswer())
    sendAgain(id)
    await settle()
    expect(server.send).toHaveBeenCalledTimes(1)
    expect(body.refresh).not.toHaveBeenCalled()
    expect(getCreateDraft(id)).toEqual(before)
    expect(markers()).toEqual(marker)
  })

  it('no answer about the session: nothing is sent, phase, key and times stay', async () => {
    session.confirmUserId.mockResolvedValue(undefined)
    const { id, before, server, marker } = await kept(noAnswer())
    sendAgain(id)
    await settle()
    expect(server.send).toHaveBeenCalledTimes(1)
    expect(getCreateDraft(id)).toEqual({ ...before, error: expect.any(SessionUncheckedError) })
    expect(markers()).toEqual(marker)
  })

  it('a failed draft whose correction waits for the check takes no other one', async () => {
    let answer!: (id: string) => void
    session.confirmUserId.mockReturnValue(new Promise((done) => (answer = done)))
    const { id } = await kept(http(400))
    const first = content({ amount: 120 })
    const second = content({ amount: 130 })
    sendCorrected(id, first)
    sendCorrected(id, second)
    keepDraftEdits(id, { type: 'SALARY', amount: 7, currency: 'EUR', form: second.form })
    expect(getCreateDraft(id)).toMatchObject({ amount: 120, currency: 'USD', isChecking: true })
    await act(async () => answer('adm'))
    expect(first.send).toHaveBeenCalledTimes(1)
    expect(second.send).not.toHaveBeenCalled()
  })

  it('a correction that could not go out is kept in the failed draft, under its old key', async () => {
    session.confirmUserId.mockResolvedValue(undefined)
    const { id, before } = await kept(http(400))
    const corrected = content({ amount: 120, form: { notes: 'Виправлено' } })
    sendCorrected(id, corrected)
    await settle()
    expect(corrected.send).not.toHaveBeenCalled()
    expect(getCreateDraft(id)).toEqual({
      ...before,
      ...corrected,
      error: expect.any(SessionUncheckedError),
    })
  })

  it('the first send asks nothing', async () => {
    const body = content()
    sendCreate('adm', body)
    expect(body.send).toHaveBeenCalledTimes(1)
    expect(session.confirmUserId).not.toHaveBeenCalled()
  })

  it.each([
    ['another person', 'other', 0],
    ['nobody', null, 0],
    ['the same person', 'adm', 1],
    ['a page that has not heard yet', undefined, 1],
  ])('a late answer for %s', async (_who, userId, told) => {
    const { send, ok } = answers()
    const onSaved = vi.fn()
    const id = sendCreate('adm', content({ send, onSaved }))
    session.knownUserId.mockReturnValue(userId)
    await ok()
    expect(onSaved).toHaveBeenCalledTimes(told)
    expect(getCreateDraft(id)).toBeUndefined()
  })
})
