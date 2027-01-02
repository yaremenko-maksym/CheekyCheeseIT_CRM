#!/usr/bin/env bash
# test-run-bombadil.sh — a fuzz run in which Bombadil did nothing, or the app died, must not read as green.
# Bombadil exits 0 in both cases (measured with 0.9.0). `curl` and `pnpm` are fakes on PATH.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT
mkdir "$WS/bin"

cat > "$WS/bin/curl" <<'FAKE'
#!/usr/bin/env bash
case "$*" in
  */api/auth/dev-login*) 
    [ "$FAKE_LOGIN" = none ] && exit 0
    printf 'HTTP/1.1 200 OK\r\nSet-Cookie: jwt=abc; Path=/\r\n\r\n{"ok":true,"user":{"role":"%s"}}' "$FAKE_LOGIN" ;;
  */api/health*) exit "$FAKE_HEALTH_RC" ;;
  *) echo "fake curl: unexpected call: $*" >&2; exit 99 ;;
esac
exit 0
FAKE
cat > "$WS/bin/pnpm" <<'FAKE'
#!/usr/bin/env bash
echo "00:00.000 Waiting"
for _ in $(seq 1 "$FAKE_CLICKS"); do echo '00:01.000 Clicking <a> (x: 1.0, y: 1.0, content: "A")'; done
for _ in $(seq 1 50); do printf '00:02.000 Waiting\n00:02.100 Scrolling (x: 1.0)\n00:02.200 Going back\n00:02.300 Reloading page\n'; done
printf '\nTest finished after time limit!\n'
exit "$FAKE_BOMBADIL_RC"
FAKE
chmod +x "$WS/bin/curl" "$WS/bin/pnpm"

# $1 role in the dev-login answer (none = no session), $2 clicks, $3 Bombadil's exit code, $4 curl's exit code for /api/health. The minimum is 10.
fuzz() {
  env PATH="$WS/bin:$PATH" OUT_DIR="$WS/out" \
    FAKE_LOGIN="$1" FAKE_CLICKS="$2" FAKE_BOMBADIL_RC="$3" FAKE_HEALTH_RC="$4" \
    bash "$GUARD_DIR/run-bombadil.sh" admin a@example.com 1s 10
  echo "exit=$?"
}
assert_exit() { # $1 = exit code, $2 = description, the rest as assert_contract takes it
  local code="$1" desc="$2"
  shift 2
  assert_contract "$desc" --contains "exit=$code" "$@"
}

assert_exit 0 "enough clicks, no violation, the app answers" --contains "admin: 10 clicks" -- fuzz ADMIN 10 0 0
assert_exit 1 "one click below the minimum" --contains "did too little" -- fuzz ADMIN 9 0 0
assert_exit 1 "only waits, scrolls, reloads and history steps" --contains "admin: 0 clicks" -- fuzz ADMIN 0 0 0
assert_exit 1 "the app is dead after the run" --contains "stopped answering" -- fuzz ADMIN 10 0 7
assert_exit 2 "a violation keeps Bombadil's own code" --not-contains "did too little" -- fuzz ADMIN 0 2 0
assert_exit 1 "no session cookie: Bombadil does not start" \
  --contains "no session cookie" --not-contains "Test finished" -- fuzz none 10 0 0
assert_exit 1 "the user has another role now: Bombadil does not start" \
  --contains "is not ADMIN any more" --not-contains "Test finished" -- fuzz HR 10 0 0

# stub-nbu.cjs, preloaded as the workflow does it. 127.0.0.1:9 refuses, so that call must reach the real fetch.
stub() {
  node --require="$GUARD_DIR/lib/stub-nbu.cjs" -e '
    fetch("https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?date=20260818&json")
      .then((r) => r.json()).then((b) => console.log(JSON.stringify(b)))
      .then(() => fetch("http://127.0.0.1:9/")).catch((e) => console.log("passed through:", e.message))'
}
assert_contract "the NBU stub answers the asked date and leaves other hosts alone" \
  --contains '"cc":"USD"' --contains '"exchangedate":"18.08.2026"' --contains "passed through: " -- stub
rate_hosts() {
  echo "hosts=$(grep -oE 'https://[^/]+' "$REPO_ROOT/apps/api/src/finance/nbu-rate-sources.ts" | sort -u | tr '\n' ';')"
}
assert_contract "the API asks for rates only on the host that the stub answers" \
  --contains "hosts=https://bank.gov.ua;" -- rate_hosts

guard_test_summary "test-run-bombadil.sh"
