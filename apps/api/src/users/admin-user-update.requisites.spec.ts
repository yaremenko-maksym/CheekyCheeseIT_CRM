/**
 * `AdminUserUpdateService.updateRequisites`: the exact column set it writes. The chosen method's
 * fields are written (a missing one as `null`, never `undefined`), the other method's are cleared.
 * PR #1689 fix round 1 (F3): an ADMIN's wallet change is refused while a payout request is PENDING;
 * the users rows are locked first, the PENDING check runs after the UPDATE, all in one transaction.
 * The SENIOR/ADMIN USDT-only rule of the controller is repeated on the locked target row.
 */
import { describe, expect, it, vi } from 'vitest'
import { getTableName, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import {
  AdminUserUpdateService,
  assertAdminWalletUnlocked,
  usdtWalletChanged,
} from './admin-user-update.service'

const ACTOR = { id: 'admin-1', role: 'ADMIN' as const }
const dialect = new PgDialect()
const compile = (cond: SQL) => dialect.sqlToQuery(cond)

interface HarnessOpts {
  owner?: { role: string; walletUsdtErc20: string | null }
  /** `updatedAt` of the row read under the lock. */
  updatedAt?: Date
  pending?: boolean
}

function makeTx(log: unknown[], rows: unknown[], opts: HarnessOpts) {
  const set = vi.fn((values: Record<string, unknown>) => ({
    where: () => ({
      returning: async () => {
        log.push(['update', values])
        return rows
      },
    }),
  }))
  const tx = {
    update: vi.fn(() => ({ set })),
    select: vi.fn((fields: Record<string, unknown>) => ({
      from: (table: never) => ({
        where: (cond: SQL) => {
          // `readUserRow` (no projection): the locked before-row of the audit record.
          if (!fields)
            return Promise.resolve([{ id: 'u-1', adminNote: 'before', updatedAt: opts.updatedAt }])
          const q = compile(cond)
          const at = [getTableName(table), Object.keys(fields), q.sql, q.params]
          return {
            for: async (mode: string) => {
              if (Object.keys(fields).join() === 'role,archivedAt') {
                log.push(['user-lock', q.params[0], mode])
                return [{ role: ACTOR.role, archivedAt: null }]
              }
              log.push(['lock', ...at, mode])
              return opts.owner ? [opts.owner] : []
            },
            limit: async (n: number) => {
              log.push(['pending', ...at, n])
              return opts.pending ? [{ id: 'p-1' }] : []
            },
          }
        },
      }),
    })),
  }
  return { tx, set }
}

function harness(rows: unknown[] = [{ id: 'u-1' }], opts: HarnessOpts = {}) {
  const log: unknown[] = []
  const { tx, set } = makeTx(log, rows, opts)
  const transaction = vi.fn(async (cb: (t: unknown) => unknown) => {
    log.push(['begin'])
    const out = await cb(tx)
    log.push(['commit'])
    return out
  })
  const db = { db: { transaction } }
  const helpers = {
    diff: vi.fn(() => ({ walletUsdtLabel: { before: 'a', after: 'b' } })),
    recordAudit: vi.fn().mockResolvedValue(undefined),
  }
  const svc = new AdminUserUpdateService(db as never, helpers as never)
  return { svc, set, log, transaction, tx, helpers }
}

const USDT = { walletUsdtErc20: '0xabc', walletUsdtLabel: 'main' }
const BANK = {
  bankUahRecipient: 'R',
  bankUahIban: 'UA00',
  bankUahRnokpp: '123',
  bankUahBankName: 'B',
}
const nulls = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.keys(o).map((k) => [k, null]))

const LOCKED = {
  status: 409,
  response: expect.objectContaining({
    code: 'FINANCE_ADMIN_WALLET_LOCKED_PENDING_PAYOUT',
    statusCode: 409,
  }),
}
const LOCK_STEP = [
  'lock',
  'users',
  ['role', 'walletUsdtErc20'],
  '"users"."id" = $1',
  ['u-1'],
  'no key update',
]
const PENDING_STEP = [
  'pending',
  'payout_requests',
  ['id'],
  '"payout_requests"."status" = $1',
  ['PENDING'],
  1,
]

describe('AdminUserUpdateService.updateRequisites', () => {
  it('USDT: the wallet is written, the bank fields are cleared', async () => {
    const h = harness()
    await h.svc.updateRequisites(
      'u-1',
      { paymentMethod: 'USDT_ERC20', ...USDT, ...BANK } as never,
      ACTOR,
    )
    expect(h.set.mock.calls[0]![0]).toStrictEqual({
      paymentMethod: 'USDT_ERC20',
      updatedAt: expect.any(Date),
      ...USDT,
      ...nulls(BANK),
    })
  })

  describe('the `updatedAt` the form was opened with', () => {
    const AT = '2026-12-25T10:00:00.123Z'
    const opts = { owner: { role: 'JUNIOR', walletUsdtErc20: null }, updatedAt: new Date(AT) }
    const save = (h: ReturnType<typeof harness>, expectedUpdatedAt?: string) =>
      h.svc.updateRequisites(
        'u-1',
        { paymentMethod: 'USDT_ERC20', ...USDT, expectedUpdatedAt },
        ACTOR,
      )

    it.each([AT, undefined])('%s: written, and not a column itself', async (expected) => {
      const h = harness([{ id: 'u-1' }], opts)
      await save(h, expected)
      expect(h.set.mock.calls[0]![0]).not.toHaveProperty('expectedUpdatedAt')
      expect(h.log.at(-1)).toEqual(['commit'])
    })

    it('an earlier one: 409 under the row lock, nothing written', async () => {
      const h = harness([{ id: 'u-1' }], opts)
      await expect(save(h, '2026-12-25T09:00:00.000Z')).rejects.toMatchObject({
        status: 409,
        response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
      })
      expect(h.log.at(-1)).toEqual(LOCK_STEP)
      expect(h.set).not.toHaveBeenCalled()
    })
  })

  it('USDT without a wallet: the wallet fields are null, not undefined', async () => {
    const h = harness()
    await h.svc.updateRequisites('u-1', { paymentMethod: 'USDT_ERC20' } as never, ACTOR)
    expect(h.set.mock.calls[0]![0]).toStrictEqual({
      paymentMethod: 'USDT_ERC20',
      updatedAt: expect.any(Date),
      ...nulls(USDT),
      ...nulls(BANK),
    })
  })

  it('bank: the bank fields are written, the wallet is cleared', async () => {
    const h = harness()
    await h.svc.updateRequisites(
      'u-1',
      {
        paymentMethod: 'BANK_UAH_FOP',
        ...BANK,
        ...USDT,
      } as never,
      ACTOR,
    )
    expect(h.set.mock.calls[0]![0]).toStrictEqual({
      paymentMethod: 'BANK_UAH_FOP',
      updatedAt: expect.any(Date),
      ...BANK,
      ...nulls(USDT),
    })
  })

  it('bank without details: the bank fields are null, not undefined', async () => {
    const h = harness()
    await h.svc.updateRequisites('u-1', { paymentMethod: 'BANK_UAH_FOP' } as never, ACTOR)
    expect(h.set.mock.calls[0]![0]).toStrictEqual({
      paymentMethod: 'BANK_UAH_FOP',
      updatedAt: expect.any(Date),
      ...nulls(BANK),
      ...nulls(USDT),
    })
  })

  it('no such user: 404 USER_NOT_FOUND', async () => {
    const h = harness([])
    await expect(
      h.svc.updateRequisites('u-1', { paymentMethod: 'USDT_ERC20' } as never, ACTOR),
    ).rejects.toMatchObject({ status: 404 })
  })

  it('F3: ADMIN wallet change with a PENDING payout: 409, lock then UPDATE then check, one tx', async () => {
    const h = harness([{ id: 'u-1' }], {
      owner: { role: 'ADMIN', walletUsdtErc20: '0xold' },
      pending: true,
    })
    await expect(
      h.svc.updateRequisites(
        'u-1',
        { paymentMethod: 'USDT_ERC20', walletUsdtErc20: '0xnew' },
        ACTOR,
      ),
    ).rejects.toMatchObject(LOCKED)
    expect(h.transaction).toHaveBeenCalledTimes(1)
    expect(h.log.map((e) => (e as unknown[])[0])).toEqual([
      'begin',
      'user-lock',
      'user-lock',
      'lock',
      'update',
      'pending',
    ])
    expect(h.log.slice(1, 4)).toEqual([
      ['user-lock', 'admin-1', 'share'],
      ['user-lock', 'u-1', 'no key update'],
      LOCK_STEP,
    ])
    expect(h.log[5]).toEqual(PENDING_STEP)
  })

  it('an ADMIN target switched to bank: 403 on the locked row, nothing written', async () => {
    const h = harness([{ id: 'u-1' }], {
      owner: { role: 'ADMIN', walletUsdtErc20: '0xold' },
      pending: true,
    })
    await expect(
      h.svc.updateRequisites('u-1', { paymentMethod: 'BANK_UAH_FOP', bankUahIban: 'UA00' }, ACTOR),
    ).rejects.toMatchObject({
      status: 403,
      response: expect.objectContaining({ code: 'SENIOR_ADMIN_USDT_ONLY' }),
    })
    expect(h.set).not.toHaveBeenCalled()
  })

  it('F3: ADMIN wallet change without a PENDING payout: saved', async () => {
    const h = harness([{ id: 'u-1' }], { owner: { role: 'ADMIN', walletUsdtErc20: '0xold' } })
    await expect(
      h.svc.updateRequisites(
        'u-1',
        { paymentMethod: 'USDT_ERC20', walletUsdtErc20: '0xnew' },
        ACTOR,
      ),
    ).resolves.toEqual({ id: 'u-1' })
    expect(h.log.map((e) => (e as unknown[])[0])).toEqual([
      'begin',
      'user-lock',
      'user-lock',
      'lock',
      'update',
      'pending',
      'commit',
    ])
  })

  it('F3: ADMIN resubmitting the same wallet in another case: no PENDING check, saved', async () => {
    const h = harness([{ id: 'u-1' }], {
      owner: { role: 'ADMIN', walletUsdtErc20: '0xAbC' },
      pending: true,
    })
    await h.svc.updateRequisites(
      'u-1',
      { paymentMethod: 'USDT_ERC20', walletUsdtErc20: '0xabc' },
      ACTOR,
    )
    expect(h.log.map((e) => (e as unknown[])[0])).toEqual([
      'begin',
      'user-lock',
      'user-lock',
      'lock',
      'update',
      'commit',
    ])
  })

  it('F3: a non-ADMIN wallet change with a PENDING payout: no PENDING check, saved', async () => {
    const h = harness([{ id: 'u-1' }], {
      owner: { role: 'SENIOR', walletUsdtErc20: '0xold' },
      pending: true,
    })
    await h.svc.updateRequisites(
      'u-1',
      { paymentMethod: 'USDT_ERC20', walletUsdtErc20: '0xnew' },
      ACTOR,
    )
    expect(h.log.map((e) => (e as unknown[])[0])).toEqual([
      'begin',
      'user-lock',
      'user-lock',
      'lock',
      'update',
      'commit',
    ])
  })
})

describe('usdtWalletChanged (F3)', () => {
  it.each([
    ['0xabc', '0xABC', false],
    ['  0xabc ', '0xabc', false],
    [null, null, false],
    ['', null, false],
    ['   ', null, false],
    [null, '0xabc', true],
    ['0xabc', null, true],
    ['0xabc', '0xabd', true],
  ])('%j -> %j: changed = %s', (before, after, changed) => {
    expect(usdtWalletChanged(before, after)).toBe(changed)
  })
})

describe('assertAdminWalletUnlocked (F3)', () => {
  it('no row read (user missing): no PENDING check, no throw', async () => {
    const log: unknown[] = []
    const { tx } = makeTx(log, [], { pending: true })
    await expect(assertAdminWalletUnlocked(tx as never, undefined, '0xnew')).resolves.toBe(
      undefined,
    )
    expect(log).toEqual([])
  })
})

describe('AdminUserUpdateService: the write records itself', () => {
  it('a note write that changes no row answers USER_NOT_FOUND and records nothing', async () => {
    const h = harness()
    Object.assign(h.tx, {
      update: () => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) }),
    })

    await expect(h.svc.setAdminNote('u-1', 'note', ACTOR)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'USER_NOT_FOUND' }),
    })
    expect(h.helpers.recordAudit).not.toHaveBeenCalled()
  })

  it.each([
    [
      'updateRequisites',
      'requisites_edit',
      (svc: AdminUserUpdateService) =>
        svc.updateRequisites('u-1', { paymentMethod: 'USDT_ERC20', ...USDT }, ACTOR),
    ],
    [
      'setAdminNote',
      'note_set',
      (svc: AdminUserUpdateService) => svc.setAdminNote('u-1', 'note', ACTOR),
    ],
  ])('%s records %s on its transaction, from the locked row', async (_name, action, call) => {
    const h = harness()
    await call(h.svc)

    expect(h.helpers.diff).toHaveBeenCalledWith({ id: 'u-1', adminNote: 'before' }, { id: 'u-1' })
    expect(h.helpers.recordAudit).toHaveBeenCalledTimes(1)
    expect(h.helpers.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: ACTOR.id, targetId: 'u-1', action }),
      h.tx,
    )
  })
})
