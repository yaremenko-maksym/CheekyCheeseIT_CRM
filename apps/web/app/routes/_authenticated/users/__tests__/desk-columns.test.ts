import { describe, expect, it } from 'vitest'
import { chipsWithinBudget, deskColumns } from '../desk-columns'

const fine = (width: number | null, archivedCol = false) =>
  deskColumns(width, { coarse: false, archivedCol })
const coarse = (width: number | null, archivedCol = false) =>
  deskColumns(width, { coarse: true, archivedCol })
/** The visible optional tracks, in the drop order's reverse. */
const set = (c: ReturnType<typeof deskColumns>) =>
  [c.stacked ? 'stacked' : 'email', c.added && 'added', c.tech && 'tech', c.telegram && 'telegram']
    .filter(Boolean)
    .join(' ')

describe('deskColumns: fine pointer, the Email track never under 240 px', () => {
  it('shows every column before the table is measured', () => {
    expect(set(fine(null))).toBe('email added tech telegram')
    expect(fine(null)).toMatchObject({ touch: false, searchWidth: 300, shortPlaceholder: false })
  })

  it('1024 viewport (726 px): Email alone', () => {
    expect(set(fine(726))).toBe('email')
  })

  // Fixed 220 + 124 + 84 = 428; each optional track joins exactly when Email keeps 240 px.
  it.each([
    [428 + 240 - 1, 'stacked'],
    [428 + 240, 'email'],
    [428 + 136 + 240 - 1, 'email'],
    [428 + 136 + 240, 'email added'],
    [428 + 136 + 170 + 240 - 1, 'email added'],
    [428 + 136 + 170 + 240, 'email added tech'],
    [428 + 136 + 170 + 128 + 240 - 1, 'email added tech'],
    [428 + 136 + 170 + 128 + 240, 'email added tech telegram'],
  ])('at %i px: %s', (width, expected) => {
    expect(set(fine(width))).toBe(expected)
  })

  it('1280 viewport (982 px): «Додано» and «Технології»; 1440 (1142 px): Telegram too', () => {
    expect(set(fine(982))).toBe('email added tech')
    expect(set(fine(1142))).toBe('email added tech telegram')
  })

  // «Архівовано» takes 124 px more of the fixed part.
  it.each([
    [726, 'stacked'],
    [552 + 240 - 1, 'stacked'],
    [552 + 240, 'email'],
    [982, 'email added'],
    [1142, 'email added tech'],
  ])('with the archive column at %i px: %s', (width, expected) => {
    expect(set(fine(width, true))).toBe(expected)
  })

  it('never shows «Додано» in the fine stacked set', () => {
    expect(fine(726, true)).toMatchObject({ stacked: true, added: false, touch: false })
  })
})

describe('deskColumns: coarse pointer', () => {
  it('below the 1280 viewport width: the email under the name and «Додано» shown', () => {
    expect(coarse(726)).toMatchObject({
      stacked: true,
      added: true,
      tech: false,
      telegram: false,
      touch: true,
    })
    expect(set(coarse(981))).toBe('stacked added')
    expect(set(coarse(981, true))).toBe('stacked added')
  })

  it('from the 1280 viewport width: the budget again, with 124 px for the actions', () => {
    // 220 + 124 + 124 = 468: «Технології» would leave Email 208 px, so only «Додано» joins.
    expect(set(coarse(982))).toBe('email added')
    expect(set(coarse(468 + 136 + 170 + 240 - 1))).toBe('email added')
    expect(set(coarse(468 + 136 + 170 + 240))).toBe('email added tech')
    expect(coarse(982).touch).toBe(true)
  })

  it('is not the stacked touch set before the table is measured', () => {
    expect(set(coarse(null))).toBe('email added tech telegram')
  })
})

describe('deskColumns: search field', () => {
  // The content column is the table plus the card's two 1 px borders.
  it.each([
    [677, 180, true],
    [678, 240, true],
    [897, 240, true],
    [898, 300, false],
  ] as const)('a %i px table: a %i px field, short placeholder %s', (width, field, short) => {
    expect(fine(width)).toMatchObject({ searchWidth: field, shortPlaceholder: short })
  })

  it('a coarse pointer always gets the short placeholder', () => {
    expect(coarse(1142)).toMatchObject({ searchWidth: 300, shortPlaceholder: true })
    expect(coarse(null).shortPlaceholder).toBe(true)
  })
})

describe('chipsWithinBudget', () => {
  it('shows nothing for an empty list', () => {
    expect(chipsWithinBudget([], 0, 146)).toBe(0)
  })
  it('shows a lone chip that fits without reserving room for «+N»', () => {
    // 137 px is under 146; with a 50 px «+N» it would not fit.
    expect(chipsWithinBudget([137], 1, 146)).toBe(1)
  })
  it('adds no gap before the first chip', () => {
    // Exactly the budget, with nothing to spare for a gap.
    expect(chipsWithinBudget([137], 1, 137)).toBe(1)
    expect(chipsWithinBudget([137], 1, 136)).toBe(0)
  })
  it('folds a chip that fits only without the «+N» it needs', () => {
    expect(chipsWithinBudget([137, 20], 2, 146)).toBe(0)
  })
  it('shows one chip beside «+N» exactly when the two fit', () => {
    expect(chipsWithinBudget([96], 3, 146)).toBe(1)
    expect(chipsWithinBudget([97], 3, 146)).toBe(0)
  })
  it('shows two chips whole and counts the gap between them', () => {
    // 71 + 6 + 65 = 142.
    expect(chipsWithinBudget([71, 65], 2, 142)).toBe(2)
    expect(chipsWithinBudget([71, 65], 2, 141)).toBe(1)
  })
  it('reserves «+N» beside the second chip while more labels follow', () => {
    // 38 + 6 + 52 + 50 = 146.
    expect(chipsWithinBudget([38, 52], 3, 146)).toBe(2)
    expect(chipsWithinBudget([38, 53], 3, 146)).toBe(1)
    // With nothing left to fold the second chip needs no «+N».
    expect(chipsWithinBudget([38, 53], 2, 146)).toBe(2)
  })
})
