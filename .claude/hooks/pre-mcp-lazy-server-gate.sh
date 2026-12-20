#!/usr/bin/env bash
# pre:mcp:lazy-server-gate — PreToolUse hook for mcp__lazy__execute_tool.
#
# A role's `tools:` line can grant the lazy proxy only as a whole, not per server. Through it a
# subagent could reach `serena` (a REPL that runs any code) and write or run commands past the
# Bash and Edit/Write gates. So a subagent may reach only the servers below.
# The main thread carries no agent_id and is not gated.
#
# Exit 2 = block, exit 0 = allow. Unreadable input from a subagent's call blocks.
# Rule: .claude/rules/common/mcp-first.md § "Direct name absent → the `lazy` proxy"
set -u

REASON=$(python3 -I -B -c '
import json, sys
ALLOWED = {"ast-grep", "codegraph", "context7", "eslint", "github", "jev", "notes",
           "playwright", "postgres", "skills"}
try:
    data = json.load(sys.stdin)
    if not data.get("agent_id"):
        sys.exit(0)
    path = (data.get("tool_input") or {}).get("tool_path")
except Exception:
    path = None
server = path.split(".", 1)[0] if isinstance(path, str) else ""
if server not in ALLOWED:
    print("server %r is not open to subagents through the lazy proxy" % server)
')
rc=$?
[ "$rc" -eq 0 ] && [ -z "$REASON" ] && exit 0

MSG="LAZY PROXY GATE: ${REASON:-the check did not run}. Allowed servers: the list in .claude/hooks/pre-mcp-lazy-server-gate.sh. Edit files with Edit/Write and run commands with Bash."
python3 -I -B -c 'import json, sys; print(json.dumps({"decision": "block", "reason": sys.argv[1]}))' "$MSG" 2>/dev/null
echo "[pre:mcp:lazy-server-gate] BLOCK: $MSG" >&2
exit 2
