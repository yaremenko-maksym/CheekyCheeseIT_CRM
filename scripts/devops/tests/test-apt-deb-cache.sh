#!/usr/bin/env bash
# Guard test for scripts/devops/apt-deb-cache.sh.
#
# Same STDOUT contract as the mirror script: it must never fail the step, so the
# negative cases are `assert_red_signal` — a miss, a bad argument or a failed
# copy has to SAY so on exit 0. The shape that must never appear is a line
# claiming files were restored when none were: the step after it would then read
# `Need to get 125 MB` and nobody would know why.
#
# THE ONE PLACE THIS SCRIPT IS ALLOWED TO DESTROY SOMETHING is the SR-M-1 index
# check, and the cases below pin both halves of it: a file apt's index vouches
# for survives, and a file it does not is DELETED rather than handed to dpkg.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

SUBJECT="$GUARD_DIR/apt-deb-cache.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# A fake apt index: one line per package version and architecture it knows,
# `pkg=ver <sha256> [arch]` (arch defaults to amd64). Several lines for one
# `pkg=ver` print several stanzas, as multiarch apt does.
# Stands in for `apt-cache show`, which does not exist on macOS and on Linux
# would answer about the HOST's packages. Rewritten per case.
FAKE_INDEX="$WORK/fake-index"
: > "$FAKE_INDEX"
cat > "$WORK/fake-apt-cache" << 'FAKE'
#!/usr/bin/env bash
# argv: show [--] <pkg>=<ver>...
# Like apt: unknown names among the arguments are skipped, and it fails only
# when NONE matched. Every call is recorded, one line each.
printf '%s\n' "$*" >> "$FAKE_INDEX.calls"
shift
[ "${1:-}" = "--" ] && shift
found=0
for want in "$@"; do
  while IFS=' ' read -r spec sha arch; do
    [ -n "$spec" ] || continue
    if [ "$spec" = "$want" ]; then
      [ "$found" -eq 0 ] || echo ""
      echo "Package: ${spec%%=*}"
      echo "Architecture: ${arch:-amd64}"
      echo "Version: ${spec#*=}"
      echo "SHA256: ${sha}"
      found=1
    fi
  done < "$FAKE_INDEX"
done
[ "$found" -eq 1 ] && exit 0
echo "E: No packages found" >&2
exit 100
FAKE
chmod +x "$WORK/fake-apt-cache"

# A `sudo` that writes an unrelated line to STDERR before doing its job, used to
# prove the .deb COUNT cannot be inflated by the error channel (BM-M-3).
cat > "$WORK/noisy-sudo" << 'NOISY'
#!/usr/bin/env bash
echo "/tmp/ghost-from-stderr.deb" >&2
exec "$@"
NOISY
chmod +x "$WORK/noisy-sudo"

# Hash the way the subject does, so a case states the EXPECTED sha of a file it
# just wrote instead of hardcoding one.
sha_of() {
  if command -v sha256sum > /dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

# APT_SUDO empty (set, not unset) so the subject runs unprivileged;
# APT_ARCHIVES_DIR replaces /var/cache/apt/archives; APT_SHOW_CMD replaces
# apt-cache; APT_CONF_DIR replaces /etc/apt/apt.conf.d so that no case can touch
# the real one (CR-M-3a / SPEC-L-2 / DS-L-4 — the earlier suite left it unset,
# so the park path was never exercised at all).
mkdir -p "$WORK/apt.conf.d-empty"
run_subject() {
  local archives="$1"
  shift
  # SHA256_CMD empty = let the subject resolve sha256sum/shasum itself, which is
  # the production path; a case that names one is testing the hash side.
  APT_SUDO="${APT_SUDO_FOR_CASE-}" APT_ARCHIVES_DIR="$archives" \
    APT_CONF_DIR="${APT_CONF_DIR_FOR_CASE:-$WORK/apt.conf.d-empty}" \
    FAKE_INDEX="$FAKE_INDEX" APT_SHOW_CMD="${APT_SHOW_CMD_FOR_CASE:-$WORK/fake-apt-cache show}" \
    SHA256_CMD="${SHA256_CMD_FOR_CASE-}" \
    bash "$SUBJECT" "$@"
}

# ── 1. restore: a populated, index-vouched cache lands in apt's archives ─────
mkdir -p "$WORK/cache-hit" "$WORK/archives-empty"
echo "foo-payload" > "$WORK/cache-hit/libfoo_1.0_amd64.deb"
echo "bar-payload" > "$WORK/cache-hit/libbar_2.0_amd64.deb"
{
  echo "libfoo=1.0 $(sha_of "$WORK/cache-hit/libfoo_1.0_amd64.deb")"
  echo "libbar=2.0 $(sha_of "$WORK/cache-hit/libbar_2.0_amd64.deb")"
} > "$FAKE_INDEX"
assert_green "restore copies the index-vouched .debs into apt's archives and reports how many" \
  --contains "verified 2 file(s) against apt's index, deleted 0" \
  --contains "restored 2 file(s)" \
  --contains "now 2 there" \
  --not-contains "::warning::" \
  -- run_subject "$WORK/archives-empty" restore "$WORK/cache-hit"

assert_green "the .debs really are in apt's archives afterwards (the artifact, not the claim)" \
  --contains "libfoo_1.0_amd64.deb" \
  --contains "libbar_2.0_amd64.deb" \
  -- ls "$WORK/archives-empty"

# ── 2. restore misses ───────────────────────────────────────────────────────
assert_red_signal "restore from a directory that does not exist is a named MISS, never a claimed restore" \
  --contains "miss" \
  --contains "does not exist" \
  --not-contains "restored" \
  -- run_subject "$WORK/archives-empty" restore "$WORK/no-such-cache"

mkdir -p "$WORK/cache-empty"
assert_red_signal "restore from an empty directory is a named MISS, not 'restored 0 file(s)'" \
  --contains "miss" \
  --contains "holds no .deb" \
  --not-contains "restored" \
  -- run_subject "$WORK/archives-empty" restore "$WORK/cache-empty"

# ── 3. SR-M-1: a tampered .deb is DELETED, not restored ─────────────────────
# The measured shape: one flipped byte, so apt's `Need to get 0 B` path would
# hand dpkg a file the index does not describe.
mkdir -p "$WORK/cache-tampered" "$WORK/archives-t"
echo "good-payload" > "$WORK/cache-tampered/libgood_1.0_amd64.deb"
echo "evil-payload" > "$WORK/cache-tampered/libevil_1.0_amd64.deb"
{
  echo "libgood=1.0 $(sha_of "$WORK/cache-tampered/libgood_1.0_amd64.deb")"
  # The index describes a DIFFERENT byte sequence for libevil than the file has.
  echo "libevil=1.0 0000000000000000000000000000000000000000000000000000000000000000"
} > "$FAKE_INDEX"
assert_red_signal "a cached .deb whose SHA256 differs from apt's index is deleted and named, never restored (SR-M-1)" \
  --contains "::warning::" \
  --contains "deleted libevil_1.0_amd64.deb" \
  --contains "does NOT match apt's index" \
  --contains "verified 1 file(s) against apt's index, deleted 1" \
  --contains "restored 1 file(s)" \
  -- run_subject "$WORK/archives-t" restore "$WORK/cache-tampered"

assert_green "the tampered file reached neither the cache directory nor apt's archives" \
  --contains "libgood_1.0_amd64.deb" \
  --not-contains "libevil" \
  -- ls "$WORK/archives-t" "$WORK/cache-tampered"

# ── 4. nothing survives the check -> a named miss, not a claimed restore ────
mkdir -p "$WORK/cache-unknown" "$WORK/archives-u"
echo "payload" > "$WORK/cache-unknown/libnotinindex_9.9_amd64.deb"
: > "$FAKE_INDEX"
assert_red_signal "a .deb apt's index has no SHA256 for is deleted, and the restore reports a miss" \
  --contains "has no SHA256 for it" \
  --contains "verified 0 file(s) against apt's index, deleted 1" \
  --contains "failed the index check and was deleted" \
  --not-contains "restored 1 file(s)" \
  -- run_subject "$WORK/archives-u" restore "$WORK/cache-unknown"

# ── 4b. SR-L-24: a CR/LF in a cached file name never starts a log line ─────
# The name comes from a restored cache tarball. Unflattened, the "deleted"
# line would carry a raw CR and LF and put a forged `::error::` at column 0.
mkdir -p "$WORK/cache-crlf" "$WORK/archives-crlf"
echo "payload" > "$WORK/cache-crlf/$(printf 'x\r::error::cr\n::error::lf_1.0_amd64.deb')"
: > "$FAKE_INDEX"
assert_red_signal "a CR/LF in a deleted .deb's name is flattened to spaces in the log (SR-L-24)" \
  --contains "deleted x ::error::cr ::error::lf_1.0_amd64.deb" \
  -- run_subject "$WORK/archives-crlf" restore "$WORK/cache-crlf"

# ── 5. the epoch colon is %3a in apt's archive names ────────────────────────
mkdir -p "$WORK/cache-epoch" "$WORK/archives-e"
echo "epoch-payload" > "$WORK/cache-epoch/libepoch_1%3a2.4-1_amd64.deb"
echo "libepoch=1:2.4-1 $(sha_of "$WORK/cache-epoch/libepoch_1%3a2.4-1_amd64.deb")" > "$FAKE_INDEX"
assert_green "a %3a-encoded epoch in the filename is asked of the index as a colon" \
  --contains "verified 1 file(s) against apt's index, deleted 0" \
  --contains "restored 1 file(s)" \
  --not-contains "::warning::" \
  -- run_subject "$WORK/archives-e" restore "$WORK/cache-epoch"

# ── 5b. multiarch: only the stanza of the file's own architecture vouches ──
# (second opinion, round 3) `apt-cache show pkg=ver` on a multiarch runner
# prints one stanza per architecture. A file whose bytes match ANOTHER
# architecture's SHA256 is not the file apt would fetch for this name.
mkdir -p "$WORK/cache-march" "$WORK/archives-ma"
echo "amd64-payload" > "$WORK/cache-march/libma_1.0_amd64.deb"
{
  echo "libma=1.0 $(sha_of "$WORK/cache-march/libma_1.0_amd64.deb") i386"
  echo "libma=1.0 0000000000000000000000000000000000000000000000000000000000000000 amd64"
} > "$FAKE_INDEX"
assert_red_signal "a .deb that matches only ANOTHER architecture's SHA256 is deleted" \
  --contains "does NOT match apt's index" \
  --contains "verified 0 file(s) against apt's index, deleted 1" \
  --not-contains "restored 1 file(s)" \
  -- run_subject "$WORK/archives-ma" restore "$WORK/cache-march"
mkdir -p "$WORK/cache-march2" "$WORK/archives-ma2"
echo "amd64-payload" > "$WORK/cache-march2/libma_1.0_amd64.deb"
{
  echo "libma=1.0 1111111111111111111111111111111111111111111111111111111111111111 i386"
  echo "libma=1.0 $(sha_of "$WORK/cache-march2/libma_1.0_amd64.deb") amd64"
} > "$FAKE_INDEX"
assert_green "the matching architecture's stanza vouches even when another stanza comes first" \
  --contains "verified 1 file(s) against apt's index, deleted 0" \
  --contains "restored 1 file(s)" \
  -- run_subject "$WORK/archives-ma2" restore "$WORK/cache-march2"

# ── 6. fail CLOSED: no usable hash answer deletes the file, never keeps it ──
mkdir -p "$WORK/cache-nohash" "$WORK/archives-nh"
echo "payload" > "$WORK/cache-nohash/libfoo_1.0_amd64.deb"
echo "libfoo=1.0 $(sha_of "$WORK/cache-nohash/libfoo_1.0_amd64.deb")" > "$FAKE_INDEX"
SHA256_CMD_FOR_CASE="$WORK/no-such-hasher"
assert_red_signal "a hash tool that cannot answer deletes the .deb (fail closed), it does not pass it through" \
  --contains "verified 0 file(s) against apt's index, deleted 1" \
  --contains "failed the index check and was deleted" \
  -- run_subject "$WORK/archives-nh" restore "$WORK/cache-nohash"
unset SHA256_CMD_FOR_CASE

# ── 7. BM-M-1: same basename, different bytes is NOT skipped ────────────────
mkdir -p "$WORK/cache-same" "$WORK/archives-stale"
echo "fresh-payload" > "$WORK/cache-same/libsame_1.0_amd64.deb"
echo "stale-truncated" > "$WORK/archives-stale/libsame_1.0_amd64.deb"
echo "libsame=1.0 $(sha_of "$WORK/cache-same/libsame_1.0_amd64.deb")" > "$FAKE_INDEX"
assert_green "restore overwrites a same-named but DIFFERENT file in the archives instead of keeping the stale one" \
  --contains "restored 1 file(s)" \
  --not-contains "::warning::" \
  -- run_subject "$WORK/archives-stale" restore "$WORK/cache-same"

assert_green "the archives copy now holds the cache's bytes, not the stale ones" \
  --contains "fresh-payload" \
  --not-contains "stale-truncated" \
  -- cat "$WORK/archives-stale/libsame_1.0_amd64.deb"

# ── 8. save: what apt downloaded is staged for actions/cache ────────────────
mkdir -p "$WORK/archives-full"
: > "$WORK/archives-full/libbaz_3.0_amd64.deb"
assert_green "save stages apt's downloaded .debs in the cache directory and counts them" \
  --contains "staged 1 file(s)" \
  --not-contains "::warning::" \
  -- run_subject "$WORK/archives-full" save "$WORK/cache-out"

assert_green "the staged file exists in the cache directory" \
  --contains "libbaz_3.0_amd64.deb" \
  -- ls "$WORK/cache-out"

# ── 9. save with nothing to save (the cache-HIT run) ───────────────────────
mkdir -p "$WORK/archives-none"
assert_red_signal "save with no .deb in apt's archives warns instead of seeding an empty cache entry" \
  --contains "::warning::" \
  --contains "nothing to save" \
  --not-contains "staged" \
  -- run_subject "$WORK/archives-none" save "$WORK/cache-out2"

# ── 10. the cleanup-hook park, and its restore in `save` (CR-M-3a) ──────────
# The park must SURVIVE restore (the install step runs in between, in its own
# process) and be undone by save, which the workflow runs under always().
APT_CONF_DIR_FOR_CASE="$WORK/apt.conf.d-park"
mkdir -p "$APT_CONF_DIR_FOR_CASE"
printf 'DPkg::Post-Invoke { "rm -f /var/cache/apt/archives/*.deb"; };\n' \
  > "$APT_CONF_DIR_FOR_CASE/docker-clean"
# A second drop-in WITH A SPACE in its name: `for f in $(grep -rl …)` split that
# into two non-existent paths and parked neither (BM-M-2).
printf 'DPkg::Post-Invoke { "rm -f /var/cache/apt/archives/*.deb"; };\n' \
  > "$APT_CONF_DIR_FOR_CASE/99 local clean"
mkdir -p "$WORK/cache-park" "$WORK/archives-park"
echo "park-payload" > "$WORK/cache-park/libpark_1.0_amd64.deb"
echo "libpark=1.0 $(sha_of "$WORK/cache-park/libpark_1.0_amd64.deb")" > "$FAKE_INDEX"
assert_green "restore parks every drop-in that would delete the .debs, including one whose name has a space" \
  --contains "parked ${APT_CONF_DIR_FOR_CASE}/docker-clean" \
  --contains "parked ${APT_CONF_DIR_FOR_CASE}/99 local clean" \
  -- run_subject "$WORK/archives-park" restore "$WORK/cache-park"

assert_green "the parked names are what is on disk after restore — the originals are gone" \
  --contains "docker-clean.deb-cache-parked" \
  --contains "99 local clean.deb-cache-parked" \
  -- ls "$APT_CONF_DIR_FOR_CASE"

assert_green "save puts both drop-ins back under their original names" \
  --contains "un-parked ${APT_CONF_DIR_FOR_CASE}/docker-clean" \
  --contains "un-parked ${APT_CONF_DIR_FOR_CASE}/99 local clean" \
  -- run_subject "$WORK/archives-park" save "$WORK/cache-park-out"

assert_contract "apt.conf.d is byte-for-byte what it was before the park (no .deb-cache-parked left)" \
  --contains "docker-clean" \
  --contains "99 local clean" \
  --not-contains "deb-cache-parked" \
  -- ls "$APT_CONF_DIR_FOR_CASE"
unset APT_CONF_DIR_FOR_CASE

# ── 11. BM-M-3: the error channel cannot inflate the .deb count ─────────────
mkdir -p "$WORK/cache-noisy" "$WORK/archives-noisy"
echo "noisy-payload" > "$WORK/cache-noisy/libnoisy_1.0_amd64.deb"
echo "libnoisy=1.0 $(sha_of "$WORK/cache-noisy/libnoisy_1.0_amd64.deb")" > "$FAKE_INDEX"
APT_SUDO_FOR_CASE="$WORK/noisy-sudo"
assert_red_signal "a line on stderr that looks like a .deb path is reported, and does NOT become part of the count" \
  --contains "wrote to stderr" \
  --contains "ghost-from-stderr.deb" \
  --contains "restored 1 file(s)" \
  --not-contains "restored 2 file(s)" \
  -- run_subject "$WORK/archives-noisy" restore "$WORK/cache-noisy"
unset APT_SUDO_FOR_CASE

# ── 12. bad invocations are warnings, never failures of the CI step ─────────
assert_red_signal "an unknown mode is a warning and a no-op" \
  --contains "::warning::" \
  --contains "unknown mode" \
  -- run_subject "$WORK/archives-full" frobnicate "$WORK/cache-out"

assert_red_signal "a missing directory argument is a warning and a no-op" \
  --contains "::warning::" \
  --contains "needs a mode" \
  -- run_subject "$WORK/archives-full" restore

# ── 13. SR-L-11: the park is top level only, like the un-park ───────────────
# `grep -rl` recursed and `find -maxdepth 1` did not, so a drop-in in a
# SUBDIRECTORY of apt.conf.d was renamed and never put back. apt reads
# apt.conf.d at the top level only, so the nested file must keep its name and
# its bytes through both modes.
APT_CONF_DIR_FOR_CASE="$WORK/apt.conf.d-nested"
mkdir -p "$APT_CONF_DIR_FOR_CASE/nested"
printf 'DPkg::Post-Invoke { "rm -f /var/cache/apt/archives/*.deb"; };\n' \
  > "$APT_CONF_DIR_FOR_CASE/docker-clean"
printf 'DPkg::Post-Invoke { "rm -f /var/cache/apt/archives/*.deb"; };\n' \
  > "$APT_CONF_DIR_FOR_CASE/nested/99-not-a-hook"
NESTED_SHA_BEFORE="$(sha_of "$APT_CONF_DIR_FOR_CASE/nested/99-not-a-hook")"
mkdir -p "$WORK/cache-nested" "$WORK/archives-nested"
echo "nested-payload" > "$WORK/cache-nested/libnested_1.0_amd64.deb"
echo "libnested=1.0 $(sha_of "$WORK/cache-nested/libnested_1.0_amd64.deb")" > "$FAKE_INDEX"
assert_green "restore parks the top-level drop-in and leaves the nested one alone" \
  --contains "parked ${APT_CONF_DIR_FOR_CASE}/docker-clean" \
  --not-contains "99-not-a-hook" \
  -- run_subject "$WORK/archives-nested" restore "$WORK/cache-nested"

assert_green "the nested file still has its ORIGINAL name after restore (it was not renamed)" \
  --contains "99-not-a-hook" \
  --not-contains "deb-cache-parked" \
  -- ls "$APT_CONF_DIR_FOR_CASE/nested"

run_subject "$WORK/archives-nested" save "$WORK/cache-nested-out" > /dev/null 2>&1 || true
assert_contract "apt.conf.d/nested is byte-for-byte what it was before the park" \
  --contains "$NESTED_SHA_BEFORE" \
  -- sha_of "$APT_CONF_DIR_FOR_CASE/nested/99-not-a-hook"

assert_green "save still put the TOP-LEVEL drop-in back under its original name" \
  --contains "docker-clean" \
  --not-contains "deb-cache-parked" \
  -- ls "$APT_CONF_DIR_FOR_CASE"
unset APT_CONF_DIR_FOR_CASE

# ── 14. SR-L-12: no sha256 tool at all clears the .debs, and ONLY the .debs ──
# THE ONE PLACE THIS SCRIPT DESTROYS SOMETHING without a per-file verdict:
# `_verify_cached_debs`'s `[ -z "$SHA256_CMD" ]` branch runs `rm -f "$dir"/*.deb`
# in one go. Case 6 does NOT reach it — it names a nonexistent SHA256_CMD, so
# `_resolve_sha256_cmd` returns early and the per-file hash path handles the
# failure instead. Getting here needs `command -v` to find NEITHER sha256sum nor
# shasum, i.e. a PATH holding every other tool the script uses and neither of
# those two. The branch is fail-closed, so what needs proving is its SCOPE: a
# non-.deb file in the same directory must survive.
NOSHA_BIN="$WORK/nosha-bin"
mkdir -p "$NOSHA_BIN"
for t in bash sh env mkdir mktemp rm mv cp ls cat find grep sed awk basename \
  dirname sort head tail tr wc cmp chmod id stat du touch date cut xargs; do
  p="$(command -v "$t" 2> /dev/null)" || continue
  ln -sf "$p" "$NOSHA_BIN/$t"
done
# Assert the FIXTURE before trusting the case: neither hash tool is reachable,
# and the tools the script does need are. A PATH that hid `find` too would make
# this case pass for the wrong reason.
if PATH="$NOSHA_BIN" command -v sha256sum > /dev/null 2>&1 ||
  PATH="$NOSHA_BIN" command -v shasum > /dev/null 2>&1; then
  GUARD_TEST_FAIL=$((GUARD_TEST_FAIL + 1))
  printf 'FAIL  [fixture] the no-sha256 PATH still resolves a hash tool — case 14 would prove nothing\n'
elif ! PATH="$NOSHA_BIN" command -v find > /dev/null 2>&1; then
  GUARD_TEST_FAIL=$((GUARD_TEST_FAIL + 1))
  printf 'FAIL  [fixture] the no-sha256 PATH lost find — case 14 would pass for the wrong reason\n'
else
  mkdir -p "$WORK/cache-nosha" "$WORK/archives-nosha"
  echo "nosha-payload" > "$WORK/cache-nosha/libnosha_1.0_amd64.deb"
  echo "second-payload" > "$WORK/cache-nosha/libother_2.0_amd64.deb"
  echo "keep me" > "$WORK/cache-nosha/README.txt"
  mkdir -p "$WORK/cache-nosha/subdir"
  echo "keep me too" > "$WORK/cache-nosha/subdir/nested_1.0_amd64.deb"
  # The pristine copy lives OUTSIDE the directory being cleared, so the
  # comparison below has something to compare against no matter what the clear
  # does inside it (round 5 review, SR-L-16).
  cp -p "$WORK/cache-nosha/subdir/nested_1.0_amd64.deb" "$WORK/nested-pristine.deb"
  assert_red_signal "no sha256 tool on the runner DELETES every restored .deb rather than installing it unverified" \
    --contains "::warning::" \
    --contains "no sha256 tool" \
    --contains "DELETED" \
    -- env PATH="$NOSHA_BIN" APT_SUDO="" \
    APT_ARCHIVES_DIR="$WORK/archives-nosha" \
    APT_CONF_DIR="$WORK/apt.conf.d-empty" \
    FAKE_INDEX="$FAKE_INDEX" APT_SHOW_CMD="$WORK/fake-apt-cache show" \
    SHA256_CMD="" \
    bash "$SUBJECT" restore "$WORK/cache-nosha"

  assert_contract "the clear is SCOPED: both .debs are gone and the non-.deb file survives" \
    --contains "README.txt" \
    --contains "subdir" \
    --not-contains "libnosha" \
    --not-contains "libother" \
    -- ls "$WORK/cache-nosha"

  # SR-L-16 (round 5 review): `ls` NAMES the subdirectory whether or not its
  # contents survived — `rm -rf` would have to take the directory itself for the
  # assertion above to notice, and a RECURSIVE clear
  # (`find "$dir" -name '*.deb' -delete`) leaves the directory standing and
  # passes it. What the scope claim actually rests on is the nested .deb still
  # being there, byte for byte, so that is what is asserted — against the
  # pristine copy taken before the run, not against a retyped string.
  # shellcheck disable=SC2016  # $1/$2 are the inner sh's positionals, by design
  assert_contract "the nested .deb inside the subdirectory survived the clear BYTE-IDENTICAL — a recursive clear would take it" \
    --contains "NESTED-DEB-IDENTICAL" \
    --not-contains "NESTED-DEB-CHANGED-OR-GONE" \
    -- sh -c 'if cmp -s "$1" "$2"; then echo NESTED-DEB-IDENTICAL; else echo NESTED-DEB-CHANGED-OR-GONE; fi' \
      _ "$WORK/nested-pristine.deb" "$WORK/cache-nosha/subdir/nested_1.0_amd64.deb"

  assert_contract "nothing unverified reached apt's archives" \
    --not-contains "libnosha" \
    --not-contains "libother" \
    -- ls "$WORK/archives-nosha"
fi

# ── 15. ONE apt-cache call, however many files there are ────────────────────
# One call per file cost 5 minutes for 228 files against an incomplete index.
mkdir -p "$WORK/cache-many" "$WORK/archives-many"
: > "$FAKE_INDEX"
for n in one two three four five six; do
  echo "$n-payload" > "$WORK/cache-many/lib${n}_1.0_amd64.deb"
  echo "lib$n=1.0 $(sha_of "$WORK/cache-many/lib${n}_1.0_amd64.deb")" >> "$FAKE_INDEX"
done
: > "$FAKE_INDEX.calls"
assert_green "six files are verified and restored" \
  --contains "verified 6 file(s) against apt's index, deleted 0" \
  --contains "restored 6 file(s)" \
  -- run_subject "$WORK/archives-many" restore "$WORK/cache-many"

assert_contract "six files cost ONE apt-cache call, with every name behind '--'" \
  --contains "calls=1" \
  --contains "show -- " \
  -- sh -c 'echo "calls=$(wc -l < "$1" | tr -d " ")"; cat "$1"' _ "$FAKE_INDEX.calls"

# ── 16. one call, many verdicts: nothing borrows another file's answer ──────
mkdir -p "$WORK/cache-mix" "$WORK/archives-mix"
for n in good altered march oldver unknown swapped other; do
  echo "$n-payload" > "$WORK/cache-mix/lib${n}_1.0_amd64.deb"
done
zero=0000000000000000000000000000000000000000000000000000000000000000
{
  echo "libgood=1.0 $(sha_of "$WORK/cache-mix/libgood_1.0_amd64.deb")"
  echo "libaltered=1.0 $zero"
  echo "libmarch=1.0 $(sha_of "$WORK/cache-mix/libmarch_1.0_amd64.deb") i386"
  echo "liboldver=2.0 $(sha_of "$WORK/cache-mix/liboldver_1.0_amd64.deb")"
  # libswapped's bytes are what the index lists for libother, and for another
  # version of libswapped that the same call asks about.
  echo "libother=1.0 $(sha_of "$WORK/cache-mix/libswapped_1.0_amd64.deb")"
  echo "libswapped=2.0 $(sha_of "$WORK/cache-mix/libswapped_1.0_amd64.deb")"
  echo "libswapped=1.0 $zero"
} > "$FAKE_INDEX"
echo "swapped-payload" > "$WORK/cache-mix/libswapped_2.0_amd64.deb"
assert_red_signal "in one batch only the file its own stanza vouches for survives" \
  --contains "verified 2 file(s) against apt's index, deleted 6" \
  -- run_subject "$WORK/archives-mix" restore "$WORK/cache-mix"

assert_contract "altered, wrong-arch, old-version, unknown and borrowed-hash files are gone" \
  --contains "libgood_1.0_amd64.deb" \
  --contains "libswapped_2.0_amd64.deb" \
  --not-contains "libaltered" \
  --not-contains "libmarch" \
  --not-contains "liboldver" \
  --not-contains "libunknown" \
  --not-contains "libother" \
  --not-contains "libswapped_1.0" \
  -- ls "$WORK/cache-mix" "$WORK/archives-mix"

# ── 17. a FAILED lookup deletes, even if it printed matching stanzas ────────
cat > "$WORK/broken-apt-cache" << 'FAKE'
#!/usr/bin/env bash
"${0%/*}/fake-apt-cache" "$@"
echo "E: The package cache file is corrupted" >&2
exit 100
FAKE
cat > "$WORK/silent-apt-cache" << 'FAKE'
#!/usr/bin/env bash
exit 0
FAKE
chmod +x "$WORK/broken-apt-cache" "$WORK/silent-apt-cache"
for kind in broken silent; do
  mkdir -p "$WORK/cache-$kind" "$WORK/archives-$kind"
  echo "payload" > "$WORK/cache-$kind/libfoo_1.0_amd64.deb"
  echo "libfoo=1.0 $(sha_of "$WORK/cache-$kind/libfoo_1.0_amd64.deb")" > "$FAKE_INDEX"
  APT_SHOW_CMD_FOR_CASE="$WORK/$kind-apt-cache show"
  assert_red_signal "a $kind apt-cache lookup ends in deletion, never in keeping" \
    --contains "verified 0 file(s) against apt's index, deleted 1" \
    --not-contains "restored 1 file(s)" \
    -- run_subject "$WORK/archives-$kind" restore "$WORK/cache-$kind"
done
unset APT_SHOW_CMD_FOR_CASE

# ── 18. a hostile file name is never an option, a command or a lookup ───────
# Names come from a cache entry a PR can influence.
mkdir -p "$WORK/cache-hostile" "$WORK/archives-hostile" "$WORK/cwd-hostile"
for n in '--option=x_1_amd64.deb' '-oAPT::Foo=1_1_amd64.deb' \
  '$(touch pwned)_1_amd64.deb' 'lib a b_1_amd64.deb' 'libv_1 ;touch pwned_amd64.deb' \
  'libq_1_am*64.deb' '.hidden_1_amd64.deb' 'libgood_1.0_amd64.deb'; do
  echo "payload" > "$WORK/cache-hostile/$n"
done
mkdir -p "$WORK/cache-hostile/libdir_1_amd64.deb"
echo "libgood=1.0 $(sha_of "$WORK/cache-hostile/libgood_1.0_amd64.deb")" > "$FAKE_INDEX"
: > "$FAKE_INDEX.calls"
cd "$WORK/cwd-hostile" || exit 1
assert_red_signal "every hostile name is deleted and the good file is still restored" \
  --contains "verified 1 file(s) against apt's index, deleted 8" \
  --contains "restored 1 file(s)" \
  -- run_subject "$WORK/archives-hostile" restore "$WORK/cache-hostile"
cd - > /dev/null || exit 1

assert_contract "only the well-formed name reached apt-cache" \
  --contains "show -- libgood=1.0" \
  --not-contains "option" \
  --not-contains "APT::" \
  --not-contains "pwned" \
  --not-contains "hidden" \
  --not-contains "libq" \
  -- cat "$FAKE_INDEX.calls"

assert_contract "no name was run as a command, and no hostile entry is left" \
  --contains "libgood_1.0_amd64.deb" \
  --not-contains "pwned" \
  --not-contains "option" \
  --not-contains "hidden" \
  --not-contains "libdir" \
  -- ls -A "$WORK/cwd-hostile" "$WORK/cache-hostile" "$WORK/archives-hostile"

# ── 19. a hung lookup is cut, and then nothing is kept ──────────────────────
if command -v timeout > /dev/null 2>&1; then
  cat > "$WORK/hung-apt-cache" << 'FAKE'
#!/usr/bin/env bash
"${0%/*}/fake-apt-cache" "$@"
exec sleep 20
FAKE
  chmod +x "$WORK/hung-apt-cache"
  mkdir -p "$WORK/cache-hung" "$WORK/archives-hung"
  echo "payload" > "$WORK/cache-hung/libfoo_1.0_amd64.deb"
  echo "libfoo=1.0 $(sha_of "$WORK/cache-hung/libfoo_1.0_amd64.deb")" > "$FAKE_INDEX"
  APT_SHOW_CMD_FOR_CASE="$WORK/hung-apt-cache show"
  export APT_SHOW_TIMEOUT_SECONDS=1
  assert_red_signal "a lookup that passes its time limit is cut and the file is deleted" \
    --contains "exited 124" \
    --contains "verified 0 file(s) against apt's index, deleted 1" \
    -- run_subject "$WORK/archives-hung" restore "$WORK/cache-hung"
  unset APT_SHOW_CMD_FOR_CASE APT_SHOW_TIMEOUT_SECONDS
fi

# ── 20. a link in the cache is never read or kept ───────────────────────────
# A link to /dev/zero would never finish hashing. The target here is a regular
# file with the right hash, so only the link check can delete it.
mkdir -p "$WORK/cache-link" "$WORK/archives-link"
echo "payload" > "$WORK/link-target"
ln -s "$WORK/link-target" "$WORK/cache-link/liblink_1.0_amd64.deb"
# Git Bash without symlink rights copies instead, and then there is no link.
if [ -L "$WORK/cache-link/liblink_1.0_amd64.deb" ]; then
  echo "liblink=1.0 $(sha_of "$WORK/link-target")" > "$FAKE_INDEX"
  assert_red_signal "a link with the right hash is deleted" \
    --contains "verified 0 file(s) against apt's index, deleted 1" \
    -- run_subject "$WORK/archives-link" restore "$WORK/cache-link"
fi

# ── 21. a delete that fails restores nothing ────────────────────────────────
mkdir -p "$WORK/cache-ro" "$WORK/archives-ro"
echo "payload" > "$WORK/cache-ro/libbad_1.0_amd64.deb"
echo "libbad=1.0 0000000000000000000000000000000000000000000000000000000000000000" > "$FAKE_INDEX"
chmod 555 "$WORK/cache-ro"
# Root and Git Bash ignore the mode: then the delete cannot be made to fail.
if ! (: > "$WORK/cache-ro/probe") 2> /dev/null; then
  assert_red_signal "an altered file that cannot be deleted is not restored" \
    --contains "could not delete" \
    --not-contains "restored 1 file(s)" \
    -- run_subject "$WORK/archives-ro" restore "$WORK/cache-ro"
  assert_contract "and nothing reached apt's archives" \
    --not-contains "libbad" \
    -- ls "$WORK/archives-ro"
fi
chmod 755 "$WORK/cache-ro"

guard_test_summary "test-apt-deb-cache.sh"
