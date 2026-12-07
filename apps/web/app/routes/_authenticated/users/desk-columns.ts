/**
 * The column budget of the desktop Users table (spec `docs/design/screens/users/users.md` §2.4,
 * `tableCols` in `assets/src/users-wide.mjs`). Pure: the table measures its own width and pointer
 * and asks here, so the same rule holds while loading, loaded, empty and failed.
 */

/** Fixed tracks, px. Email is the one flexible track and never goes under `MIN_EMAIL`. */
export const TRACK = {
  user: 220,
  role: 124,
  roleTouch: 150,
  archived: 124,
  added: 136,
  tech: 170,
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
  telegram: boolean
  /** Coarse pointer: 44 px targets, the 150 px role track and the 124 px action track when stacked. */
  touch: boolean
  /** The toolbar search width: it narrows with the content column (180 / 240 / 300). */
  searchWidth: 180 | 240 | 300
  /** The short «Ім’я, email» placeholder: a field under 300 px or a coarse pointer (R3-22). */
  shortPlaceholder: boolean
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
  const base = {
    touch: coarse,
    searchWidth,
    shortPlaceholder: coarse || searchWidth < 300,
  } as const
  if (width === null) return { ...base, stacked: false, added: true, tech: true, telegram: true }
  if (coarse && width < TOUCH_STACK_BELOW)
    return { ...base, stacked: true, added: true, tech: false, telegram: false }

  const fixed =
    TRACK.user +
    TRACK.role +
    (coarse ? TRACK.actionsTouch : TRACK.actions) +
    (archivedCol ? TRACK.archived : 0)
  const fits = (optional: number) => width - fixed - optional >= MIN_EMAIL
  // Dropped in this order until Email fits: Telegram, Технології, Додано.
  if (fits(TRACK.added + TRACK.tech + TRACK.telegram))
    return { ...base, stacked: false, added: true, tech: true, telegram: true }
  if (fits(TRACK.added + TRACK.tech))
    return { ...base, stacked: false, added: true, tech: true, telegram: false }
  if (fits(TRACK.added))
    return { ...base, stacked: false, added: true, tech: false, telegram: false }
  // R6-17: still under the minimum (the archive column at 1024), so the email moves under the name.
  return { ...base, stacked: !fits(0), added: false, tech: false, telegram: false }
}

/**
 * How many leading chips show whole on one line (spec §2.4, R4-05), from their measured widths: a
 * 6 px gap sits between chips and 50 px stay free for «+N» while more labels follow. A chip that
 * does not fit is folded into «+N», never drawn cut.
 *
 * @param widths the rendered width of each candidate chip, in label order
 * @param total how many labels there are (candidates and the rest)
 */
export function chipsWithinBudget(
  widths: readonly number[],
  total: number,
  budget: number,
): number {
  let used = 0
  let shown = 0
  for (const width of widths) {
    const more = total > shown + 1 ? 50 : 0
    const gap = shown > 0 ? 6 : 0
    if (used + gap + width + more > budget) break
    used += gap + width
    shown += 1
  }
  return shown
}
