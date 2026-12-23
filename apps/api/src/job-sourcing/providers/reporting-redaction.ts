/**
 * The one place that takes credentials out of a URL or a text before it is stored or logged.
 * The name keeps the `*redact*` glob of the owner-verdict zones: do not rename it out of that.
 */

/** The redaction placeholder. Asserted BY NAME in tests, so both halves of "the key is gone and
 * something marks where it was" are checkable. */
export const REDACTED = '[REDACTED]'

/**
 * The query parameters whose VALUES are safe to report. An allowlist, not a denylist of
 * `token|key|secret`: the names a credential travels under are per provider and unknowable from
 * here, while the names that are genuinely boring are few and shared. Across 25 adapters a
 * denylist is a list of the leaks we happened to think of.
 *
 * EXPORTED so the tests can iterate it. Unexported, each of these thirty literals was a mutant no
 * assertion could reach: mutate `'per_page'` to `''` and nothing fails, because no test named
 * `per_page`. Thirty surviving mutants is the gate telling us the data was untested, not that the
 * gate was wrong — `reporting-provider.spec.ts` now drives both halves (every key keeps its value,
 * and a key NOT in the set loses it) off this export.
 */
export const REPORTABLE_QUERY_KEYS: ReadonlySet<string> = new Set([
  'page',
  'per_page',
  'pagesize',
  'page_size',
  'limit',
  'offset',
  'start',
  'cursor',
  'after',
  'before',
  'q',
  'query',
  'search',
  'keywords',
  'sort',
  'order',
  'direction',
  'from',
  'to',
  'since',
  'until',
  'date',
  'updated_at',
  'location',
  'category',
  'remote',
  'format',
  'lang',
  'locale',
  'version',
  'v',
])

/**
 * THE INPUT BOUND, and why redaction needs one at all.
 *
 * Redaction runs on text DERIVED FROM UPSTREAM RESPONSES — a provider's error body, a refused
 * item's JSON — so its input length is chosen by the provider, not by us. The byte cap and the
 * page cap do not help: redaction happens after the bytes are already in hand.
 *
 * Every consumer in `reporting-provider.ts` then truncates to `MAX_SAMPLE_CHARS` (200) or 500, so text
 * beyond this bound can never reach a report. Bounding the INPUT is therefore free, and it is the layer
 * that holds even if a future regex here is accidentally superlinear again.
 */
/**
 * 64 KiB — a DECISION, not an inheritance. It was briefly 1 MiB, which was wrong twice over: it
 * was chosen to make a timing test convenient, and it was raised 128× in the same change that
 * introduced a new quadratic regex behind it.
 *
 * Why 64 KiB: the largest thing this module ever EMITS is 500 characters (a request report's
 * message) or 200 (a sample), so 64 KiB is ~128× the biggest consumer — generous enough that a
 * verbose but legitimate provider error body or job posting is still redacted and sampled, while a
 * field above it is an anomaly rather than routine. It also sits three orders of magnitude below
 * the page byte cap (2 MiB), so "too long to redact" cannot be reached by a normal page.
 *
 * Why not larger: a 1 MiB error message in a report is its own problem independent of redaction
 * cost — it is telemetry nobody reads, stored per request.
 *
 * Why not smaller (16 KiB was considered): an oversized field is DROPPED, so the bound is also the
 * point at which we stop being able to diagnose a bad item at all. 16 KiB is within reach of one
 * verbose job posting, and losing the sample for exactly the items most worth inspecting is a poor
 * trade now that every pass behind this bound is linear.
 */
export const MAX_REDACTION_INPUT_CHARS = 65_536

/**
 * What a field becomes when it is too long to redact. A MARKER, not a truncation.
 *
 * THE PRINCIPLE THIS ENCODES: a bound that cannot be satisfied DROPS the field; it never emits a
 * partially-redacted one. Three bypasses in the first attempt at bounding this code all failed the
 * same way — open. `text.slice(0, bound)` before redaction can cut a registered secret in half,
 * and the surviving PREFIX matches no registered form, so it is emitted; a `{1,256}` quantifier
 * stops matching a 300-character password entirely, so the whole credential is emitted; a
 * `{4,1024}` token cap redacts the first 1024 characters and emits the tail. In each case the
 * input that defeats the bound is the input an attacker chooses.
 */
export const DROPPED_TOO_LONG = `${REDACTED} (field dropped: too long to redact)`

/**
 * `Basic`/`Bearer` and friends, wherever they appear — a header echoed into an error message is
 * the shape this catches. Structural: it does not need the credential to be registered.
 *
 * The token class admits `[` and `]` so that a token ALREADY half-replaced by the registered-secret
 * pass (`Basic [REDACTED]Omh1bnRlcjI=`, when `bob` is registered and its base64 prefix matched) is
 * still recognised as one token and removed whole. Registered secrets now run first — see
 * `redactSecrets` — so this is the normal case, not an edge one.
 *
 * ANY CASING, AND A SEPARATOR (backlog 332, sub-item d; PR #1679 review). The scheme names match
 * case-INSENSITIVELY: `bearer <secret>` / `token=<secret>` in lower-case free text is a credential,
 * so English prose ("a token from the board", "basic support") is rewritten too — redaction wins
 * over prose fidelity. A value that is EXACTLY a marker an earlier pass left (`token=[REDACTED]` or
 * `Token: Bearer [REDACTED]`, then punctuation, whitespace or the end) is skipped as a whole — the
 * lookahead sits before the optional scheme word, so the scheme word itself is never taken for the
 * token instead (a bounded, fixed-length check) — so a URL's redacted query value does not
 * swallow the `.` / `]` after it; a marker glued to a token tail (`[REDACTED]Omh1…`) still goes
 * whole. The separator is either
 * whitespace or a `:` / `=` with optional spaces around it, so the `Bearer: x` and `Token=x`
 * shapes are caught; it is MANDATORY, so `Basically` and `Tokenization` are never candidates. A
 * whitespace-only separator is written back as one space (`Bearer    x` reads `Bearer [REDACTED]`),
 * a `:` / `=` one verbatim.
 *
 * WHY THIS ONE IS LINEAR and may stay a regex, unlike the three that were replaced. It is NOT the
 * «class»`+` followed by a delimiter shape: the quantified class is the LAST element, with nothing
 * after it to fail and force a retry, so once the class stops the match either succeeded or is
 * abandoned. Before it, the separator alternation is bounded by the whitespace run after the
 * scheme name: each branch either consumes that run (and at most one `:` / `=`) or fails, and
 * backing off a whitespace character only exposes another that the token class cannot accept —
 * one failed step per character, not a rescan. `=` is in both the separator and the token class,
 * but the separator takes at most ONE, so a run of `=` after `Token` is matched once, by the token
 * class, rather than split in every way. And starts are anchored by a literal alternation
 * (`Basic|Bearer|Token|ApiKey`) behind `\b`, so almost no position is even a candidate. The
 * timing cases in the spec run each hostile shape at `MAX_REDACTION_INPUT_CHARS`.
 *
 * The upper bound was deliberately REMOVED: `{4,1024}` redacted a long token's first 1024
 * characters and emitted the tail. Since the pattern is linear without a cap, the cap was pure
 * downside — it bought nothing and opened a bypass.
 */
const AUTH_SCHEME_RE =
  /\b(Basic|Bearer|Token|ApiKey)(\s*[:=]\s*|\s+)(?!(?:(?:Basic|Bearer|Token|ApiKey)\s+)?\[REDACTED\](?:[^A-Za-z0-9+/=_~-]|$))((?:Basic|Bearer|Token|ApiKey)\s+)?([A-Za-z0-9+/=._~[\]-]{4,})/gi

/*
 * SCHEME-WORD SKIP, shared by all three structural regexes. A value may itself start with a scheme
 * word (`X-Auth-Token: Bearer <jwt>`, `Token=Bearer <x>`). Without the optional
 * `(?:Basic|Bearer|Token|ApiKey)\s+` group the value class takes the scheme word as the
 * credential, redacts it, and the real credential after it is emitted in clear. The group is a
 * literal alternation followed by whitespace the value class cannot accept, so it adds a bounded
 * number of steps per candidate start, not a rescan.
 */

/**
 * `Authorization:` / `Proxy-Authorization:` with ANY casing of the header name and the scheme —
 * the one place a lower-case `bearer` is certainly a credential, so the case-sensitive
 * `AUTH_SCHEME_RE` does not lose `authorization: bearer <jwt>`. Same lookbehind and same last-
 * element value as `HEADER_TOKEN_RE` below, so linear for the same reasons.
 */
const AUTHORIZATION_HEADER_RE =
  /(?<![\w-])((?:proxy-)?authorization)(\s*[:=]\s*)((?:basic|bearer|token|apikey)\s+)?([A-Za-z0-9+/=._~[\]-]{4,})/gi

/**
 * An `X-…-Token` header written as `name: value` or `name=value` — the shape an echoed request
 * header takes, and one `AUTH_SCHEME_RE` misses whenever the name is in lower case
 * (`x-auth-token: v`, as many clients log it). Case-INsensitive, because a header name is.
 *
 * LINEAR BY THE LOOKBEHIND. Without `(?<![\w-])` every `x-` inside a run like `x-x-x-…` is a start,
 * and each scans to the end of the run: quadratic, the defect this file has had twice. With it,
 * a run of name characters has exactly ONE candidate start (its first character), the name class
 * scans the run once, and backing off to find `token` costs at most the run again. The value is
 * the last element, as in `AUTH_SCHEME_RE`.
 */
const HEADER_TOKEN_RE =
  /(?<![\w-])(x-[a-z0-9-]*token)(\s*[:=]\s*)((?:basic|bearer|token|apikey)\s+)?([A-Za-z0-9+/=._~[\]-]{4,})/gi

/** `name<sep>[scheme ]` kept, the credential replaced: the shape all three passes write back. */
const keepNameRedactValue = (_m: string, name: string, sep: string, scheme?: string): string =>
  `${name}${sep}${scheme ?? ''}${REDACTED}`

/**
 * `user:password@` wherever it appears, not only where `URL` calls it userinfo.
 *
 * Found by one of this round's own tests rather than by a reviewer:
 * `bob:hunter2@api.example.com/x?token=abc123` PARSES — as scheme `bob:` with everything else in
 * an opaque path — so `URL.username` and `URL.password` are both empty, the structural userinfo
 * strip finds nothing, and `hunter2` reaches the report through the path. Redacting the shape
 * wherever it occurs costs us the occasional `a:b@c` in a path, which is the safe direction to err
 * in.
 *
 * IT IS A HAND-WRITTEN LINEAR SCAN RATHER THAN A REGEX, after this one pattern produced two
 * separate defects in two attempts:
 *
 *  1. As `([^\s:/?#@]+):([^\s:/?#@]+)@` it was QUADRATIC. On input shaped `'a:' + 'b'.repeat(n)`
 *     — allowed characters, one colon, no `@` — the second group scans to the end and backtracks
 *     one character at a time from every start position. Measured: 119 ms at 10 KB, 2 786 ms at
 *     50 KB, 11 773 ms at 100 KB, and this text comes from the provider's own error body, after
 *     the byte cap has already been spent. A hostile feed could hang the collector.
 *  2. Capping the quantifiers to `{1,256}` made it linear and opened a BYPASS: a 300-character
 *     password produces no match at all, so the entire credential is emitted verbatim. A
 *     300-character username matched but redacted only its last 256 characters — a partial leak
 *     that reads as success, because the output did change and the full credential is absent.
 *
 * The scan has neither problem and needs no cap: one pass, each character examined once, every
 * length handled. The cost is obvious from the code rather than from a measurement — which, having
 * been surprised by this pattern twice, is the property worth paying for.
 *
 * It redacts a slightly wider shape than the regex did (`a:b:c@` becomes one marker rather than
 * matching only `b:c@`). Redacting more is the safe direction.
 */
/**
 * What ends a run of candidate userinfo characters: whitespace, or any of `/ ? #`. `:` stays INSIDE
 * the run — it is the separator that makes the run a credential.
 *
 * A SET, exported, rather than the seven-way `||` this started as. That disjunction was data
 * wearing the clothes of logic: each comparison was a mutant no assertion reached, and the gate
 * reported twenty-six survivors on the one line. Exported so the test can assert the membership
 * against an independently written list AND exercise each delimiter's effect.
 */
export const USERINFO_RUN_DELIMITERS: ReadonlySet<string> = new Set([
  ' ',
  '\t',
  '\n',
  '\r',
  '/',
  '?',
  '#',
])

function redactUserinfo(text: string): string {
  const out: string[] = []
  let copiedTo = 0
  let runStart = 0
  let runHasColon = false

  // Stryker disable next-line EqualityOperator: reading one past the end gives undefined, which matches neither '@' nor ':' and is not a run delimiter either, so the extra iteration appends nothing and the returned string is byte-identical for every input in this suite.
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '@') {
      // Stryker disable next-line ConditionalExpression,EqualityOperator: this length test is redundant given runHasColon, because runStart advances only on the two paths that also clear runHasColon (an at-sign and a delimiter), so an empty run carrying a colon is unreachable and no input can tell the two conditions apart.
      if (runHasColon && i > runStart) {
        out.push(text.slice(copiedTo, runStart), `${REDACTED}:${REDACTED}`)
        copiedTo = i
      }
      runStart = i + 1
      runHasColon = false
    } else if (ch === ':') {
      runHasColon = true
    } else if (USERINFO_RUN_DELIMITERS.has(ch ?? '')) {
      runStart = i + 1
      runHasColon = false
    }
  }
  out.push(text.slice(copiedTo))
  return out.join('')
}

/**
 * THE SHAPE THAT KEEPS PRODUCING QUADRATIC REGEXES, and the rule that replaces it.
 *
 * Three regexes in this file had the form «character class»`+` followed by a literal delimiter.
 * When the delimiter is ABSENT the class scans to the end of the input and then backtracks one
 * character per start position — quadratic, on text an attacker supplies for free. Measured:
 *
 *   `([^\s:/?#@]+):…@`      (userinfo)           11 773 ms at 100 KB of `'a:' + 'b'*n`
 *   `[a-z0-9+.-]*://…`      (this URL finder)     1 252 ms at  64 KB of `'a.'*n`
 *   `[.,;:!?]+$`            (trailing punctuation) 2 472 ms at  64 KB of `'.'*n + 'x'`
 *
 * THE RULE FOR THIS MODULE: find the delimiter with `indexOf`, then bound the walk. Linear, no
 * cap to get wrong, and the cost is legible from the code instead of from a measurement. The
 * userinfo scan above is the same move; these two are the remaining instances.
 *
 * The regexes that STAY are `AUTH_SCHEME_RE`, `AUTHORIZATION_HEADER_RE` and `HEADER_TOKEN_RE` — see the linearity note on
 * each.
 */

/** Scheme characters, as DATA so a test can cover them. `https`, `grpc+proto`, `x-my.scheme`. */
const SCHEME_CHARS: ReadonlySet<string> = new Set(
  'abcdefghijklmnopqrstuvwxyz0123456789+.-'.split(''),
)
/** A scheme must BEGIN with a letter: `1a://x` is not a URL. */
const SCHEME_FIRST_CHARS: ReadonlySet<string> = new Set('abcdefghijklmnopqrstuvwxyz'.split(''))
/**
 * The longest scheme we will walk back over. Real schemes are far shorter.
 *
 * It bounds how much preceding text can be absorbed into a URL span. A run of scheme characters
 * running into `://` is genuinely ambiguous — `qqqhttps` is a syntactically valid scheme — so there
 * is no principled split; this caps the damage at 32 characters instead of swallowing the whole
 * run, which is what the old `\b[a-z][a-z0-9+.-]*` did. Exported so the test can pin both sides.
 */
export const MAX_SCHEME_CHARS = 32
/** What ends a URL inside free text. Exported so a test can cover each one. */
export const URL_END_CHARS: ReadonlySet<string> = new Set([
  ' ',
  '\t',
  '\n',
  '\r',
  '"',
  "'",
  '<',
  '>',
  '\\',
  ')',
  ']',
  '}',
])
/** Trailing punctuation that belongs to the sentence, not to the URL. */
export const URL_TRAILING_PUNCTUATION: ReadonlySet<string> = new Set(['.', ',', ';', ':', '!', '?'])

/**
 * Every `scheme://…` span in `text`, found by a single linear pass.
 *
 * Each `://` is located with `indexOf`, the scheme is read backwards over at most
 * `MAX_SCHEME_CHARS` characters, and the body is read forwards to the first terminator. Each
 * character is examined a bounded number of times, so the whole pass is linear in the input with
 * no backtracking anywhere.
 */
function findUrlSpans(text: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = []
  let from = 0
  for (;;) {
    const sep = text.indexOf('://', from)
    if (sep === -1) return spans

    let start = sep
    while (
      // Stryker disable next-line ConditionalExpression,EqualityOperator: relaxing this bound reads text[-1], which is undefined, so SCHEME_CHARS.has('') is false and the backwards walk stops at the very same index; the guard documents the bound but cannot change where a scheme begins, so no input distinguishes the two.
      start > 0 &&
      sep - start < MAX_SCHEME_CHARS &&
      SCHEME_CHARS.has((text[start - 1] ?? '').toLowerCase())
    ) {
      start -= 1
    }
    // Trim any leading characters that cannot begin a scheme (`1a://`, `+x://`).
    // Stryker disable next-line ConditionalExpression,EqualityOperator: relaxing this bound lets the trim advance onto the separator itself, and the span test further down then rejects that span anyway, producing the identical result; both forms refuse a separator with no scheme letter before it.
    while (start < sep && !SCHEME_FIRST_CHARS.has((text[start] ?? '').toLowerCase())) {
      start += 1
    }

    // Stryker disable next-line StringLiteral: emptying this literal makes end start at the separator rather than after it, and the forward walk then crosses those same three characters because a colon and a slash are not terminators, so it halts at the identical index.
    let end = sep + '://'.length
    // Stryker disable next-line EqualityOperator: relaxing this bound reads one past the end, where the character is undefined and therefore not a terminator, and the resulting span is sliced against the string length anyway, so a one-too-far end yields the identical substring.
    while (end < text.length && !URL_END_CHARS.has(text[end] ?? '')) {
      end += 1
    }
    // Trailing sentence punctuation is not part of the URL. A loop, not `/[.,;:!?]+$/` — that
    // regex was the third quadratic instance in this file.
    // Stryker disable next-line ConditionalExpression,EqualityOperator: this lower bound is never approached, because the forward walk leaves end at least three characters past the separator and a slash is not trailing punctuation, so the trim always halts well above it and no input can reach the boundary itself.
    while (end > sep && URL_TRAILING_PUNCTUATION.has(text[end - 1] ?? '')) {
      end -= 1
    }

    // No scheme letter at all means this `://` is not a URL; skip past it rather than report one.
    if (start < sep) spans.push({ start, end })
    // Stryker disable next-line ArithmeticOperator,StringLiteral: this floor is never the larger operand, because end is always at least three characters past the separator by the walks above, so lowering the floor leaves the maximum unchanged and the scan resumes at the identical index.
    from = Math.max(end, sep + '://'.length)
  }
}

/**
 * Every written form the same secret can arrive in.
 *
 * Exact string matching was the whole of this function, and it only ever worked for the one shape
 * the tests used — an alphanumeric literal. Measured on a registered secret `ab/cd+ef=gh&ij k`:
 * reported as `?api_key=ab%2Fcd%2Bef%3Dgh%26ij%20k` through `encodeURIComponent` and as
 * `...%26ij+k` through `URLSearchParams`, both entirely unredacted; a percent-encoded unicode key
 * likewise. Any adapter that builds a URL the normal way leaks a secret containing `/ + = & space`
 * or any non-ASCII character.
 */
function secretForms(secret: string): string[] {
  const forms = new Set<string>([secret])
  forms.add(encodeURIComponent(secret))
  forms.add(encodeURI(secret))
  // `URLSearchParams` is form-encoding, not percent-encoding: a space becomes `+`, which
  // `encodeURIComponent` never produces. Both reach a report.
  forms.add(new URLSearchParams([['v', secret]]).toString().slice('v='.length))
  // Stryker disable next-line StringLiteral: emptying the input encoding changes nothing, because Node's Buffer.from falls back to utf8 for an unrecognised encoding name rather than throwing — measured directly, the resulting base64 is byte-identical.
  forms.add(Buffer.from(secret, 'utf8').toString('base64'))
  // Stryker disable next-line StringLiteral: same fallback as the line above — an unrecognised input encoding silently becomes utf8, so the base64url form produced is unchanged.
  forms.add(Buffer.from(secret, 'utf8').toString('base64url'))
  // A one-character form would redact the whole string and say nothing.
  return [...forms].filter((f) => f.length >= MIN_REDACTABLE_SECRET_CHARS)
}

/**
 * The shortest secret this redactor can represent. A shorter one has no usable form (see the filter
 * in `secretForms`), so it would be reported VERBATIM while the report claims to be redacted.
 * Exported so that whoever REGISTERS a secret (`withSecrets`) refuses one below it, loudly, at the
 * place the filter lives - and so a floor set elsewhere (the env boundary's) can be asserted not to
 * have drifted beneath it.
 */
export const MIN_REDACTABLE_SECRET_CHARS = 2

/**
 * Replace every known secret, in every form it can be written in, with `REDACTED`. Longest first.
 *
 * Longest-first matters: an API key and a prefix of it can both be registered (a key and its
 * account id share a prefix in several of phase 3's providers), and replacing the short one first
 * would leave the tail of the long one in the string.
 *
 * This is the SECRET-MATCHING half. It can only redact what was registered, which is why
 * `redactUrl` runs a structural pass first — "credential-free by construction" cannot rest on a
 * list the adapter author remembered to fill in.
 */
function redactRegisteredSecrets(text: string, secrets: readonly string[]): string {
  let out = text
  // LONGEST FIRST: an API key and a prefix of it can both be registered, and replacing the short
  // one first would leave the tail of the long one standing.
  const usable = [...new Set(secrets.flatMap(secretForms))].sort((a, b) => b.length - a.length)
  for (const form of usable) {
    out = out.split(form).join(REDACTED)
  }
  return out
}

/** The structural passes: shapes that are credentials whether or not anyone registered them. */
function redactStructural(text: string): string {
  return redactUserinfo(
    text
      .replace(HEADER_TOKEN_RE, keepNameRedactValue)
      .replace(AUTHORIZATION_HEADER_RE, keepNameRedactValue)
      .replace(AUTH_SCHEME_RE, (_m, s: string, sep: string, scheme?: string) =>
        keepNameRedactValue(_m, s, sep.trim() === '' ? ' ' : sep, scheme),
      ),
  )
}

export function redactSecrets(text: string, secrets: readonly string[]): string {
  // REGISTERED SECRETS FIRST, then the structural regexes. The order is load-bearing and the first
  // edition had it backwards: a registered secret shaped like `u:p@ss-tail` was mangled by
  // `USERINFO_RE` into `[REDACTED]:[REDACTED]@ss-tail` BEFORE the secret loop ran, so `ss-tail`
  // was no longer part of any registered form, matched nothing, and survived into the report. The
  // structural passes destroy the very text the secret loop needs to recognise, so they go last.
  // DROPPED, not truncated — see `DROPPED_TOO_LONG`. Truncating first can cut a registered secret
  // in half and emit the prefix, which is the bypass this replaced.
  if (text.length > MAX_REDACTION_INPUT_CHARS) return DROPPED_TOO_LONG
  return redactStructural(redactRegisteredSecrets(text, secrets))
}

/**
 * Make one URL reportable: STRUCTURALLY first, then by secret matching.
 *
 * Structural, because the secret list is not a guarantee. Measured on the exact-match version:
 * `https://bob:hunter2@api.example.com/j?token=abc123` was reported verbatim with `secrets: []` —
 * nothing was registered, so nothing was redacted, and the report carried a password and a token.
 * Both are now gone whether or not anyone registered them.
 *
 * A URL that does not parse is not reported raw: it goes through secret matching and is then
 * dropped to a marker, because an unparsable string is exactly where a credential hides from the
 * structural pass.
 */
export function redactUrl(url: string, secrets: readonly string[]): string {
  if (url.length > MAX_REDACTION_INPUT_CHARS) return DROPPED_TOO_LONG
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return `${REDACTED} (unparsable url)`
  }
  // Userinfo: never reportable, under any name. UNCONDITIONALLY — clearing an already-empty
  // username is a no-op, so the `if` that used to guard this was pure decoration: every mutant of
  // its condition (`true`, `false`, either `''` comparison) produced identical output, which is
  // the gate's way of saying the branch does not exist. Without it, the two `''` ARE observable:
  // assigning anything else injects userinfo into every reported URL.
  parsed.username = ''
  parsed.password = ''
  for (const key of [...parsed.searchParams.keys()]) {
    if (!REPORTABLE_QUERY_KEYS.has(key.toLowerCase())) {
      parsed.searchParams.set(key, REDACTED)
    }
  }
  // Unconditional for the same reason: clearing an empty fragment changes nothing, so the guard
  // only gave the mutation gate a condition with no behaviour behind it.
  parsed.hash = ''
  // `searchParams.set` percent-encodes the marker's brackets (`%5BREDACTED%5D`), which is correct
  // URL encoding and useless to a human reading a report. The marker is a literal we own, so
  // putting it back is unambiguous — nothing else can produce that exact sequence here.
  const serialised = parsed.toString().split(encodeURIComponent(REDACTED)).join(REDACTED)
  return redactSecrets(serialised, secrets)
}

/**
 * Make free text reportable: every URL inside it through `redactUrl`, then secret matching over
 * the whole. An upstream error body echoes the request URL back, and a refused item can carry a
 * credentialed URL of its own (SR-L-3) — neither is a "url field", so neither reached `redactUrl`.
 */
export function redactText(text: string, secrets: readonly string[]): string {
  if (text.length > MAX_REDACTION_INPUT_CHARS) return DROPPED_TOO_LONG
  const pieces: string[] = []
  let copiedTo = 0
  for (const { start, end } of findUrlSpans(text)) {
    pieces.push(text.slice(copiedTo, start), redactUrl(text.slice(start, end), secrets))
    copiedTo = end
  }
  pieces.push(text.slice(copiedTo))
  return redactSecrets(pieces.join(''), secrets)
}
