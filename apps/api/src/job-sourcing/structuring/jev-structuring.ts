import { BLOCK_TEXT_MAX, BLOCKS_MAX, type PageBlock } from '@crm/shared'
import {
  EXTRACTION_TABLE_VERSION,
  type BlockPickReply,
  type PickBlocksBody,
} from '../../extraction-worker/link-contract'
import { assemblePick } from '../queue/block-assembly'
import { stripContacts } from './contact-strip'

/**
 * Jev-first for a pasted text (rule `jev-first.md`): the manual parse asks Jev's bookmarklet block
 * pick (`jevPickReply`) over the text as one block per line, before the hosted `/extract`. Jev never
 * sees the raw text: it is contact-stripped before the blocks are cut, and `blockPickWorkerInput`
 * strips each block again.
 */

/** The non-blank lines of a text, trimmed and uncut. */
function linesOf(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

/**
 * Server-side text as a block map: one block per line, cut to the block caps, with neutral layout
 * (one column, every block in `main`), so the bookmarklet's Jev pick reads it as a single-column
 * page. The bookmarklet's own splitter walks a live DOM (`apps/web/app/bookmarklet/blocks.ts`).
 */
function blocksOf(lines: readonly string[]): PageBlock[] {
  return lines.slice(0, BLOCKS_MAX).map((line, i) => ({
    t: line.slice(0, BLOCK_TEXT_MAX),
    k: 'p',
    fs: 16,
    fw: 400,
    x: 0,
    y: i * 24,
    w: 800,
    r: 'main',
  }))
}

/**
 * A text as Jev sees it (`body`: the blocks cut to the block caps) and as the answer copies it
 * (`lines`: every contact-stripped line, uncut). Block id `i` is line `i`.
 */
export type JevPage = { readonly body: PickBlocksBody; readonly lines: readonly string[] }

/** The Jev-bound page of a text, contact-stripped; null when the text has no block. */
export function jevBlockBody(text: string): JevPage | null {
  const lines = linesOf(stripContacts(text).text)
  return lines.length === 0
    ? null
    : {
        body: { tableVersion: EXTRACTION_TABLE_VERSION, tabTitle: '', blocks: blocksOf(lines) },
        lines,
      }
}

/**
 * The picked fields copied from the FULL lines, not the cut blocks Jev read: a pasted paragraph
 * over `BLOCK_TEXT_MAX` comes back whole. Lines past `BLOCKS_MAX` were never shown to Jev; when a
 * description range reaches the last block shown, they are its tail and are appended.
 */
export function assembleFull(
  page: JevPage,
  reply: BlockPickReply,
): ReturnType<typeof assemblePick> {
  const shown = page.body.blocks
  // `assemblePick` reads only `t` and `r`, and every block here is in `main`.
  const blocks = page.lines.map((t) => ({ ...shown[0]!, t }))
  // `assemblePick` clamps a range to the last line, so with no line past the cap the tail is empty.
  const description = reachesEnd(page, reply)
    ? [...reply.description, { from: shown.length, to: page.lines.length }]
    : reply.description
  return assemblePick(blocks, { ...reply, description })
}

/** A description range reaches the last block Jev was shown. */
function reachesEnd(page: JevPage, reply: BlockPickReply): boolean {
  const last = page.body.blocks.length - 1
  return reply.description.some((r) => Math.max(r.from, r.to) >= last)
}

/** A Jev description shorter than this, in a text longer than `JEV_LONG_TEXT`, is a fragment. */
export const JEV_DESCRIPTION_MIN = 200
/** A text over this many characters is "much longer" than a `JEV_DESCRIPTION_MIN` description. */
export const JEV_LONG_TEXT = 1_000
/** A Jev title longer than this is a sentence, not a title. */
export const JEV_TITLE_MAX = 150

/**
 * Whether a Jev pick answers alone (no hosted call). Incomplete when the title or the description
 * is missing; when the title is over `JEV_TITLE_MAX`; when the description is under
 * `JEV_DESCRIPTION_MIN` in a text over `JEV_LONG_TEXT`; or when lines past `BLOCKS_MAX` exist and no
 * description range reaches the last block shown (lines Jev never saw would be dropped).
 */
export function pickComplete(
  page: JevPage,
  reply: BlockPickReply,
  picked: {
    readonly title?: string | null | undefined
    readonly description?: string | null | undefined
  },
): boolean {
  const { title, description } = picked
  if (!title || !description || title.length > JEV_TITLE_MAX) return false
  const textChars = page.lines.join('\n').length
  if (description.length < JEV_DESCRIPTION_MIN && textChars > JEV_LONG_TEXT) return false
  return page.lines.length <= page.body.blocks.length || reachesEnd(page, reply)
}
