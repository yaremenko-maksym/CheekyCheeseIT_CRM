/**
 * A manual SQL file's text with its one `lock_timeout = '10s'` (or `set_config('lock_timeout',
 * '10s', …)`) shortened to `to`, so a spec that waits the bound out does not wait 10 s (backlog
 * 495). Throws unless the file sets exactly that bound exactly once: the spec still fails when
 * the file loses its bound or changes it. Comment lines do not count.
 */
export function shortenLockTimeout(sqlText: string, to: string): string {
  const parts = sqlText.split(/(?<=^(?!\s*--).*\block_timeout(?:'\s*,|\s*=)\s*)'10s'/m)
  if (parts.length !== 2)
    throw new Error(`expected one lock_timeout of '10s' in the file, found ${parts.length - 1}`)
  return parts.join(`'${to}'`)
}
