// Manager-role plan PR 9 (AC 5): `getSummary` for a MANAGER returns his own partner account and
// nothing else. The account itself is `partner-account.spec.ts`; this spec pins the wiring only.
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

const readPartnerAccount = vi.hoisted(() => vi.fn())
vi.mock('./partner-account', () => ({ readPartnerAccount }))

import { users } from '../database/schema'
import { SummaryService } from './summary.service'

const LIVE = { usdUah: '40', usdtUah: '40', eurUah: '50', date: '2026-12-09' }

const ACCOUNT = {
  userId: '00000000-0000-4000-8000-0000000000a1',
  displayName: 'Partner',
  legacy: -12.5,
  earned: 300,
  inHand: 100,
  balance: 187.5,
  negative: false,
  stale: true,
  archived: false,
  drilldown: [],
  legacyBreakdown: null,
}

function manager(id: string): SessionUser {
  return { id, role: 'MANAGER' } as SessionUser
}

describe('SummaryService.getSummary — MANAGER branch (PR 9)', () => {
  it('returns only his own partner account, without late rows, priced on the rates of this read', async () => {
    readPartnerAccount.mockResolvedValueOnce(ACCOUNT)
    // A bare sentinel: any company read (`query.transactions`, `select`) would throw on it.
    const inner = {}
    const nbu = { getRates: vi.fn().mockResolvedValue(LIVE) }
    const svc = new SummaryService({ db: inner } as never, nbu as never)

    await expect(svc.getSummary(manager('m1'))).resolves.toEqual({ partnerAccount: ACCOUNT })
    expect(readPartnerAccount).toHaveBeenCalledTimes(1)
    expect(readPartnerAccount).toHaveBeenCalledWith(inner, { nbu, live: LIVE }, 'm1', {
      includeLateRows: false,
    })
  })

  it('never passes the response through unparsed: an extra field is stripped', async () => {
    readPartnerAccount.mockResolvedValueOnce({ ...ACCOUNT, secret: 'x' })
    const nbu = { getRates: vi.fn().mockResolvedValue(LIVE) }
    const svc = new SummaryService({ db: {} } as never, nbu as never)
    const r = (await svc.getSummary(manager('m1'))) as { partnerAccount: Record<string, unknown> }
    expect(r.partnerAccount).not.toHaveProperty('secret')
  })

  // SO-1: an ambiguous legacy owner degrades his legacy figure and balance, never the summary.
  it('degrades, not fails, when his legacy owner is ambiguous (the real account builder)', async () => {
    const actual = await vi.importActual<typeof import('./partner-account')>('./partner-account')
    readPartnerAccount.mockImplementationOnce(actual.readPartnerAccount)
    const me = {
      id: ACCOUNT.userId,
      displayName: 'Partner',
      role: 'MANAGER',
      adminUntil: '2026-11-30',
      archivedAt: null,
    }
    const admins = [
      { id: 'o1', role: 'ADMIN', adminUntil: null },
      { id: 'o2', role: 'ADMIN', adminUntil: null },
      { id: ACCOUNT.userId, role: 'MANAGER', adminUntil: '2026-11-30' },
    ]
    const usersReads = [[me], admins]
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => Promise.resolve(table === users ? (usersReads.shift() ?? []) : []),
        }),
      }),
      execute: () => Promise.resolve({ rows: [] }),
    }
    const nbu = { getRates: vi.fn().mockResolvedValue(LIVE), getRatesForDays: vi.fn() }
    const svc = new SummaryService({ db } as never, nbu as never)

    await expect(svc.getSummary(manager(ACCOUNT.userId))).resolves.toEqual({
      partnerAccount: {
        userId: ACCOUNT.userId,
        displayName: 'Partner',
        legacy: null,
        earned: 0,
        inHand: 0,
        balance: null,
        negative: false,
        stale: false,
        archived: false,
        drilldown: [],
        legacyBreakdown: null,
        legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS',
      },
    })
  })
})
