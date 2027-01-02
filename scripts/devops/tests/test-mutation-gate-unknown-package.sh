#!/usr/bin/env bash
# test-mutation-gate-unknown-package.sh — backlog 579: an unknown name in MUTATION_PACKAGES
# stops the gate in both modes, before any known package beside it is looked at. A name that
# matches no package would otherwise read as "nothing to mutate" and pass.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

echo "== test-mutation-gate-unknown-package.sh =="
echo

# A fake repo without StrykerJS: a run that gets past the check says so instead of mutating.
ROOT="$(guard_test_workspace)"
trap 'rm -rf "$ROOT"' EXIT
guard_test_fake_repo "$ROOT" mutation-gate.mjs
cp -R "$GUARD_DIR/lib" "$ROOT/scripts/devops/lib"
cp "$REPO_ROOT/.nvmrc" "$REPO_ROOT/package.json" "$ROOT/"
GATE="$ROOT/scripts/devops/mutation-gate.mjs"
mkdir -p "$ROOT/packages/shared/src"
echo 'export const a = 1' >"$ROOT/packages/shared/src/a.ts"

for mode in --changed --full; do
  for names in web '@crm/shared,@crm/wbe' '@crm/wbe,@crm/shared'; do
    bad="$(printf '%s\n' "$names" | tr ',' '\n' | grep -v '^@crm/shared$')"
    assert_red "$mode: MUTATION_PACKAGES=$names is refused and the known packages are listed" \
      --contains "unknown package(s): $bad." \
      --contains "@crm/shared, @crm/inference, @crm/api, @crm/web" \
      --not-contains "StrykerJS is not installed" \
      -- env MUTATION_PACKAGES="$names" node "$GATE" "$mode"
  done
done

assert_red "control: a known name gets past the check, as far as the missing StrykerJS" \
  --contains "StrykerJS is not installed" \
  --not-contains "unknown package(s)" \
  -- env MUTATION_PACKAGES=@crm/shared node "$GATE" --full

guard_test_summary "test-mutation-gate-unknown-package.sh"
