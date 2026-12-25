import { expect, it } from 'vitest'
import { NEVER_PARKED } from '../never-parked'

it('a write is never parked while offline', () => {
  expect(NEVER_PARKED).toEqual({ networkMode: 'always' })
})
