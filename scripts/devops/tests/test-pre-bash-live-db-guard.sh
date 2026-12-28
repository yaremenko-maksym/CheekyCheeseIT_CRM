#!/usr/bin/env bash
# test-pre-bash-live-db-guard.sh — proves .claude/hooks/pre-bash-live-db-guard.sh
# still refuses every real way to boot a dev server against the owner's live
# database, and stops refusing commands that merely NAME one.
#
# WHY BOTH HALVES ARE HERE. The hook exists because of PR #485 (an agent's API
# listened on :3000 against the live crm_db for two minutes, harmless by luck).
# It was then narrowed on 2026-08-18 because it also blocked
# `git show <ref>:pnpm-lock.yaml | grep -n vite` — a pure read. A narrowing is
# only trustworthy if the dangerous corpus is re-run against it, so the RED half
# below is written as "every shape #485 could have arrived in": env-var prefix,
# behind `&&`, through `sh -c`, absolute path to the binary, a wrapper, a
# command substitution, and a line whose quoting does not even parse.
#
# The last three cases are about a different failure: a hook that CRASHES exits
# non-zero too. This suite asserts on the contract (decision body / markers),
# not on rc≠0, and pins the difference explicitly.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"
. "$SELF_DIR/lib/hook-harness.sh"

HOOK="$REPO_ROOT/.claude/hooks/pre-bash-live-db-guard.sh"
SAFE_DB="postgresql://crm_user:password@localhost:5432/crm_qa"
LIVE_DB="postgresql://crm_user:password@localhost:5432/crm_db"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

h() { hook_at "$HOOK" "$@"; }

# SR-M-19 - a check whose pass does not mean what the reader assumes. "The hook allowed
# it" cannot tell a launch that was PINNED from a command the hook never RECOGNISED as a
# launch: both exit 0. Every green case that is launch-shaped therefore also asserts that
# cmdscan recognises it as a launch (assert_launch_green), and the non-launches that must
# stay quiet assert the opposite (assert_not_a_launch). Without this, deleting a launcher
# from the recognition list turns the whole suite green for the wrong reason.
RECOGNISE_PY='
import importlib.util, os, sys
spec = importlib.util.spec_from_file_location("cmdscan", os.environ["CMDSCAN"])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
hits = m.launches(m.scan(os.environ["CMD"]))
sys.exit(0 if hits else 1)
'
recognised() { CMDSCAN="$REPO_ROOT/.claude/hooks/lib/cmdscan.py" CMD="$1" python3 -I -c "$RECOGNISE_PY"; }
not_recognised() { ! recognised "$1"; }

# the command string is the argument after `-- h` in an assert_* call
_cmd_of() {
  local seen=0 a
  for a in "$@"; do
    if [ "$seen" = 2 ]; then printf '%s' "$a"; return; fi
    if [ "$seen" = 1 ] && [ "$a" = "h" ]; then seen=2; continue; fi
    [ "$a" = "--" ] && seen=1
  done
}

assert_launch_green() {
  assert_green "$@"
  local c; c="$(_cmd_of "$@")"
  assert_green "  ...and recognised as a launch (not just 'allowed'): ${c:0:80}" -- recognised "$c"
}
assert_not_a_launch() {
  local desc="$1"; shift
  assert_green "$desc" "$@"
  local c; c="$(_cmd_of "$@")"
  assert_green "  ...and NOT recognised as a launch: ${c:0:80}" -- not_recognised "$c"
}

echo "== test-pre-bash-live-db-guard.sh =="
echo

# ── green: naming a launcher is not launching it ──────────────────────────────
assert_not_a_launch "READ: git show | grep -n vite (reported false positive)" \
  -- h "git show HEAD:pnpm-lock.yaml | grep -n vite"

assert_not_a_launch "READ: ls -la node_modules/.bin/vite" \
  -- h "ls -la node_modules/.bin/vite"

assert_not_a_launch "READ: grep -rn 'pnpm dev' in the rules" \
  -- h "grep -rn 'pnpm dev' .claude/rules"

assert_not_a_launch "READ: node -e prints a string containing dist/main.js" \
  -- h "node -e \"console.log('apps/api/dist/main.js')\""

assert_not_a_launch "READ: echo quotes a launch command" \
  -- h "echo 'потом запусти: pnpm --filter @crm/api dev'"

assert_green "NOT a dev server: vitest run (self-terminates)" \
  -- h "vitest run apps/api"

assert_green "NOT a dev server: pnpm --filter @crm/web build" \
  -- h "pnpm --filter @crm/web build"

# NB: cwd is the scratch dir, not $REPO_ROOT — when these tests run from inside
# an agent worktree, $REPO_ROOT itself matches the worktree context and the case
# would pass or fail depending on where the suite was started from.
assert_green "outside a worktree/scratchpad — the owner's session is not gated" \
  -- h "pnpm --filter @crm/api dev" "$WS"

assert_launch_green "explicitly safe values: crm_qa + free port" \
  -- h "DATABASE_URL=$SAFE_DB API_PORT=3011 pnpm --filter @crm/api dev"

# An empty DATABASE_URL is only safe with PGDATABASE pinned on the same launch:
# otherwise libpq takes the database from a service file or the USER NAME, and
# PGUSER=crm_db is the live database (measured). See the red half below.
assert_launch_green "explicitly empty DATABASE_URL + PGDATABASE=crm_qa + --port 3010" \
  -- h "DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"

# ── red: every shape the #485 boot could have arrived in ──────────────────────
assert_red "bare launch: neither DATABASE_URL nor port" \
  --contains '"decision": "block"' \
  --contains 'API_PORT=3011 scripts/devops/dev-ttl.sh -- pnpm --filter @crm/api dev' \
  --contains "[pre:bash:live-db-guard] BLOCK" \
  -- h "pnpm --filter @crm/api dev"

# The stderr BLOCK line carries a non-ASCII em dash; the decision JSON escapes its own
# (\u2014), so a raw one can only come from stderr. On Windows the analyzer wrote it in
# the locale code page and it arrived as a replacement character. Red there before the
# analyzer set its streams to UTF-8.
assert_red "the stderr BLOCK line reaches the caller as UTF-8 (the em dash survives)" \
  --contains "[pre:bash:live-db-guard] BLOCK" \
  --contains " — " \
  -- h "pnpm --filter @crm/api dev"

# A Cyrillic command as raw UTF-8 (SO-sonnet-L of #1314). On Windows python read stdin in
# the locale code page, so the database name in the reason below came out as mojibake
# escapes. Red there before the analyzer set stdin to UTF-8. Built from \x escapes so
# this file adds no Cyrillic letters.
assert_green "a raw UTF-8 Cyrillic command is read as UTF-8 (the db name survives in the reason)" \
  --contains '"decision": "block"' --contains '\u0418\u0432\u0430\u043d' --not-contains "INTERNAL ERROR" \
  -- exits_2 hook_raw "$HOOK" '{"tool_name":"Bash","cwd":"'"$HOOK_TEST_WORKTREE"'","tool_input":{"command":"DATABASE_URL=postgresql://u:p@localhost:5432/crm_\xd0\x98\xd0\xb2\xd0\xb0\xd0\xbd API_PORT=3011 scripts/devops/dev-ttl.sh -- pnpm --filter @crm/api dev"}}'

assert_red "environment variable prefix points at LIVE crm_db" \
  --contains "crm_db" \
  -- h "DATABASE_URL=$LIVE_DB API_PORT=3011 pnpm --filter @crm/api dev"

# pg percent-decodes the database name before connecting, so each of these IS
# crm_db. The hook used to compare the still-encoded text (PR #579 closed the
# same hole in seed-db-guard.ts / integration-db-guard.ts). The base is the
# SAFE_DB prefix so only the name differs; the safe port keeps the port reason
# out of the way, which makes --contains "crm_db" prove the NAME reason fired.
LIVE_BASE="postgresql://crm_user:password@localhost:5432"
for enc in 'crm%5Fdb' 'crm%5fdb' '%63rm_db' 'cr%6d_db' 'crm_%64b' '%63%72%6d%5f%64%62' \
           'crm%5Fdb?sslmode=disable' '%20crm_db' 'crm_db%20' '%20crm%5Fdb%20'; do
  assert_red "encoded live database name: $enc" \
    --contains '"decision": "block"' \
    --contains "crm_db (" \
    -- h "DATABASE_URL=$LIVE_BASE/$enc API_PORT=3011 pnpm --filter @crm/api dev"
done

# Literal (not %20) leading and trailing whitespace inside the quoted value.
assert_red "spaces around live database name (literal, in quotes)" \
  --contains "crm_db (" \
  -- h "DATABASE_URL=\"$LIVE_BASE/  crm_db  \" API_PORT=3011 pnpm --filter @crm/api dev"

# FAIL CLOSED: a name the hook cannot determine is not a safe one. The old code
# had no such branch — an unparseable value simply failed to equal crm_db.
for bad in "$LIVE_BASE" "$LIVE_BASE/" "$LIVE_BASE/%20" "postgresql://crm_user@localhost:5432?sslmode=disable"; do
  assert_red "database name cannot be determined → refusal, not pass: $bad" \
    --contains '"decision": "block"' \
    --contains "cannot determine the database name" \
    -- h "DATABASE_URL='$bad' API_PORT=3011 pnpm --filter @crm/api dev"
done

# SCHEME: only postgres/postgresql. Anything else cannot be shown to reach a
# database the hook can name (and `not-a-url` / `host:port` have no scheme at all).
for bad in 'not-a-url' 'localhost:5432' "mysql://crm_user@localhost/crm_qa" "http://localhost/crm_qa" \
           "file:///crm_qa"; do
  assert_red "scheme not postgres/postgresql → refusal: $bad" \
    --contains '"decision": "block"' \
    --contains "is not postgres/postgresql" \
    -- h "DATABASE_URL='$bad' API_PORT=3011 pnpm --filter @crm/api dev"
done

# DOT SEGMENTS and every path that is not a plain name: allowlist of shape, so
# the attacker's encodings do not have to be enumerated. `/./crm_db` etc. decode
# to something with "." or "/" in it.
for enc in './crm_db' '%2e/crm_db' '%2E%2E/crm_db' '../crm_db' 'scratch/../crm_db' 'x/crm_db' \
           'crm_db/' 'crm_db/.' 'crm%2Fdb' 'crm_db%00' 'crm_db;' 'crm-qa'; do
  assert_red "path not a plain name → refusal: $enc" \
    --contains '"decision": "block"' \
    --contains "is not a plain" \
    -- h "DATABASE_URL='$LIVE_BASE/$enc' API_PORT=3011 pnpm --filter @crm/api dev"
done

# An unescaped "/" in the password moves the URL parser's idea of the path.
assert_red "unescaped / in password: name shifts, still refusal" \
  --contains '"decision": "block"' \
  -- h "DATABASE_URL='postgresql://u:p/ss@localhost:5432/crm_db' API_PORT=3011 pnpm --filter @crm/api dev"

# QUERY STRING: libpq honours dbname=, so the path says scratch while the
# connection lands in crm_db. Keys are decoded and case-folded.
for q in 'dbname=crm_db' 'dbname=crm%5Fdb' 'DBNAME=crm_db' 'dbn%61me=crm_db' 'db=crm_db' 'database=crm_db' \
         'sslmode=disable&dbname=crm_db' 'dbname=%20crm_db%20' 'dbname=a/../crm_db'; do
  assert_red "query picks live database at harmless path: $q" \
    --contains '"decision": "block"' \
    -- h "DATABASE_URL='$LIVE_BASE/crm_qa?$q' API_PORT=3011 pnpm --filter @crm/api dev"
done
# FRAGMENT (SR-H-1). urlsplit cuts at "#" and sees an empty query; libpq ends the
# path only at "?" and still applies a "?dbname=" after the fragment, so
# `postgres://h/scratch#?dbname=crm_db` is crm_db there (measured: PQconnectStart +
# PQdb, libpq 15). Any "#" is refused. The first three are the named regression
# cases; the rest pin that the refusal does not depend on what follows it.
for frag in '#?dbname=crm_db' '#?dbname=crm%5Fdb' '#?DBNAME=crm_db' '#' '#frag' '#frag?sslmode=disable'; do
  assert_red "# in URL → refusal (libpq reads past the fragment): crm_qa$frag" \
    --contains '"decision": "block"' \
    --contains "contains a # fragment" \
    -- h "DATABASE_URL='$LIVE_BASE/crm_qa$frag' API_PORT=3011 pnpm --filter @crm/api dev"
done
assert_red "the message about # names %23" \
  --contains "%23" \
  -- h "DATABASE_URL='$LIVE_BASE/crm_qa#x' API_PORT=3011 pnpm --filter @crm/api dev"
assert_red "# before path, after host" \
  --contains "contains a # fragment" \
  -- h "DATABASE_URL='postgres://crm_user@localhost:5432#/crm_db' API_PORT=3011 pnpm --filter @crm/api dev"
assert_red "query dbname without name" \
  --contains "cannot determine the database name" \
  -- h "DATABASE_URL='$LIVE_BASE/crm_qa?dbname=' API_PORT=3011 pnpm --filter @crm/api dev"

# ENVIRONMENT door: PGDATABASE is what libpq/pg use when the URL names none, and
# `DATABASE_URL=` (explicit empty) is an idiom this hook allows.
assert_red "DATABASE_URL= + PGDATABASE=crm_db" \
  --contains "PGDATABASE names the live database" \
  -- h "DATABASE_URL= PGDATABASE=crm_db API_PORT=3011 vite --port 3010"
assert_red "safe URL + PGDATABASE=crm_db" \
  --contains "PGDATABASE names the live database" \
  -- h "DATABASE_URL=$SAFE_DB PGDATABASE=crm_db API_PORT=3011 pnpm --filter @crm/api dev"
assert_red "PGDATABASE with spaces around crm_db" \
  --contains "PGDATABASE names the live database" \
  -- h "DATABASE_URL= PGDATABASE=' crm_db ' vite --port 3010"
assert_red "PGDATABASE=crm%5Fdb (not a plain name)" \
  --contains "is not a plain" \
  -- h "DATABASE_URL= PGDATABASE=crm%5Fdb vite --port 3010"
assert_red "PGDATABASE of spaces" \
  --contains "cannot determine the database name from PGDATABASE" \
  -- h "DATABASE_URL= PGDATABASE=' ' vite --port 3010"

# STRICT RULE (libpq's fallback chain). With DATABASE_URL empty, libpq takes the
# database from PGDATABASE, then a service file, then the USER NAME — PGUSER=crm_db
# is the live database (measured in libpq 15 and node-pg). So the launch must pin a
# non-empty allowlisted PGDATABASE as its OWN prefix; that single requirement also
# defeats an inherited PGUSER and every earlier export/load, none of which is
# enumerated. The cost — `DATABASE_URL= vite` alone is refused — is deliberate.
assert_red "empty URL without PGDATABASE: libpq falls back to user name" \
  --contains "PGDATABASE is not pinned inline" \
  --contains 'Corrected launches - copy one: `DATABASE_URL= PGDATABASE=crm_qa vite --port 3010` (web) or' \
  --contains 'or `DATABASE_URL= PGDATABASE=crm_qa API_PORT=3011 pnpm --filter @crm/api dev` (api)' \
  -- h "DATABASE_URL= vite --port 3010"
assert_red "PGUSER=crm_db + empty URL (user name = database name)" \
  --contains "PGDATABASE is not pinned inline" \
  -- h "DATABASE_URL= PGUSER=crm_db vite --port 3010"
assert_red "PGUSER=crm_db + empty PGDATABASE (empty means fallback to user)" \
  --contains "cannot determine the database name from PGDATABASE" \
  -- h "DATABASE_URL= PGUSER=crm_db PGDATABASE= vite --port 3010"
assert_red "a bare PGDATABASE= is no longer a way to 'reset' the value" \
  --contains "cannot determine the database name from PGDATABASE" \
  -- h "DATABASE_URL= PGDATABASE= vite --port 3010"

# PGSERVICE / PGSERVICEFILE beat PGDATABASE in libpq (measured), so they are
# refused even with PGDATABASE pinned, and with a non-empty URL too.
for svc in 'PGSERVICE=live' 'PGSERVICEFILE=/tmp/x/pg_service.conf' 'PGSERVICE=live PGSERVICEFILE=/tmp/x'; do
  assert_red "PGSERVICE*: $svc (PGDATABASE pinned)" \
    --contains "PGSERVICE / PGSERVICEFILE is set or mentioned" \
    -- h "DATABASE_URL= PGDATABASE=crm_qa $svc vite --port 3010"
  assert_red "PGSERVICE*: $svc (URL non-empty)" \
    --contains "PGSERVICE / PGSERVICEFILE is set or mentioned" \
    -- h "DATABASE_URL=$SAFE_DB $svc API_PORT=3011 pnpm --filter @crm/api dev"
done
assert_red "export PGSERVICE=... earlier in command" \
  --contains "PGSERVICE / PGSERVICEFILE is set or mentioned" \
  -- h "export PGSERVICE=live; DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"

# SRP-M-4: detection comes from the helper the file already has (assignments(): NAME=,
# printf -v, read, ${NAME:=}) and the cmdscan env, not from a pattern of its own. An
# earlier anchored regex had gaps for exactly these forms; each is a case now. A
# command that merely MENTIONS the assignment is refused too - fail closed, on purpose.
for pre in 'declare -x PGSERVICE=live;' 'declare PGSERVICE=live;' 'typeset -x PGSERVICE=live;' \
           'local PGSERVICE=live;' 'readonly PGSERVICE=live;' 'export -- PGSERVICE=live;' \
           'export PGSERVICEFILE=/tmp/x;' 'printf -v PGSERVICE %s live;' 'read -r PGSERVICE;' \
           ': ${PGSERVICE:=live};' 'A="x y" PGSERVICE=live' 'env PGSERVICE=live'; do
  assert_red "PGSERVICE: $pre" \
    --contains "PGSERVICE / PGSERVICEFILE is set or mentioned" \
    -- h "$pre DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"
done
assert_red "PGSERVICE=... as launch argument: fail closed (mention itself is refusal)" \
  --contains "PGSERVICE / PGSERVICEFILE is set or mentioned" \
  -- h "DATABASE_URL= PGDATABASE=crm_qa vite --port 3010 --note PGSERVICE=live"
assert_red "echo with PGSERVICE=... before launch: fail closed" \
  --contains "PGSERVICE / PGSERVICEFILE is set or mentioned" \
  -- h "echo PGSERVICE=live; DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"

# SR-M-1: everything that sets PGDATABASE somewhere other than the launch prefix.
# cmdscan reads an exported value; a later bare assignment, a sourced file or
# printf -v / read / ${V:=} is what the process actually gets. The strict rule
# refuses all of them because only a literal prefix on the launch counts.
for pre in 'export PGDATABASE=qa; PGDATABASE=crm_db;' 'declare -x PGDATABASE=qa; PGDATABASE=crm_db;' \
           'typeset -x PGDATABASE=qa; PGDATABASE=crm_db;' 'set -a; PGDATABASE=crm_db;' 'PGDATABASE=crm_db;' \
           'export PGDATABASE=crm_qa;' 'printf -v PGDATABASE %s crm_db;' 'read -r PGDATABASE;' \
           ': ${PGDATABASE:=crm_db};' ': ${PGDATABASE=crm_db};'; do
  assert_red "PGDATABASE not launch prefix: $pre" \
    --contains '"decision": "block"' \
    --contains "PGDATABASE" \
    -- h "$pre DATABASE_URL= vite --port 3010"
done
assert_red "an exported (not inline) PGDATABASE: the reason is 'only through export/loading'" \
  --contains "reaches the launch only through an earlier export" \
  --contains 'or `DATABASE_URL= PGDATABASE=crm_qa API_PORT=3011 pnpm --filter @crm/api dev` (api)' \
  -- h "export PGDATABASE=crm_qa; DATABASE_URL= vite --port 3010"

# SR-M-1 / ENV_LOAD: DATABASE_URL has the same gap. An export earlier in the command
# is accepted ONLY while nothing can change it afterwards.
for pre in 'export DATABASE_URL=postgresql://u@h/crm_qa; DATABASE_URL=postgresql://u@h/crm_db; API_PORT=3011' \
           'export DATABASE_URL=postgresql://u@h/crm_qa; DATABASE_URL=postgresql://u@h/crm_db; export API_PORT=3011;' \
           'export DATABASE_URL=postgresql://u@h/crm_qa; printf -v DATABASE_URL %s postgresql://u@h/crm_db; API_PORT=3011' \
           'export DATABASE_URL=postgresql://u@h/crm_qa; read -r DATABASE_URL; API_PORT=3011' \
           'export DATABASE_URL=postgresql://u@h/crm_qa; : ${DATABASE_URL:=x}; DATABASE_URL=postgresql://u@h/crm_db; API_PORT=3011' \
           'export DATABASE_URL=postgresql://u@h/crm_qa; : ${DATABASE_URL:=x}; API_PORT=3011' \
           'export DATABASE_URL=postgresql://u@h/crm_qa; : ${DATABASE_URL=x}; API_PORT=3011' \
           'export DATABASE_URL=postgresql://u@h/crm_qa; set -a; source .env; API_PORT=3011' \
           'export DATABASE_URL=postgresql://u@h/crm_qa; . ./env.sh; API_PORT=3011' \
           'export DATABASE_URL=postgresql://u@h/crm_qa; eval "$(cat .env)"; API_PORT=3011'; do
  assert_red "DATABASE_URL not launch prefix, can be changed below it: $pre" \
    --contains "DATABASE_URL is not set inline on the launch itself" \
    -- h "$pre pnpm --filter @crm/api dev"
done
# cmdscan does not record `declare -x`, so this one is already refused by the older
# "not set inline" reason; pinned as a block, not by which reason fires.
assert_red "DATABASE_URL: declare -x + bare assignment" \
  --contains '"decision": "block"' \
  -- h "declare -x DATABASE_URL=postgresql://u@h/crm_qa; DATABASE_URL=postgresql://u@h/crm_db; API_PORT=3011 pnpm --filter @crm/api dev"

# SR-H-6 — DECOYS. The pin must be among the LEADING assignment words of the launch. An
# argument that merely looks like an assignment (`--x PGDATABASE=crm_qa`) is not a pin,
# and used to switch the whole rule off. Every revert count quoted for the three groups
# above measured the tests, not the rule, because none of them carried a decoy: each
# group below repeats its cases WITH one, which is what makes reverting the rule turn
# them red for the right reason.
for pre in 'export PGDATABASE=qa; PGDATABASE=crm_db;' 'declare -x PGDATABASE=qa; PGDATABASE=crm_db;' \
           'typeset -x PGDATABASE=qa; PGDATABASE=crm_db;' 'set -a; PGDATABASE=crm_db;' \
           'export PGDATABASE=crm_qa;' 'export PGDATABASE=crm_qa; PGDATABASE=crm_db;'; do
  assert_red "DECOY PGDATABASE (argument, not prefix): $pre" \
    --contains '"decision": "block"' \
    --contains "PGDATABASE" \
    -- h "$pre DATABASE_URL= vite --port 3010 --x PGDATABASE=crm_qa"
done
for pre in 'export DATABASE_URL=postgresql://u@h/crm_qa; DATABASE_URL=postgresql://u@h/crm_db; API_PORT=3011' \
           'export DATABASE_URL=postgresql://u@h/crm_qa; printf -v DATABASE_URL %s postgresql://u@h/crm_db; API_PORT=3011' \
           'export DATABASE_URL=postgresql://u@h/crm_qa; set -a; source .env; API_PORT=3011' \
           'export DATABASE_URL=postgresql://u@h/crm_qa; eval "$(cat .env)"; API_PORT=3011'; do
  assert_red "DECOY DATABASE_URL (argument, not prefix): $pre" \
    --contains "DATABASE_URL is not set inline on the launch itself" \
    -- h "$pre pnpm --filter @crm/api dev --x DATABASE_URL=postgresql://u@h/crm_qa"
done
# The env-load group: PGDATABASE exported earlier, a file loaded, and the decoy at the end.
for load in 'set -a; source .env.local;' 'source .env;' 'eval "$(cat .env)";' 'set -o allexport;'; do
  assert_red "DECOY env-file + export PGDATABASE: $load" \
    --contains "reaches the launch only through an earlier export" \
    -- h "export PGDATABASE=crm_qa; $load DATABASE_URL= vite --port 3010 --x PGDATABASE=crm_qa"
done

# SR-H-5 — the shell expands the value AFTER the hook read it. `export U="h/crm_db?"`
# then `DATABASE_URL=postgres://$U/qa` is `postgres://h/crm_db?/qa`, which
# pg-connection-string resolves to crm_db. Any `$` or backtick in the value is refused.
for val in 'postgres://$U/qa' 'postgres://${U}/qa' 'postgres://h/$(echo crm_db)' 'postgres://h/`echo crm_db`' \
           'postgres://h/crm_$X' 'postgres://h/qa?dbname=$D'; do
  assert_red "shell expands the value after the check: $val" \
    --contains "contains shell expansion" \
    -- h "DATABASE_URL='$val' API_PORT=3011 pnpm --filter @crm/api dev"
done
assert_red "SR-H-5 literal scenario from review" \
  --contains "contains shell expansion" \
  -- h 'export U="h/crm_db?"; DATABASE_URL=postgres://$U/qa vite --port 3010'

# SR-M-7 — `env -i`, `env -u`, `env --unset` undo the pin AFTER the hook read it:
# `DATABASE_URL= PGDATABASE=crm_qa PGUSER=crm_db env -u PGDATABASE vite` reaches crm_db
# through the user-name fallback. Refused for every launch, with or without a pin.
for envform in 'env -u PGDATABASE' 'env -i' 'env --unset=PGDATABASE' 'env --unset PGDATABASE' \
               'env --ignore-environment' 'env -iu PGDATABASE' 'env -S "vite --port 3010"' \
               'env -C /tmp' 'env -v -u PGDATABASE' 'env -0u PGDATABASE' 'env -vi' 'env -' \
               '/usr/bin/env -u PGDATABASE' '"env" -u PGDATABASE' \
               "'env' -u PGDATABASE" 'env --unse=PGDATABASE' 'env --ignore-env' 'env --chdir=/tmp' \
               'env --split-string=x' 'env -u PGDATABASE -u PGUSER'; do
  assert_red "env erases the pinned value: $envform" \
    --contains "is followed by the option" \
    -- h "DATABASE_URL= PGDATABASE=crm_qa PGUSER=crm_db $envform vite --port 3010"
done
assert_red "env -u DATABASE_URL at non-empty safe URL" \
  --contains "is followed by the option" \
  -- h "DATABASE_URL=$SAFE_DB API_PORT=3011 env -u DATABASE_URL pnpm --filter @crm/api dev"

# SR-H-8 — bash computes the command word, shlex does not. Each of these runs
# `env -u PGDATABASE` in real bash (measured by the review), so the child has no
# PGDATABASE, an empty DATABASE_URL and PGUSER=crm_db. The closed answer: the command
# word must be a plain literal AND the launcher the analyzer resolved, so no spelling
# of env needs to be recognised.
for cw in '$E' '$HOME/bin/vite' '{env,-u,PGDATABASE}' '/usr/bin/en?' '"$(which env)"' '`which env`' \
          'e*v' '~/bin/vite' '\env'; do
  assert_red "command word not a plain literal: $cw" \
    --contains '"decision": "block"' \
    -- h "E=env; DATABASE_URL= PGDATABASE=crm_qa PGUSER=crm_db $cw -u PGDATABASE vite --port 3010"
done
assert_red "the same for DATABASE_URL: \$E -u DATABASE_URL" \
  --contains '"decision": "block"' \
  -- h "E=env; DATABASE_URL=$SAFE_DB API_PORT=3011 \$E -u DATABASE_URL pnpm --filter @crm/api dev"
# SR-M-12 — wrappers the hook does not model, and that rewrite the environment or privilege.
for wrap in 'exec -c' 'sudo' 'command' 'npx' 'nice' 'time' 'nohup' 'command env -u PGDATABASE'; do
  assert_red "wrapper the hook does not model: $wrap" \
    --contains "wrapper the hook does not model" \
    -- h "DATABASE_URL= PGDATABASE=crm_qa PGUSER=crm_db $wrap vite --port 3010"
done

# The launcher-equality half of the rule: tools that cmdscan resolves THROUGH to the
# launcher without recording a wrapper. dotenv / dotenvx / doppler / env-cmd /
# cross-env load or rewrite an environment (a .env may carry PGDATABASE=crm_db), and
# nothing else refused them: the written word is plain and no wrapper is recorded.
for tool in 'dotenv --' 'dotenvx run --' 'doppler run --' 'env-cmd' 'cross-env A=1' 'yarn' 'ssh host'; do
  assert_red "a tool through which the analyzer 'sees' the launch: $tool" \
    --contains "not the launcher the analyzer resolved" \
    -- h "DATABASE_URL= PGDATABASE=crm_qa $tool vite --port 3010"
done

# SR-H-9 — env options take operands. `env -P /usr/bin -u PGDATABASE` slipped past a
# walk that stopped at the first non-dash word, and the pin could be FORGED:
# `env -P PGDATABASE=crm_qa vite` makes real env swallow the assignment as the -P
# operand, while the walk counted it as a pin. Any dash-led word after env is refused.
assert_red "env -P /usr/bin -u PGDATABASE" \
  --contains "is followed by the option" \
  -- h "DATABASE_URL= PGDATABASE=crm_qa PGUSER=crm_db env -P /usr/bin -u PGDATABASE vite --port 3010"
assert_red "forged pin: env -P swallows PGDATABASE=crm_qa as operand" \
  --contains "is followed by the option" \
  -- h "DATABASE_URL= PGUSER=crm_db env -P PGDATABASE=crm_qa /abs/node_modules/.bin/vite --port 3010"
assert_red "forged pin: env -u X PGDATABASE=crm_qa" \
  --contains "is followed by the option" \
  -- h "DATABASE_URL= PGUSER=crm_db env -u X PGDATABASE=crm_qa vite --port 3010"

# SR-M-10 — EVERY env word is checked, not only the first. A second env after plain
# assignments, or env env, with the option on the later one.
for form in 'env A=1 env -u PGDATABASE' 'env env -u PGDATABASE' 'env A=1 env -i' \
            'env A=1 B=2 env --unset=PGDATABASE' 'env -- env -u PGDATABASE'; do
  assert_red "second env with option: $form" \
    --contains "is followed by the option" \
    -- h "DATABASE_URL= PGDATABASE=crm_qa PGUSER=crm_db $form vite --port 3010"
done

# SR-M-11 — assignments() ran over raw text, so a spliced name hid from it. The
# regexes now run over the shlex-normalized command.
assert_red "PGSERV''ICE=svc via declare -x (name spliced with empty quotes)" \
  --contains "PGSERVICE / PGSERVICEFILE is set or mentioned" \
  -- h "declare -x PGSERV''ICE=svc; DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"
assert_red "PGSERVICEFIL\"\"E=/tmp/x" \
  --contains "PGSERVICE / PGSERVICEFILE is set or mentioned" \
  -- h "export PGSERVICEFIL\"\"E=/tmp/x; DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"
assert_red "s''ource .env hides env-file load from ENV_LOAD" \
  --contains "DATABASE_URL is not set inline on the launch itself" \
  -- h "export DATABASE_URL=postgresql://u@h/crm_qa; s''ource .env; API_PORT=3011 pnpm --filter @crm/api dev"

NL=$'\n'
P_API="DATABASE_URL=$SAFE_DB PGDATABASE=crm_qa API_PORT=3011 pnpm --filter @crm/api dev"
P_WEB="DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"
LIVE_API="DATABASE_URL=$LIVE_DB API_PORT=3012 pnpm --filter @crm/api dev"
BARE_API="pnpm --filter @crm/api dev"

# ═══ SR-H-13 - EVERY launch in the command is judged, not only the first ═══════
# `... crm_qa ... pnpm dev & ... crm_db ... pnpm dev` was allowed because only hits[0]
# was looked at; the same with ;  &&  ||  | and a newline, and with a safe vite first.
for sep in ' & ' '; ' ' && ' ' || ' ' | ' "$NL"; do
  assert_red "second launch live (crm_db) after safe, separator [${sep//$NL/NL}]" \
    --contains "launch 2" --contains "crm_db" \
    -- h "$P_API$sep$LIVE_API"
  assert_red "first live, second safe [${sep//$NL/NL}]" \
    --contains "launch 1" --contains "crm_db" \
    -- h "$LIVE_API$sep$P_API"
  assert_red "safe web, then bare api [${sep//$NL/NL}]" \
    --contains "launch 2" \
    -- h "$P_WEB$sep$BARE_API"
done
assert_red "three launches, middle live" \
  --contains "launch 2" \
  -- h "$P_API & $LIVE_API & $P_WEB"
assert_red "three launches, last unpinned" \
  --contains "launch 3" \
  -- h "$P_API & $P_WEB & $BARE_API"
assert_launch_green "two fully pinned launches (api + web) — both judged and both pass" \
  -- h "$P_API & $P_WEB"

# ═══ SR-H-14 - package scripts that boot a server ARE launches ═════════════════
# `start` is `node dist/main` for the api and `vite preview` for the web app, and ci.yml
# and sw-smoke.spec.ts both boot the api that way, so an agent mirroring CI used to
# get no pin at all. `-r` was wrongly a value flag (it swallowed `dev`), and run-script was
# treated as exec. Each form: recognised, refused unpinned, accepted pinned.
for form in 'pnpm --filter @crm/api start' 'pnpm -C apps/api start' 'pnpm --dir apps/api start' \
            'npm start' 'npm run start' 'yarn start' 'turbo start' 'turbo run start' \
            'pnpm -r dev' 'pnpm -r start' 'pnpm run-script dev' 'pnpm run-script start' \
            'pnpm run start' 'pnpm --filter @crm/web preview' 'bun run dev'; do
  assert_green "recognised as launch: $form" -- recognised "$form"
  assert_red "unpinned — refusal: $form" \
    --contains '"decision": "block"' \
    -- h "$form"
  assert_launch_green "pinned and ported — allowed and recognised: $form" \
    -- h "DATABASE_URL=$SAFE_DB PGDATABASE=crm_qa API_PORT=3011 $form"
done
for nl in 'pnpm test' 'pnpm install' 'pnpm add start-foo' 'pnpm --filter @crm/api test' \
          'pnpm build' 'pnpm typecheck' 'npm run build' 'pnpm --filter @crm/e2e test'; do
  assert_not_a_launch "not a launch (and must not become one): $nl" -- h "$nl"
done

# ═══ SR-H-15 - our own wrapper run THROUGH an interpreter ═════════════════════
# `bash scripts/devops/dev-ttl.sh -- <launch>` was allowed with NO pin while the same
# command without `bash` was refused: the 2026-08-05 shape through a side door.
for w in 'bash scripts/devops/dev-ttl.sh -- pnpm --filter @crm/api dev' \
         'sh scripts/devops/dev-ttl.sh --ttl 60 -- vite --port 3010' \
         'bash -x scripts/devops/dev-ttl.sh -- pnpm --filter @crm/api dev' \
         'zsh scripts/devops/dev-ttl.sh -- pnpm -r dev' \
         'dash scripts/devops/dev-ttl.sh -- pnpm --filter @crm/api start'; do
  assert_green "recognised as launch: $w" -- recognised "$w"
  assert_red "interpreter + dev-ttl.sh without pin — refusal: $w" \
    --contains '"decision": "block"' \
    -- h "$w"
  assert_red "...and with pin: interpreter — wrapper the hook does not model: $w" \
    --contains "wrapper the hook does not model" \
    -- h "DATABASE_URL=$SAFE_DB PGDATABASE=crm_qa API_PORT=3011 $w"
done
# bash.exe is not unwrapped, so it carries no wrapper name; it is still refused, pinned or not.
w='bash.exe scripts/devops/dev-ttl.sh -- pnpm --filter @crm/api dev'
assert_green "recognised as launch: $w" -- recognised "$w"
assert_red "bash.exe + dev-ttl.sh without pin — refusal" \
  --contains '"decision": "block"' \
  -- h "$w"
assert_red "bash.exe + dev-ttl.sh with pin — refusal" \
  --contains '"decision": "block"' \
  -- h "DATABASE_URL=$SAFE_DB PGDATABASE=crm_qa API_PORT=3011 $w"
# export.exe is not the builtin: it fails, and the launch keeps the inherited environment.
assert_launch_green "a real export pins a launch behind dev-ttl.sh" \
  -- h "export DATABASE_URL=$SAFE_DB PGDATABASE=crm_qa API_PORT=3011; scripts/devops/dev-ttl.sh -- pnpm --filter @crm/api dev"
for e in export.exe export.cmd export.bat; do
  assert_red "$e pins nothing" \
    --contains '"decision": "block"' \
    -- h "$e DATABASE_URL=$SAFE_DB PGDATABASE=crm_qa API_PORT=3011; scripts/devops/dev-ttl.sh -- pnpm --filter @crm/api dev"
done

# SR-H-6: only the first launch in a segment is judged. An argument spelled pnpm.cmd must
# not take the place of the launch after it, and no platform has to run it for this.
PIN="DATABASE_URL=$SAFE_DB PGDATABASE=crm_qa API_PORT=3011"
TTL="scripts/devops/dev-ttl.sh --"
for t in "env DATABASE_URL=$LIVE_DB tsx watch x.ts pnpm.cmd dev vite"          "env DATABASE_URL=$LIVE_DB pnpm.cmd dev vite"          "env -u DATABASE_URL pnpm.cmd dev vite"          "tsx watch x.ts pnpm.cmd dev vite"          "pnpm.cmd dev vite"; do
  assert_red "pnpm.cmd does not displace the launch: $t"     --contains "is not the launcher the analyzer resolved"     -- h "$PIN $TTL pnpm exec $t"
done
assert_red "pnpm.cmd does not displace the launch with the wrong port"   --contains '"decision": "block"'   -- h "DATABASE_URL=$SAFE_DB PGDATABASE=crm_qa $TTL pnpm exec pnpm.cmd --port 3011 dev pnpm dev"
assert_red "pnpm.cmd as the only launch is still refused behind a pin"   --contains '"decision": "block"'   -- h "$PIN $TTL pnpm.cmd --filter @crm/api dev"

# ═══ SR-M-18 - a comment is not a command ═════════════════════════════════════
# A line that begins with # was a segment whose command word was `#`, and the words after
# it were judged as a launch: a full refusal for a comment.
assert_not_a_launch "comment line with launch inside" -- h '# pnpm --filter @crm/api dev'
assert_not_a_launch "comment after command" -- h 'ls -la # then run vite --port 3000'
assert_not_a_launch "comment on second line" -- h "ls${NL}# pnpm --filter @crm/api dev"
assert_launch_green "comment after PINNED launch mentions crm_db and 3001" \
  -- h "$P_API # not crm_db, not :3001"
assert_launch_green "# inside a word — not a comment" \
  -- h "$P_API --note a#b"
assert_red "comment does not hide the next line" \
  --contains '"decision": "block"' \
  -- h "# harmless${NL}$BARE_API"
assert_red "comment after ; does not hide next launch" \
  --contains '"decision": "block"' \
  -- h "ls; # note${NL}$BARE_API"

# Backlog 249: an operator inside a comment does not start a command. The comment-keeping second
# reading is skipped only when the "#" can be nothing but a comment (plain words before it).
assert_not_a_launch "249: a launch after an operator inside a comment" -- h "echo hi # note && $BARE_API"
assert_not_a_launch "249: the same on the second line, quotes after it" \
  -- h "ls; echo hi${NL}# note; $BARE_API${NL}ls \"x\""
for hidden in "echo hi # note${NL}$BARE_API" "echo hi # note \\${NL}$BARE_API" "echo a#b && $BARE_API" \
  "echo 'a # b' && $BARE_API" "echo a"$'\r'"# && $BARE_API" \
  "histchars=ab, ; echo # && $BARE_API" "cat <(true) # ; $BARE_API"; do
  assert_red "249: still refused: $hidden" --contains '"decision": "block"' -- h "$hidden"
done

# ═══ SHARED LIBRARY: the comment stripper in lib/cmdscan.py ════════════════════
# Three hooks consume it (devserver-ttl-gate, safety and THIS one; each has its own case in
# its own suite). The stripper read the previous character to decide a "#" starts a comment,
# and an ESCAPED space leaves a space there without ending the word: `echo a\ # && <launch>`
# had the launch dropped as a comment. bash: "#" begins a comment only at a word start; an
# escaped space does not end a word. (This file exercises pre:bash:live-db-guard.)
assert_red "live-db: launch hidden after escaped space and #: echo a\\ # && ..." \
  --contains '"decision": "block"' \
  -- h "echo a\\ # && $BARE_API"
assert_red "live-db: same with ;" \
  --contains '"decision": "block"' \
  -- h "echo a\\ # ; $BARE_API"
assert_red "live-db: quote, then escaped space" \
  --contains '"decision": "block"' \
  -- h "echo 'x'\\ # && $BARE_API"
assert_red "live-db: escaped newline does not end a word" \
  --contains '"decision": "block"' \
  -- h "echo a\\${NL}# && $BARE_API"
assert_red "live-db: three backslashes — space stays escaped" \
  --contains '"decision": "block"' \
  -- h "echo \\\\\\ # && $BARE_API"
assert_not_a_launch "live-db: two backslashes — the slash itself is escaped, the space splits words, this is a comment" \
  -- h "echo a\\\\ # $BARE_API"

# The fail-closed half: launches() also reads the command WITHOUT comment stripping, so a
# future slip in the stripper can only produce a refusal, never silence. Proven on its own
# by breaking the stripper on purpose (every # becomes a comment, the old bug) and checking
# the launch is still found; genuine comments still must not become launches.
BROKEN_STRIPPER_PY='
import importlib.util, os, sys
spec = importlib.util.spec_from_file_location("cmdscan", os.environ["CMDSCAN"])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
m._starts_word = lambda text, i: True
sys.exit(0 if m.launches(m.scan(os.environ["CMD"])) else 1)
'
with_broken_stripper() { CMDSCAN="$REPO_ROOT/.claude/hooks/lib/cmdscan.py" CMD="$1" python3 -I -c "$BROKEN_STRIPPER_PY"; }
without_broken_stripper() { ! with_broken_stripper "$1"; }
assert_green "union: with BROKEN stripper, launch after escaped space still found" \
  -- with_broken_stripper "echo a\\ # && pnpm --filter @crm/api dev"
assert_green "union: with broken stripper — same with ;" \
  -- with_broken_stripper "echo a\\ # ; vite --port 3010"
assert_green "union: with broken stripper real comment still not launch" \
  -- without_broken_stripper "echo hi # pnpm --filter @crm/api dev"
assert_green "union: with broken stripper comment line not launch" \
  -- without_broken_stripper "# pnpm --filter @crm/api dev"

# ═══ SR-M-22 - the word-boundary rule must be observable HERE, not masked ═══════
# The comment-free second reading finds a launch the stripper hid, so a regression in the
# stripper's word-boundary rule left every case above green (measured: with the backslash
# check disabled this file stayed 429/0). A launch found ONLY by the second reading carries
# the label "[comment-free reading]"; for the escaped-space cases the stripper must find the
# launch by itself, so the label must be ABSENT. That pins the rule, not its fallback.
for esc in "echo a\\ # && $BARE_API" "echo a\\ # ; $BARE_API" "echo 'x'\\ # && $BARE_API"; do
  assert_red "word boundary rule itself finds launch (no second-reading labels): $esc" \
    --contains '"decision": "block"' \
    --not-contains "comment-free reading" \
    -- h "$esc"
done

# ═══ SR-H-20 - shapes the stripper cannot know about are caught by the second reading ══
# A parameter expansion whose default value holds a space then #, and a process substitution
# immediately followed by #, both run the next command in bash and zsh (verified in both).
# They are refused, and they carry the label: the second reading did the work.
assert_red "SR-H-20 form 1: \${x:- #} then launch" \
  --contains '"decision": "block"' \
  --contains "comment-free reading" \
  -- h "echo \${x:- #}; $BARE_API"
assert_red "SR-H-20 form 2: <(true)# then launch" \
  --contains '"decision": "block"' \
  --contains "comment-free reading" \
  -- h "cat <(true)# ; $BARE_API"

# ═══ SR-M-21 / SR-H-24 - an interpreter in front of dev-ttl.sh ═════════════════
# SR-M-21: any flag may precede the wrapper (-o pipefail, --norc, --, +x, -O extglob,
# --rcfile F) - the PR #485 shape, a launch with no pin. They are found by scanning forward
# for the dev-ttl.sh token rather than by a taxonomy of shell flags.
# SR-H-24: that scan must NEVER step over a flag that carries CODE. `bash -c '<payload>'
# dev-ttl.sh` has the payload as the command and dev-ttl.sh as $0; the first forward scan
# jumped over -c and its payload, so the string bash runs was never scanned (a hidden
# payload bought a wrapped launch a pin - the trade was a MED for a HIGH). A code flag
# before the token cancels the unwrap, so the payload reaches nested-code scanning.
for flags in '-o pipefail' '--norc' '--' '+x' '-O extglob' '--rcfile /tmp/rc' '-x -e' '-eu'; do
  assert_green "recognised as launch: bash $flags dev-ttl.sh" \
    -- recognised "bash $flags scripts/devops/dev-ttl.sh -- $BARE_API"
  assert_red "bash $flags dev-ttl.sh without pin — refusal" \
    --contains '"decision": "block"' \
    -- h "bash $flags scripts/devops/dev-ttl.sh -- $BARE_API"
  assert_red "bash $flags dev-ttl.sh with pin — interpreter not modelled" \
    --contains "wrapper the hook does not model" \
    -- h "DATABASE_URL=$SAFE_DB PGDATABASE=crm_qa API_PORT=3011 bash $flags scripts/devops/dev-ttl.sh -- pnpm --filter @crm/api dev"
done
# the payload behind -c is a launch: it must be FOUND, and refused (no pin)
for form in "bash -c '$BARE_API' dev-ttl.sh" "sh -c '$BARE_API' x dev-ttl.sh" "bash -ec '$BARE_API' x dev-ttl.sh" \
            "bash -o pipefail -c '$BARE_API' dev-ttl.sh"; do
  assert_green "payload behind -c found as launch: $form" -- recognised "$form"
  assert_red "a payload after -c is refused, dev-ttl.sh here is \$0, not a wrapper: $form" \
    --contains '"decision": "block"' \
    -- h "$form"
done

# ═══ SR-H-24, the FAMILY: a code flag's payload is never discarded, wherever it sits ═══
# Three attempts: the first discarded the payload with the tokens in front of a wrapper, the
# second guarded ONE position (a code flag before the wrapper token) and still lost
# `bash --rcfile dev-ttl.sh -c '<payload>'`, and only the third made it an invariant that does
# not depend on position (every code flag's payload in the interpreter's whole token list goes
# to nested-code scanning, whether or not any unwrap happens). The sweep puts ONE payload - a
# launch with no pin - at every placement in the option region, before the wrapper token,
# after it, as an operand of --rcfile / --init-file / -o / +o / -O / +O, in a combined short
# group, behind --, repeated. Every placement must be found as a launch and refused.
for sh in bash sh dash zsh ksh; do
  for t in "-c '@P@' @W@" "@W@ -c '@P@'" "--rcfile @W@ -c '@P@'" "--init-file @W@ -c '@P@'" \
           "-o pipefail -c '@P@' @W@" "-o @W@ -c '@P@'" "-O extglob -c '@P@' @W@" "+O @W@ -c '@P@'" \
           "+o @W@ -c '@P@'" "-ec '@P@' x @W@" "-xc '@P@' @W@" "-c '@P@' -- @W@" "@W@ -- -c '@P@'" \
           "-x -e -c '@P@' @W@ -- ls" "@W@ -x -c '@P@'" "-c '@P@' -c '@P@' @W@" \
           "-c 'ls' -c '@P@' @W@" "-c 'ls' -c '@P@'" "-c 'ls' x -ec '@P@'"; do
    cmd="$sh ${t//@P@/pnpm --filter @crm/api dev}"; cmd="${cmd//@W@/dev-ttl.sh}"
    assert_red "SR-H-24 (family): $cmd" \
      --contains '"decision": "block"' \
      -- h "$cmd"
  done
done

# ═══ the two LOW message defects: advice that names the forms ═════════════════
# `pnpm exec nest start --debug` and `pnpm ... exec node --inspect dist/main` were refused
# with "write the launcher directly", which does not say what to write.
for form in 'pnpm exec nest start --debug' 'pnpm --filter @crm/api exec node --inspect dist/main'; do
  assert_red "refusal names working forms: $form" \
    --contains 'node --inspect apps/api/dist/main' \
    --contains 'NODE_OPTIONS=--inspect pnpm' \
    -- h "DATABASE_URL=$SAFE_DB PGDATABASE=crm_qa API_PORT=3011 $form"
done
assert_launch_green "named form 1 really accepted: node --inspect" \
  -- h "DATABASE_URL=$SAFE_DB PGDATABASE=crm_qa API_PORT=3011 node --inspect apps/api/dist/main"
assert_launch_green "named form 2 really accepted: NODE_OPTIONS=--inspect" \
  -- h "NODE_OPTIONS=--inspect DATABASE_URL=$SAFE_DB PGDATABASE=crm_qa API_PORT=3011 pnpm --filter @crm/api dev"
# Backlog 582: the TTL gate refuses both forms as written, so the advice names the wrapper, and
# the wrapped forms pass here (their TTL half: test-pre-bash-devserver-ttl-gate.sh).
assert_red "the refusal names the TTL wrapper the other gate asks for" \
  --contains 'scripts/devops/dev-ttl.sh --' \
  -- h "DATABASE_URL=$SAFE_DB PGDATABASE=crm_qa API_PORT=3011 pnpm exec nest start --debug"
for form in 'node --inspect apps/api/dist/main' 'node apps/api/dist/main' 'pnpm --filter @crm/api dev'; do
  assert_launch_green "a pinned launch behind the TTL wrapper is allowed: $form" \
    -- h "DATABASE_URL=$SAFE_DB PGDATABASE=crm_qa API_PORT=3011 scripts/devops/dev-ttl.sh -- $form"
done

# TWO VIEWS, REFUSE IF EITHER MATCHES. Normalizing through shlex resolves spliced quotes
# but flattens the command: newlines vanish, so a pattern anchored on the start of a
# statement no longer matches `source .env` on its own line. The raw-text pass catches
# it; the normalized pass catches the spliced form. Removing either one turns a case
# below red.
NL=$'\n'
assert_red "source .env on its own line (normalization loses line boundaries)" \
  --contains "DATABASE_URL is not set inline on the launch itself" \
  -- h "export DATABASE_URL=$SAFE_DB${NL}source .env${NL}API_PORT=3011 pnpm --filter @crm/api dev"
assert_red ". ./env.sh on its own line" \
  --contains "DATABASE_URL is not set inline on the launch itself" \
  -- h "export DATABASE_URL=$SAFE_DB${NL}. ./env.sh${NL}API_PORT=3011 pnpm --filter @crm/api dev"
assert_red "set -a on its own line, then source" \
  --contains "DATABASE_URL is not set inline on the launch itself" \
  -- h "export DATABASE_URL=$SAFE_DB${NL}set -a${NL}source .env${NL}API_PORT=3011 pnpm --filter @crm/api dev"

# env-file loaders with an empty URL and no pinned PGDATABASE: refused by the strict rule.
for load in 'set -a; source .env.local;' 'source .env;' '. ./env.sh;' 'eval "$(cat .env)";' 'set -o allexport;'; do
  assert_red "env-file + empty DATABASE_URL without PGDATABASE: $load" \
    --contains "PGDATABASE is not pinned inline" \
    -- h "$load DATABASE_URL= vite --port 3010"
done
assert_red "--env-file + empty DATABASE_URL without PGDATABASE" \
  --contains "PGDATABASE is not pinned inline" \
  -- h "DATABASE_URL= node --env-file=.env apps/api/dist/main.js"


# PINNED GREENS: a guard that refuses legitimate scratch URLs gets switched off,
# which is as bad as one that admits the live database.
for ok in crm_qa crm_db_scratch crm_dbx xcrm_db CRM_DB Crm_Db crm_db1 crm qa1 'crm%5Fqa' '%63rm_qa'; do
  assert_launch_green "allowed name: $ok" \
    -- h "DATABASE_URL='$LIVE_BASE/$ok' API_PORT=3011 pnpm --filter @crm/api dev"
done
assert_launch_green "scheme postgres:// (short form)" \
  -- h "DATABASE_URL='postgres://crm_user:password@localhost:5432/crm_qa' API_PORT=3011 pnpm --filter @crm/api dev"
assert_launch_green "uppercase scheme: urlsplit lowercases it, the name checks still run" \
  -- h "DATABASE_URL='POSTGRESQL://crm_user@localhost:5432/crm_qa' API_PORT=3011 pnpm --filter @crm/api dev"
assert_launch_green "URL without port and without password" \
  -- h "DATABASE_URL='postgresql://crm_user@localhost/crm_qa' API_PORT=3011 pnpm --filter @crm/api dev"
assert_launch_green "foreign query parameters" \
  -- h "DATABASE_URL='$LIVE_BASE/crm_qa?sslmode=require&application_name=x&connect_timeout=5' API_PORT=3011 pnpm --filter @crm/api dev"
assert_launch_green "query dbname = safe name" \
  -- h "DATABASE_URL='$LIVE_BASE/crm_qa?dbname=crm_qa' API_PORT=3011 pnpm --filter @crm/api dev"
assert_launch_green "options without crm_db" \
  -- h "DATABASE_URL='$LIVE_BASE/crm_qa?options=-c%20statement_timeout%3D5000' API_PORT=3011 pnpm --filter @crm/api dev"
# The wrapper itself is fine; only the forms that CLEAR or SPLIT the environment are not.
assert_launch_green "ordinary env wrapper with pinned values" \
  -- h "env DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"
assert_red "ANY option after env — refusal, even harmless -v: option operands the hook does not model" \
  --contains "is followed by the option" \
  -- h "env -v DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"
assert_launch_green "env -- limits options, only assignments after" \
  -- h "env -- DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"
assert_red "env --null is refused too: a closed definition of a 'plain' launch, not a list of dangerous options" \
  --contains "is followed by the option" \
  -- h "env --null DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"
assert_launch_green "env with assignment whose value looks like a flag: FOO=-i" \
  -- h "env FOO=-i DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"
assert_launch_green "dev-ttl.sh wrapper: pinning stays in leading words" \
  -- h "scripts/devops/dev-ttl.sh --ttl 7200 -- DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"
assert_launch_green "PGDATABASE safe + empty DATABASE_URL" \
  -- h "DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"
assert_launch_green "inline DATABASE_URL beats early export + env-file load" \
  -- h "export DATABASE_URL=postgresql://u@h/crm_live; set -a; source .env; DATABASE_URL=$SAFE_DB API_PORT=3011 pnpm --filter @crm/api dev"
assert_launch_green "PGUSER=crm_db but PGDATABASE pinned — pinned name beats user" \
  -- h "DATABASE_URL= PGUSER=crm_db PGDATABASE=crm_qa vite --port 3010"
assert_launch_green "env-file but PGDATABASE pinned inline" \
  -- h "set -a; source .env.local; DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"
assert_launch_green "env-file but DATABASE_URL non-empty and safe (URL path beats PGDATABASE)" \
  -- h "set -a; source .env.local; DATABASE_URL=$SAFE_DB API_PORT=3011 pnpm --filter @crm/api dev"
assert_launch_green "export of safe DATABASE_URL without re-assignment" \
  -- h "export DATABASE_URL=$SAFE_DB; export API_PORT=3011; pnpm --filter @crm/api dev"
assert_launch_green "dot as argument (cd .) — not source" \
  -- h "cd . && DATABASE_URL= PGDATABASE=crm_qa vite --port 3010"
assert_launch_green "name containing crm_db inside another word in options: crm_db_x" \
  -- h "DATABASE_URL='$LIVE_BASE/crm_qa?options=-c%20app.crm_db_x%3D1' API_PORT=3011 pnpm --filter @crm/api dev"

# The decoding must not turn into a blanket refusal of other databases.
assert_launch_green "encoded but NOT live name: crm%5Fqa" \
  -- h "DATABASE_URL=$LIVE_BASE/crm%5Fqa API_PORT=3011 pnpm --filter @crm/api dev"

assert_launch_green "safe name with query: crm_qa?sslmode=disable" \
  -- h "DATABASE_URL=$LIVE_BASE/crm_qa?sslmode=disable API_PORT=3011 pnpm --filter @crm/api dev"

assert_red "safe DB, but the owner's live port 3001" \
  --contains "3001" \
  -- h "DATABASE_URL=$SAFE_DB API_PORT=3001 pnpm --filter @crm/api dev"

assert_red "inside &&: cd apps/api && nest start --watch" \
  --contains '"decision": "block"' \
  -- h "cd apps/api && nest start --watch"

assert_red "via sh -c" \
  --contains '"decision": "block"' \
  -- h "sh -c 'pnpm --filter @crm/api dev'"

assert_red "absolute path to vite binary" \
  --contains '"decision": "block"' \
  -- h "$REPO_ROOT/node_modules/.bin/vite --host"

assert_red "built API directly: node apps/api/dist/main.js" \
  --contains '"decision": "block"' \
  -- h "node apps/api/dist/main.js"

assert_red "wrappers nohup+env over background launch" \
  --contains '"decision": "block"' \
  -- h "nohup env DATABASE_URL=$LIVE_DB pnpm dev &"

assert_red "timeout 600 before launch" \
  --contains '"decision": "block"' \
  -- h "timeout 600 pnpm --filter @crm/api dev"

assert_red "TTL wrapper present but env not set" \
  --contains '"decision": "block"' \
  -- h "scripts/devops/dev-ttl.sh --ttl 7200 -- pnpm --filter @crm/api dev"

assert_red "substitution in command position: \$(echo pnpm) dev" \
  --contains '"decision": "block"' \
  -- h "\$(echo pnpm) dev"

assert_red "quotes do not parse — the parse is degraded, but the launch is still caught" \
  --contains '"decision": "block"' \
  -- h "pnpm --filter @crm/api dev \"unbalanced"

# ── attempts to bypass the narrowing (each found by a run, not by review) ───────────
# `eval` really slipped through: the old substring rule caught it, the first narrowing
# did not. So the case lives here, not in the PR description.
assert_red "BYPASS: eval 'pnpm dev'" \
  --contains '"decision": "block"' \
  -- h "eval 'pnpm --filter @crm/api dev'"

assert_red "BYPASS: quotes inside command name (p''npm)" \
  --contains '"decision": "block"' \
  -- h "p''npm --filter @crm/api dev"

assert_red "BYPASS: command name in quotes (\"pnpm\" dev)" \
  --contains '"decision": "block"' \
  -- h "\"pnpm\" dev"

assert_red "BYPASS: escaped name (\\pnpm dev)" \
  --contains '"decision": "block"' \
  -- h "\\pnpm dev"

assert_red "BYPASS: env -i + absolute path to nest" \
  --contains '"decision": "block"' \
  -- h "env -i DATABASE_URL=postgresql://h/crm_db /abs/node_modules/.bin/nest start"

assert_red "BYPASS: bash -c 'exec pnpm dev'" \
  --contains '"decision": "block"' \
  -- h "bash -c 'exec pnpm dev'"

assert_red "BYPASS: xargs -I{} pnpm dev" \
  --contains '"decision": "block"' \
  -- h "xargs -I{} pnpm dev"

assert_red "BYPASS: pnpm -r --filter=@crm/api run dev" \
  --contains '"decision": "block"' \
  -- h "pnpm -r --filter=@crm/api run dev"

# ── findings from security-review PR #561 ──────────────────────────────────────────
# Systematic coverage — test-hook-command-corpus.sh. Here named
# findings: in each of them parsing did not fail, it confidently answered WRONG.
assert_red "REVIEW HIGH-1: env -i — claimed covered in PR body, but passed" \
  --contains '"decision": "block"' \
  -- h "env -i pnpm dev"

assert_red "REVIEW HIGH-1: sudo -s (-s does not take a value)" \
  --contains '"decision": "block"' \
  -- h "sudo -s pnpm dev"

assert_red "REVIEW HIGH-2: { pnpm dev ; } — '{' as a command word" \
  --contains '"decision": "block"' \
  -- h "{ pnpm dev ; }"

assert_red "REVIEW HIGH-3: unknown wrapper script" \
  --contains '"decision": "block"' \
  -- h "script -q /dev/null pnpm dev"

assert_red "REVIEW HIGH-3: find -exec" \
  --contains '"decision": "block"' \
  -- h "find . -maxdepth 0 -exec pnpm dev \\;"

# MED-5: a prefix on a NEIGHBORING segment does nothing for the launch — it inherits
# the live pair. This is incident #485's shape, and a flat dictionary used to whiten it.
assert_red "REVIEW MED-5: safe prefix on neighboring segment, not on launch" \
  --contains '"decision": "block"' \
  -- h "DATABASE_URL=$SAFE_DB API_PORT=3011 echo ok && pnpm dev"

assert_red "REVIEW MED-5: launch BEFORE export — segment order matters" \
  --contains '"decision": "block"' \
  -- h "pnpm dev ; export DATABASE_URL=$SAFE_DB API_PORT=3011"

assert_red "REVIEW LOW: API_PORT=03001 — to Node this is 3001" \
  --contains "3001" \
  -- h "API_PORT=03001 DATABASE_URL=$SAFE_DB pnpm --filter @crm/api dev"

assert_green "export really carries to the next segment" \
  -- h "export DATABASE_URL=$SAFE_DB
export API_PORT=3011
pnpm dev"

# ── found already AFTER the fix ──────────────────────────────────────────────────
assert_red "BYPASS-2: env -S splits string and runs it" \
  --contains '"decision": "block"' \
  -- h "env -S 'pnpm dev'"

# ── crash is not a verdict (AC6) ──────────────────────────────────────────────
BROKEN="$(hook_with_broken_lib "$WS" pre-bash-live-db-guard.sh)"

# These two labels are in ENGLISH while their neighbours are not, and that is
# deliberate rather than a half-finished job: the hook body cites the first one
# by name ("BROKEN analyzer + a dangerous launch"), and a cross-reference that
# resolves to nothing is the same defect as a stale guarantee (CR-M-4). Labels
# are otherwise out of scope for the translation — nothing asserts against them.
assert_red "BROKEN analyzer + a dangerous launch: blocks, but labelled DEGRADED" \
  --contains "INTERNAL ERROR" \
  --contains "DEGRADED MODE" \
  -- hook_at "$BROKEN" "pnpm --filter @crm/api dev"

assert_red "BROKEN analyzer + a harmless read: NOT a verdict (no decision contract)" \
  --contains "INTERNAL ERROR" \
  --not-contains "decision" \
  -- hook_at "$BROKEN" "grep -rn 'pnpm dev' .claude/rules"

# The analyzer file itself, broken and then missing (the cases above break the shared
# lib/cmdscan.py). Each copy carries the rest of lib/, so the case fails for its reason.
assert_red "analyzer crash (lib/live_db_guard_analyzer.py does not parse): DEGRADED, not a verdict" \
  --contains "INTERNAL ERROR" \
  --contains "DEGRADED MODE" \
  -- hook_at "$(hook_with_lib_file "$WS" pre-bash-live-db-guard.sh live_db_guard_analyzer.py broken)" \
  "pnpm --filter @crm/api dev"

assert_red "analyzer file missing (lib/live_db_guard_analyzer.py deleted): DEGRADED, not a verdict" \
  --contains "INTERNAL ERROR" \
  --contains "DEGRADED MODE" \
  -- hook_at "$(hook_with_lib_file "$WS" pre-bash-live-db-guard.sh live_db_guard_analyzer.py missing)" \
  "pnpm --filter @crm/api dev"

# Backlog 249: degraded mode names the same package-script spellings the analyzer does - a
# directory-selecting flag with its value, the long form `run-script`, and the bun runner.
# Each is first shown to be a launch to the WORKING analyzer, so the degraded case cannot pass
# by refusing something the analyzer would allow.
for c in "pnpm -C apps/api dev" "pnpm --dir apps/api dev" "npm --prefix apps/api run dev" \
  "yarn --cwd apps/api dev" "npm run-script dev" "pnpm run-script start" "bun run dev" "bun dev"; do
  assert_red "249 analyzer: a launch: $c" --contains '"decision": "block"' -- h "$c"
  assert_red "249 BROKEN analyzer: the same launch is labelled DEGRADED: $c" \
    --contains "INTERNAL ERROR" \
    --contains "DEGRADED MODE" \
    -- hook_at "$BROKEN" "$c"
done

assert_red "TRAP: hook with broken bash also gives rc≠0 — but no decision contract" \
  --contains "syntax error" \
  --not-contains "decision" \
  -- hook_at "$(hook_with_broken_bash "$WS")" "pnpm --filter @crm/api dev"

# ── Windows payloads ──────────────────────────────────────────────────────────
# The harness reports cwd with backslashes on Windows, and the CONTEXT regex
# looks for .claude/worktrees/ with slashes: before the hook normalised cwd, the
# guard exited 0 for every agent on that OS.
WIN_WT='C:\Users\dev\CheekyCheeseIT_CRM\.claude\worktrees\agent-guard-test'

assert_red "Windows payload: launch against the live DB from a backslash worktree cwd" \
  --contains '"decision": "block"' \
  -- h "DATABASE_URL=$LIVE_DB API_PORT=3011 pnpm --filter @crm/api dev" "$WIN_WT"

assert_red "Windows payload: launch with an inherited DATABASE_URL" \
  --contains '"decision": "block"' \
  -- h "pnpm --filter @crm/api dev" "$WIN_WT"

assert_launch_green "Windows payload: pinned safe values pass" \
  -- h "DATABASE_URL=$SAFE_DB API_PORT=3011 pnpm --filter @crm/api dev" "$WIN_WT"

assert_green "Windows payload: a checkout outside worktrees is not gated" \
  -- h "pnpm --filter @crm/api dev" 'C:\Users\dev\CheekyCheeseIT_CRM'

assert_red "Windows payload: BROKEN analyzer in a backslash worktree cwd still blocks" \
  --contains "DEGRADED MODE" \
  -- hook_at "$BROKEN" "pnpm --filter @crm/api dev" "$WIN_WT"

assert_red "Windows payload: cd into a backslash worktree path from the main checkout" \
  --contains '"decision": "block"' \
  -- h "cd '$WIN_WT' && pnpm --filter @crm/api dev" 'C:\Users\dev\CheekyCheeseIT_CRM'

# ── SR-M-15: an inner env overrides the pin ─────────────────────────────────
PIN3="DATABASE_URL=$SAFE_DB PGDATABASE=crm_qa API_PORT=3011"
DT="scripts/devops/dev-ttl.sh --"
RUN="pnpm --filter @crm/api dev"
for c in "$PIN3 $DT pnpm exec env DATABASE_URL=$LIVE_DB pnpm dev" \
         "$PIN3 $DT pnpm --filter @crm/api exec env DATABASE_URL=$LIVE_DB pnpm dev" \
         "$PIN3 $DT pnpm exec /usr/bin/env API_PORT=3001 pnpm dev" \
         "$PIN3 $DT pnpm exec env.exe API_PORT=3001 pnpm dev" \
         "$PIN3 $DT pnpm exec /usr/local/bin/cross-env API_PORT=3001 pnpm dev" \
         "$PIN3 $DT pnpm exec Cross-Env.cmd API_PORT=3001 pnpm dev" \
         "$PIN3 $DT pnpm exec cross-env DATABASE_URL=$LIVE_DB pnpm dev" \
         "$PIN3 $DT pnpm exec DATABASE_URL=$LIVE_DB pnpm dev"; do
  # Some of these are refused earlier, for an unknown command word; any refusal will do.
  assert_red "SR-M-15: ${c:0:110}" --contains '"decision": "block"' -- h "$c"
done
assert_red "SR-M-15, the specific reason" \
  --contains "rewrites its environment" \
  -- h "$PIN3 $DT pnpm exec env DATABASE_URL=$LIVE_DB pnpm dev"
assert_launch_green "a launch with no inner env stays allowed" -- h "$PIN3 $DT $RUN"

# ── SR-H-7: a second --ttl does not hide the live URL behind the -- ─────────
for l in "pnpm --filter @crm/api dev" "pnpm dev" "vite --port 3010" "node apps/api/dist/main" "nest start"; do
  assert_red "SR-H-7: ${l}" --contains '"decision": "block"' \
    -- h "$PIN3 scripts/devops/dev-ttl.sh --ttl 5 --ttl 6 -- DATABASE_URL=$LIVE_DB $l"
done
assert_red "SR-M-21: the script runs node -- apps/api/dist/main as one command" \
  --contains '"decision": "block"' -- h "scripts/devops/dev-ttl.sh node -- apps/api/dist/main"
assert_launch_green "one --ttl N before the -- stays allowed" \
  -- h "$PIN3 scripts/devops/dev-ttl.sh --ttl 5 -- $RUN"

# ── SR-M-18: quotes inside a word do not get past the fast path ─────────────
assert_red "SR-M-18: a quote-spliced launch word" --contains '"decision": "block"' \
  -- h "pnpm --filter @crm/api d''ev"

# ── SR-M-13: an export that may never run is not a pin ──────────────────────
EX="DATABASE_URL=$SAFE_DB API_PORT=3011"
for c in "false && export $EX; $RUN" "true || export $EX; $RUN" "if false; then export $EX; fi; $RUN" \
         "(export $EX); $RUN" "export $EX | cat; $RUN" "export $EX & $RUN" "f() { export $EX; }; $RUN" \
         "for x in; do export $EX; done; $RUN" "export $EX; unset DATABASE_URL; $RUN" \
         "export $EX; export -n DATABASE_URL; $RUN" "export $EX; declare +x DATABASE_URL; $RUN" \
         "export $EX; typeset +x API_PORT; $RUN" "export $EX; export -fn DATABASE_URL; $RUN" "false && export API_PORT=3011; DATABASE_URL=$SAFE_DB $RUN" \
         "false && \"export\" $EX; $RUN" \
         "export $EX; \`echo unset\` DATABASE_URL; $RUN" "export $EX; X=unset; \$X DATABASE_URL; $RUN" \
         "export $EX; trap 'unset DATABASE_URL' DEBUG; $RUN" "export $EX; mapfile -t DATABASE_URL < /tmp/l; $RUN" \
         "export $EX; readarray DATABASE_URL < /tmp/l; $RUN" "export $EX; getopts a: DATABASE_URL -a; $RUN" \
         "export $EX; wait -p DATABASE_URL; $RUN" "export $EX; read DATABASE_URL < /tmp/l; $RUN" \
         "false \\ #&& export $EX; $RUN" "false ' '#&& export $EX; $RUN" "false \"\"#|| export $EX; $RUN" \
         "echo ''#; false && export $EX; $RUN" "echo x\\ #; false && export $EX; $RUN" \
         "echo 'x'#b; (export $EX); $RUN"; do
  assert_red "SR-M-13: ${c:0:110}" --contains "only through an export" -- h "$c"
done
for c in "export $EX; $RUN" "export $EX; $RUN 2>&1" "export $EX; $RUN >/tmp/x.log 2>&1" \
         "export $EX; echo 'a && b'; $RUN" "cd x && $PIN3 $RUN" "false && export FOO=1; $PIN3 $RUN" \
         "export $EX; $RUN # if it fails (see logs) && retry"; do
  assert_launch_green "the pin does reach the launch: ${c:0:110}" -- h "$c"
done

# ── SR-M-16: a stripped decoy does not switch off the refusal for unread code ──
deep() {
  local s="$1" i
  for i in 1 2 3 4 5 6 7 8; do s="echo \$($s)"; done
  printf '%s' "$s"
}
assert_red "SR-M-16: unread nested code behind a pinned launch is still refused" \
  --contains "nesting deeper" \
  -- h "$PIN3 $DT pnpm exec tsx x.ts pnpm.cmd dev; $(deep 'pnpm dev')"

# ── T3 worktrees and the Windows scratchpad arm the guard ───────────────────
for cwd in '/Users/dev/.t3/worktrees/crm/t3-abc' 'C:\Users\dev\.t3\worktrees\crm\t3-abc' \
           'C:\Users\dev\AppData\Local\Temp\claude\x' 'c:\users\dev\appdata\local\temp\claude\x'; do
  assert_red "unpinned launch from $cwd" --contains '"decision": "block"' -- h "$RUN" "$cwd"
  assert_green "pinned launch from $cwd" -- h "$PIN3 $RUN" "$cwd"
done
assert_green "another directory still does not arm the guard" -- h "$RUN" '/Users/dev/elsewhere'

# SR-M-1 (#1294): a backslash-newline is a line continuation, so the shell joins the word.
for c in $'pnpm --filter @crm/api d\\\nev' $'vi\\\nte --port 3000' $'pnpm --filter @crm/api \\\ndev'; do
  assert_red "line continuation in a launch: ${c//$'\n'/<NL>}" --contains '"decision": "block"' -- h "$c"
done
# Single quotes, a comment and a quoted heredoc body keep the backslash-newline.
for c in $'echo \'d\\\nev\'' $'ls # d\\\nev' $'cat <<\'EOF\'\nvi\\\nte\nEOF'; do
  assert_green "no continuation there: ${c//$'\n'/<NL>}" -- h "$c"
done

# ── no analyzer: refused, not waved through ─────────────────────────────────
assert_green "broken analyzer + harmless read: exit 2 (exit 1 does not block)" \
  --contains "Refused" \
  -- exits_2 hook_at "$BROKEN" "grep -rn 'pnpm dev' .claude/rules"

# #1297 SR-L-6 class: under a UTF-8 locale, macOS tr and grep fail on an invalid byte,
# so the fast path used to read "no launch word" and exit 0 before the analyzer ran.
assert_green "a raw invalid byte in the payload does not skip the fast path" \
  -- exits_2 hook_raw "$HOOK" '{"tool_name":"Bash","cwd":"/x/.claude/worktrees/a","tool_input":{"command":"\xff pnpm --filter @crm/api dev"}}'

# F1, round 2 of #1294: `<<<` is a here-string; the line after it is a launch.
assert_red "here-string, not heredoc: the launch on the next line" \
  --contains '"decision": "block"' -- h $'cat <<<x\npnpm --filter @crm/api dev'
# F2, round 2 of #1294: a `'` inside `"$(…)"` leaves the joiner in a quote; the
# naive-join reading still sees the launch.
assert_red "naive-join reading: a continuation after nested quotes" \
  --contains '"decision": "block"' -- h $'echo "$(echo "\'")"; pnpm --filter @crm/api d\\\nev'
# Round 3 of #1294, KNOWN FALSE REFUSAL (accepted LOW, fails closed): the naive-join
# reading removes the backslash-newline before a quoted heredoc delimiter, so the body
# (a backticked `pnpm dev` in a note) is read as code. An exception for it was steerable
# by a fake opener in a comment or string, so it was dropped (automated security review).
assert_red "naive-join reading: a quoted heredoc body ending in a backslash (known false refusal)" \
  --contains '"decision": "block"' \
  -- h $'cat > note.md <<\'EOF\'\nuse `pnpm dev` and\nline \\\nEOF'
# Round 3 of #1294: bash decodes $'...' with or without a backslash in it.
for c in "pnpm --filter @crm/api \$'dev'" "\$'vite' --port 3000" "\$'pnpm' --filter @crm/api dev"; do
  assert_red "ANSI-C quoting without a backslash: $c" --contains '"decision": "block"' -- h "$c"
done

# ── fix round 3 (F1): one command-name rule for every hook ──────────────────────
# `=sh` (zsh), `SH` / `/BIN/SH` (a case-insensitive file system) and a glob or brace
# command word (`/bin/ba?h`, `{ba,}sh`, `pn[p]m`, `v?te`) name a shell or a launcher,
# through stdin and through `-c`; `sh$X` reads the same here as in pre-bash-safety.
while IFS= read -r c <&3; do
  c=${c//<NL>/$'\n'}
  assert_red "F1 command name: ${c//$'\n'/<NL>}" --contains '"decision": "block"' -- h "$c"
done 3<<'ROWS'
=sh <<EOF<NL>pnpm dev<NL>EOF
SH <<EOF<NL>pnpm dev<NL>EOF
/BIN/SH <<'EOF'<NL>pnpm dev<NL>EOF
=bash -s <<<"pnpm dev"
cat x | =sh <<EOF<NL>pnpm dev<NL>EOF
docker exec -i c =sh <<EOF<NL>pnpm dev<NL>EOF
docker exec -i c /bin/ba?h <<EOF<NL>pnpm dev<NL>EOF
busybox SH <<EOF<NL>pnpm dev<NL>EOF
/bin/ba?h <<EOF<NL>pnpm dev<NL>EOF
/bin/ba[s]h <<EOF<NL>pnpm dev<NL>EOF
{ba,}sh <<EOF<NL>pnpm dev<NL>EOF
sh$X <<EOF<NL>pnpm dev<NL>EOF
s${X}h <<EOF<NL>pnpm dev<NL>EOF
=sh -c 'pnpm dev'
SH -c 'pnpm dev'
/bin/ba?h -c 'pnpm dev'
sh$X -c 'pnpm dev'
PNPM dev
/BIN/PNPM dev
pn[p]m dev
{pn,}pm dev
v?te
{vi,}te
VITE
NPX VITE
ROWS
while IFS= read -r c <&3; do
  assert_green "F1 not a launch: $c" -- h "$c"
done 3<<'ROWS'
ls src/*.ts
[ -f x ] && echo ok
unknowntool src/*.ts
echo {a,b}
echo vite
SH -c 'echo hi'
ROWS

# ── fix round 5 (#1659 SR-M-1/SR-M-2): spelled shells and zsh glob command words ──────
# A spelled shell with a literal `-c` program reads like `sh -c` (parity with the lowercase
# name); a zsh group, `^x` or `x#` in the command word reads as every name it may expand
# to. A glob-looking OPERAND (`^x`, `fix(hooks):`, `HEAD~2`) does not make a heredoc code.
while IFS= read -r c <&3; do
  c=${c//<NL>/$'\n'}
  assert_red "round 5 command name: ${c//$'\n'/<NL>}" --contains '"decision": "block"' -- h "$c"
done 3<<'ROWS'
SH -c 'pnpm dev'
BASH -c 'pnpm dev'
/BIN/SH -c 'pnpm dev'
=bash -c 'pnpm dev'
env BASH -c 'pnpm dev'
/bin/ba(s)h <<'EOF'<NL>pnpm dev<NL>EOF
/bin/ba(s|z)h <<'EOF'<NL>pnpm dev<NL>EOF
/bin/ba(s)h -c 'pnpm dev'
./node_modules/.bin/(v)ite
./node_modules/.bin/v(i)te
./node_modules/.bin/(v|x)ite
./node_modules/.bin/^x
./node_modules/.bin/vi#te
/usr/local/bin/pn(p)m dev
./node_modules/.bin/vite~x
/bin/ba~x <<'EOF'<NL>pnpm dev<NL>EOF
ROWS
while IFS= read -r c <&3; do
  c=${c//<NL>/$'\n'}
  assert_green "round 5 not a launch: ${c//$'\n'/<NL>}" -- h "$c"
done 3<<'ROWS'
grep -c '^x' <<EOF<NL>pnpm dev<NL>EOF
gh pr create --title "fix(hooks): x" --body-file - <<'EOF'<NL>run pnpm dev<NL>EOF
git log HEAD~2 <<EOF<NL>pnpm dev<NL>EOF
cat>out.txt <<EOF<NL>pnpm dev<NL>EOF
ls src/(a|b).ts
BASH -c 'echo hi'
ROWS

# ── fix round 6 (#1659 SR-M-1 / CR-M-1): a glob that starts the command word after a word ──
# `(` is a subshell only at command position; after a wrapper (`env (v)ite`) zsh globs it.
# Every wrapper cmdscan knows x every round-5 glob spelling (helper in lib/hook-harness.sh).
glob_wrapper_table h '"decision": "block"' pnpm " dev" 270 \
  '(p)npm' '(p|x)npm' '^x' '*npm' '?npm' '[p]npm' 'pnpm<1-2>' 'pnpm#' 'pnpm~x'
while IFS= read -r c <&3; do
  c=${c//<NL>/$'\n'}
  assert_red "round 6 glob after a word: ${c//$'\n'/<NL>}" --contains '"decision": "block"' -- h "$c"
done 3<<'ROWS'
cd node_modules/.bin && command (v)ite
env (v)ite
sudo (v)ite
exec (v)ite
command (p)npm dev
nohup (p)npm dev
exec -a then (v)ite
flock do (p)npm dev
for i (a) pnpm dev
if (true) pnpm dev
while (true) vite
ROWS
# CR-L-1 (arithmetic read as a glob) is backlog; round 6 must not widen it. `<N-M>` matches
# digits only, so `<1-2>ite` cannot name vite; the prefilter does not send it on (safety refuses it).
while IFS= read -r c <&3; do
  c=${c//<NL>/$'\n'}
  assert_green "round 6 not newly refused: ${c//$'\n'/<NL>}" -- h "$c"
done 3<<'ROWS'
echo $((2#101))
x=$((8#17))
echo $((x ^ (1)))
echo $(( (2) + 1 ))
time (sleep 1)
foo (bar) baz
echo (a)
command <1-2>ite
ROWS

for r in '&>/dev/null' '&>>/tmp/o' '&>|/tmp/o' '&>!/tmp/o' '>/dev/null' '>>/tmp/o' '>&2' '>|/tmp/o' '</dev/null'; do
  assert_red "a redirection glued to a word: $r" --contains '"decision": "block"' -- h "DATABASE_URL=$LIVE_DB pnpm dev$r"
done

# A quote in the pattern of an expansion does not end the text around it.
for v in '"${v%'"'"'"'"'"'}"' '"${v//'"'"'"'"'"'/}"' \
  '"${v[0]%'"'"'"'"'"'}"' '"${v%'"'"'"}'"'"'}"'; do
  assert_red "a launch behind v=$v" --contains '"decision": "block"' -- h "v=$v && DATABASE_URL=$LIVE_DB pnpm dev"
  assert_red "a launch between two of v=$v" --contains '"decision": "block"' -- h "v=$v && DATABASE_URL=$LIVE_DB pnpm dev && w=$v"
  assert_green "its text behind v=$v" -- h "v=$v && echo \"never DATABASE_URL=$LIVE_DB pnpm dev\""
done

for c in 'bash -n a.sh && ./a.sh' 'ls *; timeout 60 ./a.sh' 'ls *; docker exec -i c /run < a.sh' 'bash -n a.sh; node run.js --script=a.sh'; do
  assert_red "a script written, checked and started in one command: $c" \
    -- h $'cat > a.sh <<\'E\'\nDATABASE_URL='"$LIVE_DB"$' pnpm dev\nE\n'"chmod +x a.sh && $c"
done
for w in 'cat > "$F"' 'install -m 755 /dev/stdin a.sh'; do
  assert_red "a script written by $w and started in one command" -- h "$w "$'<<\'E\'\nDATABASE_URL='"$LIVE_DB"$' pnpm dev\nE\nbash -n a.sh && ./a.sh'
done

guard_test_summary "test-pre-bash-live-db-guard.sh"
