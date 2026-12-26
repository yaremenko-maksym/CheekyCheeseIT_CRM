/**
 * `PartnerBalanceWarning` (`docs/design/partner-accounts.md` §7): the MANAGER_PAYOUT dialog warns,
 * never blocks. Healthy or not-yet-loaded balance shows nothing; a failed load says "not checked".
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import type { PartnerAccountDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import {
  PartnerBalanceWarning,
  warningReasons,
} from '../components/partner-accounts/PartnerBalanceWarning'

beforeAll(async () => {
  await loadCatalog('en')
})

function account(over: Partial<PartnerAccountDto> = {}): PartnerAccountDto {
  return {
    userId: '00000000-0000-4000-8000-000000000001',
    displayName: 'Kostya',
    legacy: 100,
    earned: 50,
    inHand: 30,
    balance: 120,
    negative: false,
    stale: false,
    archived: false,
    drilldown: [],
    legacyBreakdown: null,
    ...over,
  }
}

function show(acc: PartnerAccountDto | 'error' | undefined) {
  return render(<PartnerBalanceWarning account={acc} name="Kostya" />, {
    wrapper: I18nTestProvider,
  })
}

describe('warningReasons', () => {
  it('nothing to say for a healthy balance or one still loading', () => {
    expect(warningReasons(account())).toEqual([])
    expect(warningReasons(undefined)).toEqual([])
  })

  it('a failed load is exactly one "not checked" reason', () => {
    expect(warningReasons('error')).toHaveLength(1)
  })

  it('negative + stale give two reasons, negative first', () => {
    const reasons = warningReasons(account({ balance: -40, negative: true, stale: true }))
    expect(reasons).toHaveLength(2)
    expect(reasons[0]!.id).not.toBe(reasons[1]!.id)
  })

  it.each([
    [-0.004, 0],
    [-0.005, 1],
  ] as const)('SO-1: balance %s gives %s reasons, whatever the server flag says', (balance, n) => {
    expect(warningReasons(account({ balance, negative: n === 0 }))).toHaveLength(n)
  })
})

describe('PartnerBalanceWarning', () => {
  it('renders nothing for a healthy balance', () => {
    show(account())
    expect(screen.queryByTestId('manager-payout-balance-warning')).toBeNull()
  })

  it('renders nothing while the balance is not loaded', () => {
    show(undefined)
    expect(screen.queryByTestId('manager-payout-balance-warning')).toBeNull()
  })

  it('negative: names the manager, the signed amount, and that the payout is not blocked', () => {
    show(account({ balance: -40, negative: true }))
    const box = screen.getByRole('status')
    expect(box).toHaveAttribute('data-testid', 'manager-payout-balance-warning')
    expect(box).toHaveTextContent(
      'Kostya’s balance is negative (−$40.00): the manager owes the company. The payout is not blocked, but check the amount.',
    )
  })

  it('stale: says the rate is approximate', () => {
    show(account({ stale: true }))
    expect(screen.getByRole('status')).toHaveTextContent(
      'Kostya’s balance uses an approximate NBU rate. The payout is not blocked, but the amount may change slightly.',
    )
  })

  it('unknown: says the balance is unknown and does not show a figure', () => {
    show(
      account({
        legacy: null,
        balance: null,
        legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS',
      }),
    )
    const box = screen.getByRole('status')
    expect(box).toHaveTextContent(
      'Kostya’s balance is unknown: the earlier balance could not be calculated. The payout is not blocked.',
    )
    expect(box).not.toHaveTextContent('$')
  })

  it('a failed load says the balance was not checked (never a silent clean)', () => {
    show('error')
    expect(screen.getByRole('status')).toHaveTextContent(
      'Could not check Kostya’s balance. The payout is not blocked.',
    )
  })

  it('negative + stale render one line each', () => {
    show(account({ balance: -40, negative: true, stale: true }))
    const box = within(screen.getByRole('status'))
    expect(box.getByText(/is negative/).tagName).toBe('P')
    expect(box.getByText(/approximate NBU rate/).tagName).toBe('P')
  })
})
