import { z } from 'zod'
import { currencySchema } from '@crm/shared'
import { SEND_MARKERS_KEY_PREFIX, isPersistingStopped } from '@/lib/persister'

/**
 * The page-kill marker (D-5): a closed or killed tab loses the draft, and the next start must still
 * say that a create was on its way. It holds the signed amount, the currency and the send time,
 * never a payload, a receipt or a description, under the id of the person who sent it. It goes on
 * sign-out and on every other user switch (`purgePersistedBeforeReload`).
 */
const markerSchema = z.object({
  /** The first send of the key: any row of it was written after this. */
  t: z.number(),
  /** The latest attempt; absent in the markers of older versions. */
  last: z.number().optional(),
  phase: z.enum(['sent', 'failed']),
  amount: z.number(),
  currency: currencySchema,
  /** The page load that sent it; absent in the markers of older versions. */
  page: z.string().optional(),
})
const markersSchema = z.record(z.string(), markerSchema)
export type SendMarker = z.infer<typeof markerSchema>

const keyOf = (userId: string) => `${SEND_MARKERS_KEY_PREFIX}${userId}`

/** Markers of this page load: their drafts are in memory, so nothing was lost. */
const ownIds = new Set<string>()

/**
 * This page load holds a lock of this name from its first send until it is gone, however it goes.
 * So another tab tells a send that is still waiting here from one that a closed tab lost.
 */
const PAGE = `crm:page:${crypto.randomUUID()}`
let lockedPage: string | undefined

function lockPage(): void {
  if (lockedPage) return
  lockedPage = PAGE
  // Absent outside a secure context, whatever the DOM types say.
  const locks = navigator.locks as LockManager | undefined
  void locks
    ?.request(PAGE, () => new Promise(() => {}))
    // Refused: this page then counts as gone for the others, as without locks.
    .catch(() => undefined)
}

async function livePages(): Promise<Set<string | undefined>> {
  try {
    const { held, pending } = await navigator.locks.query()
    return new Set([...held!, ...pending!].map((lock) => lock.name))
  } catch {
    // No lock manager, or it refused: no page is known to live, so every marker counts as lost.
    return new Set()
  }
}

function read(userId: string): Record<string, SendMarker> {
  try {
    // Stryker disable next-line StringLiteral: an empty text does not parse, which gives {} too.
    return markersSchema.parse(JSON.parse(localStorage.getItem(keyOf(userId)) ?? '{}'))
  } catch {
    return {}
  }
}

function store(userId: string, markers: Record<string, SendMarker>): void {
  // A late answer after the user was switched must not write for the one who left.
  if (isPersistingStopped()) return
  try {
    if (Object.keys(markers).length > 0)
      localStorage.setItem(keyOf(userId), JSON.stringify(markers))
    else localStorage.removeItem(keyOf(userId))
  } catch {
    // Private mode or a full storage: a killed tab then leaves no trace.
  }
}

export function writeSendMarker(
  userId: string,
  id: string,
  marker: Omit<SendMarker, 'page'>,
): void {
  ownIds.add(id)
  // Before the marker: whoever finds the marker finds the lock too.
  lockPage()
  store(userId, { ...read(userId), [id]: { ...marker, page: PAGE } })
}

export function dropSendMarker(userId: string, id: string): void {
  const { [id]: dropped, ...rest } = read(userId)
  if (dropped) store(userId, rest)
}

export type LostSend = SendMarker & { id: string }

/**
 * The creates that a page load of this person, gone by now, left without an answer, oldest first.
 * The markers are read before the locks: a marker written meanwhile would have no lock to be found.
 */
export async function lostSends(userId: string): Promise<LostSend[]> {
  const markers = Object.entries(read(userId))
  const live = await livePages()
  return markers
    .filter(([id, { page }]) => !ownIds.has(id) && !live.has(page))
    .map(([id, marker]) => ({ id, ...marker }))
    .sort((a, b) => a.t - b.t)
}

/** Test seam: as after a page load. */
export function forgetOwnSends(): void {
  ownIds.clear()
  lockedPage = undefined
}
