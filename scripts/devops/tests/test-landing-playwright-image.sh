#!/usr/bin/env bash
# test-landing-playwright-image.sh -- the Playwright image of the landing build has the version of the
# lock file. The image holds the browsers of its own version only, so with another one the prerender
# step finds no browser. It also has no corepack (Node 26). The CI job "Production images" builds the
# image on a PR that touches it; this test names the reason in a second.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"
WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT
cd "$SELF_DIR/../../.." || exit 1

# $1 Dockerfile, $2 lock file. Both lists must be the same one version.
same_version() {
  local image lock
  image=$(sed -n 's#^FROM mcr\.microsoft\.com/playwright:v\([0-9.]*\)-.*#\1#p' "$1" | sort -u)
  lock=$(sed -n 's#^  /playwright/\([0-9.]*\):$#\1#p' "$2" | sort -u)
  echo "image: ${image:-none}, lock file: ${lock:-none}"
  [ -n "$image" ] && [ "$image" = "$lock" ]
}

# $1 Dockerfile. The stage on the Playwright image exists and does not call corepack.
no_corepack() {
  local stage
  stage=$(sed -n '/^FROM mcr\.microsoft\.com\/playwright:/,/^FROM /p' "$1" | grep -v '^#')
  echo "corepack calls: $(grep -c corepack <<<"$stage")"
  [ -n "$stage" ] && ! grep -q corepack <<<"$stage"
}

echo "== test-landing-playwright-image.sh =="
assert_green "nginx/Dockerfile and pnpm-lock.yaml name the same version" -- same_version nginx/Dockerfile pnpm-lock.yaml
sed 's#playwright:v[0-9.]*-#playwright:v1.0.0-#' nginx/Dockerfile >"$WS/old"
assert_red "an image of another version" --contains "image: 1.0.0" -- same_version "$WS/old" pnpm-lock.yaml
grep -v '^  /playwright/' pnpm-lock.yaml >"$WS/lock"
assert_red "a lock file without Playwright" --contains "lock file: none" -- same_version nginx/Dockerfile "$WS/lock"
grep -v '^FROM mcr' nginx/Dockerfile >"$WS/none"
assert_red "no Playwright image" --contains "image: none" -- same_version "$WS/none" "$WS/lock"
assert_green "the Playwright stage does not call corepack" -- no_corepack nginx/Dockerfile
sed 's#^RUN npm install -g pnpm@.*#RUN corepack enable#' nginx/Dockerfile >"$WS/corepack"
assert_red "the Playwright stage calls corepack" --contains "corepack calls: 1" -- no_corepack "$WS/corepack"
assert_red "no Playwright stage to read" --contains "corepack calls: 0" -- no_corepack "$WS/none"

guard_test_summary "test-landing-playwright-image.sh"
