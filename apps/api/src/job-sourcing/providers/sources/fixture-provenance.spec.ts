import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { readProvenance } from '../../../test/fixture-provenance'
import { ARBEITNOW_SOURCE_STATUS } from './arbeitnow.provider'
import { HN_SOURCE_STATUS } from './hn-hiring.provider'
import { JOBGETHER_SOURCE_STATUS } from './jobgether.provider'
import { REMOTIVE_SOURCE_STATUS } from './remotive.provider'
import { WORKINGNOMADS_SOURCE_STATUS } from './workingnomads.provider'

/**
 * The provenance contract of the phase-3 fixtures (`phase3-common.md`): Task 3.7 builds the
 * manifest from these files, so their shape is a contract, not a convention. Every fixture must
 * have a sibling provenance file, the recorded hash must describe the bytes actually committed,
 * and no file anywhere under `__fixtures__/` or `__raw-captures__/` may carry a stray e-mail address.
 *
 * ONE WALKER, TWO CHECKS: the e-mail scan used to read only the trimmed fixtures this file listed,
 * and three raw Hacker News captures with 462 commenters' addresses were committed unseen (PR
 * #1120). The scan below walks the whole tree, so the file nobody listed is still read.
 *
 * ADDING A SOURCE: append ONE row to `FIXTURES` (provider -> fixture name -> permission). There
 * is no global count to edit.
 *
 * HAND-OFF (Task 3.2 -> Task 3.3, PR #1117): `apps/api/src/test/fixture-provenance.ts` plus
 * `fixture-provenance.all.spec.ts` (one shared reader walking every `__fixtures__` directory) is
 * on `origin/main`. The provenance schema/reader below now come from that shared module (item
 * 321); moving the `FIXTURES` rows, the raw-capture hash rows and the e-mail scan below into it,
 * so that one reader remains, has NOT been done yet.
 */

// Under the mutation gate this file runs from a Stryker sandbox, whose copies of `.mjs` and `.html`
// files carry an injected `@ts-nocheck` that no committed byte has. The scan is about the COMMITTED
// bytes, so it reads them from the real directory (measured: 5 extra hits, 3 `.mjs` + 2 `.html`, all
// `@ts-nocheck`, and the dry run failed before any mutant). The directive is NOT allow-listed.
const SOURCES_DIR = __dirname.replace(/[/\\]\.stryker-tmp[/\\]sandbox-[^/\\]+/, '')
const ROOT = join(SOURCES_DIR, '__fixtures__')
// Evidence, not fixtures: kept outside __fixtures__ so the shared walk does not count it as a provider.
// The root is `__raw-captures__` itself (`phase3-common.md`: `__raw-captures__/<task>/`), so a later
// task's capture directory is scanned without editing this file.
const RAW_ROOT = join(SOURCES_DIR, '__raw-captures__')

type Permission =
  'PUBLIC_API_DOCUMENTED' | 'PUBLIC_FEED' | 'UNCLEAR' | 'PROHIBITED' | 'KEY_REQUIRED'

const FIXTURES: Record<string, Record<string, Permission>> = {
  remoteok: { feed: 'PUBLIC_API_DOCUMENTED' },
  remotive: { 'software-dev': 'UNCLEAR' },
  himalayas: {
    'browse-page1': 'PUBLIC_API_DOCUMENTED',
    'browse-page2': 'PUBLIC_API_DOCUMENTED',
    'search-page1': 'PUBLIC_API_DOCUMENTED',
  },
  jobicy: { 'seeded-page1': 'PUBLIC_API_DOCUMENTED', 'seeded-page2': 'PUBLIC_API_DOCUMENTED' },
  arbeitnow: { 'page-1': 'PUBLIC_API_DOCUMENTED', 'empty-page': 'PUBLIC_API_DOCUMENTED' },
  jobgether: {
    'page-1': 'UNCLEAR',
    'page-10': 'UNCLEAR',
    'no-results': 'UNCLEAR',
    'deprecated-path': 'UNCLEAR',
  },
  'hn-hiring': {
    search: 'UNCLEAR',
    'thread-2026-10': 'UNCLEAR',
    'thread-2026-09': 'UNCLEAR',
    'thread-2019-05': 'UNCLEAR',
  },
}

/** Fixtures whose raw capture is still committed: the raw bytes must hash to `rawSha256`. */
const RAW_CAPTURES: Array<[provider: string, name: string, rawFile: string]> = [
  ['arbeitnow', 'empty-page', 'an-p100.raw'],
  ['jobgether', 'page-1', 'jg-p1.raw'],
  ['jobgether', 'page-10', 'jg-p10.raw'],
  ['jobgether', 'no-results', 'jg-none.raw'],
  ['jobgether', 'deprecated-path', 'jg-depr.raw'],
]

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

// The shared reader's schema is deliberately loose (item 321: one `provenanceSchema`), so this
// suite keeps its stricter local rule — ISO instants with milliseconds — as an assertion on top.
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const provenanceOf = (provider: string, name: string) => {
  const p = readProvenance(provider, `${name}.provenance.json`)
  expect(p.fetchedAt).toMatch(ISO_MS)
  expect(p.termsCheckedAt).toMatch(ISO_MS)
  return p
}

const fixtures = Object.entries(FIXTURES).flatMap(([provider, names]) =>
  Object.keys(names).map((name) => ({ provider, name })),
)

describe('fixture provenance', () => {
  it.each(Object.entries(FIXTURES))(
    '%s: the committed fixtures are exactly the ones in the table',
    (provider, names) => {
      const onDisk = readdirSync(join(ROOT, provider))
        .filter((f) => f.endsWith('.json') && !f.endsWith('.provenance.json'))
        .map((f) => f.slice(0, -'.json'.length))
      expect(onDisk.sort()).toEqual(Object.keys(names).sort())
    },
  )

  it.each(fixtures.map((f) => [`${f.provider}/${f.name}`, f] as const))(
    '%s has a provenance file of exactly the contract shape whose fileSha256 matches the committed bytes',
    (_label, { provider, name }) => {
      const provenance = provenanceOf(provider, name)
      const committed = readFileSync(join(ROOT, provider, `${name}.json`))
      expect(sha256(committed)).toBe(provenance.fileSha256)
      expect(provenance.rawSha256).not.toBe(provenance.fileSha256)
      expect(provenance.trimmedBy).not.toMatch(/head -c/)
      expect(provenance.httpStatus).toBe(200)
    },
  )

  it.each(fixtures.map((f) => [`${f.provider}/${f.name}`, f] as const))(
    '%s records the permission the table states',
    (_label, { provider, name }) => {
      expect(provenanceOf(provider, name).permission).toBe(FIXTURES[provider]?.[name])
    },
  )

  it.each(RAW_CAPTURES)(
    '%s/%s: the committed raw capture %s hashes to the recorded rawSha256',
    (provider, name, rawFile) => {
      const raw = readFileSync(join(RAW_ROOT, '3.2', rawFile))
      const bytes = rawFile.endsWith('.gz') ? gunzipSync(raw) : raw
      expect(sha256(bytes)).toBe(provenanceOf(provider, name).rawSha256)
    },
  )

  it('keeps the terms page byte for byte beside the one committed Working Nomads capture', () => {
    // Until task sources-04 the terms page was the ONLY artifact here, because no capture was
    // permitted. The owner's 2026-11-16 ACCEPT_RISK decision permitted one plain GET, so the
    // exposed-jobs payload now sits beside it; the terms page is still committed unmodified.
    const dir = join(ROOT, 'workingnomads')
    expect(readdirSync(dir).sort()).toEqual([
      'exposed-jobs.json',
      'exposed-jobs.provenance.json',
      'terms.html.provenance.json',
      'terms.html.txt',
    ])
    const p = provenanceOf('workingnomads', 'terms.html')
    const digest = sha256(readFileSync(join(dir, 'terms.html.txt')))
    expect(p.fileSha256).toBe(digest)
    expect(p.rawSha256).toBe(digest)
    expect(p.permission).toBe('UNCLEAR')
  })
})

/**
 * EVERY `@`-EQUIVALENT TOKEN in the files under `sources/__fixtures__/` and `sources/__raw-captures__/`
 * (raw captures and scripts included, `.gz` decompressed) is reported as a HIT and must be allow-listed
 * by file, by value and by REASON in `ALLOWED_HITS`, or be the redaction placeholder.
 *
 * The scan is by TOKEN, not by address grammar, because grammar-guessing failed: it was widened for
 * seven review rounds (literal, `[at]`, `(at)`, entities) and still missed two named individuals'
 * addresses written `name%40domain` inside a tracking URL (PR #1120). Tokens: `@`, `%40`, `%2540`,
 * `&#0*64;`, `&#x0*40;`, `&commat;`, `@`. The text around the token is reported with it. The
 * bracket and paren forms `[at]` / `(at)` (spaces allowed, `(dot)` / `[dot]` between labels) carry no
 * such token, so they keep their own rule.
 *
 * PAIRED TESTS, edit both together: "finds no hit except ..." alone stays green if the regex is dead
 * (nothing is found, so nothing offends); "every allow-listed file ... carries exactly the hits listed"
 * is what fails then, because it requires the allow-listed hits to be FOUND.
 *
 * WHAT THIS MEASURES: addresses, NOT names. A green scan is not "no personal data": a named person
 * beside an allow-listed role mailbox (e.g. the managing director in an Impressum block) is personal
 * data this instrument never looks for.
 *
 * PROFILE LINKS have their own zero-tolerance test below (no allow-list), decode-first rather than a
 * list of slash spellings. It looks for `linkedin.com/in/` only: a `/pub/` profile path and the
 * `lnkd.in` short domain are OUT OF SCOPE (none in the corpus), as is any other social network.
 * PHONE NUMBERS are NOT scanned: none exist in the remaining files, a phone pattern is far
 * noisier than a profile path, and a guard with no subject is decoration; the four mobile
 * numbers found earlier left with the deleted
 * Arbeitnow page captures.
 *
 * THE PROFILE DECODER DOES NOT SEE (none is in the tree; stated, not chased): a fifth layer of
 * escaping (the ceiling is four rounds); `%u002F`; `\u{2F}`; octal escapes; a fullwidth solidus;
 * base64; and markup or zero-width characters splitting the host or the path.
 *
 * PSEUDONYMISED, NOT ANONYMISED: the account names in the hn-hiring thread fixtures were replaced by
 * `hnuserNN` so that no real account name is committed. The item ids (`id`, `parent_id`, `story_id`) are
 * kept on purpose, because the tests key on them, and `news.ycombinator.com/item?id=<id>` still shows the
 * original account to anyone who follows it. Nothing here claims otherwise.
 *
 * ALSO NOT LOOKED FOR: first names that sit beside a redacted link (a poster signing off with a first
 * name), and the role address in the HN fixture, which is allow-listed above, not absent.
 *
 * NOT COVERED (a scan that reads nothing passes like one that finds nothing, so the limits are stated):
 * the spelled-out form `x at y dot z` (none exists in the tree today); any compression but `.gz` (a
 * `.br` or `.zst` capture would pass unseen; none exists); personal names in free text (item 332g:
 * the scan reads addresses and profile links, not names — a named person beside an allow-listed
 * role mailbox stays unscanned); Cloudflare `data-cfemail` tokens (item 335: XOR-obfuscated hex
 * with no literal `@`, so the token scan is blind to them — two sit in the Arbeitnow terms page
 * and decode to a role mailbox); and every directory outside the two roots,
 * e.g. `job-sourcing/__fixtures__` and `meeting-recorder/__fixtures__` (grepped by hand for literal
 * addresses, found clean).
 *
 * THE TOKEN LIST IS A DENYLIST OF ENCODINGS: it fails closed on a new occurrence of a listed token,
 * not on a new encoding. Probed and NOT matched, none in the tree today: `%252540`; `&#64` and `&#x40`
 * without the semicolon; `&amp;#64;` (the most plausible: double-escaping already occurs in this
 * corpus as `&amp;amp;`); `\x40`; `\u{40}`; fullwidth and small commercial-at; `{at}`; uppercase
 * `AT` as a word.
 */
const TOKEN = String.raw`(?:@|%40|%2540|&#0*64;|&#x0*40;|&commat;|\\u0040)`
const AT = String.raw`(?:\s*(?:\[at\]|\(at\))\s*)`
const DOT = String.raw`(?:\.|\s*(?:\[dot\]|\(dot\))\s*)`
const LABEL = String.raw`[A-Za-z0-9-]+`
const TOKEN_HIT = String.raw`[A-Za-z0-9._%+-]*${TOKEN}[A-Za-z0-9.-]*`
const OBFUSCATED_HIT = String.raw`[A-Za-z0-9._%+-]+${AT}${LABEL}(?:${DOT}${LABEL})*`
const HIT = new RegExp(`${TOKEN_HIT}|${OBFUSCATED_HIT}`, 'gi')
// The WHOLE placeholder, local part included: only the parser's `redacted@example.invalid`. A real
// local part on the reserved domain is NOT a placeholder: `Jane.Tan%40example.invalid` is the defect
// this scan exists to catch. (A second form, a run of x characters before `%40example.invalid`, was the
// Safelinks redaction in the deleted Arbeitnow capture; no committed file has it, so it is not accepted:
// a guard branch with no subject only widens what the scan lets through.)
const isPlaceholder = (hit: string) => /^redacted@example\.invalid$/i.test(hit)

const ALLOWED_HITS: Array<{ file: string; reason: string; hits: string[] }> = [
  {
    file: 'findwork/jobs-smoke.json',
    reason:
      "two third-party employers' anti-phishing notices naming their mail DOMAINS, no mailbox (Maven Clinic as text; Airbnb as a bare @ before a linked domain)",
    hits: ['@mavenclinic.com', '@'],
  },
  {
    file: 'web3career/api-v1-smoke.json',
    reason:
      "a third-party employer's anti-phishing notice naming its mail domain as a bare @ before bold markup (Tether), no mailbox",
    hits: ['@'],
  },
  {
    file: 'workingnomads/terms.html.txt',
    reason:
      'the published role mailboxes of a third-party terms page, kept as evidence of a verdict',
    hits: ['hello@workingnomads.com', 'report@workingnomads.com'],
  },
  {
    file: 'workingnomads/terms.html.txt',
    reason: 'a CSS @media rule in the committed page',
    hits: ['@media'],
  },
  ...['job-engineering-manager.html.txt', 'job-security-engineer.html.txt'].flatMap((page) => [
    {
      file: `nextleveljobs/${page}`,
      reason: 'the JSON-LD keywords of the JobPosting the adapter reads',
      hits: ['@context', '@type'],
    },
    {
      file: `nextleveljobs/${page}`,
      reason:
        "a third-party employer's anti-phishing notice naming its two mail DOMAINS, no mailbox",
      hits: ['@cohere.com', '@cw.cohere'],
    },
    {
      file: `nextleveljobs/${page}`,
      reason:
        'the redaction placeholder behind a double-escaped `\\u003e` in the page payload: the scan decodes one escape level, so the token keeps `u003e`',
      hits: ['u003eredacted@example.invalid'],
    },
  ]),
  {
    file: 'relocateme/job-senior-manager-data-engineering-machine-learning-10310.jsonld.html.txt',
    reason: 'the JSON-LD keywords of the JobPosting the adapter reads',
    hits: ['@context', '@id', '@type'],
  },
  ...[
    'jobspresso/job-jr-ui-developer.jsonld.html.txt',
    'reactjobs/job-frontend-developer-typescript-react.jsonld.html.txt',
    'remotefirstjobs/job-director-performance-acceleration-emea-888098.jsonld.html.txt',
    'remoteio/job-senior-software-engineer-partner-integrations-at-airbnb.jsonld.html.txt',
  ].map((file) => ({
    file,
    reason: 'the JSON-LD keywords of the JobPosting the adapter reads',
    hits: ['@context', '@type'],
  })),
  ...[
    'thehub/job-people-operations-specialist.jsonld.html.txt',
    'thehub/job-sar-annotation-consultant.jsonld.html.txt',
    'justjoin/job-fullstack-developer-java-angular.jsonld.html.txt',
    'landingjobs/job-application-integration-consultant.jsonld.html.txt',
    'landingjobs/job-aws-cloud-solutions-architect.jsonld.html.txt',
  ].map((file) => ({
    file,
    reason: 'the JSON-LD keywords of the JobPosting the adapter reads',
    hits: ['@context', '@type'],
  })),
  {
    file: 'larajobs/job-webreinvent-full-stack-laravel-developer.jsonld.html.txt',
    reason: 'the JSON-LD keywords of the JobPosting the adapter reads, and of the page breadcrumbs',
    hits: ['@context', '@type'],
  },
  ...[
    'larajobs/job-laravel-technical-support-engineer.visible.html.txt',
    'larajobs/job-recro-principal-engineer.visible.html.txt',
  ].map((file) => ({
    file,
    reason:
      'the JSON-LD keywords of the BreadcrumbList on a page without a JobPosting (the visible-field fallback reads it)',
    hits: ['@context', '@type'],
  })),
  {
    file: 'nextleveljobs/job-security-engineer.html.txt',
    reason: 'an opaque `data-p` attribute value of an embedded widget, no address',
    hits: ['%.@'],
  },
  {
    file: 'trim-nextleveljobs-captures.py',
    reason: 'the e-mail regular expression of the redaction script itself',
    hits: ['+@'],
  },
  {
    file: 'dice/job-detail.trimmed.html.txt',
    reason: 'the JSON-LD keywords of the JobPosting the adapter reads',
    hits: ['@context', '@type'],
  },
  {
    file: 'dice/jobs-listing.trimmed.html.txt',
    reason:
      'Tailwind container-query variants (`@xl/...`) in class names, and a React flight reference (`$@8e`), no address',
    hits: ['@3xl', '@5xl', '@8e', '@xl'],
  },
  {
    file: 'nofluff/job-detail.trimmed.html.txt',
    reason: 'the JSON-LD keywords of the JobPosting the adapter reads',
    hits: ['@context', '@graph', '@type'],
  },
  {
    file: 'trim-dice-nofluff-captures.py',
    reason: 'the e-mail regular expression of the redaction script itself',
    hits: ['+@'],
  },
  {
    file: 'wwr/unknown-category.challenge-403.html.txt',
    reason: 'a CSS @media rule in a committed challenge page',
    hits: ['@media'],
  },
  {
    file: 'hn-hiring/thread-2026-10.json',
    reason: "an employer's contact line in a job post, obfuscated by the poster",
    hits: ['jobs[at]openeducation.foundation'],
  },
  {
    file: 'remotive/software-dev.json',
    reason: "Remotive's own contact for API questions, quoted in its feed",
    hits: ['hello(at)remotive(dot)io'],
  },
  {
    file: 'jobicy/seeded-page1.json',
    reason:
      'a domain naming where recruiter mail comes from ("an @banyansoftware.com address"): no local part',
    hits: ['@banyansoftware.com'],
  },
  {
    file: 'greenhouse/airbnb-board.json',
    reason: 'a bare @ in job-board text: no local part, not an address',
    hits: ['@'],
  },
  {
    file: 'helloworld/rss.trimmed.xml',
    reason:
      "the publisher's own <webMaster> element in the channel header: a placeholder value the site left in its feed, not a person's address",
    hits: ['todo@todo.com'],
  },
  {
    file: '__raw-captures__/3.2/README.md',
    reason: 'the prose "HN @<handle>": a placeholder, not an address',
    hits: ['@'],
  },
  {
    file: 'djinni/primary-keyword-rust.truncated.provenance.json',
    reason: 'the @truncate marker of the truncation record',
    hits: ['@truncate'],
  },
  {
    file: 'wwr/category-devops.truncated.provenance.json',
    reason: 'the @truncate marker of the truncation record',
    hits: ['@truncate'],
  },
  {
    file: 'euremotejobs/jobs-feed.truncated.provenance.json',
    reason: 'the @truncate-at-channel-close marker of the truncation record',
    hits: ['@truncate-at-channel-close'],
  },
  {
    file: 'trim-rss-items.py',
    reason: 'the @truncate markers the script writes',
    hits: ['@truncate', '@truncate-at-channel-close'],
  },
  {
    file: 'jobgether/deprecated-path.provenance.json',
    reason: 'a Sunset header value (@ + unix time), a date and not an address',
    hits: ['@1787875200'],
  },
  {
    file: '__raw-captures__/3.2/jg-depr.hdr',
    reason: 'a Sunset header value (@ + unix time), a date and not an address',
    hits: ['@1787875200'],
  },
  {
    file: 'trim-captures-3.2.mjs',
    reason: 'a Sunset header value (@ + unix time) and the regex source of the redaction',
    hits: ['+@', '@1787875200'],
  },
  {
    file: 'trim-captures.mjs',
    reason: 'the regex source of the redaction',
    hits: ['+@'],
  },
  {
    file: 'personio/westwing-de.provenance.json',
    reason: 'the npm package name @rgrove/parse-xml in the trimming note: a scope, not an address',
    hits: ['@rgrove'],
  },
  {
    file: 'personio/westwing-en.provenance.json',
    reason: 'the npm package name @rgrove/parse-xml in the trimming note: a scope, not an address',
    hits: ['@rgrove'],
  },
  {
    file: 'trim-ats-b-captures.mjs',
    reason: 'the npm package name @rgrove/parse-xml, and the regex source of the redaction',
    hits: ['+@', '@rgrove'],
  },
  {
    file: 'trim-ats-a-captures.mjs',
    reason: 'the regex source of the redaction',
    hits: ['+@'],
  },
  {
    file: 'trim-keyed-captures.mjs',
    reason: 'the regex source of the redaction',
    hits: ['+@'],
  },
  {
    file: 'trim-captures-2026-11-29.mjs',
    reason: 'the regex source of the redaction',
    hits: ['+@'],
  },
  {
    file: 'trim-sources-04-captures.mjs',
    reason: 'the regex source of the redaction',
    hits: ['+@'],
  },
  {
    file: '__raw-captures__/3.2/an-terms.html',
    reason: 'Alpine.js directives (@click, @mouseenter ...) in the committed terms page',
    hits: [
      '@arbeitnow',
      '@click',
      '@click.away',
      '@close-popover-group.window',
      '@keydown.escape',
      '@mouseenter',
      '@mouseleave',
    ],
  },
]
const allowedHitsOf = (label: string) =>
  ALLOWED_HITS.filter((e) => label === e.file).flatMap((e) => e.hits)

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })
}

// DO NOT replace the derivation below with the literal '__raw-captures__/'. Deriving the prefix from
// RAW_ROOT is why narrowing RAW_ROOT to one task directory also breaks the raw-capture pin and the
// label round trip, not only the guard test; a literal would let the round trip pass under narrowing.
// A label is a path relative to `__fixtures__`, or relative to this directory when it starts with
// `__raw-captures__/`. One pair of functions, so a label and its file cannot be resolved differently.
const RAW_LABEL_PREFIX = `${basename(RAW_ROOT)}/`
const labelOf = (file: string) => relative(file.startsWith(RAW_ROOT) ? SOURCES_DIR : ROOT, file)
const pathOfLabel = (label: string) =>
  label.startsWith(RAW_LABEL_PREFIX) ? join(SOURCES_DIR, label) : join(ROOT, label)

function hitsOf(text: string): string[] {
  const hits = (text.match(HIT) ?? []).map((h) => h.replace(/\s+/g, ' ').replace(/[.-]+$/, ''))
  return [...new Set(hits)].sort()
}

function textIn(path: string): string {
  const raw = readFileSync(path)
  return (path.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8')
}

function hitsIn(path: string): string[] {
  return hitsOf(textIn(path))
}

// A personal LinkedIn profile link: `linkedin.com/in/<slug>` AFTER the delimiters are decoded. The
// earlier misses (`%40` for the at-sign, `&#x2F;` for the slash) were always an ENCODING of a delimiter,
// so this does not list slash spellings: it decodes entities (numeric with any padding, and the named
// ones), percent-escapes (as UTF-8 where they form it), `\uXXXX`, `\xXX` and JSON's `\/`, repeatedly
// (double-escaping occurs in this corpus), and then matches the plain text. A slug that is only x
// characters is the redaction.
//
// DECODE CEILING: at most DECODE_ROUNDS = 4 layers are peeled; a fifth is not seen (pinned by a test).
// A numeric entity WITHOUT a semicolon is read as an ASCII character, taking at most two hex or three
// decimal digits, because a slug may start with a hex digit (`&#x2Fbob`). The bound is the whole story:
// a slug that starts with a DIGIT directly after an unterminated decimal entity is misread (`&#47123` is
// taken as code point 471, where a browser would read all five digits), so that one spelling is missed. Named entities use a null-prototype map so `&constructor;` stays text.
const NAMED_ENTITIES = new Map<string, string>([
  ['sol', '/'],
  ['period', '.'],
  ['commat', '@'],
  ['amp', '&'],
])
const DECODE_ROUNDS = 4
const fromCode = (code: number, original: string) =>
  Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : original
const percentRun = (run: string) => {
  try {
    return decodeURIComponent(run)
  } catch {
    return run.replace(/%([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
  }
}
function decodeDelimiters(input: string): string {
  let text = input
  for (let round = 0; round < DECODE_ROUNDS; round += 1) {
    const next = text
      .replace(/&#x([0-9a-f]+);|&#x([0-9a-f]{1,2})/gi, (m, withSemi?: string, bare?: string) =>
        fromCode(parseInt((withSemi ?? bare) as string, 16), m),
      )
      .replace(/&#(\d+);|&#(\d{1,3})/g, (m, withSemi?: string, bare?: string) =>
        fromCode(parseInt((withSemi ?? bare) as string, 10), m),
      )
      .replace(/&([a-z]+);/gi, (m, n: string) => NAMED_ENTITIES.get(n.toLowerCase()) ?? m)
      .replace(/(?:%[0-9a-f]{2})+/gi, percentRun)
      .replace(/\\u([0-9a-f]{4})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\x([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\\//g, '/')
    if (next === text) break
    text = next
  }
  return text
}
// The slug is any Unicode letter or digit, `_`, `-` or a leftover `%`: an accented or Cyrillic slug is a
// slug (`\w` is ASCII-only and would not see it).
const SLUG = String.raw`[\p{L}\p{N}_%-]`
const PROFILE_LINK = new RegExp(String.raw`linkedin\.com/in/(?!x+(?!${SLUG}))${SLUG}+`, 'giu')
const profileLinksIn = (text: string) => decodeDelimiters(text).match(PROFILE_LINK) ?? []

describe('every @-equivalent token in the two scanned roots is the placeholder or allow-listed by reason', () => {
  const files = [...walk(ROOT), ...walk(RAW_ROOT)]
  const rel = files.map(labelOf)

  it('scans the whole tree: every provider directory, the raw captures and the scripts', () => {
    // A scanner that only saw a subset would pass the checks below too, so the scope is asserted.
    expect(rel.length).toBeGreaterThan(70)
    for (const dir of [...Object.keys(FIXTURES), 'workingnomads', '__raw-captures__/3.2']) {
      expect(rel.some((f) => f.startsWith(`${dir}/`))).toBe(true)
    }
    expect(rel).toContain('trim-captures-3.2.mjs')
    expect(rel).toContain('__raw-captures__/3.2/jg-p1.raw')
  })

  it('the scan root is __raw-captures__ itself, not one task directory under it', () => {
    // Weak on its own: a root renamed but still narrowed to one task passes this identically. The
    // listing test below is what carries the weight; this one only pins the constant's name.
    expect(basename(RAW_ROOT)).toBe('__raw-captures__')
  })

  it('every task directory under __raw-captures__ is reached by the scan', () => {
    // The property that matters, listed from the literal path without reading RAW_ROOT: a later
    // `3.4` directory the walk misses fails here.
    const taskDirs = readdirSync(join(SOURCES_DIR, '__raw-captures__'))
    expect(taskDirs).toContain('3.2')
    for (const dir of taskDirs) {
      expect(rel.some((f) => f.startsWith(`__raw-captures__/${dir}/`))).toBe(true)
    }
  })

  it.each([
    ['@', 'jane@example.com'],
    ['%40', 'jane%40example.com'],
    ['%2540', 'jane%2540example.com'],
    ['&#64;', 'jane&#64;example.com'],
    ['&#0064;', 'jane&#0064;example.com'],
    ['&#x40;', 'jane&#x40;example.com'],
    ['&#x0040;', 'jane&#x0040;example.com'],
    ['&commat;', 'jane&commat;example.com'],
    ['\\u0040', 'jane\\u0040example.com'],
    ['[at]/[dot]', 'jane [at] example[dot]com'],
    ['(at)/(dot)', 'jane(at)example(dot)com'],
  ])(
    'the hit grammar finds the %s form (positive control: drop a token and this fails)',
    (_form, text) => {
      expect(hitsOf(`mail ${text} now`)).toEqual([text])
    },
  )

  it.each([
    ['redacted@example.invalid', true],
    ['Jane.Tan%40example.invalid', false],
    ['05%7C02%7CJane.Tan%40example.invalid', false],
    ['xxxx%40example.invalid', false],
    ['jane@example.invalid', false],
    ['redacted@example.com', false],
    ['xredacted@example.invalid', false],
  ])('placeholder %s: %s', (hit, expected) => {
    expect(isPlaceholder(hit)).toBe(expected)
  })

  it('a label resolves to the file it names, in either root (the allow-list path)', () => {
    // The case that used to throw ENOENT: an allow-listed raw-capture label joined against __fixtures__.
    const raw = '__raw-captures__/3.2/robots-workingnomads.txt'
    expect(rel).toContain(raw)
    expect(pathOfLabel(raw)).toBe(join(RAW_ROOT, '3.2', 'robots-workingnomads.txt'))
    expect(() => hitsIn(pathOfLabel(raw))).not.toThrow()
    expect(pathOfLabel('workingnomads/terms.html.txt')).toBe(
      join(ROOT, 'workingnomads', 'terms.html.txt'),
    )
    for (const file of files) expect(pathOfLabel(labelOf(file))).toBe(file)
  })

  it('finds no hit except the placeholder and the allow-listed ones', () => {
    const offenders = files.flatMap((file) => {
      const name = labelOf(file)
      const allowed = new Set(allowedHitsOf(name))
      return hitsIn(file)
        .filter((h) => !isPlaceholder(h) && !allowed.has(h))
        .map((h) => `${name}: ${h}`)
    })
    expect(offenders).toEqual([])
  })

  it('every allow-listed file exists and still carries exactly the hits listed for it', () => {
    // Pairs with the test above: that one is green when the pattern is dead, this one is not.
    const labels = [...new Set(ALLOWED_HITS.map((e) => e.file))]
    for (const name of labels) {
      expect(rel).toContain(name)
      expect(hitsIn(pathOfLabel(name)).filter((h) => !isPlaceholder(h))).toEqual(
        [...new Set(allowedHitsOf(name))].sort(),
      )
    }
  })

  it.each([
    ['literal', 'see https://www.linkedin.com/in/jane-doe/ now'],
    ['JSON-escaped slash', 'see https:\\/\\/www.linkedin.com\\/in\\/jane-doe\\/ now'],
    ['hex entity', 'see https:&#x2F;&#x2F;www.linkedin.com&#x2F;in&#x2F;jane-doe now'],
    ['padded hex entity', 'see linkedin.com&#x02F;in&#x02F;jane-doe now'],
    ['decimal entity', 'see linkedin.com&#47;in&#47;jane-doe now'],
    ['padded decimal entity without semicolon', 'see linkedin.com&#047in&#047jane-doe now'],
    ['hex entity without semicolon before a hex-digit slug', 'see linkedin.com&#x2Fin&#x2Fbob now'],
    ['accented slug, plain', 'see linkedin.com/in/élodie-martin now'],
    ['accented slug, percent-encoded', 'see linkedin.com/in/%C3%A9lodie-martin now'],
    ['Cyrillic slug', 'see linkedin.com/in/иван-петров now'],
    ['accented slug that starts with x (not a redaction)', 'see linkedin.com/in/xénon-doe now'],
    ['slug that starts with x and continues in Cyrillic', 'see linkedin.com/in/xиван now'],
    ['four layers of percent-escaping', 'see linkedin.com%2525252Fin%2525252Fjane-doe now'],
    ['named entity', 'see linkedin.com&sol;in&sol;jane-doe now'],
    ['percent-encoded slash', 'see linkedin.com%2Fin%2Fjane-doe now'],
    ['double percent-encoded slash', 'see linkedin.com%252Fin%252Fjane-doe now'],
    ['encoded dot', 'see linkedin%2Ecom/in/jane-doe now'],
    ['named-entity dot', 'see linkedin&period;com/in/jane-doe now'],
    ['unicode escape', 'see linkedin.com\\u002fin\\u002fjane-doe now'],
    ['double-escaped entity', 'see linkedin.com&amp;#x2F;in&amp;#x2F;jane-doe now'],
  ])('the profile-link check finds a planted %s link (control)', (_form, text) => {
    expect(profileLinksIn(text)).toHaveLength(1)
  })

  it.each([
    ['linkedin.com/in/xénon-doe', 'linkedin.com/in/xénon-doe'],
    ['linkedin.com/in/xиван', 'linkedin.com/in/xиван'],
    ['linkedin.com/in/jane%zzdoe', 'linkedin.com/in/jane%zzdoe'],
    ['linkedin.com/in/%C3%A9lodie', 'linkedin.com/in/élodie'],
  ])(
    'the profile link %s is reported whole as %s (pins the slug class and the redaction lookahead)',
    (text, whole) => {
      expect(profileLinksIn(`see ${text} now`)).toEqual([whole])
    },
  )

  it('a non-entity word between & and ; decodes to itself (no prototype lookup)', () => {
    const text = 'a &constructor; b &toString; c &__proto__; d &hasOwnProperty; e'
    expect(decodeDelimiters(text)).toBe(text)
  })

  it('the decode ceiling is four layers: a fifth is NOT seen (the header states it)', () => {
    expect(profileLinksIn('see linkedin.com%252525252Fin%252525252Fjane-doe now')).toEqual([])
  })

  it.each([
    'see linkedin.com/in/xxxxxxxxxx/ now',
    'see linkedin.com&#x2F;in&#x2F;xxxxxxxxxx now',
    'see linkedin.com/company/arbeitnow now',
  ])('the profile-link check ignores a redacted or company link (%s)', (text) => {
    expect(profileLinksIn(text)).toEqual([])
  })

  it('no personal LinkedIn profile link in either scanned root (no allow-list)', () => {
    const offenders = files.flatMap((file) =>
      profileLinksIn(textIn(file)).map((m) => `${labelOf(file)}: ${m}`),
    )
    expect(offenders).toEqual([])
  })

  it("the raw captures that hold other people's personal data are not committed", () => {
    // Hacker News threads (462 commenters' e-mail addresses) and the two Arbeitnow pages (recruiters'
    // LinkedIn links and mobile numbers, which no e-mail scan looks for). Any task directory under
    // __raw-captures__, not only 3.2. The controls prove the pattern can match the label shape the walk
    // produces, so an empty result is not an instrument that cannot see.
    const personal = /^__raw-captures__\/[^/]+\/(?:hn-|an-p[12]\.raw)/
    expect(personal.test('__raw-captures__/3.2/hn-item-oct.raw')).toBe(true)
    expect(personal.test('__raw-captures__/3.2/an-p1.raw.gz')).toBe(true)
    expect(personal.test('__raw-captures__/3.2/an-p2.raw')).toBe(true)
    expect(personal.test('__raw-captures__/3.2/an-p100.raw')).toBe(false)
    expect(rel.filter((f) => personal.test(f))).toEqual([])
  })
})

/**
 * A source can be PERMITTED and still BLOCKED: Arbeitnow's permission was PUBLIC_API_DOCUMENTED while
 * its page did not fit the byte cap (now lifted by a declared per-source cap; the manifest spec
 * flips the constant back to prove the derivation). Task 3.7 must not read readiness from `permission` alone, and
 * this table is what proves the two are different things: it compares what `permission` ALONE
 * would imply with what each source's own status constant says, and names the disagreement.
 */
const permissionImpliesReady = (permission: Permission) =>
  permission === 'PUBLIC_API_DOCUMENTED' || permission === 'PUBLIC_FEED'

const STATUSES: Array<[provider: string, name: string, blocked: boolean]> = [
  ['arbeitnow', 'page-1', ARBEITNOW_SOURCE_STATUS.blocked],
  ['jobgether', 'page-1', JOBGETHER_SOURCE_STATUS.blocked],
  ['hn-hiring', 'search', HN_SOURCE_STATUS.blocked],
  ['remotive', 'software-dev', REMOTIVE_SOURCE_STATUS.blocked],
  ['workingnomads', 'terms.html', WORKINGNOMADS_SOURCE_STATUS.blocked],
]

describe('readiness is not derivable from permission alone', () => {
  it('every Task 3.2 source and Remotive is blocked, except Arbeitnow (permitted) and the four the owner decided on', () => {
    // HN, Remotive, Jobgether and Working Nomads are NOT permitted: their provenance still says
    // UNCLEAR. They are unblocked by an owner decision (ACCEPT_RISK) - 2026-10-24 for the first
    // three, 2026-11-16 for Working Nomads - which the manifest requires for exactly that.
    expect(STATUSES.filter(([, , blocked]) => !blocked).map(([provider]) => provider)).toEqual([
      'arbeitnow',
      'jobgether',
      'hn-hiring',
      'remotive',
      'workingnomads',
    ])
  })

  it('no source is both permitted by its provenance and blocked any more (Arbeitnow was the one)', () => {
    const permittedButBlocked = STATUSES.filter(([provider, name, blocked]) => {
      const permission = provenanceOf(provider, name).permission
      return permissionImpliesReady(permission) && blocked
    }).map(([provider]) => provider)
    expect(permittedButBlocked).toEqual([])
  })

  it('permissionImpliesReady itself: only the two permitted values', () => {
    expect(
      (
        ['PUBLIC_API_DOCUMENTED', 'PUBLIC_FEED', 'UNCLEAR', 'PROHIBITED', 'KEY_REQUIRED'] as const
      ).map(permissionImpliesReady),
    ).toEqual([true, true, false, false, false])
  })
})
