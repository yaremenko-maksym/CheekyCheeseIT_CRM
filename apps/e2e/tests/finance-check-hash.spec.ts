import { test, expect, API_RE } from './fixtures'

/**
 * Issue #1697 — ADMIN looks a transaction hash up on /finance and releases it.
 *
 * Mocked API (no backend), as the other finance specs. The real 403 for every other role is
 * covered by finance-controller-guards.rbac.integration.spec.ts; this spec pins what the
 * operator sees and what the browser sends.
 */

const HASH = `0x${'a1'.repeat(32)}`
const json = (status: number, body: unknown) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
})

test.describe('Finance — check a transaction hash', () => {
  test('ADMIN finds a hash held by a deleted record and releases it', async ({ asAdmin }) => {
    const lookups: (string | null)[] = []
    const releases: unknown[] = []
    await asAdmin.route(new RegExp(`${API_RE}/transactions/onchain-hash(\\?.*)?$`), (r) => {
      lookups.push(new URL(r.request().url()).searchParams.get('txHash'))
      return r.fulfill(
        json(200, {
          txHash: HASH,
          claimed: true,
          purpose: 'ADMIN_INCOME',
          referenceId: 'tx-deleted',
          consumedByUserId: 'user-admin',
          consumedAt: '2026-04-05T12:00:00.000Z',
          releasedAt: null,
          releasedBy: null,
          releasedReason: null,
          referent: {
            exists: true,
            settled: true,
            status: 'PAID',
            fundingSource: null,
            currency: 'USDT',
            creditsCompanyAccount: false,
            deletedAt: '2026-04-07T12:00:00.000Z',
            type: 'ADMIN_INCOME',
          },
        }),
      )
    })
    await asAdmin.route(new RegExp(`${API_RE}/transactions/onchain-hash/release$`), (r) => {
      releases.push(r.request().postDataJSON())
      return r.fulfill(json(200, { txHash: HASH }))
    })

    await asAdmin.goto('/finance')
    await asAdmin.getByTestId('finance-check-hash-button').click()
    const dialog = asAdmin.getByRole('dialog')
    await expect(dialog).toBeVisible()
    expect(lookups).toHaveLength(0)

    // A pasted explorer link is reduced to the hash before anything is sent.
    await dialog.getByTestId('check-hash-input').fill(`https://etherscan.io/tx/${HASH}`)
    await dialog.getByTestId('check-hash-find-button').click()

    const result = dialog.getByRole('status')
    await expect(result).toContainText(HASH)
    await expect(result.getByRole('definition')).toHaveCount(3)
    await expect(result).toContainText('07.04.2026')
    expect(lookups).toEqual([HASH])

    const release = dialog.getByTestId('release-hash-confirm-button')
    await expect(release).toBeDisabled()
    await dialog.getByTestId('release-hash-reason-input').fill('  record deleted by mistake ')
    await release.click()

    // The same hash is now shown as free: no record rows, nothing left to release.
    await expect(release).toHaveCount(0)
    await expect(result).toContainText(HASH)
    await expect(result.getByRole('definition')).toHaveCount(0)
    expect(releases).toEqual([{ txHash: HASH, reason: 'record deleted by mistake' }])
  })

  test('SENIOR has the create button and no hash button', async ({ asSenior }) => {
    await asSenior.goto('/finance')
    await expect(asSenior.getByTestId('finance-create-transaction-button')).toBeVisible()
    await expect(asSenior.getByTestId('finance-check-hash-button')).toHaveCount(0)
  })
})
