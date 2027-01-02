#!/usr/bin/env bash
# test-check-pnpm-audit.sh — proves scripts/devops/check-pnpm-audit.mjs goes RED
# for an unaccepted vulnerability and for a reasonless exception, and goes GREEN
# once either is properly addressed (task-prod-runtime-vulns, 2026-08-16 — this
# is task AC7's own "gate proven both directions" requirement, applied to the
# gate itself).
#
# The guard takes an audit-report path and an (optional) exceptions-file path as
# its two arguments, so every case here is a throwaway pair of fabricated JSON
# files — never the real `pnpm audit` output or the real exceptions file. The
# guard itself is the real, unmodified one CI runs.
set -u
# The guard reads these from the environment; a stray value from the caller
# would change the mode under test. Cases that need one set it per command.
unset PNPM_AUDIT_PR_BASE PNPM_AUDIT_TODAY GITHUB_STEP_SUMMARY
# Backlog 288: every group carries `verified`, which goes stale after 90 days, so the
# clock is pinned for the whole file (fixtures say 2026-12-16). Cases about dates set
# their own PNPM_AUDIT_TODAY per command, which overrides this one.
export PNPM_AUDIT_TODAY=2026-12-16
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/check-pnpm-audit.mjs"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# An audit report that lists every id of the REAL exceptions file under its module, so
# the cases run against the real file are not failed by the gone-id check (288).
REAL_EXCEPTIONS="$GUARD_DIR/pnpm-audit-exceptions.json"
REAL_AUDIT="$WS/real-audit.json"
node -e '
const fs = require("fs")
const exc = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).exceptions
const advisories = {}
let n = 0
for (const g of exc) for (const id of g.ghsa_ids)
  advisories[++n] = { module_name: g.module, severity: "moderate", github_advisory_id: id, title: "fixture", url: "", vulnerable_versions: "*", patched_versions: "<0" }
fs.writeFileSync(process.argv[2], JSON.stringify({ advisories }))
' "$REAL_EXCEPTIONS" "$REAL_AUDIT"
# "Today" for those cases is the newest `verified` day of that file: the pinned date
# above would read a later group as dated in the future. Capped at the real UTC day, so
# a group that really is dated in the future still fails.
REAL_TODAY="$(node -p 'require(process.argv[1]).exceptions.map((g) => g.verified).sort().pop() ?? "2026-12-16"' "$REAL_EXCEPTIONS")"
UTC_TODAY="$(date -u +%F)"
[[ "$REAL_TODAY" > "$UTC_TODAY" ]] && REAL_TODAY="$UTC_TODAY"

# $1 = advisory id, $2 = module, $3 = severity, $4 = ghsa id
one_advisory_json() {
  local id="$1" mod="$2" sev="$3" ghsa="$4"
  printf '"%s": {"module_name": "%s", "severity": "%s", "github_advisory_id": "%s", "title": "fixture advisory", "url": "https://github.com/advisories/%s", "vulnerable_versions": "<9.9.9", "patched_versions": ">=9.9.9"}' \
    "$id" "$mod" "$sev" "$ghsa" "$ghsa"
}

echo "== test-check-pnpm-audit.sh =="
echo

# ── Case: unaccepted HIGH severity advisory, no exceptions file entry at all ──
# This is the deliberately-vulnerable-version case AC7 asks for directly.
UNACCEPTED_AUDIT="$WS/unaccepted-audit.json"
printf '{"advisories": {%s}}' "$(one_advisory_json 1 evil-pkg high GHSA-aaaa-bbbb-cccc)" >"$UNACCEPTED_AUDIT"

EMPTY_EXCEPTIONS="$WS/empty-exceptions.json"
printf '{"audit_level": "moderate", "exceptions": []}' >"$EMPTY_EXCEPTIONS"

assert_red "unaccepted HIGH advisory with an empty exceptions file" \
  --contains "GATED" \
  --contains "evil-pkg" \
  --contains "GHSA-aaaa-bbbb-cccc" \
  --contains "pnpm-audit-runbook.md" \
  -- node "$GUARD" "$UNACCEPTED_AUDIT" "$EMPTY_EXCEPTIONS"

# ── Same advisory, now properly excepted with a real reason -> GREEN ──────────
# Proves the gate reverses when the vulnerability is addressed (removed OR
# consciously accepted with a reason) — the second half of AC7.
VALID_EXCEPTIONS="$WS/valid-exceptions.json"
cat >"$VALID_EXCEPTIONS" <<'JSON'
{
  "audit_level": "moderate",
  "exceptions": [
    {
      "module": "evil-pkg",
      "tier": "test-only",
      "expires": "2099-12-31", "verified": "2026-12-16", "check": "pnpm why fixture -r",
      "reason": "fixture: reachable only through the mutation-testing devDependency chain, never a runtime path, verified with pnpm why evil-pkg -r",
      "ghsa_ids": ["GHSA-aaaa-bbbb-cccc"]
    }
  ]
}
JSON

assert_green "same HIGH advisory, now covered by a valid reasoned exception" \
  --contains "OK: no unaccepted advisory" \
  --contains "accepted exceptions" \
  -- node "$GUARD" "$UNACCEPTED_AUDIT" "$VALID_EXCEPTIONS"

# ── Case: exception entry exists but its reason is empty -> still RED ─────────
# The exact "an exception list without a written reason is not accepted" case.
NO_REASON_EXCEPTIONS="$WS/no-reason-exceptions.json"
cat >"$NO_REASON_EXCEPTIONS" <<'JSON'
{
  "audit_level": "moderate",
  "exceptions": [
    {
      "module": "evil-pkg",
      "tier": "test-only",
      "expires": "2099-12-31", "verified": "2026-12-16", "check": "pnpm why fixture -r",
      "reason": "",
      "ghsa_ids": ["GHSA-aaaa-bbbb-cccc"]
    }
  ]
}
JSON

assert_red "exception entry with an EMPTY reason does not save the advisory" \
  --contains "no (or too short a) reason" \
  --contains "evil-pkg" \
  --contains "GATED" \
  -- node "$GUARD" "$UNACCEPTED_AUDIT" "$NO_REASON_EXCEPTIONS"

# ── Case: exception entry with a too-short, non-meaningful reason -> RED ──────
SHORT_REASON_EXCEPTIONS="$WS/short-reason-exceptions.json"
cat >"$SHORT_REASON_EXCEPTIONS" <<'JSON'
{
  "audit_level": "moderate",
  "exceptions": [
    {
      "module": "evil-pkg",
      "tier": "test-only",
      "expires": "2099-12-31", "verified": "2026-12-16", "check": "pnpm why fixture -r",
      "reason": "n/a",
      "ghsa_ids": ["GHSA-aaaa-bbbb-cccc"]
    }
  ]
}
JSON

assert_red "exception entry with a too-short reason ('n/a') does not save the advisory" \
  --contains "no (or too short a) reason" \
  -- node "$GUARD" "$UNACCEPTED_AUDIT" "$SHORT_REASON_EXCEPTIONS"

# ── Case: advisory below the gate threshold, unaccepted -> GREEN (informational) ──
LOW_AUDIT="$WS/low-audit.json"
printf '{"advisories": {%s}}' "$(one_advisory_json 2 harmless-pkg low GHSA-dddd-eeee-ffff)" >"$LOW_AUDIT"

assert_green "LOW severity, unaccepted, below the moderate threshold — informational only" \
  --contains "below threshold" \
  --contains "GATED (unaccepted, >= moderate): 0" \
  --not-contains "FAIL:" \
  -- node "$GUARD" "$LOW_AUDIT" "$EMPTY_EXCEPTIONS"

# ── Case: exception lists a GHSA that pnpm audit no longer reports -> RED (backlog 288) ──
# It used to be a WARNING; the xmldom group then kept ten dead ids alive for weeks.
STALE_AUDIT="$WS/stale-audit.json"
printf '{"advisories": {}}' >"$STALE_AUDIT"

assert_red "stale exception (package already fixed) fails, naming the gone id" \
  --contains "no longer reported by pnpm audit for their" \
  --contains "GHSA-aaaa-bbbb-cccc (module: evil-pkg)" \
  --not-contains "OK:" \
  -- node "$GUARD" "$STALE_AUDIT" "$VALID_EXCEPTIONS"

# ── Case: no advisories at all, empty exceptions -> GREEN, clean run ──────────
CLEAN_AUDIT="$WS/clean-audit.json"
printf '{"advisories": {}}' >"$CLEAN_AUDIT"

assert_green "no advisories at all" \
  --contains "OK: no unaccepted advisory" \
  -- node "$GUARD" "$CLEAN_AUDIT" "$EMPTY_EXCEPTIONS"

# ── Case: `pnpm audit` output has no `advisories` key at all -> RED, never a ──
# ── silent "0 advisories = OK" (security-review PR #536 round 2, MED-2) ──────
NO_ADVISORIES_KEY_AUDIT="$WS/no-advisories-key-audit.json"
printf '{"actions": [], "metadata": {"vulnerabilities": {"high": 3}}}' >"$NO_ADVISORIES_KEY_AUDIT"

assert_red "audit report with no 'advisories' key at all is a hard failure, not a silent 0-count green" \
  --contains "no \`advisories\` object" \
  --not-contains "OK: no unaccepted advisory" \
  -- node "$GUARD" "$NO_ADVISORIES_KEY_AUDIT" "$EMPTY_EXCEPTIONS"

# `advisories` present but the wrong TYPE (e.g. an array, or a string) must be
# caught the same way — the check is "is this the object shape we expect",
# not just "is the key present".
WRONG_TYPE_ADVISORIES_AUDIT="$WS/wrong-type-advisories-audit.json"
printf '{"advisories": ["not an object"]}' >"$WRONG_TYPE_ADVISORIES_AUDIT"

assert_red "audit report where 'advisories' is not an object is also a hard failure" \
  --contains "no \`advisories\` object" \
  -- node "$GUARD" "$WRONG_TYPE_ADVISORIES_AUDIT" "$EMPTY_EXCEPTIONS"

# ── Case: an advisory carries a severity string this guard does not know -> ──
# ── RED, never silently treated as the lowest (harmless) rank (MED-3) ────────
UNKNOWN_SEVERITY_AUDIT="$WS/unknown-severity-audit.json"
printf '{"advisories": {%s}}' \
  "$(one_advisory_json 3 mystery-pkg apocalyptic GHSA-zzzz-yyyy-xxxx)" \
  >"$UNKNOWN_SEVERITY_AUDIT"

assert_red "an advisory with an unrecognized severity string fails loud, not silently below-threshold" \
  --contains "severity string this guard does" \
  --contains "apocalyptic" \
  --contains "mystery-pkg" \
  -- node "$GUARD" "$UNKNOWN_SEVERITY_AUDIT" "$EMPTY_EXCEPTIONS"

# ── Cases: registry unreachable — retries, and gives up with a DISTINCT ──────
# ── message from "output shape unrecognized" (security-review PR #536 ────────
# ── round 3, MED-B; budget widened by task-audit-gate-tolerance, ────────────
# ── 2026-09-04 — 3 attempts -> 5, flat 5s delay -> growing 15/30/60/120s). ───
# ── These invoke the guard with NO fixture args, so it goes through the real ──
# ── `runRealAudit()` retry path — PNPM_AUDIT_CMD points that path at ────────
# ── fake-pnpm-audit.mjs (offline, deterministic) instead of a real network ──
# ── call. PNPM_AUDIT_RETRY_DELAY_MS shrinks the backoff from seconds to ─────
# ── milliseconds (uniformly) so this test suite stays fast. ─────────────────
FAKE_AUDIT="$SELF_DIR/lib/fake-pnpm-audit.mjs"

# A registry that is down for the first 2 attempts and recovers on the 3rd
# (well within the 5-attempt budget) must still succeed — retrying IS the
# point, not merely detecting failure.
RECOVERS_STATE="$WS/recovers-state"
assert_green "registry down for 2 attempts, recovers on the 3rd (within retry budget) -> still succeeds" \
  --contains "attempt 1/5" \
  --contains "attempt 2/5" \
  --contains "OK: no unaccepted advisory" \
  -- env PNPM_AUDIT_TODAY=$REAL_TODAY "PNPM_AUDIT_CMD=node $FAKE_AUDIT --state-file $RECOVERS_STATE --fail-count 2 --advisories-file $REAL_AUDIT" \
     "PNPM_AUDIT_RETRY_DELAY_MS=10" \
     node "$GUARD"

# A registry that is down for 4 attempts and only recovers on the 5th (the
# LAST attempt in the widened budget) must still succeed — this is the exact
# case the old 3-attempt budget could never have reached at all, and the
# reason task-audit-gate-tolerance widened it: a registry this slow used to
# be indistinguishable from a dead one.
RecoversLateState="$WS/recovers-late-state"
assert_green "registry down for 4 attempts, recovers on the 5th (last attempt of the widened budget) -> still succeeds" \
  --contains "attempt 1/5" \
  --contains "attempt 2/5" \
  --contains "attempt 3/5" \
  --contains "attempt 4/5" \
  --contains "OK: no unaccepted advisory" \
  -- env PNPM_AUDIT_TODAY=$REAL_TODAY "PNPM_AUDIT_CMD=node $FAKE_AUDIT --state-file $RecoversLateState --fail-count 4 --advisories-file $REAL_AUDIT" \
     "PNPM_AUDIT_RETRY_DELAY_MS=10" \
     node "$GUARD"

# A healthy registry on the very first attempt must NOT be retried at all —
# proves the retry loop does not waste time/attempts on the happy path.
HEALTHY_STATE="$WS/healthy-state"
assert_green "healthy registry on the first attempt is not retried at all" \
  --not-contains "attempt 1/5" \
  --contains "OK: no unaccepted advisory" \
  -- env PNPM_AUDIT_TODAY=$REAL_TODAY "PNPM_AUDIT_CMD=node $FAKE_AUDIT --state-file $HEALTHY_STATE --fail-count 0 --advisories-file $REAL_AUDIT" \
     "PNPM_AUDIT_RETRY_DELAY_MS=10" \
     node "$GUARD"

# A registry that never recovers must be given up on with the DISTINCT
# "could not reach" message — never the MED-2 "output shape unrecognized"
# wording, which means something different (got JSON, wrong shape).
DEAD_STATE="$WS/dead-state"
assert_red "registry never recovers -> gives up after the retry budget with the DISTINCT 'could not reach' message" \
  --contains "could not reach the package registry after 5 attempts" \
  --contains "NOT an unrecognized output shape" \
  --not-contains "no \`advisories\` object" \
  -- env "PNPM_AUDIT_CMD=node $FAKE_AUDIT --state-file $DEAD_STATE --always-fail" \
     "PNPM_AUDIT_RETRY_DELAY_MS=10" \
     node "$GUARD"

# ── Case: the DEFAULT (un-overridden) backoff actually GROWS across attempts ──
# ── — 15s, 30s, 60s, 120s — not the flat 5s this guard shipped with ─────────
# ── originally (task-audit-gate-tolerance, 2026-09-04). PNPM_AUDIT_RETRY_DELAY_MS ──
# ── is deliberately left UNSET here so the guard computes its REAL production ──
# ── delay values; PNPM_AUDIT_SKIP_SLEEP=1 skips actually waiting on them so ──
# ── this stays a fast, deterministic assertion on the log output instead of ──
# ── a ~3.75-minute sleep. ─────────────────────────────────────────────────────
GROWTH_STATE="$WS/growth-state"
assert_red "default (un-overridden) backoff grows 15000 -> 30000 -> 60000 -> 120000ms across the 5-attempt budget" \
  --contains "retrying in 15000ms" \
  --contains "retrying in 30000ms" \
  --contains "retrying in 60000ms" \
  --contains "retrying in 120000ms" \
  --contains "could not reach the package registry after 5 attempts" \
  -- env "PNPM_AUDIT_CMD=node $FAKE_AUDIT --state-file $GROWTH_STATE --always-fail" \
     "PNPM_AUDIT_SKIP_SLEEP=1" \
     node "$GUARD"

# ── Sanity: the REAL exceptions file this repo ships must itself be well-formed ──
# (every group has a real reason) — run against an empty audit so this case
# only exercises the exceptions-file validation, not the live `pnpm audit`
# network/lockfile dependency the harness explicitly avoids elsewhere.
assert_green "the real pnpm-audit-exceptions.json shipped in this repo is well-formed" \
  --not-contains "no (or too short a) reason" \
  -- env PNPM_AUDIT_TODAY=$REAL_TODAY node "$GUARD" "$REAL_AUDIT" "$REAL_EXCEPTIONS"

# ── Tier enforcement: build/dev-only group vs the lockfile's `dev:` flag (backlog 344 i) ──
# The guard's 4th argument is a lockfile path; fixtures are throwaway lockfiles.
TIER_AUDIT="$WS/tier-audit.json"
printf '{"advisories": {%s}}' "$(one_advisory_json 1 listed-mod high GHSA-tier-aaaa-bbbb)" >"$TIER_AUDIT"
TIER_EXCEPTIONS="$WS/tier-exceptions.json"
cat >"$TIER_EXCEPTIONS" <<'JSON'
{"audit_level": "moderate", "exceptions": [{"module": "listed-mod", "tier": "build/dev-only", "expires": "2099-12-31", "verified": "2026-12-16", "check": "pnpm why fixture -r",
 "reason": "Fixture reason that is comfortably longer than the minimum meaningful length.",
 "ghsa_ids": ["GHSA-tier-aaaa-bbbb"]}]}
JSON
PROD_LOCK="$WS/prod-lock.yaml"
cat >"$PROD_LOCK" <<'YAML'
lockfileVersion: 5.4

packages:

  /listed-mod/1.0.0:
    resolution: {integrity: sha512-x}
    dev: true

  /listed-mod/2.0.0:
    resolution: {integrity: sha512-y}
    dev: false

  /other/1.0.0:
    resolution: {integrity: sha512-z}
    dev: false
YAML
DEV_LOCK="$WS/dev-lock.yaml"
sed 's/dev: false/dev: true/' "$PROD_LOCK" >"$DEV_LOCK"

assert_red "build/dev-only module installed without dev: true names module and version" \
  --contains "listed-mod@2.0.0" \
  --not-contains "listed-mod@1.0.0" \
  -- node "$GUARD" "$TIER_AUDIT" "$TIER_EXCEPTIONS" "$PROD_LOCK"

assert_green "build/dev-only module with every version dev: true passes" \
  --contains "OK:" \
  -- node "$GUARD" "$TIER_AUDIT" "$TIER_EXCEPTIONS" "$DEV_LOCK"

assert_green "the real repo lockfile satisfies the shipped build/dev-only tiers" \
  --contains "OK:" \
  -- env PNPM_AUDIT_TODAY=$REAL_TODAY node "$GUARD" "$REAL_AUDIT" "$REAL_EXCEPTIONS"

# ── Tier cross-check: fail-closed paths (CR-H-1 / M-2 / M-3 / M-4) ──
mk_exceptions() { # $1 = file, $2 = tier, $3 = module
  cat >"$1" <<JSON
{"audit_level": "moderate", "exceptions": [{"module": "$3", "tier": "$2", "expires": "2099-12-31", "verified": "2026-12-16", "check": "pnpm why fixture -r",
 "reason": "Fixture reason that is comfortably longer than the minimum meaningful length.",
 "ghsa_ids": ["GHSA-tier-aaaa-bbbb"]}]}
JSON
}

ABSENT_EXC="$WS/absent-exc.json"
mk_exceptions "$ABSENT_EXC" "build/dev-only" "missing-mod"
assert_red "listed module with ZERO lockfile entries fails closed" \
  --contains "missing-mod: no entry in the lockfile" \
  -- node "$GUARD" "$TIER_AUDIT" "$ABSENT_EXC" "$DEV_LOCK"

EMPTY_LOCK="$WS/empty-lock.yaml"
printf 'lockfileVersion: 5.4\n\npackages:\n\n' >"$EMPTY_LOCK"
assert_red "lockfile with an empty packages section fails closed" \
  --contains "no packages parsed" \
  -- node "$GUARD" "$TIER_AUDIT" "$TIER_EXCEPTIONS" "$EMPTY_LOCK"

V9_LOCK="$WS/v9-lock.yaml"
printf "lockfileVersion: '9.0'\n\npackages:\n\n  listed-mod@1.0.0:\n    resolution: {integrity: sha512-x}\n\n" >"$V9_LOCK"
assert_red "unsupported lockfileVersion (9.0, keys without leading slash) fails closed" \
  --contains "unsupported lockfileVersion" \
  -- node "$GUARD" "$TIER_AUDIT" "$TIER_EXCEPTIONS" "$V9_LOCK"

assert_red "unreadable lockfile prints a FAIL line, not a stack trace" \
  --contains "cannot read lockfile" \
  --not-contains "node:fs" \
  -- node "$GUARD" "$TIER_AUDIT" "$TIER_EXCEPTIONS" "$WS/does-not-exist.yaml"

PEER_LOCK="$WS/peer-lock.yaml"
cat >"$PEER_LOCK" <<'YAML'
lockfileVersion: 5.4

packages:

  /@scope/listed-scoped/1.2.3_react@18.0.0:
    resolution: {integrity: sha512-x}
    dev: false

  /listed-mod/1.0.0_peer@2.0.0:
    resolution: {integrity: sha512-y}
    dev: true
YAML
SCOPED_EXC="$WS/scoped-exc.json"
mk_exceptions "$SCOPED_EXC" "build/dev-only" "@scope/listed-scoped"
assert_red "scoped name with a peer-suffixed key is parsed and flagged" \
  --contains "@scope/listed-scoped@1.2.3" \
  -- node "$GUARD" "$TIER_AUDIT" "$SCOPED_EXC" "$PEER_LOCK"
assert_green "peer-suffixed dev: true key passes" \
  --contains "OK:" \
  -- node "$GUARD" "$TIER_AUDIT" "$TIER_EXCEPTIONS" "$PEER_LOCK"

V6_LOCK="$WS/v6-lock.yaml"
printf "lockfileVersion: '6.0'\n\npackages:\n\n  /listed-mod@1.0.0(peer@2.0.0):\n    resolution: {integrity: sha512-x}\n    dev: false\n\n" >"$V6_LOCK"
assert_red "v6-format key (/name@ver) without dev: true is flagged" \
  --contains "listed-mod@1.0.0" \
  -- node "$GUARD" "$TIER_AUDIT" "$TIER_EXCEPTIONS" "$V6_LOCK"

OTHER_TIER_EXC="$WS/other-tier-exc.json"
mk_exceptions "$OTHER_TIER_EXC" "prod-runtime" "listed-mod"
assert_green "a group with a different tier is ignored by the cross-check (even on a prod lockfile)" \
  --contains "OK:" \
  -- node "$GUARD" "$TIER_AUDIT" "$OTHER_TIER_EXC" "$PROD_LOCK"

# ── SR-M-1: unknown / wrong-case / missing tier is not an exception ──
CASE_TIER_EXC="$WS/case-tier-exc.json"
mk_exceptions "$CASE_TIER_EXC" "Build/dev-only" "listed-mod"
assert_red "wrong-case tier 'Build/dev-only' fails closed, naming the group" \
  --contains "unknown or missing tier" \
  --contains "module: listed-mod" \
  -- node "$GUARD" "$TIER_AUDIT" "$CASE_TIER_EXC" "$PROD_LOCK"

NO_TIER_EXC="$WS/no-tier-exc.json"
cat >"$NO_TIER_EXC" <<'JSON'
{"audit_level": "moderate", "exceptions": [{"module": "listed-mod", "expires": "2099-12-31", "verified": "2026-12-16", "check": "pnpm why fixture -r",
 "reason": "Fixture reason that is comfortably longer than the minimum meaningful length.",
 "ghsa_ids": ["GHSA-tier-aaaa-bbbb"]}]}
JSON
assert_red "a group with no tier fails closed, naming the group" \
  --contains "unknown or missing tier" \
  --contains "module: listed-mod" \
  -- node "$GUARD" "$TIER_AUDIT" "$NO_TIER_EXC" "$PROD_LOCK"

# ── SR-M-2: the advisory's module must equal the group's module ──
EVIL_AUDIT="$WS/evil-audit.json"
printf '{"advisories": {%s}}' "$(one_advisory_json 1 evil-prod-pkg high GHSA-tier-aaaa-bbbb)" >"$EVIL_AUDIT"
assert_red "a GHSA id listed under module X cannot cover an advisory for module Y" \
  --contains "evil-prod-pkg" \
  --contains "DIFFERENT module" \
  -- node "$GUARD" "$EVIL_AUDIT" "$TIER_EXCEPTIONS" "$DEV_LOCK"

LOW_EVIL_AUDIT="$WS/low-evil-audit.json"
printf '{"advisories": {%s}}' "$(one_advisory_json 1 evil-prod-pkg low GHSA-tier-aaaa-bbbb)" >"$LOW_EVIL_AUDIT"
assert_red "module mismatch fails even below the severity threshold" \
  --contains "DIFFERENT module" \
  -- node "$GUARD" "$LOW_EVIL_AUDIT" "$TIER_EXCEPTIONS" "$DEV_LOCK"

# ── Expiry (GH #1388): structured `expires` per group ──
# $1 = file, $2 = the group's extra JSON members (e.g. `"expires": "2026-01-01",`)
mk_dated_exceptions() {
  cat >"$1" <<JSON
{"audit_level": "moderate", "exceptions": [{"module": "evil-pkg", "tier": "test-only", $2 "verified": "2026-01-01", "check": "pnpm why evil-pkg -r",
 "reason": "Fixture reason that is comfortably longer than the minimum meaningful length.",
 "ghsa_ids": ["GHSA-aaaa-bbbb-cccc"]}]}
JSON
}
EXPIRED_EXC="$WS/expired-exc.json"
mk_dated_exceptions "$EXPIRED_EXC" '"expires": "2026-01-01",'
assert_red "full mode: a group past its expires date fails, naming the group and date" \
  --contains "FAIL: exception group evil-pkg [GHSA-aaaa-bbbb-cccc] expired on 2026-01-01: re-triage" \
  --contains "GATED (unaccepted, >= moderate): 0" \
  -- env PNPM_AUDIT_TODAY=2026-01-02 node "$GUARD" "$UNACCEPTED_AUDIT" "$EXPIRED_EXC"

assert_green "full mode: expires == today is still valid (expiry is after the date)" \
  --contains "OK: no unaccepted advisory" \
  --not-contains "expired on" \
  -- env PNPM_AUDIT_TODAY=2026-01-01 node "$GUARD" "$UNACCEPTED_AUDIT" "$EXPIRED_EXC"

for bad in 2026-13-01 2026-02-30 2027/01/15 tomorrow; do
  BAD_DATE_EXC="$WS/bad-date-${bad//\//-}.json"
  mk_dated_exceptions "$BAD_DATE_EXC" "\"expires\": \"$bad\","
  assert_red "malformed expires '$bad' invalidates the group (its advisory is gated)" \
    --contains "missing or malformed \`expires\`" \
    --contains "expires: \"$bad\"" \
    --contains "GATED (unaccepted, >= moderate): 1" \
    -- env PNPM_AUDIT_TODAY=2026-01-01 node "$GUARD" "$UNACCEPTED_AUDIT" "$BAD_DATE_EXC"
done

# Fix round 1 SR-M-1: a group without `expires` is invalid, exactly like a malformed date.
NO_DATE_EXC="$WS/no-date-exc.json"
mk_dated_exceptions "$NO_DATE_EXC" ''
assert_red "a group without expires invalidates the group (its advisory is gated)" \
  --contains "missing or malformed \`expires\`" \
  --contains "group: evil-pkg [GHSA-aaaa-bbbb-cccc]  expires: null" \
  --contains "GATED (unaccepted, >= moderate): 1" \
  -- node "$GUARD" "$UNACCEPTED_AUDIT" "$NO_DATE_EXC"
assert_red "PR mode, no input changed: a group without expires still fails" \
  --contains "missing or malformed \`expires\`" \
  -- env PNPM_AUDIT_PR_BASE=HEAD node "$GUARD" "$CLEAN_AUDIT" "$NO_DATE_EXC"

# ── Backlog 288: verified evidence (`verified` + `check`) and gone ids ──
# $1 = file, $2 = the group's verify members (e.g. `"verified": "2026-12-01", "check": "x",`)
mk_verify_exceptions() {
  cat >"$1" <<JSON
{"audit_level": "moderate", "exceptions": [{"module": "evil-pkg", "tier": "test-only", "expires": "2099-12-31", $2
 "reason": "Fixture reason that is comfortably longer than the minimum meaningful length.",
 "ghsa_ids": ["GHSA-aaaa-bbbb-cccc"]}]}
JSON
}
V_FRESH="$WS/v-fresh.json"
mk_verify_exceptions "$V_FRESH" '"verified": "2026-09-17", "check": "pnpm why evil-pkg -r",'
assert_green "verified exactly 90 days ago is still fresh" \
  --contains "OK: no unaccepted advisory" --not-contains "last verified" \
  -- env PNPM_AUDIT_TODAY=2026-12-16 node "$GUARD" "$UNACCEPTED_AUDIT" "$V_FRESH"
assert_red "verified 91 days ago fails, naming the group, the date and the check to re-run" \
  --contains "FAIL: exception group evil-pkg [GHSA-aaaa-bbbb-cccc] was last verified on 2026-09-17 (over 90 days ago): re-run \`pnpm why evil-pkg -r\`" \
  --contains "GATED (unaccepted, >= moderate): 0" \
  -- env PNPM_AUDIT_TODAY=2026-12-17 node "$GUARD" "$UNACCEPTED_AUDIT" "$V_FRESH"

for spec in 'no-verified|"check": "pnpm why evil-pkg -r",' \
  'bad-verified|"verified": "2026-02-30", "check": "pnpm why evil-pkg -r",' \
  'future-verified|"verified": "2026-12-17", "check": "pnpm why evil-pkg -r",' \
  'no-check|"verified": "2026-12-16",' \
  'blank-check|"verified": "2026-12-16", "check": "   ",'; do
  name="${spec%%|*}"
  V_BAD="$WS/v-$name.json"
  mk_verify_exceptions "$V_BAD" "${spec#*|}"
  assert_red "$name invalidates the group (its advisory is gated)" \
    --contains "without a valid \`verified\`" \
    --contains "group: evil-pkg [GHSA-aaaa-bbbb-cccc]" \
    --contains "GATED (unaccepted, >= moderate): 1" \
    -- env PNPM_AUDIT_TODAY=2026-12-16 node "$GUARD" "$UNACCEPTED_AUDIT" "$V_BAD"
done

# A gone id is judged per module: the id reported for ANOTHER module does not keep it alive.
OTHER_MOD_AUDIT="$WS/other-mod-audit.json"
printf '{"advisories": {%s}}' "$(one_advisory_json 1 other-pkg low GHSA-aaaa-bbbb-cccc)" >"$OTHER_MOD_AUDIT"
assert_red "an exception id reported only for a different module counts as gone for its own" \
  --contains "GHSA-aaaa-bbbb-cccc (module: evil-pkg)" \
  --contains "no longer reported by pnpm audit for their" \
  -- node "$GUARD" "$OTHER_MOD_AUDIT" "$VALID_EXCEPTIONS"

# ── PR mode (backlog 176): red only for what the PR changes ──
# The guard diffs PNPM_AUDIT_PR_BASE..HEAD in its own repo root (<script>/../..),
# so each case copies the real guard into a throwaway git repo.
# $1 = repo dir, then optional files to change in the second ("PR") commit.
mk_pr_repo() {
  local repo="$1"
  shift
  mkdir -p "$repo/scripts/devops" "$repo/apps/x"
  cp "$GUARD" "$repo/scripts/devops/check-pnpm-audit.mjs"
  printf 'lockfileVersion: 5.4\n' >"$repo/pnpm-lock.yaml"
  printf '{"name": "root"}\n' >"$repo/package.json"
  printf '{"name": "x"}\n' >"$repo/apps/x/package.json"
  printf '{}\n' >"$repo/scripts/devops/pnpm-audit-exceptions.json"
  printf 'readme\n' >"$repo/README.md"
  git -C "$repo" init -q
  git -C "$repo" add -A
  git -C "$repo" -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -qm base
  printf 'changed\n' >>"$repo/README.md"
  for f in "$@"; do printf '\n' >>"$repo/$f"; done
  git -C "$repo" add -A
  git -C "$repo" -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -qm pr
}
# Runs the copied guard; prints the step summary after its output; keeps its exit code.
run_pr_guard() { # $1 = repo, $2 = audit, $3 = exceptions, then env assignments
  local repo="$1" audit="$2" exc="$3"
  shift 3
  local summary="$repo/step-summary.md"
  : >"$summary"
  env GITHUB_STEP_SUMMARY="$summary" "$@" node "$repo/scripts/devops/check-pnpm-audit.mjs" "$audit" "$exc"
  local rc=$?
  echo "--- step summary ---"
  cat "$summary"
  return $rc
}

# Same, but with NO fixture args, so the real runRealAudit() retry path runs ($2.. = env assignments).
run_pr_guard_live() { # $1 = repo, then env assignments
  local repo="$1"
  shift
  local summary="$repo/step-summary.md"
  : >"$summary"
  env GITHUB_STEP_SUMMARY="$summary" "$@" node "$repo/scripts/devops/check-pnpm-audit.mjs"
  local rc=$?
  echo "--- step summary ---"
  cat "$summary"
  return $rc
}

PR_SAME="$WS/pr-same"
mk_pr_repo "$PR_SAME"
assert_green "PR mode, no audit input changed + unaccepted HIGH advisory -> pass with warning + summary" \
  --contains "mode: pull request (no audit input differs from HEAD^1)" \
  --contains "::warning::evil-pkg GHSA-aaaa-bbbb-cccc (high) is unaccepted — not caused by this PR" \
  --contains "### pnpm audit: unaccepted advisories not caused by this PR" \
  --contains "OK (pull request)" \
  --not-contains "FAIL:" \
  -- run_pr_guard "$PR_SAME" "$UNACCEPTED_AUDIT" "$EMPTY_EXCEPTIONS" PNPM_AUDIT_PR_BASE=HEAD^1

PR_LOCK="$WS/pr-lock"
mk_pr_repo "$PR_LOCK" pnpm-lock.yaml
assert_red "PR mode, lockfile changed + unaccepted HIGH advisory -> fails as today" \
  --contains "audit inputs changed: pnpm-lock.yaml" \
  --contains "FAIL: 1 advisory(ies)" \
  -- run_pr_guard "$PR_LOCK" "$UNACCEPTED_AUDIT" "$EMPTY_EXCEPTIONS" PNPM_AUDIT_PR_BASE=HEAD^1

PR_NESTED="$WS/pr-nested"
mk_pr_repo "$PR_NESTED" apps/x/package.json
assert_red "PR mode, a nested package.json changed -> full gate" \
  --contains "audit inputs changed: apps/x/package.json" \
  --contains "FAIL: 1 advisory(ies)" \
  -- run_pr_guard "$PR_NESTED" "$UNACCEPTED_AUDIT" "$EMPTY_EXCEPTIONS" PNPM_AUDIT_PR_BASE=HEAD^1

PR_EXC="$WS/pr-exc"
mk_pr_repo "$PR_EXC" scripts/devops/pnpm-audit-exceptions.json
assert_red "PR mode, exceptions file changed (e.g. a group deleted) -> full gate" \
  --contains "audit inputs changed: scripts/devops/pnpm-audit-exceptions.json" \
  --contains "FAIL: 1 advisory(ies)" \
  -- run_pr_guard "$PR_EXC" "$UNACCEPTED_AUDIT" "$EMPTY_EXCEPTIONS" PNPM_AUDIT_PR_BASE=HEAD^1

assert_red "PR mode, base cannot be diffed -> full gate, never a silent relax" \
  --contains "could not diff against no-such-ref" \
  --contains "FAIL: 1 advisory(ies)" \
  -- run_pr_guard "$PR_SAME" "$UNACCEPTED_AUDIT" "$EMPTY_EXCEPTIONS" PNPM_AUDIT_PR_BASE=no-such-ref

assert_red "PR mode, no input changed: a reasonless group still fails (only calendar failures relax)" \
  --contains "no (or too short a) reason" \
  -- run_pr_guard "$PR_SAME" "$UNACCEPTED_AUDIT" "$NO_REASON_EXCEPTIONS" PNPM_AUDIT_PR_BASE=HEAD^1

# Fix round 1 SR-M-2 / CR-M-1: an expiry is the exceptions file's own validity, not a new
# advisory, so it fails in every mode — inputs changed, inputs unchanged, or diff unknown.
assert_red "PR mode, inputs changed: an expired group fails" \
  --contains "FAIL: exception group evil-pkg [GHSA-aaaa-bbbb-cccc] expired on 2026-01-01: re-triage" \
  --not-contains "::warning::exception group" \
  -- run_pr_guard "$PR_LOCK" "$UNACCEPTED_AUDIT" "$EXPIRED_EXC" PNPM_AUDIT_PR_BASE=HEAD^1 PNPM_AUDIT_TODAY=2026-06-01

assert_red "PR mode, NO audit input changed: an expired group still fails" \
  --contains "mode: pull request (no audit input differs from HEAD^1)" \
  --contains "FAIL: exception group evil-pkg [GHSA-aaaa-bbbb-cccc] expired on 2026-01-01: re-triage" \
  -- run_pr_guard "$PR_SAME" "$UNACCEPTED_AUDIT" "$EXPIRED_EXC" PNPM_AUDIT_PR_BASE=HEAD^1 PNPM_AUDIT_TODAY=2026-06-01

assert_red "PR mode, exceptions file changed: an expired group fails" \
  --contains "audit inputs changed: scripts/devops/pnpm-audit-exceptions.json" \
  --contains "expired on 2026-01-01: re-triage" \
  -- run_pr_guard "$PR_EXC" "$UNACCEPTED_AUDIT" "$EXPIRED_EXC" PNPM_AUDIT_PR_BASE=HEAD^1 PNPM_AUDIT_TODAY=2026-06-01

# Backlog 288: a gone id and stale evidence are the exceptions file's own validity, like
# `expires`, so they fail in every mode, including a PR that changed no audit input.
assert_red "PR mode, NO audit input changed: an exception id the audit no longer reports still fails" \
  --contains "mode: pull request (no audit input differs from HEAD^1)" \
  --contains "GHSA-aaaa-bbbb-cccc (module: evil-pkg)" \
  -- run_pr_guard "$PR_SAME" "$STALE_AUDIT" "$VALID_EXCEPTIONS" PNPM_AUDIT_PR_BASE=HEAD^1
assert_red "PR mode, NO audit input changed: stale verified evidence still fails" \
  --contains "mode: pull request (no audit input differs from HEAD^1)" \
  --contains "was last verified on 2026-09-17" \
  -- run_pr_guard "$PR_SAME" "$UNACCEPTED_AUDIT" "$V_FRESH" PNPM_AUDIT_PR_BASE=HEAD^1 PNPM_AUDIT_TODAY=2027-01-01

assert_red "empty PNPM_AUDIT_PR_BASE (push / dispatch / nightly) is the full gate" \
  --contains "mode: full gate (PNPM_AUDIT_PR_BASE unset)" \
  --contains "FAIL: 1 advisory(ies)" \
  -- run_pr_guard "$PR_SAME" "$UNACCEPTED_AUDIT" "$EMPTY_EXCEPTIONS" PNPM_AUDIT_PR_BASE=

# ── Fix round 1 CR-M-3 (backlog 153): unreachable registry ──
# PR mode with no audit input changed: an explicit ::warning that the audit did NOT run, exit 0.
# PR mode with an audit input changed: still a failure (no unaudited dependency change).
# Full mode (empty base: push / dispatch / nightly): still a failure.
PR_DEAD_STATE="$WS/pr-dead-state"
assert_green "PR mode: registry never recovers -> ::warning that the audit did NOT run, exit 0" \
  --contains "attempt 4/5" \
  --contains "::warning::pnpm audit did NOT run: the package registry was unreachable after 5 attempts" \
  --contains "### pnpm audit did NOT run" \
  --not-contains "OK:" \
  --not-contains "FAIL:" \
  -- run_pr_guard_live "$PR_SAME" "PNPM_AUDIT_CMD=node $FAKE_AUDIT --state-file $PR_DEAD_STATE --always-fail" \
     PNPM_AUDIT_RETRY_DELAY_MS=10 PNPM_AUDIT_PR_BASE=HEAD^1

PR_LOCK_DEAD_STATE="$WS/pr-lock-dead-state"
assert_red "PR mode, audit input changed: registry never recovers -> still FAIL (no unaudited merge)" \
  --contains "FAIL: could not reach the package registry after 5 attempts" \
  --not-contains "did NOT run" \
  -- run_pr_guard_live "$PR_LOCK" "PNPM_AUDIT_CMD=node $FAKE_AUDIT --state-file $PR_LOCK_DEAD_STATE --always-fail" \
     PNPM_AUDIT_RETRY_DELAY_MS=10 PNPM_AUDIT_PR_BASE=HEAD^1

FULL_DEAD_STATE="$WS/full-dead-state"
assert_red "full mode (empty base): registry never recovers -> still FAIL, no warning pass" \
  --contains "FAIL: could not reach the package registry after 5 attempts" \
  --not-contains "did NOT run" \
  -- run_pr_guard_live "$PR_SAME" "PNPM_AUDIT_CMD=node $FAKE_AUDIT --state-file $FULL_DEAD_STATE --always-fail" \
     PNPM_AUDIT_RETRY_DELAY_MS=10 PNPM_AUDIT_PR_BASE=

# pnpm 7 under --json prints a registry 5xx / network error as a JSON envelope on stdout
# (exit 1). That is "the registry did not answer", never "output shape unrecognized".
ERR_ENVELOPE="$WS/err-envelope.mjs"
printf '%s\n' \
  "process.stdout.write(JSON.stringify({ error: { code: 'ERR_PNPM_AUDIT_BAD_RESPONSE', message: 'The audit endpoint responded with 503' } }, null, 2))" \
  'process.exit(1)' >"$ERR_ENVELOPE"
assert_red "full mode: pnpm's JSON error envelope (registry 5xx) is retried and reported as unreachable" \
  --contains "attempt 1/5 produced no usable output" \
  --contains "ERR_PNPM_AUDIT_BAD_RESPONSE" \
  --contains "FAIL: could not reach the package registry after 5 attempts" \
  --not-contains "no \`advisories\` object" \
  -- env "PNPM_AUDIT_CMD=node $ERR_ENVELOPE" PNPM_AUDIT_RETRY_DELAY_MS=10 node "$GUARD"
assert_green "PR mode: pnpm's JSON error envelope (registry 5xx) -> ::warning that the audit did NOT run" \
  --contains "::warning::pnpm audit did NOT run" \
  -- run_pr_guard_live "$PR_SAME" "PNPM_AUDIT_CMD=node $ERR_ENVELOPE" PNPM_AUDIT_RETRY_DELAY_MS=10 PNPM_AUDIT_PR_BASE=HEAD^1

# A refused connection (observed: pnpm 7.32.4 prints code ECONNREFUSED) is an outage too.
CONNREFUSED="$WS/connrefused.mjs"
printf '%s\n' \
  "process.stdout.write(JSON.stringify({ error: { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:9' } }))" \
  'process.exit(1)' >"$CONNREFUSED"
assert_green "PR mode: ECONNREFUSED envelope -> ::warning that the audit did NOT run" \
  --contains "::warning::pnpm audit did NOT run" \
  -- run_pr_guard_live "$PR_SAME" "PNPM_AUDIT_CMD=node $CONNREFUSED" PNPM_AUDIT_RETRY_DELAY_MS=10 PNPM_AUDIT_PR_BASE=HEAD^1

# Any other ERR_PNPM_* envelope is deterministic (no audit endpoint, bad config): no retry, and a
# FAIL in every mode with pnpm's own message, never a "did NOT run" pass.
NOT_NETWORK="$WS/not-network.mjs"
printf '%s\n' \
  "process.stdout.write(JSON.stringify({ error: { code: 'ERR_PNPM_AUDIT_ENDPOINT_NOT_EXISTS', message: 'The audit endpoint doesn t exist' } }))" \
  'process.exit(1)' >"$NOT_NETWORK"
assert_red "PR mode: a non-network ERR_PNPM_* envelope stays a FAIL with pnpm's message, no retry" \
  --contains "pnpm reported: ERR_PNPM_AUDIT_ENDPOINT_NOT_EXISTS" \
  --not-contains "attempt 1/5" \
  --not-contains "did NOT run" \
  -- run_pr_guard_live "$PR_SAME" "PNPM_AUDIT_CMD=node $NOT_NETWORK" PNPM_AUDIT_RETRY_DELAY_MS=10 PNPM_AUDIT_PR_BASE=HEAD^1

# JSON without `advisories` and without an `error` envelope is a shape change, not an outage:
# still the MED-2 failure, in PR mode too.
ODD_SHAPE="$WS/odd-shape.mjs"
printf '%s\n' "process.stdout.write(JSON.stringify({ metadata: {} }))" >"$ODD_SHAPE"
assert_red "PR mode: JSON with neither advisories nor an error envelope stays the MED-2 FAIL" \
  --contains "no \`advisories\` object" \
  --not-contains "did NOT run" \
  -- run_pr_guard_live "$PR_SAME" "PNPM_AUDIT_CMD=node $ODD_SHAPE" PNPM_AUDIT_RETRY_DELAY_MS=10 PNPM_AUDIT_PR_BASE=HEAD^1

guard_test_summary "test-check-pnpm-audit.sh"
