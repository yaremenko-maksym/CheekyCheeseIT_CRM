/**
 * Strip a leading `http://` or `https://` scheme from a URL, case-insensitively.
 *
 * Used by `ProjectCredentialsSection` and `ProfileCredentialsSection` to
 * display credential URLs without the scheme. Kept in one place so both
 * sections agree on the (case-insensitive) rule — `HTTP://`/`HTTPS://` are
 * stripped too.
 */
export function stripProtocol(url: string): string {
  return url.replace(/^https?:\/\//i, '')
}
