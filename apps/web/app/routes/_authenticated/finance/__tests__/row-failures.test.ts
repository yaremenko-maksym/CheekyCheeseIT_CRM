import { expect, it } from 'vitest'
import { forgetRowFailures } from '../row-failures'

it('starts empty: the first write of a page finds nothing to forget', () => {
  expect(() => forgetRowFailures(['a'])).not.toThrow()
})
