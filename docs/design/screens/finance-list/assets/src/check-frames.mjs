// Frame source for the foundation geometry, text and measurement checkers.
import { frames as listFrames } from './finance-list.mjs'
import { stateFrames } from './states.mjs'
import { roleFrames } from './roles.mjs'
import { round1Frames } from './round1.mjs'

export const frames = () => [
  ...new Map(
    [...listFrames(), ...stateFrames(), ...roleFrames(), ...round1Frames()].map((frame) => [
      frame.name,
      frame,
    ]),
  ).values(),
]
