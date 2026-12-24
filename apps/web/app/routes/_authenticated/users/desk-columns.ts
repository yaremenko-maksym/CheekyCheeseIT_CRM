/**
 * The column budget of the desktop Users table (spec `docs/design/screens/users/users.md` §2.4,
 * `tableCols` in `assets/src/users-wide.mjs`). Pure: the table measures its own width and pointer
 * and asks here, so the same rule holds while loading, loaded, empty and failed.
 */

/**
 * Tracks, px. Email never goes under `MIN_EMAIL`. `tech` is a minimum: while «Технології» shows, it
 * takes everything the other tracks leave, so the names are read before «+N». Its 190 px hold the
 * longest role name of the catalogs on two lines (a 161 px chip, 24 px of cell padding), and the
 * tracks together leave them to a 1280 px window also where the scrollbars take 34 px of it (a
 * 948 px table).
 */
export const TRACK = {
  user: 190,
  role: 116,
  roleTouch: 150,
  archived: 124,
  added: 128,
  tech: 190,
  telegram: 128,
  actions: 84,
  actionsTouch: 124,
} as const
const MIN_EMAIL = 240
/** The table width of a 1280 px viewport: below it a coarse pointer gets the stacked touch set. */
const TOUCH_STACK_BELOW = 982

export interface DeskColumns {
  /** The email is the second line of the name cell and Email is not a column. */
  stacked: boolean
  added: boolean
  tech: boolean
  /** The «Технології» track, px: one number for every row and every state of one width. */
  techWidth: number
  telegram: boolean
  /** Coarse pointer: 44 px targets, the 150 px role track and the 124 px action track when stacked. */
  touch: boolean
  /** The toolbar search width: it narrows with the content column (180 / 240 / 300). */
  searchWidth: 180 | 240 | 300
}

/**
 * @param width the table's own width in px, or `null` before it is measured (every column shows)
 */
export function deskColumns(
  width: number | null,
  { coarse, archivedCol }: { coarse: boolean; archivedCol: boolean },
): DeskColumns {
  // The toolbar is as wide as the card: the table plus the card's two 1 px borders.
  const content = width === null ? Infinity : width + 2
  const searchWidth = content < 680 ? 180 : content < 900 ? 240 : 300
  const base: Pick<DeskColumns, 'touch' | 'searchWidth' | 'techWidth'> = {
    touch: coarse,
    searchWidth,
    techWidth: TRACK.tech,
  }
  if (width === null) return { ...base, stacked: false, added: true, tech: true, telegram: true }
  if (coarse && width < TOUCH_STACK_BELOW)
    return { ...base, stacked: true, added: true, tech: false, telegram: false }

  const fixed =
    TRACK.user +
    TRACK.role +
    (coarse ? TRACK.actionsTouch : TRACK.actions) +
    (archivedCol ? TRACK.archived : 0)
  /** What is left of the width once Email has its minimum. */
  const spare = (optional: number) => width - fixed - optional - MIN_EMAIL
  // Dropped in this order until Email fits: Telegram, Технології, Додано.
  for (const telegram of [true, false]) {
    const techWidth = spare(TRACK.added + (telegram ? TRACK.telegram : 0))
    if (techWidth >= TRACK.tech)
      return { ...base, stacked: false, added: true, tech: true, techWidth, telegram }
  }
  if (spare(TRACK.added) >= 0)
    return { ...base, stacked: false, added: true, tech: false, telegram: false }
  // R6-17: still under the minimum (the archive column at 1024), so the email moves under the name.
  return { ...base, stacked: spare(0) < 0, added: false, tech: false, telegram: false }
}

/** The gap between two chips and the room «+N» needs, px. */
const CHIP_GAP = 6
const MORE_WIDTH = 50

/**
 * How many leading chips show whole on one line (spec §2.4, R4-05), from their measured widths.
 * When every label is a candidate and they all fit, they all show and nothing is held back.
 * Otherwise something is folded into «+N», so its 50 px stay free beside the chips that show. A
 * chip that does not fit is folded; 0 means that even the first has to wrap.
 *
 * @param widths the rendered width of each candidate chip, in label order
 * @param total how many labels there are (candidates and the rest)
 */
export function chipsWithinBudget(
  widths: readonly number[],
  total: number,
  budget: number,
): number {
  const all = widths.reduce((sum, width) => sum + width, 0) + CHIP_GAP * (widths.length - 1)
  if (total === widths.length && all <= budget) return total
  let used = 0
  let shown = 0
  for (const width of widths) {
    const next = used + (shown > 0 ? CHIP_GAP : 0) + width
    if (next + MORE_WIDTH > budget) break
    used = next
    shown += 1
  }
  return shown
}
