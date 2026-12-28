#!/usr/bin/env bash
# test-rehearsal-loopback-publish.sh — the extraction rehearsal publishes nginx on 127.0.0.1 only: the
# real `publish_on_loopback` of rehearse-extraction-deploy-paths.sh, run on a copy of the production
# compose file, and called after every write of the rehearsal's copy.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

REHEARSAL="$GUARD_DIR/rehearse-extraction-deploy-paths.sh"
T="$(guard_test_workspace)"
trap 'rm -rf "$T"' EXIT
awk '/^publish_on_loopback\(\) \{/,/^\}/' "$REHEARSAL" >"$T/publish.sh"

publish() { # <compose file>: the function on a copy of it, then the published ports
  cp "$1" "$T/docker-compose.prod.yml"
  (cd "$T" && bash -c 'set -euo pipefail; fail() { echo "FAILED: $*"; exit 1; }; . ./publish.sh; publish_on_loopback') || return 1
  grep -E "^ *- '[0-9.:]*:(80|443)'$" "$T/docker-compose.prod.yml"
}
assert_green "the production compose file: both ports are published on 127.0.0.1 only" \
  --contains "'127.0.0.1:80:80'" --contains "'127.0.0.1:443:443'" --not-contains "- '80:80'" \
  --not-contains "- '443:443'" -- publish "$REPO_ROOT/docker-compose.prod.yml"
printf 'services:\n  nginx:\n    ports:\n      - "80:80"\n      - "443:443"\n' >"$T/other-quotes.yml"
assert_red "a compose file where nothing is replaced -> the rehearsal stops" --contains "does not publish nginx on 127.0.0.1" \
  -- publish "$T/other-quotes.yml"

# Every write of the copy is followed by the call, before anything starts from it.
writes_are_followed() {
  awk '
    /^[^#]*(> docker-compose\.prod\.yml|cp .*\/docker-compose\.prod\.yml.* \.$)/ { writes++; pending = 1; next }
    /^publish_on_loopback$/ { pending = 0; next }
    pending && /^(main up|deploy_)/ { print "started before publish_on_loopback: " $0; bad = 1; exit 1 }
    END { if (!bad) { print "writes: " writes + 0; exit (pending || !writes) } }' "$1"
}
assert_green "both writes of the copy are followed by the call" --contains "writes: 2" -- writes_are_followed "$REHEARSAL"
awk '/^publish_on_loopback$/ && ++n == 2 { next } { print }' "$REHEARSAL" >"$T/no-second-call.sh"
assert_red "a rehearsal without the second call is refused" --contains "started before publish_on_loopback" \
  -- writes_are_followed "$T/no-second-call.sh"

guard_test_summary "test-rehearsal-loopback-publish.sh"
