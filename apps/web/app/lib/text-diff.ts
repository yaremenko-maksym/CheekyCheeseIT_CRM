import { diffLines } from 'diff'

/** Texts of a document differ in fewer lines; past this the comparison would hold the page. */
const MAX_CHANGED_LINES = 2000

/**
 * The exact texts, line by line: spaces and empty lines count. Only how a line ends (CRLF, no
 * newline after the last one) does not make it another line. Undefined: they differ too much.
 */
export const diffText = (was: string, now: string) =>
  diffLines(was, now, {
    stripTrailingCr: true,
    ignoreNewlineAtEof: true,
    maxEditLength: MAX_CHANGED_LINES,
  })
