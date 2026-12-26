import { expect, type Locator } from '@playwright/test'

/**
 * A question of the recruiting screens answers no press in its first half second, so that the second
 * tap of a double tap decides nothing (`useLatePress`). A script is faster than that: wait here
 * before the first press in one.
 */
export const answerable = (question: Locator) =>
  expect(question).toHaveAttribute('data-ready', 'true')
