#!/usr/bin/env bash
# test-harness-git-env.sh — proves that a suite which sources lib/harness.sh does not keep the
# repository variables of its caller (a git hook exports them).
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

left_over() { # what a sourcing suite still sees of the caller's three variables
  env GIT_DIR=/caller/.git GIT_WORK_TREE=/caller GIT_INDEX_FILE=/caller/index bash -c \
    '. "$1"; echo "left: ${GIT_DIR-} ${GIT_WORK_TREE-} ${GIT_INDEX_FILE-};"' _ "$SELF_DIR/lib/harness.sh"
}
assert_green "the caller's GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE are unset" --contains "left:   ;" \
  -- left_over

guard_test_summary "test-harness-git-env.sh"
