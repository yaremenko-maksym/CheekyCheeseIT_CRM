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
  const blocks = page.lines.map((t, i) => ({ ...shown[Math.min(i, shown.length - 1)]!, t }))
  const reachesEnd = reply.description.some((r) => Math.max(r.from, r.to) >= shown.length - 1)
  const tail =
    page.lines.length > shown.length && reachesEnd
      ? [{ from: shown.length, to: page.lines.length - 1 }]
      : []
  return assemblePick(blocks, { ...reply, description: [...reply.description, ...tail] })
}
