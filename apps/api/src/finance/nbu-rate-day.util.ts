/**
 * The day rule of the NBU rates: which Kyiv day is priced, and whether a cached rate still
 * applies to it. Pure date arithmetic on `YYYYMMDD`; `NbuCurrencyService` decides with it.
 */

import { kyivToday } from '@crm/shared'

/**
 * Hard ceiling on how far the cached rate's APPLIES-TO day may lag the day we
 * are pricing. This is a derived arithmetic consequence of the rule below, not
 * a chosen round number — see `noNewRateSince`, which is the real gate.
 *
 * ── WHAT THE LIVE FEED ACTUALLY DOES (measured 2026-08-18) ───────────────────
 * 383 consecutive calendar days (2025-08-01 … 2026-08-18) pulled from
 * `exchange_site`, plus targeted probes around public holidays:
 *
 *   - NBU publishes a record for EVERY calendar day. All 383 days were
 *     present — not one gap, weekends and public holidays included.
 *   - NBU recalculates each business day in the afternoon (~15:30–16:00 Kyiv)
 *     and the value applies from the NEXT calendar day. The record for Tue
 *     18.08.2026 carries `calcdate` 17.08.2026. Asking for TOMORROW before
 *     that window returns an empty array (verified 19.08 at 13:57 Kyiv).
 *   - Saturday and Sunday repeat the preceding Friday's value (and its
 *     `calcdate`).
 *   - Public holidays do NOT repeat — the counter-intuitive part, and the
 *     reason a naive "weekends and holidays are stale-but-fine" rule is
 *     wrong. Monday 09.03.2026 (Women's Day observed) = 43.7292 vs Friday's
 *     43.8069. Monday 11.05.2026 (Victory Day observed) = 43.855 vs Friday's
 *     43.8033. New Year's Day 01.01.2026 = 42.3532, its own fresh value.
 *
 * ── WHAT IS A LAW HERE, AND WHAT IS ONLY THE CURRENT REGIME ──────────────────
 * Correction from security-review #574 (MED-6), which measured 2023–2025 —
 * periods outside the window above. It is NOT true in general that "every
 * non-weekend day carries its own value": under the FIXED-RATE regime that ran
 * until October 2023, USD 2023 shows 197 weekday repeats and one identical run
 * of 276 days. That claim holds only under the managed float in force since
 * then, and a future peg would break it again.
 *
 * The gate does not depend on it. What the accept-condition actually rests on
 * is the ONE-WAY premise "a weekend day never differs from the preceding
 * Friday", which the reviewer replayed across five USD/EUR series (2023, 2024,
 * 2025-H1) for 0 violations and 2,168 acceptances with 0 mispricings. Extra
 * repeats can only make the gate REFUSE a rate whose value happened to be
 * identical — the safe direction, costing a retry — never accept a wrong one.
 * So if the regime changes, this code becomes more conservative, not less
 * correct; do not "optimise" it by trusting weekday repeats.
 *
 * ── WHY A PURE "AGE ≤ N DAYS" RULE IS UNSAFE, HENCE `noNewRateSince` ─────────
 * Because every non-weekend day gets its own value, age alone cannot tell a
 * still-valid rate from a superseded one:
 *   - Mon cached → priced Tue: age 1, yet Tuesday has its OWN value
 *     (44.7061 → 44.6938 on 17→18.08.2026). A rate that is one day old is
 *     already WRONG. An "age ≤ 2" rule would have paid on it.
 *   - Sat cached → priced Mon: age 2, and Monday likewise has its own value.
 *     Also WRONG, also accepted by a naive age rule.
 *   - Fri cached → priced Sun: age 2, and the value is PROVABLY identical
 *     (Sat/Sun repeat Friday). Correct to accept.
 * So the question is not "how many days old" but "has any new rate taken
 * effect since" — i.e. has any non-weekend day begun. 2 is simply the largest
 * age that can satisfy that (Fri → Sun); it exists as a cheap guard so a
 * calendar bug can never widen the window silently.
 *
 * ── WHY THIS DOES NOT BREAK AN ORDINARY MONDAY ───────────────────────────────
 * The gate only engages when the feed is DOWN; a working feed answers for
 * every calendar day including Sunday, giving age 0. On a normal Monday
 * nothing here applies. If Monday's own record were briefly missing, the
 * previous-day fallback supplies Sunday's real dated rate directly, never
 * touching this cache path. A Monday is refused only after the feed has been
 * unreachable since Friday — a genuine multi-day outage, not an ordinary
 * Monday — and on that Monday a different official rate provably exists, so
 * refusing is correct rather than a false alarm.
 *
 * ── WHY ERR TIGHT ────────────────────────────────────────────────────────────
 * The failure modes are not symmetric. Too loose → we pay a wrong amount on a
 * transfer that cannot be un-paid, and `payPayoutRequest` then demands the
 * on-chain transfer match that wrong figure EXACTLY. Too tight → the operator
 * retries later, or settles in USDT, which needs no rate at all. Nothing is
 * lost by refusing; money is lost by guessing.
 */
const MAX_CACHED_RATE_AGE_DAYS = 2

/** `YYYYMMDD` that names a real calendar day (UTC round trip: `20260230` rolls to March). */
export function isCalendarYmd(s: string): boolean {
  if (!/^\d{8}$/.test(s)) return false
  const t = new Date(Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6))))
  return t.toISOString().slice(0, 10).replace(/-/g, '') === s
}

/**
 * "Today" in `Europe/Kyiv` — where NBU's operational day actually turns —
 * NOT in UTC (backlog item 148, security-review #574 MED-2).
 *
 * ── THE BUG THIS REPLACES ─────────────────────────────────────────────────
 * The previous implementation took the UTC calendar date. Kyiv is ahead of
 * UTC (+2 in winter, +3 in summer under DST), so for a window right after
 * Kyiv midnight — 00:00–02:00 in winter, 00:00–03:00 in summer — the UTC
 * calendar day had not yet turned over: the service asked NBU for
 * YESTERDAY, priced with yesterday's rate, and — the part that made this a
 * MONEY path rather than display-only — cached it under yesterday's date.
 * The MED-6 freshness gate (`noNewRateSince`) then saw an outage cache as
 * age-0 in that same window and ACCEPTED it, where the old dateless
 * fallback used to refuse everything. So the gate's own invariant — "no new
 * rate has taken effect since" — was provably false for up to three hours a
 * day. Fixing only the fetch/cache DAY here (not a second, separate "today"
 * getter) is what keeps the cache key in sync: `getRates()` derives
 * `dateStr` from this one function and threads it through the fetch, the
 * `isLiveRequest` cache-write gate and `rateDate`, so there is nowhere left
 * for a UTC/Kyiv day to leak in independently and make the cache serve
 * yesterday's numbers under today's key (or vice versa).
 *
 * ── WHY THIS DELEGATES TO `@crm/shared` (PR #578 review, MED-1/MED-2) ─────
 * The `Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', ... })`
 * formatter used to live here as a private static field. Security review
 * on PR #578 found THREE OTHER "today" computations left on plain UTC —
 * the client-side `exchange-rate` react-query cache key
 * (`amount-currency-input.tsx` and its siblings) and the DROP-settle
 * `txDate` upper bound (`settleSeniorPayoutSchema` plus its mirrored
 * date-picker `maxDate`) — which is exactly the failure MODE this fix
 * exists to close, just one level up: a THIRD, independently-defined
 * "today" quietly reappearing is how the original UTC-vs-Kyiv bug happened
 * in the first place. `kyivToday()` in `@crm/shared` (`utils/kyiv-day.ts`)
 * is now the ONLY definition, shared verbatim by the server, the web
 * client's cache keys, and the Zod schema — see its module comment for the
 * full "why `Intl.DateTimeFormat`, not manual offset arithmetic, and not
 * `process.env.TZ` in tests" reasoning (unchanged from what used to live
 * here) and its own mutation-gate coverage of the formatter's construction.
 */
export function todayStr(): string {
  return kyivToday().replace(/-/g, '')
}

/** `YYYYMMDD` → UTC epoch ms at midnight of that calendar day. */
function ymdToUtcMs(yyyymmdd: string): number {
  return Date.UTC(
    Number(yyyymmdd.slice(0, 4)),
    Number(yyyymmdd.slice(4, 6)) - 1,
    Number(yyyymmdd.slice(6, 8)),
  )
}

/** Whole calendar days from `fromYmd` to `toYmd` (negative if `to` is earlier). */
export function dayDiff(fromYmd: string, toYmd: string): number {
  return Math.round((ymdToUtcMs(toYmd) - ymdToUtcMs(fromYmd)) / 86_400_000)
}

/**
 * The freshness gate: is a cached rate whose records apply to `cachedYmd`
 * STILL the officially applicable NBU rate on `pricingYmd`?
 *
 * True only when no new rate can have taken effect in between — that is,
 * when every calendar day after `cachedYmd` up to and including `pricingYmd`
 * is a Saturday or Sunday. Public holidays are NOT exempt: they get their own
 * value. Same-day (age 0) is trivially true and is the common MED-6 case:
 * the feed answered minutes ago, then died.
 *
 * The premise is deliberately ONE-WAY — "a weekend day never differs from the
 * preceding Friday" — not the converse "every weekday differs". Only the
 * former is load-bearing, and it held at 0 violations across five USD/EUR
 * series spanning 2023–2026 (security-review #574). The converse is merely
 * true of the current FX regime; where it fails, this function refuses a rate
 * that happened to be identical, which costs a retry and never money.
 *
 * A cache NEWER than the day being priced (age < 0 — a historical request
 * during an outage) is refused too: today's rate is not last March's rate.
 */
export function noNewRateSince(cachedYmd: string, pricingYmd: string): boolean {
  const age = dayDiff(cachedYmd, pricingYmd)
  // Split from the ceiling below on purpose (security-review #574, MED-4):
  // as one combined condition, a single line-level suppression also silenced
  // THIS check — the one that stops a cache NEWER than the day being priced
  // from being accepted. It carries weight and stays unsuppressed.
  if (age < 0) return false
  // Stryker disable next-line ConditionalExpression: this ceiling is deliberately
  // REDUNDANT — any span of 3+ calendar days necessarily contains a
  // non-weekend day, which the loop below already rejects, so dropping the
  // check cannot change an outcome. It is kept as a cheap explicit bound so a
  // future bug in the weekday logic cannot silently widen the window that
  // decides whether real money may be paid. Two mutants fall under this
  // directive: `→ false` (the equivalent one this reason is about) and
  // `→ true`, which refuses every cached rate and is independently killed by
  // the acceptance tests ("a rate cached MINUTES ago…", "…still prices
  // Saturday and Sunday").
  if (age > MAX_CACHED_RATE_AGE_DAYS) return false
  const cachedMs = ymdToUtcMs(cachedYmd)
  for (let i = 1; i <= age; i++) {
    const dow = new Date(cachedMs + i * 86_400_000).getUTCDay()
    const isWeekend = dow === 0 || dow === 6 // Sun = 0, Sat = 6
    if (!isWeekend) return false
  }
  return true
}

/**
 * Previous calendar day, computed in UTC.
 *
 * The previous implementation mixed a UTC-parsed date with LOCAL-time
 * arithmetic (`setDate(getDate() - 1)`). Corrected description
 * (security-review #574, MED-5 — the earlier note here was wrong about both
 * the trigger and the scope): it did not misbehave in "any timezone behind
 * UTC". It skipped back TWO days on exactly the day AFTER a DST fall-back,
 * in any zone that observes DST — including `Europe/Kyiv`, which is AHEAD of
 * UTC and is where production most plausibly runs. Measured over 1,299
 * consecutive days per zone:
 *
 *   Europe/Kyiv        3 wrong — 20231030 → 20231028 (want 20231029),
 *                                20241028, 20251027
 *   America/New_York   3 wrong — 20231106 → 20231104 (want 20231105),
 *                                20241104, 20251103
 *   Australia/Sydney   4 wrong — 20230402 → 20230331 (want 20230401), …
 *                                (southern-hemisphere fall-back is in April)
 *   UTC                0 wrong  ← why CI never saw it
 *   Pacific/Kiritimati 0 wrong  ← no DST, despite being UTC+14
 *
 * So the pattern is DST, not the sign of the offset, and "our servers are
 * not west of UTC" is NOT a reason to revert this to local-time arithmetic.
 * The replacement is pure UTC arithmetic and was wrong on 0 of 1,299 days in
 * every zone above.
 */
export function prevDayStr(yyyymmdd: string): string {
  return new Date(ymdToUtcMs(yyyymmdd) - 86_400_000).toISOString().slice(0, 10).replace(/-/g, '')
}
