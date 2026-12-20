#!/usr/bin/env bash
# pre:mcp:lazy-server-gate — PreToolUse hook for mcp__lazy__execute_tool.
#
# A role's `tools:` line can grant the lazy proxy only as a whole. Through it a subagent could run
# code or write past the Bash and Edit/Write gates: `serena` is a REPL, playwright's `filename`
# argument writes files, eslint loads a config file as code, `postgres` accepts `COMMIT; insert`.
# So a subagent may call only the read tools below, matched in full. `notes` adds to a local
# notes file outside the repo.
# The main thread and delegate_task children carry no agent_id and are not gated, the same as in
# the cross-agent hooks.
#
# Exit 2 = block, exit 0 = allow. Unreadable input blocks.
# Rule: .claude/rules/common/mcp-first.md § "Direct name absent → the `lazy` proxy"
set -u

REASON=$(python3 -I -B -c '
import json, re, sys
ALLOWED = re.compile(
    r"ast-grep\.(find_code|find_code_by_rule|dump_syntax_tree|test_match_code_rule)"
    r"|context7\.(resolve-library-id|query-docs)"
    r"|github\.(get|list|search)_[a-z_]+"
    r"|jev\.[a-z_]+|notes\.(search|add)|skills\.[A-Za-z0-9_-]+"
)
try:
    data = json.load(sys.stdin)
    if not data.get("agent_id"):
        sys.exit(0)
    path = (data.get("tool_input") or {}).get("tool_path")
except Exception:
    path = None
if not (isinstance(path, str) and ALLOWED.fullmatch(path)):
    print("%r is not open to subagents through the lazy proxy" % (path,))
')
rc=$?
[ "$rc" -eq 0 ] && [ -z "$REASON" ] && exit 0

MSG="LAZY PROXY GATE: ${REASON:-the check did not run}. Open: read tools of ast-grep, context7, github; jev, notes, skills. For anything else use the direct MCP name if you have it, else Bash."
python3 -I -B -c 'import json, sys; print(json.dumps({"decision": "block", "reason": sys.argv[1]}))' "$MSG" 2>/dev/null
echo "[pre:mcp:lazy-server-gate] BLOCK: $MSG" >&2
exit 2
