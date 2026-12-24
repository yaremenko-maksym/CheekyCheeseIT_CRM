import { describe, expect, it } from 'vitest'
import { diffText } from '../text-diff'

const lines = (mark: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${mark}${i}\n`).join('')

describe('diffText', () => {
  it('names the lines that came and went; line endings make no other line', () => {
    expect(
      diffText('a\r\nb\r\n', 'a\nc')!.map(({ added, removed, value }) => [added, removed, value]),
    ).toEqual([
      [false, false, 'a\n'],
      [false, true, 'b\r\n'],
      [true, false, 'c'],
    ])
  })

  it('gives up on two long texts with nothing in common instead of holding the page', () => {
    expect(diffText(lines('a', 3000), lines('b', 3000))).toBeUndefined()
    expect(diffText(lines('a', 900), lines('b', 900))).toBeDefined()
  })
})
