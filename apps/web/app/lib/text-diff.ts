import { diffLines } from 'diff'

/**
 * The exact texts, line by line: spaces and empty lines count. Only how a line ends (CRLF, no
 * newline after the last one) does not make it another line.
 */
export const diffText = (was: string, now: string) =>
  diffLines(was, now, { stripTrailingCr: true, ignoreNewlineAtEof: true })
