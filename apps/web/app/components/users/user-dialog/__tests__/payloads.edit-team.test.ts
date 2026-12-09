/**
 * CR5-L-1 (manager-role plan PR 3): a SENIOR edit sends `hrIds` and `teamTelegramChannel` only when
 * they differ from the seeded team (the server snapshot), so an untouched save never trips the API's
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
  teamTelegramChannel: 'chan',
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

const deps = (
  hrIds: string[],
  seededTeam: SeededTeamSnapshot = { hrIds: ['h1', 'h2'], telegramChannel: 'chan' },
) => ({
  editingUser: SNAPSHOT,
  hrIds,
  exchangeRates: undefined,
  seededTeam,
})

describe('buildEditUpdatePayload · senior team fields only when changed (CR5-L-1)', () => {
  it('untouched HRs and channel: neither key is sent', () => {
    const p = buildEditUpdatePayload(value(), deps(['h1', 'h2']))
    expect('hrIds' in p).toBe(false)
    expect('teamTelegramChannel' in p).toBe(false)
  })

  it('HRs in another order count as unchanged', () => {
    expect('hrIds' in buildEditUpdatePayload(value(), deps(['h2', 'h1']))).toBe(false)
  })

  it('an added, removed or swapped HR sends hrIds alone', () => {
    for (const hrIds of [['h1', 'h2', 'h3'], ['h1'], ['h1', 'h3'], []]) {
      const p = buildEditUpdatePayload(value(), deps(hrIds))
      expect(p.hrIds, hrIds.join()).toEqual(hrIds)
      expect('teamTelegramChannel' in p).toBe(false)
    }
  })

  it('the same channel typed with @ or spaces counts as unchanged', () => {
    const p = buildEditUpdatePayload(value({ teamTelegramChannel: ' @chan ' }), deps(['h1', 'h2']))
    expect('teamTelegramChannel' in p).toBe(false)
  })

  it('a changed channel sends teamTelegramChannel alone', () => {
    const p = buildEditUpdatePayload(value({ teamTelegramChannel: '@new' }), deps(['h1', 'h2']))
    expect(p.teamTelegramChannel).toBe('new')
    expect('hrIds' in p).toBe(false)
  })

  it('clearing a stored channel sends null', () => {
    const p = buildEditUpdatePayload(value({ teamTelegramChannel: '  ' }), deps(['h1', 'h2']))
    expect(p).toHaveProperty('teamTelegramChannel', null)
  })

  it('a blank channel on a team without one counts as unchanged', () => {
    const p = buildEditUpdatePayload(
      value({ teamTelegramChannel: '' }),
      deps(['h1', 'h2'], { hrIds: ['h1', 'h2'], telegramChannel: null }),
    )
    expect('teamTelegramChannel' in p).toBe(false)
  })

  it('no seeded team yet (teams still loading): neither key is sent', () => {
    const p = buildEditUpdatePayload(value({ teamTelegramChannel: 'x' }), {
      ...deps(['h9']),
      seededTeam: null,
    })
    expect('hrIds' in p).toBe(false)
    expect('teamTelegramChannel' in p).toBe(false)
  })

  it('a non-SENIOR never sends either key, even when they differ', () => {
    const p = buildEditUpdatePayload(
      value({ role: 'JUNIOR', teamTelegramChannel: 'x' }),
      deps(['h9']),
    )
    expect('hrIds' in p).toBe(false)
    expect('teamTelegramChannel' in p).toBe(false)
  })
})
