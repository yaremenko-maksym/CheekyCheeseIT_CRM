/**
 * task-admin-income-unified (2026-08-12) — unit pins for `createAdminIncomeSchema`
 * and its receipt-mandatory `.superRefine`. Company-account removal S2: the
 * `COMPANY_ACCOUNT` receiver sentinel (and its USDT-only refine) is gone —
 * `receiverId` is a uuid only, so a stale client's sentinel is a 400. This schema had NO dedicated
 * test file before this task — every check it enforces was only exercised
 * indirectly through the API/UI layers, which is exactly why the mutation
 * gate found real gaps here on the first unscoped (`@crm/shared`-inclusive)
 * run.
 */
import { describe, expect, it } from 'vitest'
import {
  COMPANY_ACCOUNT_RECEIVER,
  createAdminIncomeSchema,
  createUsdtIncomeSchema,
} from './finance'

const OTHER_ADMIN_UUID = '11111111-1111-4111-8111-111111111111'
const PROJECT_UUID = '22222222-2222-4222-8222-222222222222'

function basePayload(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    idempotencyKey: OTHER_ADMIN_UUID,
    projectId: PROJECT_UUID,
    amount: 500,
    currency: 'USD',
    receiptExternalUrl: 'https://example.com/receipt.pdf',
    ...overrides,
  }
}

describe('COMPANY_ACCOUNT_RECEIVER', () => {
  it('is the exact sentinel string the server and the web dialog both match on', () => {
    expect(COMPANY_ACCOUNT_RECEIVER).toBe('COMPANY_ACCOUNT')
  })
})

describe('createAdminIncomeSchema — receiverId=COMPANY_ACCOUNT is REJECTED (company-account removal S2)', () => {
  it.each(['USDT', 'USD'])(
    'rejects receiverId=COMPANY_ACCOUNT with currency=%s, issue on the receiverId path',
    (currency) => {
      const result = createAdminIncomeSchema.safeParse(
        basePayload({
          receiverId: COMPANY_ACCOUNT_RECEIVER,
          currency,
          receiptExternalUrl: 'https://etherscan.io/tx/0xabc',
        }),
      )
      expect(result.success).toBe(false)
      const issue = !result.success
        ? result.error.issues.find((i) => i.path[0] === 'receiverId')
        : undefined
      expect(issue).toBeDefined()
      // The old USDT-only contradiction refine is gone with the pool.
      const legacy = !result.success
        ? result.error.issues.find((i) => i.message === 'zod.COMPANY_ACCOUNT_USDT_ONLY')
        : undefined
      expect(legacy).toBeUndefined()
    },
  )

  it('rejects any non-uuid receiverId', () => {
    const result = createAdminIncomeSchema.safeParse(basePayload({ receiverId: 'not-a-uuid' }))
    expect(result.success).toBe(false)
  })

  it('accepts a uuid receiverId with any currency', () => {
    const result = createAdminIncomeSchema.safeParse(
      basePayload({ receiverId: OTHER_ADMIN_UUID, currency: 'USD' }),
    )
    expect(result.success).toBe(true)
  })
})

describe('createAdminIncomeSchema — fundingSource is REJECTED, not stripped (security-review PR #522, MED-1)', () => {
  it('rejects a legacy payload carrying `fundingSource` — z.object() defaults to strip(), which would have silently dropped this key and routed the income to the personal-credit default instead of failing loudly', () => {
    const result = createAdminIncomeSchema.safeParse(
      basePayload({ fundingSource: 'COMPANY_ACCOUNT' }),
    )
    expect(result.success).toBe(false)
    const issue = !result.success
      ? result.error.issues.find((i) => i.path[0] === 'fundingSource')
      : undefined
    expect(issue).toBeDefined()
  })

  it('rejects `fundingSource: ADMIN_PERSONAL` too — z.never() has no legitimate value, this is not a COMPANY_ACCOUNT-only guard', () => {
    const result = createAdminIncomeSchema.safeParse(
      basePayload({ fundingSource: 'ADMIN_PERSONAL' }),
    )
    expect(result.success).toBe(false)
  })

  it('accepts `fundingSource: undefined` explicitly passed (key present, value undefined) — z.never().optional() short-circuits on undefined before reaching the never() validator, same as the key being absent entirely', () => {
    const result = createAdminIncomeSchema.safeParse(
      basePayload({ receiverId: OTHER_ADMIN_UUID, fundingSource: undefined }),
    )
    expect(result.success).toBe(true)
  })

  it('accepts a payload where `fundingSource` is simply absent (the normal, current-shape request)', () => {
    const result = createAdminIncomeSchema.safeParse(basePayload({ receiverId: OTHER_ADMIN_UUID }))
    expect(result.success).toBe(true)
  })
})

describe('createAdminIncomeSchema — receipt currency is d.currency', () => {
  it('currency=USDT demands an explorer link — a non-explorer link is rejected', () => {
    const result = createAdminIncomeSchema.safeParse(
      basePayload({
        receiverId: OTHER_ADMIN_UUID,
        currency: 'USDT',
        receiptExternalUrl: 'https://example.com/not-an-explorer-link',
      }),
    )
    expect(result.success).toBe(false)
    // fix-round 1 (COPY-H-2): receiptMandatoryError now returns a
    // `zod.<CODE>` key, not raw English prose — match the code.
    const message = !result.success ? result.error.issues[0]?.message : undefined
    expect(message).toBe('zod.RECEIPT_USDT_LINK_REQUIRED')
  })

  it('receiverId=a specific admin resolves the EFFECTIVE currency to `data.currency` (USD here) — a plain https link is accepted, explorer-only does NOT apply', () => {
    const result = createAdminIncomeSchema.safeParse(
      basePayload({
        receiverId: OTHER_ADMIN_UUID,
        currency: 'USD',
        receiptExternalUrl: 'https://example.com/plain-receipt.pdf',
      }),
    )
    expect(result.success).toBe(true)
  })

  it('receiverId=undefined (legacy default) ALSO resolves to `data.currency`', () => {
    const result = createAdminIncomeSchema.safeParse(
      basePayload({ currency: 'USD', receiptExternalUrl: 'https://example.com/plain-receipt.pdf' }),
    )
    expect(result.success).toBe(true)
  })

  it('the receipt gate no longer forces USDT for the retired sentinel — receiverId=COMPANY_ACCOUNT with USD and a plain link fails ONLY on receiverId, never on the receipt', () => {
    const result = createAdminIncomeSchema.safeParse(
      basePayload({
        receiverId: COMPANY_ACCOUNT_RECEIVER,
        currency: 'USD',
        receiptExternalUrl: 'https://example.com/plain-receipt.pdf',
      }),
    )
    expect(result.success).toBe(false)
    const receiptIssue = !result.success
      ? result.error.issues.find((i) => i.message === 'zod.RECEIPT_USDT_LINK_REQUIRED')
      : undefined
    expect(receiptIssue).toBeUndefined()
  })
})

describe('createUsdtIncomeSchema — receiverId is a uuid only (company-account removal S2)', () => {
  const usdt = (receiverId: string) => ({
    projectId: PROJECT_UUID,
    amount: 250,
    currency: 'USDT',
    receiverId,
    idempotencyKey: OTHER_ADMIN_UUID,
    receiptExternalUrl: 'https://etherscan.io/tx/0xabc',
  })

  it('rejects the retired COMPANY_ACCOUNT sentinel, issue on the receiverId path', () => {
    const result = createUsdtIncomeSchema.safeParse(usdt(COMPANY_ACCOUNT_RECEIVER))
    expect(result.success).toBe(false)
    expect(result.error?.issues.map((i) => i.path.join('.'))).toEqual(['receiverId'])
  })

  it('accepts a named uuid receiver', () => {
    expect(createUsdtIncomeSchema.safeParse(usdt(OTHER_ADMIN_UUID)).success).toBe(true)
  })
})
