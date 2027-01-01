/**
 * SalaryPaymentService.paySalary — the on-chain hash claim (#1697): which hash is claimed, on which
 * transaction, and what a refused claim leaves behind. Harness and mocks as in
 * salary-payment.service.spec.ts.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  ADMIN,
  EXPLORER_URL,
  type Harness,
  HASH,
  IMPERSONATED,
  installSalaryPaymentHooks,
  make,
  pendingSalary,
  personal,
  REFUSAL,
  SALARY_ID,
} from './__test-helpers__/salary-payment-harness'

const assertBindableMock = vi.hoisted(() => vi.fn())
const txDateMock = vi.hoisted(() => vi.fn())
const attributionMock = vi.hoisted(() => vi.fn())
const consumeTxHashMock = vi.hoisted(() => vi.fn())

vi.mock('./receipt.util', async (orig) => ({
  ...(await orig<typeof import('./receipt.util')>()),
  assertReceiptDocumentBindable: assertBindableMock,
}))
vi.mock('./onchain-tx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./onchain-tx')>()),
  consumeTxHash: consumeTxHashMock,
}))
vi.mock('./junior-salary-attribution.util', () => ({
  resolveJuniorSalaryAttribution: attributionMock,
}))
vi.mock('./transaction-date.util', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./transaction-date.util')>()),
  resolveTransactionDate: txDateMock,
}))

installSalaryPaymentHooks({
  assertBindableMock,
  txDateMock,
  attributionMock,
  consumeTxHashMock,
})

describe('SalaryPaymentService.paySalary — on-chain hash claim (#1697)', () => {
  const pay = (h: Harness, txHash: string | null | undefined, user = ADMIN) =>
    h.svc.paySalary(SALARY_ID, { ...personal, txHash }, user)

  it('claims the normalised hash on the transaction that flips the row', async () => {
    const h = make()
    await pay(h, `https://etherscan.io/tx/0x${'AB'.repeat(32)}`)

    expect(h.setCalls[0]).toMatchObject({ txHash: HASH })
    expect(h.transaction).toHaveBeenCalledTimes(1)
    expect(consumeTxHashMock).toHaveBeenCalledExactlyOnceWith(h.dbtx, {
      txHash: HASH,
      purpose: 'SALARY',
      referenceId: SALARY_ID,
      consumedByUserId: ADMIN.id,
    })
    // A first-time claim journals nothing of its own and logs no reclaim.
    expect(h.onChainClaim.recordReclaimAfterRelease).not.toHaveBeenCalled()
    expect(h.onChainClaim.logReclaimAfterRelease).toHaveBeenCalledExactlyOnceWith(null)
  })

  it.each([[undefined], [null], ['']])(
    'no hash given (%s) → null is stored, no claim',
    async (v) => {
      const h = make()
      await pay(h, v)
      expect(h.setCalls[0]).toMatchObject({ txHash: null })
      expect(consumeTxHashMock).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['a short hash', `0x${'a'.repeat(63)}`],
    ['a synthetic marker', '0xMANUAL-1'],
    ['any other text', 'h'],
    ['a Tron link with 0x', `https://tronscan.org/#/transaction/0x${'a'.repeat(64)}`],
  ])('%s → 400 FINANCE_ETHEREUM_TX_HASH_INVALID before any write', async (_case, txHash) => {
    const h = make()
    await expect(pay(h, txHash)).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_ETHEREUM_TX_HASH_INVALID' },
    })
    expect(h.transaction).not.toHaveBeenCalled()
    expect(h.setCalls).toHaveLength(0)
  })

  it('a typed link with two transfers → 400 in its own words, before any write', async () => {
    const h = make()
    const txHash = `https://etherscan.io/?x=0x${'b'.repeat(64)}#/tx/0x${'a'.repeat(64)}`
    await expect(pay(h, txHash)).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_TX_LINK_TWO_TRANSFERS' },
    })
    expect(h.transaction).not.toHaveBeenCalled()
  })

  // Issue #1697: the pay dialog sends the receipt link only, so the hash it carries is the claim.
  const payWithLink = (h: Harness, receiptExternalUrl: string, txHash?: string) =>
    h.svc.paySalary(
      SALARY_ID,
      { fundingSource: 'ADMIN_PERSONAL', currency: 'USDT', receiptExternalUrl, txHash },
      ADMIN,
    )

  it('no typed hash: the hash of the receipt link is stored and claimed', async () => {
    const h = make()
    await payWithLink(h, EXPLORER_URL)
    expect(h.setCalls[0]).toMatchObject({ txHash: HASH, receiptExternalUrl: EXPLORER_URL })
    expect(consumeTxHashMock).toHaveBeenCalledExactlyOnceWith(
      h.dbtx,
      expect.objectContaining({ txHash: HASH, purpose: 'SALARY', referenceId: SALARY_ID }),
    )
  })

  it('the typed hash and the same hash in the link → one claim', async () => {
    const h = make()
    await payWithLink(h, EXPLORER_URL, HASH.toUpperCase().replace('0X', '0x'))
    expect(consumeTxHashMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a link with a malformed hash', `https://etherscan.io/tx/0x${'a'.repeat(63)}`, undefined],
    ['a typed hash that is not the one in the link', EXPLORER_URL, '0x' + 'cd'.repeat(32)],
  ])('%s → 400 FINANCE_TX_HASH_INVALID before any write', async (_case, url, txHash) => {
    const h = make()
    await expect(payWithLink(h, url, txHash)).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_TX_HASH_INVALID' },
    })
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('a link hash another record holds → the shared refusal names that hash', async () => {
    consumeTxHashMock.mockRejectedValueOnce(
      Object.assign(new Error('Failed query'), {
        cause: { code: '23505', constraint: 'uq_consumed_tx_hashes_active_tx_hash' },
      }),
    )
    const h = make()
    await expect(payWithLink(h, EXPLORER_URL)).rejects.toBe(REFUSAL)
    expect(h.onChainClaim.consumedRefusal).toHaveBeenCalledExactlyOnceWith(HASH, ADMIN)
  })

  it('a retry of an already paid salary keeps its answer, whatever the hash', async () => {
    const h = make({ tx: pendingSalary({ status: 'PAID' }) })
    for (const txHash of [HASH, 'h']) {
      await expect(pay(h, txHash)).rejects.toMatchObject({
        response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' },
      })
    }
    expect(consumeTxHashMock).not.toHaveBeenCalled()
  })

  it('a pay that lost the row to a concurrent pay never reaches the claim', async () => {
    const h = make({ flipRows: [], postClaimRow: { status: 'PAID', deletedAt: null } })
    await expect(pay(h, HASH)).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' },
    })
    expect(consumeTxHashMock).not.toHaveBeenCalled()
  })

  it('a hash another record holds → the shared refusal, no invoice, no PAY entry', async () => {
    consumeTxHashMock.mockRejectedValueOnce(
      Object.assign(new Error('Failed query'), {
        cause: { code: '23505', constraint: 'uq_consumed_tx_hashes_active_tx_hash' },
      }),
    )
    const h = make()
    await expect(pay(h, HASH)).rejects.toBe(REFUSAL)
    expect(h.onChainClaim.consumedRefusal).toHaveBeenCalledExactlyOnceWith(HASH, ADMIN)
    expect(h.lifecycle.safeAutoCreateInvoice).not.toHaveBeenCalled()
    expect(h.auditRows).toHaveLength(0)
  })

  it('any other claim failure is rethrown unchanged', async () => {
    const other = Object.assign(new Error('dup'), { code: '23505', constraint: 'uq_something' })
    consumeTxHashMock.mockRejectedValueOnce(other)
    const h = make()
    await expect(pay(h, HASH)).rejects.toBe(other)
    expect(h.onChainClaim.consumedRefusal).not.toHaveBeenCalled()
  })

  it('a claim after an ADMIN release is journalled inside and logged once after the commit', async () => {
    consumeTxHashMock.mockResolvedValue({ claimed: true, reclaimedAfterRelease: true })
    const h = make()
    let committed = false
    h.transaction.mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => {
      const out = await cb(h.dbtx)
      // The first attempt deadlocks after its claim: its reclaim never happened.
      if (h.transaction.mock.calls.length === 1) {
        throw Object.assign(new Error('deadlock'), { code: '40P01' })
      }
      committed = true
      return out
    })
    h.onChainClaim.logReclaimAfterRelease.mockImplementation(() => expect(committed).toBe(true))
    await pay(h, HASH, IMPERSONATED)

    const record = {
      path: 'paySalary',
      txHash: HASH,
      referenceId: SALARY_ID,
      actorId: 'real-admin',
    }
    expect(h.transaction).toHaveBeenCalledTimes(2)
    expect(h.onChainClaim.recordReclaimAfterRelease).toHaveBeenLastCalledWith(h.dbtx, record)
    expect(h.onChainClaim.logReclaimAfterRelease).toHaveBeenCalledExactlyOnceWith(record)
  })
})
