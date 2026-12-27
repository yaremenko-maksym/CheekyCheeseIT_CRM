import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'

const getTransaction = vi.hoisted(() => vi.fn())
const user = vi.hoisted(() => ({ current: { id: 'u1' } as { id: string } | undefined }))
const known = vi.hoisted(() => ({ current: undefined as string | null | undefined }))
const release = vi.hoisted(() => vi.fn())
const holdReload = vi.hoisted(() => vi.fn((_reason: string) => release))
const dropReceiptUpload = vi.hoisted(() => vi.fn())
vi.mock('../api', () => ({ financeApi: { getTransaction } }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: user.current }) }))
const confirmUserId = vi.hoisted(() => vi.fn())
vi.mock('@/lib/session-check', () => ({ knownUserId: () => known.current, confirmUserId }))
vi.mock('@/lib/reload-guard', () => ({ holdReload }))
vi.mock('../components/dialogs/create-transaction/receipt-upload', () => ({ dropReceiptUpload }))

import { emptyReceiptState } from '../components/ReceiptInput'
import { editFormOf, type EditForm } from '../edit-request'
import {
  checkEdit,
  dropEdit,
  forgetForeignEdits,
  getEdit,
  isStalePlan,
  isUnresolvedEdit,
  openEdit,
  resetEdits,
  useForgetForeignEdits,
  sendEdit,
  useEdit,
  useEditRequest,
  useHiddenEdits,
  useShownEdit,
  type EditContent,
  type EditWrite,
} from '../edit-writes'
import { listenersOf } from './draft-fixtures'
import {
  RowChangedError,
  SERVER_LIMIT_MS,
  SessionUncheckedError,
  getRowWrite,
  resetRowWrites,
} from '../row-writes'

const T0 = new Date('2026-11-11T12:00:00.000Z').getTime()
const row = (over: Partial<TransactionDto> = {}) =>
  ({
    id: 'a',
    type: 'EXPENSE',
    status: 'PENDING',
    amount: '100',
    currency: 'USD',
    notes: 'old',
    updatedAt: 't1',
    createdAt: '2026-11-09T10:00:00.000Z',
    ...over,
  }) as TransactionDto

const refused = { isAxiosError: true, response: { status: 400, data: {} } }
const lost = { isAxiosError: true }
const status = (code: number) => ({ isAxiosError: true, response: { status: code, data: {} } })

const content = (over: Partial<EditContent> = {}): EditContent => ({
  kind: 'admin',
  tx: row(),
  request: { notes: 'new' },
  form: { ...editFormOf(row()), notes: 'new' },
  run: vi.fn(() => Promise.resolve(row({ notes: 'new', updatedAt: 't2' }))),
  refresh: vi.fn(),
  onSaved: vi.fn(),
  onGone: vi.fn(),
  isFirstSend: true,
  ...over,
})
const losing = (over: Partial<EditContent> = {}) =>
  content({ run: vi.fn(() => Promise.reject(lost)), ...over })
const landed = row({ notes: 'new', updatedAt: 't2' })

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  vi.clearAllMocks()
  user.current = { id: 'u1' }
  known.current = undefined
  resetEdits()
  resetRowWrites()
  getTransaction.mockResolvedValue(row())
  confirmUserId.mockReset().mockResolvedValue('u1')
})
afterEach(() => vi.useRealTimers())

const settle = () => vi.advanceTimersByTimeAsync(0)

describe('the page takes no press while the form of a save closes', () => {
  const isHeld = () => document.documentElement.hasAttribute('data-presses-held')
  beforeEach(() => delete document.documentElement.dataset['pressesHeld'])

  it.each([
    ['its form is shown', 'a', true],
    ['another form is shown', 'b', false],
    ['no form is shown', undefined, false],
  ])('%s', async (_, id, held) => {
    const { unmount } = renderHook(() => useShownEdit(id))
    await sendEdit('u1', content())
    expect(isHeld()).toBe(held)
    unmount()
  })

  it.each([
    ['no answer, its form is shown', 'a', {}, true],
    ['no answer, another form is shown', 'b', {}, false],
    ['a refusal leaves the form open', 'a', { response: { status: 400 } }, false],
  ])('%s', async (_, id, answer, held) => {
    const { unmount } = renderHook(() => useShownEdit(id))
    const error = Object.assign(new Error('x'), { isAxiosError: true, ...answer })
    await sendEdit('u1', content({ run: () => Promise.reject(error) }))
    expect(isHeld()).toBe(held)
    unmount()
  })
})

describe('a send', () => {
  it('is on its way: the row is held and the page is not reloaded under it', async () => {
    let answer = (_: TransactionDto) => {}
    const sent = content({ run: () => new Promise((resolve) => (answer = resolve)) })
    const result = sendEdit('u1', sent)
    expect(getEdit('a')).toMatchObject({
      phase: 'saving',
      userId: 'u1',
      sentAt: T0,
      isChecking: false,
      isCheckFailed: false,
      error: null,
      now: null,
    })
    expect(isUnresolvedEdit(getEdit('a')!)).toBe(false)
    expect(getRowWrite('a')).toMatchObject({ phase: 'pending', isEdit: true })
    expect(holdReload).toHaveBeenCalledWith('mutation')
    expect(release).not.toHaveBeenCalled()
    answer(landed)
    expect(await result).toBe('saved')
    expect(getEdit('a')).toBeUndefined()
    expect(getRowWrite('a')).toBeUndefined()
    expect(release).toHaveBeenCalledTimes(1)
    expect(sent.refresh).toHaveBeenCalledWith(landed)
    expect(sent.onSaved).toHaveBeenCalledExactlyOnceWith(landed)
  })

  it('one press is one request, also for a second press in the same tick', async () => {
    const first = content()
    const second = content()
    void sendEdit('u1', first)
    expect(await sendEdit('u1', second)).toBe('held')
    expect(first.run).toHaveBeenCalledTimes(1)
    expect(second.run).not.toHaveBeenCalled()
  })

  it('refused: the values stay, the row is free and a new save goes out', async () => {
    const sent = content({ run: () => Promise.reject(refused) })
    expect(await sendEdit('u1', sent)).toBe('failed')
    expect(getEdit('a')).toMatchObject({ phase: 'failed', error: refused, form: sent.form })
    expect(isUnresolvedEdit(getEdit('a')!)).toBe(true)
    expect(getRowWrite('a')).toBeUndefined()
    expect(getTransaction).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledTimes(1)
    expect(sent.onSaved).not.toHaveBeenCalled()
    const again = content()
    expect(await sendEdit('u1', again)).toBe('saved')
    expect(again.run).toHaveBeenCalledTimes(1)
  })

  it('an answer for one row never touches another', async () => {
    let answer = (_: TransactionDto) => {}
    void sendEdit('u1', content({ run: () => new Promise((resolve) => (answer = resolve)) }))
    const other = row({ id: 'b' })
    await sendEdit('u1', content({ tx: other, run: () => Promise.reject(refused) }))
    answer(landed)
    await settle()
    expect(getEdit('a')).toBeUndefined()
    expect(getEdit('b')).toMatchObject({ phase: 'failed' })
  })
})

describe('a later send asks the server first who is signed in', () => {
  const refuse = () => sendEdit('u1', content({ run: () => Promise.reject(refused) }))

  it('the first send of a form asks nothing', async () => {
    await refuse()
    expect(confirmUserId).not.toHaveBeenCalled()
  })

  it('holds the row meanwhile, so a second press sends nothing', async () => {
    await refuse()
    let answer = (_: string) => {}
    confirmUserId.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const again = content()
    const result = sendEdit('u1', again)
    expect(getEdit('a')?.phase).toBe('saving')
    expect(await sendEdit('u1', content())).toBe('held')
    expect(again.run).not.toHaveBeenCalled()
    answer('u1')
    expect(await result).toBe('saved')
    expect(again.run).toHaveBeenCalledTimes(1)
    expect(confirmUserId).toHaveBeenCalledTimes(1)
  })

  it('no answer: nothing is sent and the new values stay', async () => {
    await refuse()
    release.mockClear()
    confirmUserId.mockResolvedValue(undefined)
    const again = content({ request: { notes: 'newer' } })
    expect(await sendEdit('u1', again)).toBe('failed')
    expect(again.run).not.toHaveBeenCalled()
    expect(getEdit('a')).toMatchObject({ phase: 'failed', request: { notes: 'newer' } })
    expect(getEdit('a')?.error).toBeInstanceOf(SessionUncheckedError)
    expect(getRowWrite('a')).toBeUndefined()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it.each(['u2', null])('signed in is %s: nothing is sent', async (viewer) => {
    await refuse()
    confirmUserId.mockResolvedValue(viewer)
    const again = content()
    expect(await sendEdit('u1', again)).toBe('failed')
    expect(again.run).not.toHaveBeenCalled()
    expect(getEdit('a')).toMatchObject({ phase: 'failed', error: null })
  })

  it('an edit let go of while the server is asked is neither sent nor brought back', async () => {
    await refuse()
    confirmUserId.mockImplementation(() => {
      forgetForeignEdits('u2')
      return Promise.resolve('u1')
    })
    const again = content()
    expect(await sendEdit('u1', again)).toBe('failed')
    expect(again.run).not.toHaveBeenCalled()
    expect(getEdit('a')).toBeUndefined()
  })

  it('an undo is a later send, though nothing is left of the save it takes back', async () => {
    confirmUserId.mockResolvedValue('u2')
    const undo = content({ isFirstSend: false })
    expect(await sendEdit('u1', undo)).toBe('failed')
    expect(undo.run).not.toHaveBeenCalled()
  })
})

describe('no answer', () => {
  it('is no failure: the row is read at once, and a landed save counts as saved', async () => {
    let read = (_: TransactionDto) => {}
    getTransaction.mockReturnValue(new Promise((resolve) => (read = resolve)))
    const sent = losing()
    expect(await sendEdit('u1', sent)).toBe('unknown')
    expect(getEdit('a')).toMatchObject({ phase: 'unknown', isChecking: true })
    expect(getRowWrite('a')?.phase).toBe('unknown')
    read(landed)
    await settle()
    expect(getTransaction).toHaveBeenCalledExactlyOnceWith('a')
    expect(getEdit('a')).toBeUndefined()
    expect(getRowWrite('a')).toBeUndefined()
    expect(sent.refresh).toHaveBeenCalledWith(landed)
    expect(sent.onSaved).toHaveBeenCalledExactlyOnceWith(landed)
    expect(sent.run).toHaveBeenCalledTimes(1)
  })

  it('nothing saved yet proves nothing while the server may still be at it', async () => {
    const sent = losing()
    await sendEdit('u1', sent)
    await settle()
    expect(getEdit('a')).toMatchObject({ phase: 'unknown', isChecking: false })
    const second = content()
    expect(await sendEdit('u1', second)).toBe('held')
    expect(second.run).not.toHaveBeenCalled()
    expect(release).not.toHaveBeenCalled()

    // The read is repeated once by itself when the time of the server is over; the save never is.
    await vi.advanceTimersByTimeAsync(SERVER_LIMIT_MS - 1)
    expect(getTransaction).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(getTransaction).toHaveBeenCalledTimes(2)
    expect(getEdit('a')).toMatchObject({ phase: 'unchanged', now: row(), form: sent.form })
    expect(getRowWrite('a')).toBeUndefined()
    expect(release).toHaveBeenCalledTimes(1)
    expect(sent.run).toHaveBeenCalledTimes(1)
    expect(sent.onSaved).not.toHaveBeenCalled()
    expect(sent.refresh).toHaveBeenCalledWith(row())
  })

  it('another state in the row is kept for the person to compare', async () => {
    const theirs = row({ notes: 'theirs', updatedAt: 't3' })
    getTransaction.mockResolvedValue(theirs)
    await sendEdit('u1', losing())
    await settle()
    expect(getEdit('a')?.phase).toBe('unknown')
    await vi.advanceTimersByTimeAsync(SERVER_LIMIT_MS)
    expect(getEdit('a')).toMatchObject({ phase: 'check', now: theirs, isChecking: false })
  })

  it('a check without an answer settles nothing and can be repeated by hand', async () => {
    getTransaction.mockRejectedValue(lost)
    await sendEdit('u1', losing())
    await settle()
    expect(getEdit('a')).toMatchObject({
      phase: 'unknown',
      isChecking: false,
      isCheckFailed: true,
    })
    getTransaction.mockResolvedValue(row())
    const check = checkEdit('a')
    expect(getEdit('a')?.isChecking).toBe(true)
    void checkEdit('a')
    await check
    expect(getTransaction).toHaveBeenCalledTimes(2)
    expect(getEdit('a')).toMatchObject({ phase: 'unknown', isCheckFailed: false })
  })

  it('checks by hand never leave two timers behind', async () => {
    await sendEdit('u1', losing())
    await settle()
    await checkEdit('a')
    await vi.advanceTimersByTimeAsync(SERVER_LIMIT_MS)
    expect(getTransaction).toHaveBeenCalledTimes(3)
  })

  it.each([404, 403])('the row is gone (%i): nothing is left to save', async (code) => {
    getTransaction.mockRejectedValue(status(code))
    const sent = losing()
    await sendEdit('u1', sent)
    await settle()
    expect(getEdit('a')).toBeUndefined()
    expect(getRowWrite('a')).toBeUndefined()
    expect(sent.refresh).toHaveBeenCalledWith(null)
    // Nobody knows whether it was saved, and the person is told so.
    expect(sent.onGone).toHaveBeenCalledExactlyOnceWith(false)
    expect(sent.onSaved).not.toHaveBeenCalled()
  })

  it('a refused edit whose row is gone was not saved, and that is what is said', async () => {
    getTransaction.mockRejectedValue(status(404))
    const sent = content({ run: () => Promise.reject(new RowChangedError()) })
    await sendEdit('u1', sent)
    await settle()
    expect(getEdit('a')).toBeUndefined()
    expect(sent.onGone).toHaveBeenCalledExactlyOnceWith(true)
  })

  it.each([
    ['another person', 'u2'],
    ['nobody', null],
    ['no answer', undefined],
  ])('the row is refused to %s: the edit is kept to be checked again', async (_, viewer) => {
    getTransaction.mockRejectedValue(status(403))
    confirmUserId.mockResolvedValue(viewer)
    const sent = losing()
    await sendEdit('u1', sent)
    await settle()
    expect(getEdit('a')).toMatchObject({
      phase: 'unknown',
      isChecking: false,
      isCheckFailed: true,
      request: { notes: 'new' },
    })
    expect(getRowWrite('a')).toBeDefined()
    expect(sent.refresh).not.toHaveBeenCalled()
    expect(sent.onGone).not.toHaveBeenCalled()
  })

  it('an edit forgotten while the sign-in is confirmed says nothing', async () => {
    getTransaction.mockRejectedValue(status(404))
    let answer = (_: string) => {}
    confirmUserId.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const sent = losing()
    await sendEdit('u1', sent)
    await settle()
    resetEdits()
    answer('u1')
    await settle()
    expect(getEdit('a')).toBeUndefined()
    expect(sent.refresh).not.toHaveBeenCalled()
    expect(sent.onGone).not.toHaveBeenCalled()
  })

  it('no answer to the check itself asks nobody who is signed in', async () => {
    getTransaction.mockRejectedValue(lost)
    await sendEdit('u1', losing())
    await settle()
    expect(confirmUserId).not.toHaveBeenCalled()
  })

  it('only an unknown edit is checked', async () => {
    await checkEdit('a')
    await sendEdit('u1', content({ run: () => Promise.reject(refused) }))
    await checkEdit('a')
    expect(getTransaction).not.toHaveBeenCalled()
  })

  it('a saved one in the meantime is not brought back by a late check', async () => {
    let read = (_: TransactionDto) => {}
    getTransaction.mockReturnValue(new Promise((resolve) => (read = resolve)))
    const sent = losing()
    await sendEdit('u1', sent)
    resetEdits()
    read(landed)
    await settle()
    expect(sent.onSaved).not.toHaveBeenCalled()
    expect(getEdit('a')).toBeUndefined()
  })

  it('nor by a check that fails late', async () => {
    let fail = (_: unknown) => {}
    getTransaction.mockReturnValue(new Promise((_, reject) => (fail = reject)))
    await sendEdit('u1', losing())
    resetEdits()
    fail(lost)
    await settle()
    expect(getEdit('a')).toBeUndefined()
  })
})

describe('the plan a save was made with', () => {
  const answer = (code: number, name?: string) => ({
    isAxiosError: true,
    response: { status: code, data: name ? { statusCode: code, code: name, message: 'x' } : {} },
  })
  it.each([
    ['is told to be old', answer(409, 'FINANCE_CASCADE_PREVIEW_STALE'), true, true],
    ['met a conflict without a code', answer(409), true, true],
    ['met a conflict of another kind', answer(409, 'FINANCE_TRANSACTION_NOT_PENDING'), true, false],
    ['was refused without a code', answer(400), true, false],
    ['was never sent with the save', answer(409, 'FINANCE_CASCADE_PREVIEW_STALE'), false, false],
  ])('%s', (_name, error, hasPlan, isStale) => {
    const request = (hasPlan ? { cascadeVersion: 'v1' } : {}) as unknown as EditWrite['request']
    expect(isStalePlan({ error, request })).toBe(isStale)
  })
})

describe('letting the values go', () => {
  const withFile = (): EditForm => ({
    ...editFormOf(row()),
    receipt: { ...emptyReceiptState(), uploadId: 'job' },
  })
  it('ends a failed edit and its upload', async () => {
    const form = withFile()
    await sendEdit('u1', content({ form, run: () => Promise.reject(refused) }))
    dropEdit('a')
    expect(getEdit('a')).toBeUndefined()
    expect(dropReceiptUpload).toHaveBeenCalledWith(form.receipt)
  })
  it.each([null, 'removed'] as const)('receipt %s: there is no upload to stop', async (receipt) => {
    const form = { ...editFormOf(row()), receipt }
    await sendEdit('u1', content({ form, run: () => Promise.reject(refused) }))
    dropEdit('a')
    expect(getEdit('a')).toBeUndefined()
    expect(dropReceiptUpload).not.toHaveBeenCalled()
  })
  it('never lifts the hold of a save nobody knows the outcome of', async () => {
    await sendEdit('u1', losing())
    await settle()
    dropEdit('a')
    dropEdit('none')
    expect(getEdit('a')?.phase).toBe('unknown')
  })
})

describe('the state of one send', () => {
  it('a save of the same millisecond is another send: the check of the first never settles it', async () => {
    await sendEdit('u1', content({ run: () => Promise.reject(refused) }))
    const first = getEdit('a')!.sentAt
    await sendEdit('u1', content({ run: () => Promise.reject(refused) }))
    expect(getEdit('a')!.sentAt).toBeGreaterThan(first)
  })
  it('a check that got through clears the failed one before it', async () => {
    getTransaction.mockRejectedValueOnce(lost)
    await sendEdit('u1', losing())
    await settle()
    expect(getEdit('a')).toMatchObject({ phase: 'unknown', isCheckFailed: true })
    vi.setSystemTime(T0 + SERVER_LIMIT_MS + 1)
    await checkEdit('a')
    expect(getEdit('a')).toMatchObject({ phase: 'unchanged', isCheckFailed: false })
  })
  it('a consumer that is gone listens no more', () => {
    let view = { unmount: () => {} }
    const left = listenersOf(() => (view = renderHook(() => useEdit('a'))))
    expect(left()).toBeGreaterThan(0)
    view.unmount()
    expect(left()).toBe(0)
  })
})

describe('another person', () => {
  it('signs in on the page: the edits of the last one leave, a sign-out alone keeps them', async () => {
    await sendEdit('u1', content({ run: () => Promise.reject(refused) }))
    const { rerender } = renderHook(() => useForgetForeignEdits())
    expect(getEdit('a')).toBeDefined()
    user.current = undefined
    rerender()
    expect(getEdit('a')).toBeDefined()
    user.current = { id: 'u2' }
    rerender()
    expect(getEdit('a')).toBeUndefined()
  })
  it('a save still on its way keeps its own marker on the row', () => {
    void sendEdit('u1', content({ run: () => new Promise(() => {}) }))
    forgetForeignEdits('u2')
    expect(getRowWrite('a')?.phase).toBe('pending')
  })
  it('finds nothing of the last one, and a late answer is not told to them', async () => {
    let answer = (_: TransactionDto) => {}
    const form = { ...editFormOf(row()), receipt: { ...emptyReceiptState(), uploadId: 'job' } }
    const sent = content({ form, run: () => new Promise((resolve) => (answer = resolve)) })
    const result = sendEdit('u1', sent)
    known.current = 'u2'
    answer(landed)
    expect(await result).toBe('saved')
    expect(sent.onSaved).not.toHaveBeenCalled()
    forgetForeignEdits('u1')
    expect(getEdit('a')).toBeDefined()
    expect(dropReceiptUpload).not.toHaveBeenCalled()
    forgetForeignEdits('u2')
    expect(getEdit('a')).toBeUndefined()
    expect(dropReceiptUpload).toHaveBeenCalledWith(form.receipt)
  })
  it('the signed-in person known by name still hears of their own', async () => {
    known.current = 'u1'
    const sent = content()
    await sendEdit('u1', sent)
    expect(sent.onSaved).toHaveBeenCalledTimes(1)
  })
  it.each([null, 'removed'] as const)('receipt %s: nothing to stop', async (receipt) => {
    const form = { ...editFormOf(row()), receipt }
    await sendEdit('u1', content({ form, run: () => Promise.reject(refused) }))
    forgetForeignEdits('u2')
    expect(getEdit('a')).toBeUndefined()
    expect(dropReceiptUpload).not.toHaveBeenCalled()
    expect(getRowWrite('a')).toBeUndefined()
  })
  it('the marker of an unknown edit then waits for time only', async () => {
    await sendEdit('u1', losing())
    await settle()
    expect(getRowWrite('a')?.isHeld).toBe(true)
    forgetForeignEdits('u2')
    expect(getRowWrite('a')).toMatchObject({ phase: 'unknown', isEdit: true })
    expect(getRowWrite('a')?.isHeld).toBeUndefined()
  })
  it('an answer lost after the change leaves such a marker too', async () => {
    let fail = (_: unknown) => {}
    const result = sendEdit(
      'u1',
      content({ run: () => new Promise((_, reject) => (fail = reject)) }),
    )
    forgetForeignEdits('u2')
    fail(lost)
    expect(await result).toBe('unknown')
    expect(getEdit('a')).toBeUndefined()
    expect(getRowWrite('a')?.phase).toBe('unknown')
    expect(getRowWrite('a')?.isHeld).toBeUndefined()
  })
  it('a refusal after the change leaves nothing', async () => {
    let fail = (_: unknown) => {}
    const result = sendEdit(
      'u1',
      content({ run: () => new Promise((_, reject) => (fail = reject)) }),
    )
    forgetForeignEdits('u2')
    fail(refused)
    expect(await result).toBe('failed')
    expect(getEdit('a')).toBeUndefined()
    expect(getRowWrite('a')).toBeUndefined()
  })
})

describe('what the screen reads', () => {
  it('own edits only, and of the asked row', async () => {
    const { result, rerender } = renderHook(() => useEdit('a'))
    expect(result.current).toBeUndefined()
    await act(() => sendEdit('u1', content({ run: () => Promise.reject(refused) })))
    expect(result.current?.phase).toBe('failed')
    user.current = { id: 'u2' }
    rerender()
    expect(result.current).toBeUndefined()
  })

  it('an edit is hidden while no form shows it', async () => {
    await sendEdit('u1', content({ run: () => Promise.reject(refused) }))
    const hidden = renderHook(() => useHiddenEdits())
    expect(hidden.result.current).toHaveLength(1)
    const one = renderHook(({ id }) => useShownEdit(id), {
      initialProps: { id: 'a' as string | undefined },
    })
    const two = renderHook(() => useShownEdit('a'))
    expect(hidden.result.current).toHaveLength(0)
    two.unmount()
    expect(hidden.result.current).toHaveLength(0)
    one.rerender({ id: undefined })
    expect(hidden.result.current).toHaveLength(1)
  })

  it('the pill asks for one edit to be opened', async () => {
    await sendEdit('u1', content({ run: () => Promise.reject(refused) }))
    const { result } = renderHook(() => useEditRequest())
    expect(result.current).toBeUndefined()
    act(() => openEdit('a'))
    expect(result.current?.tx.id).toBe('a')
    act(() => openEdit(null))
    expect(result.current).toBeUndefined()
  })
})

describe('a save the row was not right for', () => {
  const moved = () => content({ run: () => Promise.reject(new RowChangedError()) })

  it('the row is as it was: only the refusal is left, the form is not started again', async () => {
    const sent = moved()
    await sendEdit('u1', sent)
    await settle()
    expect(getEdit('a')).toMatchObject({
      phase: 'failed',
      isChecking: false,
      isCheckFailed: false,
      now: null,
    })
    expect(sent.refresh).not.toHaveBeenCalled()
  })

  it.each([
    'FINANCE_CLOSING_ROW_AMOUNT_LOCKED',
    'FINANCE_EDIT_INCOME_CASH_SETTLED',
    'FINANCE_EDIT_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN',
    'FINANCE_EDIT_REJECTED_ONLY',
    'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
    'FINANCE_ONCHAIN_DEPOSIT_AMOUNT_LOCKED',
    'FINANCE_PAID_ROW_AMOUNT_EDIT_NEEDS_PREVIEW',
    'FINANCE_PAID_ROW_CURRENCY_LOCKED',
    'FINANCE_PAID_ROW_SALARY_MONTH_LOCKED',
    'FINANCE_PAYMENT_FACT_AMOUNT_LOCKED',
    'FINANCE_RECEIPT_REPLACE_AFTER_PAID_FORBIDDEN',
    'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
    'FINANCE_SETTLED_AMOUNT_LOCKED',
    'FINANCE_TRANSACTION_DELETED_RESTORE_FIRST',
    'FINANCE_TRANSACTION_NOT_FOUND',
    'FINANCE_TX_DATE_LOCKED_ROW',
  ])('%s: the row is read again and shown as it is now', async (code) => {
    const theirs = row({ status: 'PAID', updatedAt: 't3' })
    getTransaction.mockResolvedValue(theirs)
    const error = {
      isAxiosError: true,
      response: { status: 400, data: { statusCode: 400, code, message: 'refused' } },
    }
    await sendEdit('u1', content({ run: () => Promise.reject(error) }))
    await settle()
    expect(getEdit('a')).toMatchObject({ phase: 'check', now: theirs })
  })

  it('another field was changed: the row is shown as it is now', async () => {
    const theirs = row({ currency: 'EUR', updatedAt: 't3' })
    getTransaction.mockResolvedValue(theirs)
    await sendEdit('u1', moved())
    await settle()
    expect(getEdit('a')).toMatchObject({ phase: 'check', now: theirs })
  })

  it('the row was changed: its values are kept beside the typed ones and shown on the page', async () => {
    const theirs = row({ notes: 'theirs', updatedAt: 't3' })
    getTransaction.mockResolvedValue(theirs)
    const sent = moved()
    await sendEdit('u1', sent)
    await settle()
    expect(getEdit('a')).toMatchObject({
      phase: 'check',
      isChecking: false,
      isCheckFailed: false,
      now: theirs,
    })
    expect(sent.refresh).toHaveBeenCalledExactlyOnceWith(theirs)
  })
})
