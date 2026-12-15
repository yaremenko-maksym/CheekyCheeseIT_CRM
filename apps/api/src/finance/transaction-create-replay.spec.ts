import { ForbiddenException, HttpException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import { captureRejection } from '../common/testing/capture-rejection'
import { findTransactionCreateReplay, type SubmittedTransaction } from './transaction-create-replay'

const KEY = 'a0000000-0000-4000-8000-000000000001'
const ADMIN = { id: 'me', role: 'ADMIN' }
const MANAGER = { id: 'me', role: 'MANAGER' }

/** A db double: `row` is what the key finds, `project` what the row's project reads as. */
const replay = (
  row: unknown,
  actor = ADMIN,
  project?: unknown,
  submitted: SubmittedTransaction = {},
) =>
  findTransactionCreateReplay(
    {
      query: {
        transactions: { findFirst: vi.fn(async () => row) },
        projects: { findFirst: vi.fn(async () => project) },
      },
    } as never,
    'EXPENSE',
    KEY,
    actor,
    submitted,
  )

describe('findTransactionCreateReplay', () => {
  it('returns nothing when no row holds the key', async () => {
    expect(await replay(undefined)).toBeUndefined()
  })

  it("returns the caller's live row", async () => {
    const row = { id: 'tx-1', createdBy: 'me', deletedAt: null, projectId: 'p-1' }
    expect(await replay(row)).toBe(row)
  })

  it('refuses a row created by another user with 403', async () => {
    const err = await captureRejection(() =>
      replay({ id: 'tx-1', createdBy: 'other', deletedAt: null }),
    )
    expect(err).toBeInstanceOf(ForbiddenException)
  })

  it("refuses the caller's deleted row with 409 and names it", async () => {
    const err = await captureRejection(() =>
      replay({ id: 'tx-1', createdBy: 'me', deletedAt: new Date() }),
    )
    expect(err).toBeInstanceOf(HttpException)
    expect((err as HttpException).getStatus()).toBe(409)
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'FINANCE_CREATE_IDEMPOTENCY_CONFLICT',
      reason: 'DELETED',
      existingTransactionId: 'tx-1',
    })
  })

  it('answers 403, not 409, for a deleted row of another user', async () => {
    const err = await captureRejection(() =>
      replay({ id: 'tx-1', createdBy: 'other', deletedAt: new Date() }),
    )
    expect(err).toBeInstanceOf(ForbiddenException)
  })

  describe('letter case', () => {
    const id = 'abcdef00-0000-4000-8000-00000000000a'
    const live = { id: 'tx-1', createdBy: 'me', deletedAt: null }

    it.each(['senderId', 'receiverId', 'projectId', 'managerId', 'receiptDocumentId'] as const)(
      'an uppercase %s is the same id',
      async (column) => {
        const row = { ...live, [column]: id }
        expect(await replay(row, ADMIN, undefined, { [column]: id.toUpperCase() })).toBe(row)
        const err = await captureRejection(() => replay(row, ADMIN, undefined, { [column]: null }))
        expect((err as HttpException).getStatus()).toBe(409)
      },
    )

    it('an id that was not sent is not compared, a sent one is', async () => {
      const row = { ...live, managerId: id }
      expect(await replay(row, ADMIN, undefined, { managerId: undefined })).toBe(row)
      const err = await captureRejection(() =>
        replay(row, ADMIN, undefined, { managerId: 'abcdef00-0000-4000-8000-00000000000b' }),
      )
      expect((err as HttpException).getStatus()).toBe(409)
    })

    it('null against null is the same', async () => {
      const row = { ...live, receiptDocumentId: null }
      expect(await replay(row, ADMIN, undefined, { receiptDocumentId: null })).toBe(row)
    })

    it('text is compared as written', async () => {
      const err = await captureRejection(() =>
        replay({ ...live, notes: 'Taxi' }, ADMIN, undefined, { notes: 'TAXI' }),
      )
      expect((err as HttpException).getStatus()).toBe(409)
    })
  })

  describe('a MANAGER and the project of his row', () => {
    const row = { id: 'tx-1', createdBy: 'me', deletedAt: null, projectId: 'p-1' }

    it('gets his row while he manages the project', async () => {
      expect(await replay(row, MANAGER, { managerId: 'me', archivedAt: null })).toBe(row)
    })

    it('gets his row when it has no project (a handover)', async () => {
      const handover = { ...row, projectId: null }
      expect(await replay(handover, MANAGER)).toBe(handover)
    })

    it.each([
      ['another manager holds it now', { managerId: 'other', archivedAt: null }, null],
      ['it is archived', { managerId: 'me', archivedAt: new Date() }, null],
      ['the row is deleted too', { managerId: 'other', archivedAt: null }, new Date()],
    ])('gets the scope 403 when %s', async (_why, project, deletedAt) => {
      const err = await captureRejection(() => replay({ ...row, deletedAt }, MANAGER, project))
      expect((err as HttpException).getStatus()).toBe(403)
      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
      })
    })
  })
})
