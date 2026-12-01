import { waitFor } from '@testing-library/react'
import { expect } from 'vitest'

const SKELETON = '.animate-pulse'

/** Whether any skeleton block is on screen right now. */
export const skeletonOnScreen = () => document.body.querySelector(SKELETON) !== null

/**
 * The `useRoutePending` contract as a screen sees it, for a render whose primary query is still
 * loading: first no skeleton (so a fast load never flashes one), then the skeleton once the
 * pending delay has passed. Call right after the render, before anything awaits.
 */
export async function expectRoutePendingPhases() {
  expect(skeletonOnScreen()).toBe(false)
  await waitFor(() => expect(skeletonOnScreen()).toBe(true))
}
