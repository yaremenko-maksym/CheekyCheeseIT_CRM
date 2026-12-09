// Manager-role plan PR 9 (AC 5): `getSummary` for a MANAGER returns his own partner account and
// nothing else. The account itself is `partner-account.spec.ts`; this spec pins the wiring only.
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

const readPartnerAccount = vi.hoisted(() => vi.fn())
vi.mock('./partner-account', () => ({ readPartnerAccount }))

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
  drilldown: [],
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
})
