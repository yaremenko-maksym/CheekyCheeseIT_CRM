/**
 * One list of URLs for the three guards on an external navigation URL (backlog 261):
 *
 *   * `shared`: `externalHttpsUrlSchema` (`../schemas/job-sourcing/fields.ts`);
 *   * `web`: `isSafeExternalUrl`, the last check before `window.open`
 *     (`apps/web/app/components/job-sourcing/open-original.ts`);
 *   * `check`: the Postgres CHECK on every stored navigation URL (`HTTPS_URL_PATTERN`
 *     in `apps/api/src/database/schema/job-opportunities.ts`).
 *
 * Each row says what each guard must DO, not that the guards agree: when all three are
 * weakened in the same way, they still agree (R11-H-4, all three accepted
 * `https://user:pw@host/`). Where a guard differs for a good reason, the row says so.
 *
 * Test data only: it is not exported from the package, and `mutation-gate.mjs` does
 * not mutate `__fixtures__`. The three tests import it by its path.
 */

export type ExternalUrlGuard = 'shared' | 'web' | 'check'
export type ExternalUrlVerdict = 'accept' | 'refuse'

export interface ExternalUrlCase {
  name: string
  url: string
  /** What every guard must do, unless `differs` says otherwise. */
  verdict: ExternalUrlVerdict
  /**
   * `locale-dependent`: the CHECK uses the POSIX class `[:space:]`, and the server's
   * libc and locale decide if it holds a non-ASCII character. No test asserts it.
   */
  differs?: Partial<Record<ExternalUrlGuard, ExternalUrlVerdict | 'locale-dependent'>> | undefined
  /** What the schema returns when it accepts a URL and does not return it unchanged. */
  sharedParsed?: string | undefined
}

export function expectedExternalUrlVerdict(
  row: ExternalUrlCase,
  guard: ExternalUrlGuard,
): ExternalUrlVerdict | 'locale-dependent' {
  return row.differs?.[guard] ?? row.verdict
}

const HOST = 'https://host.test'

/** A URL of exactly `length` characters. */
const urlOfLength = (length: number) => `${HOST}/`.padEnd(length, 'a')

/** One row per `[name, url]`, or `[name, url, what the schema returns]`. */
const rows = (
  verdict: ExternalUrlVerdict,
  differs: ExternalUrlCase['differs'],
  cases: ReadonlyArray<readonly [name: string, url: string, sharedParsed?: string]>,
): ExternalUrlCase[] =>
  cases.map(([name, url, sharedParsed]) => ({ name, url, verdict, differs, sharedParsed }))

export const EXTERNAL_URL_CORPUS: readonly ExternalUrlCase[] = [
  ...rows('accept', undefined, [
    ['a plain https url', 'https://jobs.dou.ua/x/1'],
    ['a bare host', HOST],
    ['a canonical form with kept params', `${HOST}/path?kept=params`],
    ['an @ in the path', `${HOST}/a@b`],
    ['an @ in the query', `${HOST}/jobs?ref=a@b`],
    ['an @ in the fragment', `${HOST}/jobs#a@b`],
    ['a query right after the host', `${HOST}?next=a@b`],
    ['an explicit port', `${HOST}:8443/a`],
    ['an upper-case scheme and host', 'HTTPS://HOST.TEST/x'],
    ['exactly 2048 characters', urlOfLength(2048)],
  ]),

  // The scheme.
  ...rows('refuse', undefined, [
    ['a javascript: url', 'javascript:alert(1)'],
    ['a data: url', 'data:text/html,<script>alert(1)</script>'],
    ['an http: url', 'http://host.test/x'],
    ['an ftp: url', 'ftp://host.test/x'],
    ['a protocol-relative url', '//host.test'],
    ['a host without a scheme', 'host.test'],
    ['a relative path', '/relative/path'],
    ['an empty string', ''],
    ['one slash after the scheme', 'https:/host.test/x'],
    ['an https url inside javascript:', 'javascript:https://evil.test/a'],
    ['an https url inside data:', 'data:text/html,https://host.test/a'],
    ['an https url after a newline', 'x\nhttps://evil.test/a'],
  ]),

  // The authority, and a space in the path.
  ...rows('refuse', undefined, [
    ['no authority', 'https://'],
    ['an empty authority before a path', 'https:///path'],
    ['an authority that is only an @', 'https://@/a'],
    ['an empty userinfo', 'https://@host.test/a'],
    ['a user without a password', 'https://user@host.test/a'],
    ['a user and a password', 'https://user:pw@host.test/a'],
    ['a space in the authority', 'https://exa mple.com/x'],
    ['an authority that is a space', 'https:// x'],
    ['a space in the path', `${HOST}/a b`],
  ]),

  // The WHATWG parser refuses these; the CHECK knows only the shape.
  ...rows('refuse', { check: 'accept' }, [
    ['an empty host with a port', 'https://:443/a'],
    ['a port out of range', 'https://h.test:99999/a'],
    ['a percent-encoded @ in the host', 'https://a%40b.test/'],
    ['a C0 control character in the host', 'https://ho\u0001st.test/a'],
  ]),

  // Only the schema has a length limit.
  ...rows('accept', { shared: 'refuse' }, [['2049 characters', urlOfLength(2049)]]),

  // Zod's `.url()` removes tab, CR and LF before the pattern sees the value, so the
  // schema returns, and the callers store, the clean one.
  ...rows('refuse', { shared: 'accept' }, [
    ['a tab in the authority', 'https://ho\tst.test/a', `${HOST}/a`],
    ['a CR in the authority', 'https://ho\rst.test/a', `${HOST}/a`],
    ['an LF in the authority', 'https://ho\nst.test/a', `${HOST}/a`],
    ['a tab in the path', `${HOST}/a\tb`, `${HOST}/ab`],
    ['a CR in the path', `${HOST}/a\rb`, `${HOST}/ab`],
    ['an LF in the path', `${HOST}/a\nb`, `${HOST}/ab`],
  ]),

  // `.url()` and `isSafeExternalUrl` trim, and the trimmed value is what is stored or opened.
  ...rows('refuse', { shared: 'accept', web: 'accept' }, [
    ['a leading space', ` ${HOST}/a`, `${HOST}/a`],
    ['a trailing space', `${HOST}/a `, `${HOST}/a`],
    ['a trailing tab', `${HOST}/a\t`, `${HOST}/a`],
    ['a trailing LF', `${HOST}/a\n`, `${HOST}/a`],
    ['a leading NBSP', `\u00a0${HOST}/a`, `${HOST}/a`],
    ['a leading BOM', `\ufeff${HOST}/a`, `${HOST}/a`],
  ]),

  ...rows('refuse', { check: 'locale-dependent' }, [
    ['an NBSP in the path', `${HOST}/a\u00a0b`],
    ['U+1680 in the path', `${HOST}/a\u1680b`],
    ['U+202F in the path', `${HOST}/a\u202fb`],
    ['a BOM in the path', `${HOST}/a\ufeffb`],
    ['U+2028 in the path', `${HOST}/a\u2028b`],
    ['an NBSP in the authority', 'https://ho\u00a0st.test/a'],
  ]),
  // JavaScript's `\s` does not hold U+0085.
  ...rows('accept', { check: 'locale-dependent' }, [['U+0085 in the path', `${HOST}/a\u0085b`]]),
]
