/**
 * A fake Cloudflare Turnstile script for the landing forms: the spec decides
 * whether a token exists, and no request leaves for Cloudflare.
 */
import { expect, type Page } from '@playwright/test'

const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/**'

/**
 * Every check passes at once with `token-1`, `token-2`, and so on; a reset
 * starts the next one. The newest token is mirrored on `<html>` for the waits.
 */
const PASSING_SCRIPT = `(() => {
  let count = 0
  let options = null
  const solve = () => {
    count += 1
    options.callback('token-' + count)
    document.documentElement.dataset.turnstileToken = 'token-' + count
  }
  window.turnstile = {
    render: (_container, widgetOptions) => {
      options = widgetOptions
      solve()
      return 'widget'
    },
    reset: solve,
    remove: () => {},
  }
})()`

export async function passTurnstile(page: Page): Promise<void> {
  await page.route(TURNSTILE_SCRIPT, (route) =>
    route.fulfill({ contentType: 'application/javascript', body: PASSING_SCRIPT }),
  )
}

/** An ad blocker or a company firewall: the script never arrives. */
export async function blockTurnstile(page: Page): Promise<void> {
  await page.route(TURNSTILE_SCRIPT, (route) => route.abort())
}

/** The widget loads lazily, close to the viewport: wait until the form holds a token. */
export async function waitForTurnstileToken(page: Page): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute('data-turnstile-token', /^token-/)
}
