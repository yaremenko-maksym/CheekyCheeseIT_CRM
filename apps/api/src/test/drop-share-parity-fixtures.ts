import type { SessionUser } from '@crm/shared'

/**
 * Fixtures of `drop-share-pending-parity-backfill.integration.spec.ts`: its own users,
 * project id and service stubs. Moved out so the spec stays under 800 lines (PR #1594).
 */

export const SENIOR: SessionUser = {
  id: 'ce550000-0000-4000-bb00-000000000001',
  email: 'dspp-senior@test.spec',
  displayName: 'DSPP Senior',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'uk',
}
export const DROP_A: SessionUser = {
  ...SENIOR,
  id: 'ce550000-0000-4000-bb00-000000000002',
  email: 'dspp-drop-a@test.spec',
  displayName: 'DSPP Drop A',
  role: 'DROP',
}
export const ADMIN: SessionUser = {
  ...SENIOR,
  id: 'ce550000-0000-4000-bb00-000000000005',
  email: 'dspp-admin@test.spec',
  displayName: 'DSPP Admin',
  role: 'ADMIN',
  seniorSharePercent: 0,
}

export const TEST_OWN_USERS = [SENIOR, DROP_A, ADMIN]
export const TEST_OWN_USER_IDS = TEST_OWN_USERS.map((u) => u.id)
export const PROJECT_ID = 'ce550000-0000-4000-dd00-000000000001'

export const stubInvoices = {
  autoCreateForPayout: () => Promise.resolve(),
  autoCreateForSeniorPayout: () => Promise.resolve(),
  autoCreateForSalary: () => Promise.resolve(),
} as never
export const stubDocuments = {} as never

// task-drop-payout-currency: PendingSettlementService now takes an
// NbuCurrencyService. Every settle in this spec stays in the obligation's own
// currency (USDT), which short-circuits before `getRates` is ever called.
export const fakeNbu = {
  getRates: () =>
    Promise.resolve({ usdUah: '41.50', usdtUah: '41.50', eurUah: '44.80', date: '20260703' }),
} as never
