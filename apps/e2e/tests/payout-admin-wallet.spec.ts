/**
 * payout-admin-wallet.spec.ts — company account removal S2, real backend.
 *
 * After S2 there is no company account: a SENIOR's payout goes to the sole
 * ADMIN's personal USDT (ERC-20) wallet. This spec walks that path end to end:
 *
 *   1. A SENIOR creates a payout request.
 *   2. The payout card shows the sole ADMIN's wallet under
 *      «Адреса гаманця адміністратора (USDT ERC-20):».
 *   3. The ADMIN confirms it manually with method ADMIN_USDT.
 *   4. The request is PAID, and the transaction list holds exactly one
 *      PAYOUT_CONFIRMED row: sender «Виплата в USDT (підтверджено вручну)», receiver
 *      the ADMIN.
 *
 * Plus the F3 lock: while a payout request is PENDING, changing the ADMIN's
 * wallet is a 409 `FINANCE_ADMIN_WALLET_LOCKED_PENDING_PAYOUT`.
 *
 * The wallet is read from the API (the seeded sole ADMIN), never hard-coded.
 */
import type { Page } from '@playwright/test'
import {
  test,
  expect,
  openRowDetail,
  openRowMenu,
  REAL_API_BASE,
  SEED_ADMIN_EMAIL,
  SEED_EMAILS,
  MAKSYM_ID,
  loginViaApi,
  createSeniorProjectViaAPI,
  createSeniorIncomeViaAPI,
  validateTransactionViaAPI,
  createPayoutRequestViaAPI,
  findPendingPayoutsForProjectViaAPI,
} from './fixtures'

const REAL_API = `${REAL_API_BASE}/api`

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

/** Seed a project + one VALIDATED SENIOR income; returns the ids. Leaves the ADMIN session on. */
async function plantValidatedIncome(
  page: Page,
  label: string,
): Promise<{ projectId: string; incomeTxId: string }> {
  await loginViaApi(page, SEED_ADMIN_EMAIL)
  const { projectId } = await createSeniorProjectViaAPI(page, {
    seniorEmail: SEED_EMAILS.seniorA,
    name: `${label} ${uniqueSuffix()}`,
  })
  await loginViaApi(page, SEED_EMAILS.seniorA)
  const { txId } = await createSeniorIncomeViaAPI(page, { projectId, amount: 1000 })
  await loginViaApi(page, SEED_ADMIN_EMAIL)
  await validateTransactionViaAPI(page, txId)
  return { projectId, incomeTxId: txId }
}

/** The sole ADMIN's wallet as the users API returns it (ADMIN session required). */
async function readAdminWallet(page: Page): Promise<string | null> {
  const res = await page.request.get(`${REAL_API}/users/${MAKSYM_ID}`)
  expect(res.status(), await res.text()).toBe(200)
  const body = (await res.json()) as { user: { walletUsdtErc20?: string | null } }
  return body.user.walletUsdtErc20 ?? null
}

test.describe('Payout to the sole ADMIN wallet (company account removal S2)', () => {
  // The second test leaves a PENDING request open for a moment against the sole ADMIN, a shared
  // singleton; run this file's tests in order in one worker so it never overlaps the first one.
  test.describe.configure({ mode: 'default' })

  test('SENIOR sees the ADMIN wallet, ADMIN confirms with ADMIN_USDT, one PAYOUT_CONFIRMED to the ADMIN', async ({
    page,
  }) => {
    const { projectId, incomeTxId } = await plantValidatedIncome(page, 'Admin Wallet Payout')
    try {
      const adminWallet = await readAdminWallet(page)
      expect(adminWallet, 'the seeded sole ADMIN must carry a USDT wallet').toMatch(
        /^0x[0-9a-fA-F]{40}$/,
      )

      // ── 1. SENIOR creates the payout request ─────────────────────────────
      await loginViaApi(page, SEED_EMAILS.seniorA)
      const { payoutRequestId } = await createPayoutRequestViaAPI(page, [incomeTxId])

      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const pending = await findPendingPayoutsForProjectViaAPI(page, projectId)
      expect(pending, 'the payout request must plant one PENDING_PAYMENT PAYOUT').toHaveLength(1)
      const payoutTxId = pending[0]!.id

      // ── 2. The SENIOR's payout card shows the ADMIN wallet ───────────────
      await loginViaApi(page, SEED_EMAILS.seniorA)
      await page.goto('/finance')
      await openRowMenu(page, payoutTxId)
      await page.getByTestId(`row-pay-payout-${payoutTxId}`).click()
      const dialog = page.getByTestId('payout-detail-dialog')
      await expect(dialog).toBeVisible()
      await expect(dialog.getByTestId('payout-detail-contract-address-label')).toHaveText(
        'Адреса гаманця адміністратора (USDT ERC-20):',
      )
      // The request stores the wallet lowercased (case-insensitive pay-path compare).
      await expect(dialog.getByTestId('payout-detail-contract-address')).toHaveText(
        new RegExp(`^${adminWallet}$`, 'i'),
      )

      // ── 3. ADMIN confirms manually with ADMIN_USDT ────────────────────────
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const confirm = await page.request.post(
        `${REAL_API}/payout-requests/${payoutRequestId}/manual-confirm`,
        { data: { method: 'ADMIN_USDT' } },
      )
      expect(confirm.status(), await confirm.text()).toBeLessThan(300)

      // ── 4. PAID + exactly one PAYOUT_CONFIRMED to the ADMIN ──────────────
      const reqRes = await page.request.get(`${REAL_API}/payout-requests/${payoutRequestId}`)
      expect(reqRes.status()).toBe(200)
      expect(((await reqRes.json()) as { status: string }).status).toBe('PAID')

      const txsRes = await page.request.get(`${REAL_API}/transactions?projectId=${projectId}`)
      expect(txsRes.status()).toBe(200)
      const txs = (await txsRes.json()) as Array<{
        id: string
        type: string
        senderLabel: string | null
        receiverId: string | null
      }>
      const confirmed = txs.filter((t) => t.type === 'PAYOUT_CONFIRMED')
      expect(confirmed, 'exactly one PAYOUT_CONFIRMED row').toHaveLength(1)
      expect(confirmed[0]).toMatchObject({
        senderLabel: 'PAYOUT_METHOD:ADMIN_USDT',
        receiverId: MAKSYM_ID,
      })

      // The row names the ADMIN as receiver; its detail renders the method marker as copy.
      await page.goto('/finance')
      await expect(page.getByTestId(`tx-row-${confirmed[0]!.id}`)).toContainText('Maksym Yaremenko')
      const detail = await openRowDetail(page, confirmed[0]!.id)
      await expect(detail).toContainText('Виплата в USDT (підтверджено вручну)')
      await expect(detail).toContainText('Maksym Yaremenko')
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      await page.request.delete(`${REAL_API}/projects/${projectId}`).catch(() => undefined)
    }
  })

  // F3 (PR #1689 fix round 1): the sole ADMIN's wallet is locked while any payout request is
  // PENDING, because the request already copied the old address. The E2E database always holds
  // PENDING requests from other specs, so clearing the wallet (the former FINANCE_ADMIN_WALLET_NOT_SET
  // E2E) is no longer reachable here; that guard stays covered by the api unit and integration specs.
  test('an ADMIN wallet change is refused 409 FINANCE_ADMIN_WALLET_LOCKED_PENDING_PAYOUT while a payout request is PENDING', async ({
    page,
  }) => {
    const { projectId, incomeTxId } = await plantValidatedIncome(page, 'Admin Wallet Lock')
    try {
      const savedWallet = await readAdminWallet(page)
      expect(savedWallet).toMatch(/^0x[0-9a-fA-F]{40}$/)

      // This test's own PENDING request makes the lock deterministic.
      await loginViaApi(page, SEED_EMAILS.seniorA)
      const { payoutRequestId } = await createPayoutRequestViaAPI(page, [incomeTxId])

      await loginViaApi(page, SEED_ADMIN_EMAIL)
      for (const walletUsdtErc20 of [null, `0x${'ab'.repeat(20)}`]) {
        const res = await page.request.patch(`${REAL_API}/users/${MAKSYM_ID}`, {
          data: { walletUsdtErc20 },
        })
        expect(res.status(), await res.text()).toBe(409)
        expect(await res.text()).toContain('FINANCE_ADMIN_WALLET_LOCKED_PENDING_PAYOUT')
      }
      expect(await readAdminWallet(page)).toBe(savedWallet)

      // Leave no PENDING request of our own behind.
      const confirm = await page.request.post(
        `${REAL_API}/payout-requests/${payoutRequestId}/manual-confirm`,
        { data: { method: 'ADMIN_USDT' } },
      )
      expect(confirm.status(), await confirm.text()).toBeLessThan(300)
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      await page.request.delete(`${REAL_API}/projects/${projectId}`).catch(() => undefined)
    }
  })
})
