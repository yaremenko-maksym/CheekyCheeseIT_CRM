import assert from 'node:assert/strict'
import { invoice, themes, widths } from './public-invoice.mjs'

export function assertFixture() {
  assert.deepEqual(
    invoice.signatures.map((signature) => signature.role),
    ['company', 'counterparty'],
  )
  for (const signature of invoice.signatures) assert.match(signature.hash, /^[a-f0-9]{8}$/)
  assert.match(invoice.transactionId, /^00000000-0000-4000-8000-000000000104$/)
  return invoice.signatures.length
}

export async function assertFrame(page, frame) {
  const pending = frame.state === 'pending'
  const valid = pending || frame.state === 'valid' || frame.state.startsWith('share-')
  // pending: one signature row (3 fixtures) fewer than a fully signed invoice.
  assert.equal(
    await page.locator('[data-fixture]').count(),
    pending ? 6 : valid ? 9 : 0,
    frame.name,
  )
  if (pending) assert.equal(await page.locator('.signature').count(), 1, frame.name)
  assert.equal(
    await page.getByRole('button').count(),
    frame.paper ? 0 : valid ? 2 : ['network', 'service-error'].includes(frame.state) ? 1 : 0,
    frame.name,
  )
  assert.equal(await page.locator('h1').count(), 1)
  assert.equal(await page.locator('nav').count(), 0)
  if (frame.paper) {
    assert.equal(await page.locator('.signature').count(), 2)
    assert(
      await page
        .locator('.verified')
        .evaluate((node) => node.getBoundingClientRect().bottom <= 1062),
    )
  }
}

export function assertStable(geometry) {
  let comparisons = 0
  for (const theme of themes)
    for (const width of widths) {
      const base = geometry.get(`valid-${theme}-uk-${width}`)
      for (const state of [
        'pending',
        'loading',
        'unavailable',
        'network',
        'service-error',
        'share-copied',
        'share-error',
      ]) {
        const next = geometry.get(`${state}-${theme}-uk-${width}`)
        assert.deepEqual(next.top, base.top)
        assert.deepEqual(next.actionSlots, base.actionSlots)
        assert.deepEqual(next.body.slice(0, 3), base.body.slice(0, 3))
        if (state === 'loading' || state.startsWith('share-')) {
          assert.deepEqual(next.documentRows, base.documentRows, `${state} ${theme} ${width}`)
          assert.deepEqual(next.titles, base.titles)
        }
        comparisons++
      }
    }
  return comparisons
}
