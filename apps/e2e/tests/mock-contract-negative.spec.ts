/**
 * Negative control for jsonValid (tests/fixtures/route-helpers.ts): a mock body that breaks its
 * @crm/shared schema must fail the test that served it. `test.fail()` turns that failure into a
 * pass, so this spec goes red the day a contract mismatch stops failing tests (the soft expect
 * removed, weakened, or made a no-op).
 */
import { test, expect } from '@playwright/test'
import { jsonValid } from './fixtures/route-helpers'
import { presignedDownloadSchema } from '../../../packages/shared/src/schemas/documents'

// Fulfilled by page.route before any DNS lookup; no server is involved.
const PROBE_URL = 'http://mock-contract.invalid/api/documents/probe/download'

test('a mock body that breaks its schema fails the test', async ({ page }) => {
  test.fail()
  const broken = { url: 42, expiresAt: 'not-a-date' }
  await page.route(PROBE_URL, (r) => jsonValid(r, presignedDownloadSchema, broken))

  const response = await page.goto(PROBE_URL)

  // Everything else in this test passes: the only failure is the contract check.
  expect(response?.status()).toBe(200)
  expect(await response?.json()).toEqual(broken)
})
