#!/usr/bin/env bash
# test-pre-mcp-lazy-server-gate.sh — proves .claude/hooks/pre-mcp-lazy-server-gate.sh lets a subagent call only
# the open read tools through the lazy MCP proxy, refuses everything else, and fails closed.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"
HOOK="$REPO_ROOT/.claude/hooks/pre-mcp-lazy-server-gate.sh"
echo "== test-pre-mcp-lazy-server-gate.sh =="
echo
if ! bash -n "$HOOK" 2>/dev/null; then
  echo "FATAL: syntax error in $HOOK"
  bash -n "$HOOK"
  exit 1
fi

raw() { printf '%s' "$1" | bash "$HOOK"; }
subagent() {
  python3 -c 'import json,sys; print(json.dumps({"agent_id":"a","tool_input":{"tool_path":sys.argv[1]}}))' "$1" | bash "$HOOK"
}
no_python() {
  (
    python3() { return 127; }
    export -f python3
    raw '{"agent_id":"a","tool_input":{"tool_path":"context7.query-docs"}}'
  )
}

for path in \
  "serena.execute_code" \
  "eslint.lint-files" \
  "playwright.browser_evaluate" \
  "playwright.browser_take_screenshot" \
  "postgres.query" \
  "github.merge_pull_request" \
  "github.create_or_update_file" \
  "github.add_issue_comment" \
  "unknown.tool" \
  "ast-grep" \
  "" \
  " context7.query-docs" \
  "context7.query-docs
" \
  "github.get_me
serena.execute_code" \
  "Serena.execute_code"; do
  assert_red "subagent refused: $path" --contains '"decision": "block"' -- subagent "$path"
done

for path in \
  "ast-grep.find_code" \
  "ast-grep.find_code_by_rule" \
  "context7.resolve-library-id" \
  "context7.query-docs" \
  "github.get_pull_request" \
  "github.list_commits" \
  "github.search_code" \
  "jev.check" \
  "notes.search" \
  "notes.add" \
  "skills.handoff"; do
  assert_green "subagent allowed: $path" --not-contains '"decision"' -- subagent "$path"
done

assert_red "no tool_path" --contains '"decision": "block"' -- raw '{"agent_id":"a","tool_input":{}}'
assert_red "tool_path is not a string" --contains '"decision": "block"' -- raw '{"agent_id":"a","tool_input":{"tool_path":["context7.query-docs"]}}'
assert_red "tool_input is not an object" --contains '"decision": "block"' -- raw '{"agent_id":"a","tool_input":"x"}'
assert_red "unreadable input" --contains '"decision": "block"' -- raw 'not json'
assert_red "python3 cannot run: fails closed" --contains 'BLOCK' -- no_python
assert_green "main thread is not gated" --not-contains '"decision"' -- raw '{"tool_input":{"tool_path":"serena.execute_code"}}'

guard_test_summary "test-pre-mcp-lazy-server-gate.sh"
