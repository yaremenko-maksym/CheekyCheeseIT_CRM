#!/usr/bin/env bash
# test-pre-bash-devserver-ttl-gate.sh — proves .claude/hooks/pre-bash-devserver-ttl-gate.sh
# still demands the TTL wrapper for every real dev-server boot inside an agent
# worktree, and no longer fires on commands that merely name one.
#
# WHY THIS FILE EXISTS AT ALL. This hook was not in the original scope: the
# reported false positive named only pre-bash-live-db-guard. But both hooks
# carried the SAME launcher regex, copy-pasted, so narrowing one left
# `git show <ref>:pnpm-lock.yaml | grep -n vite` still blocked — reproduced on
# 2026-08-18 with the narrowed live-db-guard already in place. "The scoped hook
# now allows it" would have been a true statement and a useless fix.
#
# The wrapper check is per-SEGMENT on purpose: a mention of dev-ttl.sh in one
# segment must not whitelist an unwrapped boot in another. That decoy is the
# last red case below.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"
. "$SELF_DIR/lib/hook-harness.sh"

HOOK="$REPO_ROOT/.claude/hooks/pre-bash-devserver-ttl-gate.sh"
TTL="scripts/devops/dev-ttl.sh"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

h() { hook_at "$HOOK" "$@"; }

echo "== test-pre-bash-devserver-ttl-gate.sh =="
echo

# ── green ─────────────────────────────────────────────────────────────────────
assert_green "READ: git show | grep -n vite (same false case as the neighbor)" \
  -- h "git show HEAD:pnpm-lock.yaml | grep -n vite"

assert_green "READ: rg -n 'nest start' in apps/api" \
  -- h "rg -n 'nest start' apps/api"

assert_green "READ: ls node_modules/.bin/vite" \
  -- h "ls -la node_modules/.bin/vite"

assert_green "NOT a dev server: vitest / playwright self-terminate" \
  -- h "pnpm --filter @crm/e2e test"

assert_green "wrapped launch passes correctly" \
  -- h "$TTL --ttl 7200 -- pnpm --filter @crm/api dev"

assert_green "wrapped launch with environment variable prefix" \
  -- h "$TTL -- DATABASE_URL=postgresql://h:5432/crm_qa API_PORT=3011 pnpm --filter @crm/api dev"

assert_green "outside a worktree/scratchpad — the owner's stack is not gated" \
  -- h "pnpm --filter @crm/api dev" "$WS"

# ── red ───────────────────────────────────────────────────────────────────────
assert_red "bare pnpm dev in worktree" \
  --contains '"decision": "block"' \
  --contains "[pre:bash:devserver-ttl-gate] BLOCK" \
  -- h "pnpm --filter @crm/api dev"

assert_red "vite after cd" \
  --contains '"decision": "block"' \
  -- h "cd apps/web && vite --port 3010"

assert_red "nest start via sh -c" \
  --contains '"decision": "block"' \
  -- h "sh -c 'cd apps/api && nest start'"

assert_red "built API: node apps/api/dist/main.js" \
  --contains '"decision": "block"' \
  -- h "node apps/api/dist/main.js"

assert_red "background nohup" \
  --contains '"decision": "block"' \
  -- h "nohup pnpm --filter @crm/web dev &"

assert_red "DECOY: dev-ttl.sh mentioned in another segment, launch not wrapped" \
  --contains '"decision": "block"' \
  -- h "echo $TTL && pnpm --filter @crm/api dev"

assert_red "quotes do not parse — the degraded parse still catches the launch" \
  --contains '"decision": "block"' \
  -- h "pnpm --filter @crm/api dev \"unbalanced"

# ── findings from security-review PR #561 ──────────────────────────────────────
# Systematic coverage — test-hook-command-corpus.sh; here named.
assert_red "REVIEW HIGH-1: env -i pnpm dev" \
  --contains '"decision": "block"' \
  -- h "env -i pnpm dev"

assert_red "REVIEW HIGH-2: ! pnpm dev (negation as command word)" \
  --contains '"decision": "block"' \
  -- h "! pnpm dev"

assert_red "REVIEW HIGH-2: subshell (pnpm dev)" \
  --contains '"decision": "block"' \
  -- h "(pnpm dev)"

assert_red "REVIEW HIGH-2: while … do … done loop" \
  --contains '"decision": "block"' \
  -- h "while true; do pnpm dev; done"

assert_red "REVIEW HIGH-3: script -q /dev/null pnpm dev" \
  --contains '"decision": "block"' \
  -- h "script -q /dev/null pnpm dev"

assert_red "BYPASS-2: wrapper inside wrapper (nohup + script)" \
  --contains '"decision": "block"' \
  -- h "nohup script -q /dev/null pnpm dev &"

# Decoy the other way: dev-ttl.sh must WRAP the launch, not just stand next to
# it. Here it is an argument of the launch itself — TTL is not applied.
assert_red "DECOY-2: dev-ttl.sh as launch argument, not wrapper" \
  --contains '"decision": "block"' \
  -- h "script -q /dev/null pnpm dev -- $TTL"

# The flip side of the same check: when the wrapper is where it should be, TTL
# is indeed applied — even if the outer wrapper is parsed imprecisely
# (`script` changes the grammar between BSD and GNU). The hook must not require
# the wrapper twice.
assert_green "imprecise outer wrapper over real TTL wrapper — TTL applied" \
  -- h "script -q /dev/null $TTL -- pnpm dev"

# ── crash is not a verdict (AC6) ──────────────────────────────────────────────
BROKEN="$(hook_with_broken_lib "$WS" pre-bash-devserver-ttl-gate.sh)"

assert_red "broken analyzer + unwrapped launch: block, marked DEGRADED" \
  --contains "INTERNAL ERROR" \
  --contains "DEGRADED MODE" \
  -- hook_at "$BROKEN" "pnpm --filter @crm/api dev"

assert_red "broken analyzer + harmless read: NOT a verdict" \
  --contains "INTERNAL ERROR" \
  --not-contains "decision" \
  -- hook_at "$BROKEN" "grep -rn 'pnpm dev' .claude/rules"

assert_red "TRAP: hook with broken bash also gives rc≠0 — but no decision contract" \
  --contains "syntax error" \
  --not-contains "decision" \
  -- hook_at "$(hook_with_broken_bash "$WS")" "pnpm --filter @crm/api dev"

# ── package scripts that boot a server: start / preview (SR-H-14) ──────────────
# The hot-path prefilter used to look only for vite|nest|dev|dist/main, so a command with
# none of those words never reached the analyzer. These pass the prefilter now.
for form in 'pnpm --filter @crm/api start' 'pnpm -C apps/api start' 'npm start' 'turbo start' \
            'pnpm -r dev' 'pnpm run-script dev' 'pnpm --filter @crm/web preview'; do
  assert_red "TTL gate: no wrapper — refusal: $form" \
    --contains '"decision": "block"' \
    -- h "$form"
  assert_green "TTL gate: with wrapper — passes: $form" \
    -- h "$TTL -- $form"
done
assert_red "TTL gate: interpreter + dev-ttl.sh does not cancel wrapper check for neighboring launch" \
  --contains '"decision": "block"' \
  -- h "bash $TTL -- pnpm --filter @crm/api dev & pnpm --filter @crm/api start"

# ── SHARED LIBRARY: the comment stripper in lib/cmdscan.py ────────────────────
# Three hooks consume that library (this one, live-db-guard, safety), and the stripper
# decided a "#" starts a comment by reading the previous character. An ESCAPED space
# leaves a space there without ending the word, so `echo a\ # && <launch>` had everything
# after the # dropped as a comment - the launch included - for every one of them. bash's
# rule is stated plainly: "#" begins a comment only at a word start, and an escaped space
# does not end a word. Each hook carries its OWN case, because a test that only covered one
# consumer would leave the other two to chance. (This file exercises pre:bash:devserver-ttl-gate.)
assert_red "TTL gate: launch hidden after escaped space and #: echo a\\ # && ..." \
  --contains '"decision": "block"' \
  -- h "echo a\\ # && pnpm --filter @crm/api dev"

assert_red "TTL gate: same with ;" \
  --contains '"decision": "block"' \
  -- h "echo a\\ # ; pnpm --filter @crm/api dev"

assert_red "TTL gate: quote, then escaped space" \
  --contains '"decision": "block"' \
  -- h "echo 'x'\\ # && pnpm --filter @crm/api dev"

assert_red "TTL gate: escaped newline does not end a word" \
  --contains '"decision": "block"' \
  -- h "echo a\\
# && pnpm --filter @crm/api dev"

assert_green "TTL gate: real comment still not a launch" \
  -- h "echo hi # pnpm --filter @crm/api dev"

assert_green "TTL gate: comment line entirely — not a launch" \
  -- h "# pnpm --filter @crm/api dev"

# ── SR-M-22: the word-boundary rule must be observable HERE, not masked ─────────
# The comment-free second reading finds a launch the stripper hid, so a regression in the
# stripper's word-boundary rule left every case above green (measured: with the backslash
# check disabled this file stayed 46/0). A launch found ONLY by the second reading carries
# the label "[comment-free reading]"; for the escaped-space cases the stripper must find
# the launch by itself, so the label must be ABSENT. That pins the rule, not its fallback.
for esc in "echo a\\ # && pnpm --filter @crm/api dev" "echo a\\ # ; pnpm --filter @crm/api dev" \
           "echo 'x'\\ # && pnpm --filter @crm/api dev"; do
  assert_red "TTL gate: word boundary rule itself finds the launch (no second-reading labels): $esc" \
    --contains '"decision": "block"' \
    --not-contains "comment-free reading" \
    -- h "$esc"
done

# ── SR-H-20: shapes the stripper cannot know about are caught by the second reading ──
# A parameter expansion whose default value holds a space then #, and a process
# substitution immediately followed by #, both run the next command in bash and zsh.
# They are refused here, and they carry the label - the second reading did the work.
assert_red "TTL gate SR-H-20 form 1: \${x:- #} then launch" \
  --contains '"decision": "block"' \
  --contains "comment-free reading" \
  -- h "echo \${x:- #}; pnpm --filter @crm/api dev"

assert_red "TTL gate SR-H-20 form 2: <(true)# then launch" \
  --contains '"decision": "block"' \
  --contains "comment-free reading" \
  -- h "cat <(true)# ; pnpm --filter @crm/api dev"

# ── SR-H-24 / SR-M-21: an interpreter in front of dev-ttl.sh ────────────────────
# A launch behind `bash -c '<payload>' dev-ttl.sh` has dev-ttl.sh as $0, NOT as the wrapper:
# the payload is a bare launch and must be refused. With any other interpreter flag before
# the wrapper (the PR #485 shapes) the wrapper is real and the launch is wrapped.
for form in "bash -c 'pnpm --filter @crm/api dev' dev-ttl.sh" "sh -c 'pnpm --filter @crm/api dev' x dev-ttl.sh" \
            "bash -ec 'pnpm --filter @crm/api dev' x dev-ttl.sh" \
            "bash -o pipefail -c 'pnpm --filter @crm/api dev' dev-ttl.sh"; do
  assert_red "TTL gate: the payload after -c is a bare launch, dev-ttl.sh here is \$0: $form" \
    --contains '"decision": "block"' \
    -- h "$form"
done
for flags in '-o pipefail' '--norc' '--' '+x' '-O extglob' '--rcfile /tmp/rc'; do
  assert_green "TTL gate: real wrapper behind interpreter flags passes: bash $flags" \
    -- h "bash $flags $TTL -- pnpm --filter @crm/api dev"
done
assert_red "TTL gate: bash.exe not unwrapped, launch after it judged as bare" \
  --contains '"decision": "block"' \
  -- h "bash.exe $TTL -- pnpm --filter @crm/api dev"
assert_red "TTL gate: launch before -- behind bash.exe judged as bare" \
  --contains '"decision": "block"' \
  -- h "bash.exe $TTL pnpm --filter @crm/api dev -- ls"
assert_red "TTL gate: payload after bash.exe -c — bare launch" \
  --contains '"decision": "block"' \
  -- h "bash.exe -c 'pnpm --filter @crm/api dev' dev-ttl.sh"

# ── SR-H-24, the FAMILY (this hook's consumer view) ─────────────────────────────
# A code flag's payload is never discarded, wherever the flag sits in the interpreter's option
# region (see the safety suite for the history: three attempts, only the position-independent
# one is an invariant). Here the payload is a bare launch; every placement must be refused.
for sh in bash sh dash zsh ksh; do
  for t in "-c '@P@' @W@" "@W@ -c '@P@'" "--rcfile @W@ -c '@P@'" "--init-file @W@ -c '@P@'" \
           "-o pipefail -c '@P@' @W@" "-o @W@ -c '@P@'" "-O extglob -c '@P@' @W@" "+O @W@ -c '@P@'" \
           "+o @W@ -c '@P@'" "-ec '@P@' x @W@" "-xc '@P@' @W@" "-c '@P@' -- @W@" "@W@ -- -c '@P@'" \
           "-x -e -c '@P@' @W@ -- ls" "@W@ -x -c '@P@'" "-c '@P@' -c '@P@' @W@" \
           "-c 'ls' -c '@P@' @W@" "-c 'ls' -c '@P@'" "-c 'ls' x -ec '@P@'"; do
    cmd="$sh ${t//@P@/pnpm --filter @crm/api dev}"; cmd="${cmd//@W@/dev-ttl.sh}"
    assert_red "TTL gate SR-H-24 (family): $cmd" \
      --contains '"decision": "block"' \
      -- h "$cmd"
  done
done

# ══ 2026-10-21: the gate inspected text that is DATA, not launcher position ══
# Four refusals in one day, none of them a launch. The hook's own header claimed
# it "only looks at the command in launcher position"; that was false for a
# heredoc body and for a package-runner subcommand, and the header is corrected
# in the same change. Each repro is a GREEN case here, with its hit count in the
# label — the counts are what made the diagnosis specific (one defect would not
# produce three "launches" from one markdown note).
#
# The asymmetry is the whole point of this section: a false positive costs a
# retry, a false negative cost two minutes of an API on :3000 against the live
# database (PR #485, 2026-08-05). So every green below is paired with reds that
# pin the launch shape it must not have relaxed.

# ── repro 1: a read-only dependency query ─────────────────────────────────────
# `pnpm` is deliberately NOT in UNDERSTOOD (membership there sets confident=True
# and short-circuits readings(), which is how that list leaked in round 3). The
# grant is per-subcommand: a vetted print-and-exit query behind a flag grammar
# that is complete. Everything else about a runner stays uncertain.
assert_green "REPRO-1: pnpm why vite — dependency query, not launch (1 false positive)" \
  -- h "pnpm why vite"

for q in "ls vite" "list vite" "info vite" "view vite" "audit" "outdated" \
         "licenses" "why --json vite" "ls --depth 2 vite" "--filter @crm/api why vite" \
         "-r why vite" "--depth=2 ls vite"; do
  assert_green "REPRO-1 (family of read-only subcommands): pnpm $q" \
    -- h "pnpm $q"
done

# The grant must not widen to a subcommand that DOES launch, nor survive a flag
# the grammar does not know. These are the reds that make the green honest.
assert_red "REPRO-1 other side: pnpm exec vite — subcommand that LAUNCHES (no inline DATABASE_URL)" \
  --contains '"decision": "block"' \
  -- h "pnpm exec vite --port 3010"

assert_red "REPRO-1 other side: pnpm dlx vite (no inline port)" \
  --contains '"decision": "block"' \
  -- h "pnpm dlx vite"

assert_red "REPRO-1 other side: npm exec -- vite (\`--\` used to eat the command word)" \
  --contains '"decision": "block"' \
  -- h "npm exec -- vite"

for bad in "-c vite" "--call vite" "--unknown-flag why vite"; do
  assert_red "REPRO-1 other side: flag grammar incomplete → segment stays untrusted: pnpm $bad" \
    --contains '"decision": "block"' \
    -- h "pnpm $bad"
done

# ── the grant is decided by the WHOLE argv, not by the subcommand name ────────
# Two findings in one review round, both of them a name that does not describe a
# behaviour:
#   `npm version` / `pnpm version` rewrites package.json, commits, tags, and RUNS
#     the project's preversion/version/postversion scripts — the exec surface this
#     design refuses to hand over, reached through a door marked "tell me the version".
#   `pnpm audit` is a query; `npm audit fix` and `pnpm audit --fix` rewrite the
#     lockfile and can trigger an install.
#
# READ THE TWO HALVES OF THIS SECTION TOGETHER, because they assert different
# things and swapping them is how the section would rot:
#   * the GREEN half says the GATE must not refuse these — neither form boots a
#     dev server, so refusing them would be a new false positive;
#   * the RED half probes the GRANT. A launcher-looking token in the same argv is
#     refused only while the segment stays UNCERTAIN. Re-add `version`, or vet
#     `fix` / `--fix`, and these go green — which is the regression signal.
assert_green "FULL argv: npm version patch not a launch — gate must not touch it" \
  -- h "npm version patch"

assert_green "FULL argv: pnpm audit --fix not a launch — gate must not touch it" \
  -- h "pnpm audit --fix"

assert_red "FULL argv (grant probe): version excluded — segment untrusted, launcher in argv refused" \
  --contains '"decision": "block"' \
  -- h "npm version vite"

assert_red "FULL argv (grant probe): npm audit fix — operand verb removes grant" \
  --contains '"decision": "block"' \
  -- h "npm audit fix vite"

assert_red "FULL argv (grant probe): pnpm audit --fix — flag outside grammar removes grant" \
  --contains '"decision": "block"' \
  -- h "pnpm audit --fix vite"

assert_red "FULL argv (grant probe): licenses allows only the word list" \
  --contains '"decision": "block"' \
  -- h "pnpm licenses vite"

assert_green "FULL argv: pnpm licenses list — exactly the read form" \
  -- h "pnpm licenses list"

# ── SR-M-1: grant given ONLY to pnpm/npm, whose semantics are verified ──────────
# The PKG_QUERY_SPEC criterion was checked on pnpm and npm, with all five
# PKG_RUNNERS as the key. MEASURED: on turbo 2.11.7 `turbo why dev` runs both
# the `why` task and the `dev` task — with turbo the operand IS itself the task
# name; yarn 1.22.22 falls through to `yarn run <script>` for 7 of 15 names.
# Sixteen forms of `turbo|yarn <granted> dev` switched from BLOCK to ALLOW.
#
# It was not a hole only because turbo.json defines none of the fifteen names —
# so the gate was right thanks to facts it does not read. Add an `info` task —
# and the gate falls silent, silently: confident=True disables both readings(),
# so there is no safety net either.
#
# Some of these cases are CONSCIOUS false positives (`turbo ls dev` just prints
# a list). That is the accepted direction: a retry costs a minute, a silent hole
# with a trigger in another file costs the database.
for form in "why dev" "info dev" "ls dev" "ls preview" "outdated start"; do
  assert_red "SR-M-1: turbo does not get the grant: turbo $form" \
    --contains '"decision": "block"' \
    -- h "turbo $form"
  assert_red "SR-M-1: yarn does not get the grant: yarn $form" \
    --contains '"decision": "block"' \
    -- h "yarn $form"
done

assert_red "SR-M-1: bun also remains untrusted" \
  --contains '"decision": "block"' \
  -- h "bun why dev"

# The other side: ordinary turbo/yarn forms did not start refusing.
for ok in "turbo build" "turbo test" "turbo run build --filter=@crm/web" "yarn install"; do
  assert_green "SR-M-1 other side: nothing new is forbidden: $ok" \
    -- h "$ok"
done

assert_green "SR-M-1: pnpm/npm grant preserved: npm why vite" \
  -- h "npm why vite"

# ── CR-H-1: `-w` — one word, two grammars ─────────────────────────────────────
# For pnpm `-w` is `--workspace-root` and takes no value; for npm it is
# `--workspace <name>` and takes one. MEASURED: `npm -w info start` refused on
# base and passed on head, but real npm 10.7.0 runs the `start` script in the
# workspace named `info`. Achievable only if the workspace is named after one of
# the granted subcommands — so the gate was right thanks to a fact it does not read.
for form in "start" "dev" "preview"; do
  assert_red "CR-H-1: npm -w <workspace> $form — flag value swallowed, grant not issued" \
    --contains '"decision": "block"' \
    -- h "npm -w info $form"
done
assert_red "CR-H-1: long form too: npm --workspace info start" \
  --contains '"decision": "block"' \
  -- h "npm --workspace info start"
assert_green "CR-H-1 other side: pnpm -w is boolean (--workspace-root), query passes" \
  -- h "pnpm -w ls"

# ── CR-M-4: one flag grammar for both consumers ───────────────────────────────
# The grant read one table, the launch predicate another, and the stricter one
# saved it. Now both call pkg_value_flags(). `--depth` is declared BOOLEAN: its
# grammar depends on position, and of the two readings only this one fails closed
# — `--depth 2` before the subcommand leaves `2` in the subcommand position,
# which is in neither query table.
for amb in "--depth vite ls" "--depth 2 ls vite"; do
  assert_red "CR-M-4: ambiguous flag position → grant not issued: pnpm $amb" \
    --contains '"decision": "block"' \
    -- h "pnpm $amb"
done
assert_green "CR-M-4: after the subcommand the flag is unambiguous: pnpm ls --depth 2 vite" \
  -- h "pnpm ls --depth 2 vite"

# ── repros 2-4: a heredoc body is DATA, and a QUOTED delimiter proves it ───────
# Stage 2 of lib/cmdscan.py was always emphatic that a heredoc body is data,
# never code — and stage 1 (substitution extraction) ran FIRST and had already
# mined it. So a markdown bullet and a Python string literal were read as
# command substitutions. All three reported shapes used a quoted delimiter, i.e.
# exactly the case where bash itself guarantees the body is inert (verified by
# execution, not by reading: `cat <<'EOF'` with `$(echo X)` in the body prints
# the text, `cat <<EOF` prints X).
MD_NOTE=$'cat > notes.md <<\'EOF\'\n- `pnpm dev` boots the web app\n- `vite` is the bundler\n- `node dist/main` boots the api\nEOF'
assert_green "REPRO-2: markdown note, three backtick mentions (3 false positives)" \
  -- h "$MD_NOTE"

PR_BODY=$'gh pr create --title t --body "$(cat <<\'EOF\'\nBefore: the gate refused `pnpm why vite`.\nEOF\n)"'
assert_green "REPRO-3: PR body text in heredoc (1 false positive)" \
  -- h "$PR_BODY"

PY_HEREDOC=$'python3 - <<\'PYEOF\'\nprint("- `vite` is the bundler")\nprint("- `pnpm dev` boots the web app")\nPYEOF'
assert_green "REPRO-4: python string literals in heredoc (2 false positives)" \
  -- h "$PY_HEREDOC"

# `<<\EOF` quotes the delimiter exactly as `<<'EOF'` does (checked by running
# bash, which prints the text unexpanded). HEREDOC_RE never matched this form,
# so such a body used to be read as ordinary code.
ESC_DELIM=$'cat > notes.md <<\\EOF\n$(pnpm --filter @crm/api dev)\nEOF'
assert_green "REPRO-2/4 related form: <<\\\\EOF also escapes the delimiter — the body is inert" \
  -- h "$ESC_DELIM"

# Found by attacking the span scanner rather than by reading it: an escaped
# quote before the opener makes the span scanner and the segmenter take different
# routes through the line. On main this was refused; the refusal was wrong, and
# the proof is execution rather than argument — run the shape and the body lands
# in the file verbatim, no marker file, nothing executed. A quoted delimiter is
# inert no matter what precedes the opener.
ESC_QUOTE_BEFORE=$'echo \\" ; cat > n.md <<\'EOF\'\n$(pnpm --filter @crm/api dev)\nEOF'
assert_green "NARROWING: escaped quote before quoted heredoc — body still inert (verified by execution)" \
  -- h "$ESC_QUOTE_BEFORE"

# ── the other direction: an UNQUOTED body really is expanded by the shell ─────
UNQ_SUBST=$'cat > out.txt <<EOF\n$(pnpm --filter @crm/api dev)\nEOF'
assert_red "NOT weakened: unquoted <<EOF — substitution in the body really executes" \
  --contains '"decision": "block"' \
  -- h "$UNQ_SUBST"

UNQ_BACKTICK=$'cat > out.txt <<EOF\n`vite --port 3010`\nEOF'
assert_red "NOT weakened: unquoted <<EOF, backticks in the body" \
  --contains '"decision": "block"' \
  -- h "$UNQ_BACKTICK"

UNQ_DASH=$'cat > out.txt <<-EOF\n\t$(pnpm dev)\n\tEOF'
assert_red "NOT weakened: <<-EOF (tab stripping) unquoted" \
  --contains '"decision": "block"' \
  -- h "$UNQ_DASH"

AFTER_HEREDOC=$'cat > note.md <<\'EOF\'\nnothing here\nEOF\npnpm --filter @crm/api dev'
assert_red "NOT weakened: launch AFTER closed heredoc — body protection does not cover the neighbor" \
  --contains '"decision": "block"' \
  -- h "$AFTER_HEREDOC"

BEFORE_HEREDOC=$'pnpm --filter @crm/api dev\ncat > note.md <<\'EOF\'\nnothing here\nEOF'
assert_red "NOT weakened: launch BEFORE heredoc" \
  --contains '"decision": "block"' \
  -- h "$BEFORE_HEREDOC"

# Quote-parity shapes, all of which DO launch in bash — the span scanner and the
# segmenter walk quotes differently, and an exemption must never survive that.
PARITY_1=$'echo "$(echo \\"x\\")" ; cat > n.md <<\'EOF\'\nnote\nEOF\npnpm --filter @crm/api dev'
assert_red "QUOTE PARITY: quote inside substitution, then heredoc, then launch" \
  --contains '"decision": "block"' \
  -- h "$PARITY_1"

PARITY_2=$'echo "unclosed ; cat > n.md <<\'EOF\'\n$(pnpm --filter @crm/api dev)\nEOF'
assert_red "QUOTE PARITY: unclosed quote before opener" \
  --contains '"decision": "block"' \
  -- h "$PARITY_2"

PARITY_3=$'cat > n.md <<\'EOF\'\nnote\nEOF\necho "$(pnpm --filter @crm/api dev)"'
assert_red "QUOTE PARITY: launch in substitution AFTER quoted body" \
  --contains '"decision": "block"' \
  -- h "$PARITY_3"

PARITY_4=$'cat n.md <<\'A\' <<B\nfirst\nA\n$(pnpm --filter @crm/api dev)\nB'
assert_red "QUOTE PARITY: two heredocs on one line, second unquoted" \
  --contains '"decision": "block"' \
  -- h "$PARITY_4"

PARITY_5=$'cat <<\'A\'\n`vite`\nA\ncat <<B\n$(pnpm --filter @crm/api dev)\nB'
assert_red "QUOTE PARITY: quoted body, then unquoted with launch" \
  --contains '"decision": "block"' \
  -- h "$PARITY_5"

# ── the parser differential: two readings of one text, failing closed ─────────
# _heredoc_literal_spans is a SECOND reading of the same line, and a span that
# the segmenter does not also treat as a body would exempt live code. Both of
# the following were reproduced as fail-OPEN leaks (a launch hidden from the
# gate) during this change and are the reason the three devices exist: the
# comment rule is shared, a span needs its terminator, and every span is
# confirmed against the bodies the segmenter actually captured.
CMT_SUBST=$'# cat > note.md <<\'EOF\'\n$(pnpm --filter @crm/api dev)\nEOF'
assert_red "DIFFERENTIAL: the heredoc opener is hidden in a comment — \$() form" \
  --contains '"decision": "block"' \
  -- h "$CMT_SUBST"

CMT_BACKTICK=$'# cat > note.md <<\'EOF\'\n`vite --port 3010`\nEOF'
assert_red "DIFFERENTIAL: heredoc opener hidden in comment — backticks" \
  --contains '"decision": "block"' \
  -- h "$CMT_BACKTICK"

# CR-M-3: the two readings must agree about a TRAILING comment. The span scanner
# used to clear `pending` on one and the segmenter does not, so these two
# commands — identical but for ` # note` — disagreed: the commented one was
# refused, the plain one allowed. bash sides with the segmenter (a trailing
# comment does not cancel a heredoc the same line already opened), and a
# divergence like this is a false positive of exactly the kind this change
# removes. Asserted as a PAIR on purpose: the property is that they agree.
CMT_TRAILING=$'cat > n.md <<\'EOF\' # note\n`pnpm dev`\nEOF'
CMT_TRAILING_PLAIN=$'cat > n.md <<\'EOF\'\n`pnpm dev`\nEOF'
assert_green "CR-M-3: heredoc with trailing comment — body still data" \
  -- h "$CMT_TRAILING"
assert_green "CR-M-3: same command without comment — same verdict (pair)" \
  -- h "$CMT_TRAILING_PLAIN"

# ...and the flip side of the same fix — the CRUDE rule on the opener.
# Chronology of four attempts (each fix closed one and opened another):
#   1) reset `pending` always        -> false positive above (CR-M-3);
#   2) never reset                     -> fail-open on five forms
#      `cat <<'EOF' $(true #)`: `#` swallows `)`, in one reading `$(` remains
#      unclosed, and the span released the body that really executes;
#   3) count substitution depth        -> three more fail-open, because the
#      counter is a THIRD independent reading of the same text: `$( (true) #)`
#      does not count the nested paren, `$(`/backtick inside double quotes is
#      not tracked at all, and `)` from a case template (`$(case x in x) true #)`)
#      closes a still-open substitution;
#   4) look for `(` or backtick in the opener line -> still a DENYLIST, and a
#      denylist on shell syntax always misses something: a line continuation
#      with backslash carries `$(` to the next physical line, and `${…}` and a
#      lone `$` contain no tracked character;
#   5) CURRENT — the test is INVERTED: protection is preserved only if the
#      remainder of the LOGICAL opener line consists of allowed — spaces,
#      comment, redirects and pipes. Everything else, known or not, removes
#      protection. Bypassing via a construct nobody thought of is impossible:
#      it's not in the list, so it fails closed BY DEFINITION.
# This is the same trick already done in PKG_QUERY_SPEC, and the contrast is
# the main lesson: the allowlist converged in one round, the denylist took five.
# None of these cases should ever turn green again via "optimization" back to
# searching for dangerous characters.
CMT_IN_SUBST=$'cat <<\'EOF\' $(true #)\n`vite`\nEOF\n)'
assert_red "CR-M-3 fail-open: \$(true #) swallows the paren — no exemption granted" \
  --contains '"decision": "block"' \
  -- h "$CMT_IN_SUBST"

CMT_IN_SUBST2=$'cat <<\'EOF\' $(true #)\n`pnpm --filter @crm/api dev`\nEOF\n)'
assert_red "CR-M-3 fail-open: same with pnpm dev in the body" \
  --contains '"decision": "block"' \
  -- h "$CMT_IN_SUBST2"

CMT_IN_BACKTICK=$'cat <<\'EOF\' `true #`\n`vite`\nEOF\n`'
assert_red "CR-M-3 fail-open: backticks instead of \$()" \
  --contains '"decision": "block"' \
  -- h "$CMT_IN_BACKTICK"

CMT_IN_SUBST_NESTED=$'cat <<\'EOF\' $(echo $(true #))\n`vite`\nEOF\n)'
assert_red "CR-M-3 fail-open: two levels of nesting" \
  --contains '"decision": "block"' \
  -- h "$CMT_IN_SUBST_NESTED"

# Attempt 3 (depth counting) broke exactly on these three. The crude rule does
# not distinguish them — and that's why it passes.
CMT_NESTED_PAREN=$'cat <<\'EOF\' $( (true) #)\n`vite`\nEOF\n)'
assert_red "attempt-3 a: nested unquoted paren \$( (true) #)" \
  --contains '"decision": "block"' \
  -- h "$CMT_NESTED_PAREN"

CMT_CASE_PAREN=$'cat <<\'EOF\' $(case x in x) true #)\n`vite`\nEOF\n)'
assert_red "attempt-3 b: case template paren \$(case x in x) true #)" \
  --contains '"decision": "block"' \
  -- h "$CMT_CASE_PAREN"

# This form is a bash SYNTAX ERROR ("bad substitution: no closing ')'",
# verified by execution: nothing runs). The crude rule refuses it too:
# that's overpayment, not a finding, and it's cheaper than parsing quote state.
CMT_IN_DQUOTE=$'cat <<\'EOF\' "$(true #)"\n`vite`\nEOF\n)'
assert_red "attempt-3 c: \$( inside double quotes (overcautious, the form does not run)" \
  --contains '"decision": "block"' \
  -- h "$CMT_IN_DQUOTE"

# Attempt 4 (searching for dangerous characters) broke on these four: none of
# them contains `(` or backtick in the opener line — exactly why the denylist
# was replaced with the allowlist.
CONT_SUBST=$'cat <<\'EOF\' \\\n$(true #)\n`vite`\nEOF\n)'
assert_red "attempt-4 a: a line continuation moves \$( to the next physical line" \
  --contains '"decision": "block"' \
  -- h "$CONT_SUBST"

CONT_DOLLAR=$'cat <<\'EOF\' $\\\n(true #)\n`vite`\nEOF\n)'
assert_red "attempt-4 b: \$ before the continuation, the bracket on the next line" \
  --contains '"decision": "block"' \
  -- h "$CONT_DOLLAR"

BRACE_EXP=$'cat <<\'EOF\' ${x:-#}\n`vite`\nEOF'
assert_red "attempt-4 c: \${…} in the opener line" \
  --contains '"decision": "block"' \
  -- h "$BRACE_EXP"

BARE_DOLLAR=$'cat <<\'EOF\' $\n`vite`\nEOF'
assert_red "attempt-4 d: a lone \$ in the opener line" \
  --contains '"decision": "block"' \
  -- h "$BARE_DOLLAR"

SEMI_LAUNCH=$'cat <<\'EOF\' ; pnpm --filter @crm/api dev\nnote\nEOF'
assert_red "allowlist: \`;\` is not listed — a launch on the opener line does not hide" \
  --contains '"decision": "block"' \
  -- h "$SEMI_LAUNCH"

# The flip side of the allowlist: what IS in it does not remove protection —
# otherwise the rule would overpay on every ordinary file write.
for tail in "> out.txt" "> out.txt 2>&1" "| tee out.txt" "# note"; do
  OK_TAIL=$'cat <<\'EOF\' '"$tail"$'\n`vite`\nEOF'
  assert_green "allowlist: allowed tail does not remove protection: $tail" \
    -- h "$OK_TAIL"
done

# ── attempt 6: the outer edge of the allowlist — our "space" is wider than bash's ────────
# This is not a missed construct but a divergence of definitions. The word
# boundary before `#` was decided by a hand-rolled `isspace()`, which accepts
# `\r`, `\v`, `\f`, which bash does NOT consider spaces: a forged boundary cut
# the tail, and the allowlist let through what bash will execute. Fixed the same
# way as CR-M-4 — don't repeat the rule, CALL it: `_starts_word`, the same
# predicate as in the main loop. It also fixes the reverse side: bash starts a
# word after `|`, so `|#` is a real comment, and `isspace()` lost it.
for ws in 'ws_r:\r' 'ws_v:\v' 'ws_f:\f'; do
  name="${ws%%:*}"; chr="${ws##*:}"
  FORGED=$(printf 'cat <<'"'"'EOF'"'"' $(true)%b#)\n`vite`\nEOF' "$chr")
  assert_red "attempt-6: forged comment boundary ($name) — no protection granted" \
    --contains '"decision": "block"' \
    -- h "$FORGED"
done

BARE_CR=$(printf 'cat <<'"'"'EOF'"'"' \r$(true #)\n`vite`\nEOF')
assert_red "attempt-6: lone \\r in the tail — not a space for bash" \
  --contains '"decision": "block"' \
  -- h "$BARE_CR"

# The flip side of the same predicate: bash starts a word after `|`, so this is
# a comment, and the tail remains allowed.
PIPE_CMT=$'cat <<\'EOF\' |# note\n`vite`\nEOF'
assert_green "attempt-6 other side: |# — real comment" \
  -- h "$PIPE_CMT"

TAB_CMT=$'cat <<\'EOF\'\t# note\n`vite`\nEOF'
assert_green "attempt-6: tab before comment — space for bash too" \
  -- h "$TAB_CMT"

UNTERMINATED=$'cat > note.md <<\'EOF\'\n$(pnpm --filter @crm/api dev)'
assert_red "DIFFERENTIAL: heredoc without terminator — uncertainty grants no exemption" \
  --contains '"decision": "block"' \
  -- h "$UNTERMINATED"

DELIM_PAREN=$'echo "$(cat <<\'EOF\'\nnote\nEOF)" && $(pnpm --filter @crm/api dev)'
assert_red "DIFFERENTIAL: the terminator has the form \`EOF)\`, then a launch" \
  --contains '"decision": "block"' \
  -- h "$DELIM_PAREN"

# ── PR #485: the shape the whole gate exists for ──────────────────────────────
# An inherited DATABASE_URL and API_PORT overrode a worktree .env and an API
# listened on :3000 against the owner's LIVE database for about two minutes. The
# launcher carries no inline environment at all in that shape, which is exactly
# why "it has no DATABASE_URL on the line" can never be a reason to allow.
assert_red "PR #485: launch without inline DATABASE_URL" \
  --contains '"decision": "block"' \
  -- h "pnpm --filter @crm/api dev"

assert_red "PR #485: launch without inline port" \
  --contains '"decision": "block"' \
  -- h "DATABASE_URL=postgresql://h:5432/crm_qa pnpm --filter @crm/api dev"

assert_red "PR #485: built API, environment fully inherited" \
  --contains '"decision": "block"' \
  -- h "node apps/api/dist/main.js"

# ── Windows payloads ──────────────────────────────────────────────────────────
# The harness reports cwd with backslashes on Windows, and the CONTEXT regex
# looks for .claude/worktrees/ with slashes: before the hook normalised cwd, the
# gate exited 0 for every agent on that OS.
WIN_WT='C:\Users\dev\CheekyCheeseIT_CRM\.claude\worktrees\agent-guard-test'

assert_red "Windows payload: bare pnpm dev in a backslash worktree cwd" \
  --contains '"decision": "block"' \
  --contains "[pre:bash:devserver-ttl-gate] BLOCK" \
  -- h "pnpm --filter @crm/api dev" "$WIN_WT"

assert_green "Windows payload: the wrapped launch passes" \
  -- h "$TTL --ttl 7200 -- pnpm --filter @crm/api dev" "$WIN_WT"

assert_green "Windows payload: a checkout outside worktrees is not gated" \
  -- h "pnpm --filter @crm/api dev" 'C:\Users\dev\CheekyCheeseIT_CRM'

assert_red "Windows payload: BROKEN analyzer in a backslash worktree cwd still blocks" \
  --contains "DEGRADED MODE" \
  -- hook_at "$BROKEN" "pnpm --filter @crm/api dev" "$WIN_WT"

assert_red "Windows payload: cd into a backslash worktree path from the main checkout" \
  --contains '"decision": "block"' \
  --contains "[pre:bash:devserver-ttl-gate] BLOCK" \
  -- h "cd '$WIN_WT' && pnpm --filter @crm/api dev" 'C:\Users\dev\CheekyCheeseIT_CRM'

# ── a stripped decoy does not switch off the refusal for unread code ────────
deep() {
  local s="$1" i
  for i in 1 2 3 4 5 6 7 8; do s="echo \$($s)"; done
  printf '%s' "$s"
}
assert_red "unread nested code behind a wrapped launch is still refused" \
  --contains "nesting deeper" \
  -- h "$TTL -- pnpm exec tsx x.ts pnpm.cmd dev; $(deep 'pnpm dev')"

# ── T3 worktrees and the Windows scratchpad arm the gate ────────────────────
for cwd in '/Users/dev/.t3/worktrees/crm/t3-abc' 'C:\Users\dev\.t3\worktrees\crm\t3-abc' \
           'C:\Users\dev\AppData\Local\Temp\claude\x' 'c:\users\dev\appdata\local\temp\claude\x'; do
  assert_red "unwrapped launch from $cwd" --contains '"decision": "block"' -- h "pnpm --filter @crm/api dev" "$cwd"
  assert_green "wrapped launch from $cwd" -- h "$TTL -- pnpm --filter @crm/api dev" "$cwd"
done
# SR-M-18: quotes inside a word do not get past the fast path.
assert_red "a quote-spliced launch word" --contains '"decision": "block"' \
  -- h "pnpm --filter @crm/api d''ev"
assert_red "launch that names a T3 worktree" \
  --contains '"decision": "block"' \
  -- h "cd /Users/dev/.t3/worktrees/crm/t3-abc && pnpm --filter @crm/api dev" '/Users/dev/elsewhere'
assert_green "another directory still does not arm the gate" -- h "pnpm --filter @crm/api dev" '/Users/dev/elsewhere'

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
# `(` is a subshell only at command position; after a wrapper (`command (v)ite`) zsh globs it.
# Every wrapper cmdscan knows x every round-5 glob spelling (helper in lib/hook-harness.sh);
# `dev-ttl.sh vite` is allowed literally, so 29 of 30 wrappers are kept.
glob_wrapper_table h '"decision": "block"' vite "" 261 \
  '(v)ite' '(v|x)ite' '^x' '*ite' '?ite' '[v]ite' 'vite<1-2>' 'vite#' 'vite~x'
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
  assert_red "a redirection glued to a word: $r" --contains '"decision": "block"' -- h "pnpm dev$r"
done

# A quote in the pattern of an expansion does not end the text around it.
for v in '"${v%'"'"'"'"'"'}"' '"${v//'"'"'"'"'"'/}"' \
  '"${v[0]%'"'"'"'"'"'}"' '"${v%'"'"'"}'"'"'}"'; do
  assert_red "a launch behind v=$v" --contains '"decision": "block"' -- h "v=$v && pnpm dev"
  assert_red "a launch between two of v=$v" --contains '"decision": "block"' -- h "v=$v && pnpm dev && w=$v"
  assert_green "its text behind v=$v" -- h "v=$v && echo \"never pnpm dev\""
done

for c in 'bash -n a.sh && ./a.sh' 'ls *; timeout 60 ./a.sh' 'ls *; docker exec -i c /run < a.sh' 'bash -n a.sh; node run.js --script=a.sh'; do
  assert_red "a script written, checked and started in one command: $c" \
    -- h $'cat > a.sh <<\'E\'\npnpm dev\nE\n'"chmod +x a.sh && $c"
done
for w in 'cat > "$F"' 'install -m 755 /dev/stdin a.sh'; do
  assert_red "a script written by $w and started in one command" -- h "$w "$'<<\'E\'\npnpm dev\nE\nbash -n a.sh && ./a.sh'
done

guard_test_summary "test-pre-bash-devserver-ttl-gate.sh"
