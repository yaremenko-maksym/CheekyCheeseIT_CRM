import { waitFor } from '@testing-library/react'
import { expect } from 'vitest'

const SKELETON = '.animate-pulse'

/** The class lists of the skeleton blocks under `root`, in document order. */
export const skeletonBlockClasses = (root: HTMLElement) =>
  Array.from(root.querySelectorAll(SKELETON), (block) => block.className)

/** The first skeleton block on screen (throws when there is none). */
export function firstSkeletonBlock(): HTMLElement {
  const block = document.body.querySelector<HTMLElement>(SKELETON)
  if (!block) throw new Error('no skeleton block on screen')
  return block
}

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
