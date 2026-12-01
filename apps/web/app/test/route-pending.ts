import { waitFor } from '@testing-library/react'
import { expect } from 'vitest'

const SKELETON = '.animate-pulse'

/**
 * The `useRoutePending` contract as a screen sees it, for a render whose primary query is still
 * loading: first no skeleton (so a fast load never flashes one), then the skeleton once the
 * pending delay has passed. Call right after the render, before anything awaits.
 */
export async function expectRoutePendingPhases() {
  expect(document.body.querySelector(SKELETON)).toBeNull()
  await waitFor(() => expect(document.body.querySelector(SKELETON)).not.toBeNull())
}
