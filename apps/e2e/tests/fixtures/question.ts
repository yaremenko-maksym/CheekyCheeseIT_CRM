import type { Page } from '@playwright/test'

/**
 * For half a second after a question comes it takes no answer: a press then is the rest of the one
 * that asked. Wait for it where the question has no button that says so with `aria-disabled`.
 */
export const answerable = (page: Page) => page.waitForTimeout(500)
