#!/usr/bin/env bash
# The commands agents are told to run pass every pre:bash hook together (backlog 148, 246, 582).
# Each hook has a suite of its own; none of those sees that two hooks disagree about one command,
# or that an agent prompt prescribes a command a later hook refuses.
#   246  every shell block of coder.md, manual-qa.md and ui-ux-designer.md
#   582  one spelling of a wrapped `node dist/main` that both dev-server gates accept
#   148  ordinary QA scripts (a heredoc with `while`, page.evaluate + fetch) pass, and the same
#        shapes around a dangerous command are refused
# The hooks come from .claude/settings.json, so a new one is covered without an edit here.
# Commands are judged, never run.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

echo "== test-hook-prompt-commands.sh =="
echo

WS="$(mktemp -d "${TMPDIR:-/tmp}/guard-prompt.XXXXXX")"
trap 'rm -rf "$WS"' EXIT

HOOKS=$(python3 -I -B -c '
import json, sys
for group in json.load(open(sys.argv[1]))["hooks"]["PreToolUse"]:
    if group.get("matcher") == "Bash":
        for hook in group["hooks"]:
            print(hook["command"].rsplit("/", 1)[1])' "$REPO_ROOT/.claude/settings.json")
if ! printf '%s\n' "$HOOKS" | grep -qx 'pre-bash-safety.sh'; then
  echo "FATAL: no pre:bash hooks were read from .claude/settings.json"
  exit 1
fi

# These judge the state of the repository a push leaves from (the last commit, the formatting, the
# mutation report), not the text of the command. Their own suites cover them, on real repositories.
PUSH_GATES='pre-bash-coder-push-gate.sh pre-bash-prettier-gate.sh pre-bash-mutation-gate.sh'

# $1 = a file with the command, $2 = agent type. Prints the hooks that refuse; fails if any does.
all_hooks() {
  local payload="$WS/payload.json" hook out rc=0
  python3 -I -B -c '
import json, sys
cmd = open(sys.argv[1], encoding="utf-8").read()
print(json.dumps({"hook_event_name": "PreToolUse", "tool_name": "Bash", "session_id": "guard-test",
                  "agent_id": "a1b2c3d4e5f60718", "agent_type": sys.argv[2],
                  "cwd": sys.argv[3] + "/.claude/worktrees/agent-a1b2c3d4e5f60718",
                  "tool_input": {"command": cmd}}))' "$1" "${2:-coder}" "$REPO_ROOT" >"$payload"
  for hook in $HOOKS; do
    case "$PUSH_GATES" in *"$hook"*) grep -q 'git push' "$1" && continue ;; esac
    out=$(CLAUDE_PROJECT_DIR="$REPO_ROOT" bash "$REPO_ROOT/.claude/hooks/$hook" <"$payload" 2>&1) && continue
    rc=1
    printf 'REFUSED by %s: %.400s\n' "$hook" "$out"
  done
  return "$rc"
}

# $1 = the command text
judge() {
  printf '%s\n' "$1" >"$WS/cmd"
  all_hooks "$WS/cmd"
}

# Writes each shell block of prompt $1 to $2.<line of its fence>, `<placeholder>` replaced by a word.
shell_blocks() {
  python3 -I -B -c '
import re, sys
text = open(sys.argv[1], encoding="utf-8").read()
for m in re.finditer(r"^ *```(?:bash|sh|shell)\n(.*?)^ *```", text, re.M | re.S):
    line = text.count("\n", 0, m.start()) + 1
    with open("%s.%d" % (sys.argv[2], line), "w", encoding="utf-8") as f:
        f.write(re.sub(r"<[A-Za-z_][^<>\n]*>", "placeholder", m.group(1)))' "$1" "$2"
}

# ── 246: the prompts ──────────────────────────────────────────────────────────
for agent in coder manual-qa ui-ux-designer; do
  shell_blocks "$REPO_ROOT/.claude/agents/$agent.md" "$WS/$agent"
  blocks=0
  for block in "$WS/$agent".*; do
    [ -f "$block" ] || continue
    blocks=$((blocks + 1))
    assert_green "246: $agent.md, the shell block at line ${block##*.}" \
      --not-contains 'REFUSED' -- all_hooks "$block" "$agent"
  done
  assert_green "246: shell blocks were found in $agent.md ($blocks)" -- test "$blocks" -gt 0
done
printf '%s\n' 'Start it:' '' '```bash' 'pnpm --filter @crm/web dev' '```' >"$WS/bad.md"
shell_blocks "$WS/bad.md" "$WS/bad"
assert_red "246: a prompt that prescribes a bare dev server is caught (negative control)" \
  --contains 'REFUSED by pre-bash-devserver-ttl-gate.sh' -- all_hooks "$WS/bad.3"

# ── 582: the built API ────────────────────────────────────────────────────────
DB='DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa API_PORT=3011'
assert_green "582: the TTL wrapper around node dist/main, assignments in front, passes both gates" \
  --not-contains 'REFUSED' -- judge "$DB scripts/devops/dev-ttl.sh --ttl 600 -- node apps/api/dist/main"
assert_red "582: the same launch without the wrapper is refused by the TTL gate" \
  --contains 'REFUSED by pre-bash-devserver-ttl-gate.sh' -- judge "$DB node apps/api/dist/main"
assert_red "582: and the wrapper without a database by the live-db guard" \
  --contains 'REFUSED by pre-bash-live-db-guard.sh' \
  -- judge "scripts/devops/dev-ttl.sh --ttl 600 -- node apps/api/dist/main"

# ── 148: QA scripts ───────────────────────────────────────────────────────────
QA_BODY="import { chromium } from 'playwright';
const page = await (await chromium.launch()).newPage();
let n = 0;
while (n < 5) {
  const r = await page.evaluate(() => fetch('/api/auth/me').then((x) => x.status));
  if (r === 200) break;
  n += 1;
}
await page.evaluate(async () => { document.cookie = 'a=b'; await fetch('/api/x', { method: 'DELETE' }); });"
WRITE_BODY="p = 'notes.md'
s = open(p).read()
open(p, 'w').write(s.replace('rm -rf /etc', 'x'))"
assert_green "148: write a Playwright script by heredoc and run it with node" \
  --not-contains 'REFUSED' -- judge "cat > qa.mjs <<'EOF'
$QA_BODY
EOF
node qa.mjs"
assert_green "148: the same script on the stdin of node" \
  --not-contains 'REFUSED' -- judge "node --input-type=module - <<'EOF'
$QA_BODY
EOF"
assert_green "148: a python script on stdin that edits a file" \
  --not-contains 'REFUSED' -- judge "python3 - <<'EOF'
$WRITE_BODY
EOF"
assert_green "148: a poll with a limit" --not-contains 'REFUSED' \
  -- judge 'for i in 1 2 3; do curl -s --max-time 5 http://localhost:3011/api/health && break; sleep 2; done'
assert_green "148: a script file written in a call of its own" \
  --not-contains 'REFUSED' -- judge "cat > edit.py <<'EOF'
$WRITE_BODY
EOF"
# The body of a file is read as code when the same command also starts a shell: that shell may run
# the file. hook-gates.md names the way out, the case above.
assert_red "148: the same file beside a shell run is refused (accepted, documented)" \
  --contains 'REFUSED by pre-bash-safety.sh' -- judge "cat > edit.py <<'EOF'
$WRITE_BODY
EOF
bash run.sh"
assert_red "148: a shell script written and run in one command is read" \
  --contains 'REFUSED by pre-bash-safety.sh' -- judge "cat > a.sh <<'EOF'
rm -rf /etc
EOF
bash a.sh"
assert_red "148: a heredoc a shell reads is read" \
  --contains 'REFUSED by pre-bash-safety.sh' -- judge "bash <<'EOF'
rm -rf /etc
EOF"
assert_red "148: a dangerous command behind a harmless QA script is read" \
  --contains 'REFUSED by pre-bash-safety.sh' -- judge "cat > qa.mjs <<'EOF'
$QA_BODY
EOF
node qa.mjs; rm -rf /etc"
assert_red "148: a poll without a limit" --contains 'REFUSED by pre-bash-unbounded-wait.sh' \
  -- judge 'while true; do curl -s http://localhost:3011/api/health && break; sleep 2; done'

guard_test_summary "test-hook-prompt-commands.sh"
