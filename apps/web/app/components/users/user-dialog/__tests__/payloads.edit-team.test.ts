/**
 * CR5-L-1 (manager-role plan PR 3): a SENIOR edit sends `hrIds` only when they differ from the
 * seeded team (the server snapshot), so an untouched save never trips the API's
 * team-scope check on the senior's edit team (e.g. an archived team out of a MANAGER's reach).
 */
import { describe, expect, it } from 'vitest'
import type { UserProfileDto } from '@crm/shared'
import { buildEditUpdatePayload, type EditUserFormValue } from '../payloads'
import type { SeededTeamSnapshot } from '../useTeamSelection'

const SNAPSHOT = {
  email: 'a@x.com',
  paymentMethod: 'USDT_ERC20',
  walletUsdtErc20: '0xW',
  walletUsdtLabel: 'main',
  seniorSharePercent: 26,
} as unknown as UserProfileDto

const value = (over: Partial<EditUserFormValue> = {}): EditUserFormValue => ({
  email: 'a@x.com',
  role: 'SENIOR',
  displayName: 'Ann',
  telegram: '',
  phone: '',
  techStack: [],
  technicalRoles: [],
  seniorSharePercent: 26,
  dropSharePercent: 30,
  managerSharePercent: 0,
  monthlySalary: '',
  salaryCurrency: 'USD',
  paymentMethod: 'USDT_ERC20',
  walletUsdtErc20: '0xW',
  walletUsdtLabel: 'main',
  bankUahRecipient: '',
  bankUahIban: '',
  bankUahRnokpp: '',
  bankUahBankName: '',
  legalFullName: '',
  registrationAddress: '',
  ...over,
})

const deps = (hrIds: string[], seededTeam: SeededTeamSnapshot = { hrIds: ['h1', 'h2'] }) => ({
  editingUser: SNAPSHOT,
  seededUser: SNAPSHOT,
  dropShareTouched: false,
  hrIds,
  exchangeRates: undefined,
  seededTeam,
})

describe('buildEditUpdatePayload · senior HRs only when changed (CR5-L-1)', () => {
  it('untouched HRs: the key is not sent', () => {
    const p = buildEditUpdatePayload(value(), deps(['h1', 'h2']))
    expect('hrIds' in p).toBe(false)
  })

  it('HRs in another order count as unchanged', () => {
    expect('hrIds' in buildEditUpdatePayload(value(), deps(['h2', 'h1']))).toBe(false)
  })

  it('an added, removed or swapped HR sends hrIds', () => {
    for (const hrIds of [['h1', 'h2', 'h3'], ['h1'], ['h1', 'h3'], []]) {
      const p = buildEditUpdatePayload(value(), deps(hrIds))
      expect(p.hrIds, hrIds.join()).toEqual(hrIds)
    }
  })

  it('no seeded team yet (teams still loading): hrIds is not sent', () => {
    const p = buildEditUpdatePayload(value(), {
      ...deps(['h9']),
      seededTeam: null,
    })
    expect('hrIds' in p).toBe(false)
  })

  it('a non-SENIOR never sends hrIds, even when they differ', () => {
    const p = buildEditUpdatePayload(value({ role: 'JUNIOR' }), deps(['h9']))
    expect('hrIds' in p).toBe(false)
  })
})
