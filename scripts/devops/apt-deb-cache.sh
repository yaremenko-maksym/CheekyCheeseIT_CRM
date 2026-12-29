#!/usr/bin/env bash
# Move apt's downloaded .deb files between /var/cache/apt/archives (root-owned)
# and a runner-owned directory that actions/cache can tar.
#
#   apt-deb-cache.sh restore <dir>   <dir>/*.deb  -> /var/cache/apt/archives
#   apt-deb-cache.sh save    <dir>   /var/cache/apt/archives/*.deb -> <dir>
#
# WHY: the webkit deps step fetches 125 MB of .debs, and on AWS-region runners
# the Ubuntu ec2 mirror serves them at ~100 KB/s (measured, job 134915543321;
# see prefer-official-apt-mirror.sh for the numbers). The same job restored a
# 177 MB actions/cache entry at 22-41 MB/s, so the cache is two orders of
# magnitude faster than the mirror. apt reuses a .deb already present in its
# archives directory without re-downloading it, which is the whole mechanism:
# a hit turns `Need to get 125 MB` into `Need to get 0 B`.
#
# WHY A SEPARATE DIRECTORY: /var/cache/apt/archives is root-owned and its
# `partial/` subdirectory is `drwx------ _apt:root`, so the unprivileged runner
# cannot tar it — actions/cache would fail on exactly that directory (the same
# permission wall that silently broke the first progress sampler).
#
# NEVER fails the caller: a missing directory, an empty one or a failed copy is
# a cache miss, i.e. a normal download, not a broken step.
#
# ONE EXCEPTION TO "never fails, never deletes" (security review SR-M-1): a
# restored .deb is attacker-controlled input as far as this step is concerned —
# it comes back from a cache entry keyed on data a PR can influence, and dpkg
# installs it as root without ever re-checking its hash, because apt only
# verifies what IT downloaded. A flipped byte at equal size was measured to
# reach dpkg with `Need to get 0 B`. So every restored file is checked against
# apt's own index before it is allowed near the archives directory, and
# ANYTHING unverifiable is DELETED rather than kept: the cost of deleting a
# good file is a download, the cost of keeping a bad one is root.
set -uo pipefail
# The count below (`find`) sees dot files, so the globs that verify and delete must too.
shopt -s dotglob

MODE="${1:-}"
DIR="${2:-}"
ARCHIVES="${APT_ARCHIVES_DIR:-/var/cache/apt/archives}"
SUDO="${APT_SUDO-sudo}"
# The index side of the SR-M-1 verification. Injectable because the guard tests
# run on macOS too, where neither apt-cache nor sha256sum exists.
APT_SHOW_CMD="${APT_SHOW_CMD:-apt-cache show}"
# The bound on the one index lookup. ci.yml allows this step 60s in the job's time sum.
APT_SHOW_TIMEOUT_SECONDS="${APT_SHOW_TIMEOUT_SECONDS:-45}"
# Resolved at use time (sha256sum on Linux, shasum -a 256 on macOS) unless the
# caller names one.
SHA256_CMD="${SHA256_CMD:-}"

if [ -z "$MODE" ] || [ -z "$DIR" ]; then
  echo "::warning::apt-deb-cache.sh needs a mode (restore|save) and a directory — called with mode='${MODE}' dir='${DIR}'. Doing nothing; apt will download normally."
  exit 0
fi

# Count by listing, not by `ls | wc -l` on a glob that may not match: the count
# is evidence here (`.claude/rules/common/verification-integrity.md`), so it must
# distinguish "no files" from "could not read".
#
# STDERR DOES NOT REACH THE COUNT (round 4 review BM-M-3 / SR-L-6). `find … 2>&1
# | grep -c` counted the error text's own lines, so an unreadable directory
# could report a positive number of .debs that are not there — form (A) of
# verification-integrity.md, a silence turned into a positive finding. The error
# channel is not discarded either (no `2>/dev/null`): it goes to the step log,
# where a reader needs it, while the count sees stdout alone.
_count_debs() {
  local where="$1" n out err
  err="$(mktemp)"
  out="$(${SUDO} find "$where" -maxdepth 1 -name '*.deb' 2>"$err")" || true
  if [ -s "$err" ]; then
    echo "::warning::apt .deb cache: listing ${where} wrote to stderr; the count that follows counts stdout only:" >&2
    cat "$err" >&2
  fi
  rm -f "$err"
  if [ -z "$out" ]; then
    n=0
  else
    n="$(printf '%s\n' "$out" | grep -c '\.deb$' || true)"
  fi
  printf '%s' "$n"
}

# A `DPkg::Post-Invoke { "rm -f /var/cache/apt/archives/*.deb" }` drop-in (the
# `docker-clean` file that ships in the ubuntu docker images) deletes every .deb
# the moment the install finishes, so `save` would find nothing to cache.
# Measured in ubuntu:24.04: with that file present the archives directory is
# empty after an install EVEN WITH `APT::Keep-Downloaded-Packages "true"` — the
# post-invoke hook wins, so the file is the only lever. Renamed, not deleted, and
# only when it matches; reported either way, because "we cached nothing and did
# not notice" is the failure mode this whole script exists to avoid.
# NO `for f in $(grep -rl …)` (round 4 review BM-M-2): that splits the result on
# every space, so a drop-in whose path contains one is opened as two paths that
# do not exist, silently parking nothing. `read -r` takes one line as one name.
# The error channel is kept out of the NAME list for the same reason the count
# above keeps it out of the number: a `grep: … Permission denied` line would
# otherwise be treated as a filename.
_park_archive_cleanup_hooks() {
  local d="${APT_CONF_DIR:-/etc/apt/apt.conf.d}" f list
  [ -d "$d" ] || return 0
  # TOP LEVEL ONLY, to match the un-park (round 4 review SR-L-11). `grep -rl`
  # recursed, while `_unpark_archive_cleanup_hooks` restores with `find -maxdepth
  # 1`: a drop-in in a SUBDIRECTORY of apt.conf.d was therefore renamed and never
  # put back, leaving the runner's apt configuration altered against this script's
  # own promise. Top level is also the only level apt itself reads apt.conf.d at,
  # so a nested file was never a cleanup hook to begin with.
  # `|| true`, NOT `|| list=""`: `find -exec grep -l` exits non-zero when a BATCH
  # matched nothing, so clobbering on failure would discard names grep did print.
  list="$(find "$d" -maxdepth 1 -type f -exec grep -l 'rm -f /var/cache/apt/archives' {} +)" || true
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    case "$f" in *.deb-cache-parked) continue ;; esac
    [ -f "$f" ] || continue
    if ${SUDO} mv "$f" "${f}.deb-cache-parked"; then
      echo "apt .deb cache: parked ${f} (it deletes every .deb right after the install, which would leave nothing to cache). The 'save' mode puts it back."
    else
      echo "::warning::apt .deb cache: ${f} deletes every .deb after the install and could not be parked — this run will probably have nothing to save."
    fi
  done <<<"$list"
}

# THE RESTORE HALF (round 4 review CR-M-3a / SPEC-L-2 / DS-L-4). It belongs in
# `save`, NOT in an EXIT trap of `restore`: the hook has to stay parked across
# the install step, which is a different process entirely, or it deletes the
# .debs the moment the install ends and `save` finds nothing to cache — the
# exact failure this park exists to prevent. `save` is the job's own exit path
# for this cache (its workflow step runs under `always()`), so the runner never
# keeps a configuration change this script made.
_unpark_archive_cleanup_hooks() {
  local d="${APT_CONF_DIR:-/etc/apt/apt.conf.d}" f orig list
  [ -d "$d" ] || return 0
  list="$(find "$d" -maxdepth 1 -name '*.deb-cache-parked')" || list=""
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    orig="${f%.deb-cache-parked}"
    if ${SUDO} mv "$f" "$orig"; then
      echo "apt .deb cache: un-parked ${orig} — the runner's apt configuration is back to what the image shipped."
    else
      echo "::warning::apt .deb cache: could not un-park ${f} back to ${orig}. apt on this runner keeps one fewer cleanup hook for the rest of the job."
    fi
  done <<<"$list"
}

_resolve_sha256_cmd() {
  [ -n "$SHA256_CMD" ] && return 0
  if command -v sha256sum >/dev/null 2>&1; then
    SHA256_CMD="sha256sum"
  elif command -v shasum >/dev/null 2>&1; then
    SHA256_CMD="shasum -a 256"
  fi
}

# `<package> <version> <architecture>` from a file name in apt's archive form
# `<pkg>_<version>_<arch>.deb` (the epoch colon is URL-encoded as `%3a`), or
# nothing. The name comes from a restored cache entry, so only the shapes Debian
# allows get through: a part can never be read as an option or a second word.
_deb_key() {
  local base="$1" pkg ver arch
  local re_name='^[a-z0-9][a-z0-9+.-]*$' re_ver='^[A-Za-z0-9][A-Za-z0-9.+~:-]*$'
  case "$base" in
    *_*_*.deb) ;;
    *) return 0 ;;
  esac
  pkg="${base%%_*}"
  ver="${base#*_}"
  arch="${ver##*_}"
  arch="${arch%.deb}"
  ver="$(printf '%s' "${ver%_*}" | sed 's/%3[aA]/:/g')"
  [[ "$pkg" =~ $re_name && "$ver" =~ $re_ver && "$arch" =~ $re_name ]] || return 0
  printf '%s %s %s' "$pkg" "$ver" "$arch"
}

# One `<package> <version> <architecture> <sha256>` line per record apt's index
# holds for the `pkg=ver` arguments. ONE call for all of them: each call can
# rebuild apt's package cache in memory when the index on disk has changed,
# about 1.3s, which made 228 files take 5 minutes. apt skips a name it does not
# know and prints the others; a failed or cut call prints nothing here, and a
# file with no line is deleted.
_index_table() {
  local out err rc=0
  local -a bound=()
  command -v timeout >/dev/null 2>&1 && bound=(timeout --kill-after=5 "$APT_SHOW_TIMEOUT_SECONDS")
  err="$(mktemp)"
  # shellcheck disable=SC2086  # APT_SHOW_CMD is a command line, not a path
  out="$(${bound[@]+"${bound[@]}"} ${APT_SHOW_CMD} -- "$@" 2>"$err")" || rc=$?
  head -5 "$err" >&2
  rm -f "$err"
  if [ "$rc" -ne 0 ]; then
    echo "::warning::apt .deb cache: the index lookup exited ${rc} (124 = passed ${APT_SHOW_TIMEOUT_SECONDS}s), so it vouches for no file." >&2
    return 0
  fi
  # Each record speaks with its own Package, Version and Architecture, never for
  # the argument in the same position: multiarch apt prints one record per
  # architecture.
  printf '%s\n' "$out" | awk '
    function flush() { if (p != "" && v != "" && a != "" && length(h) == 64) print p, v, a, h; p = v = a = h = "" }
    /^$/ { flush(); next }
    /^Package: / { flush(); p = $2 }
    /^Version: / { v = $2 }
    /^Architecture: / { a = $2 }
    /^SHA256: / { h = $2 }
    END { flush() }
  '
}

# Delete every restored .deb that apt's index does not vouch for (SR-M-1).
#
# Runs in the RUNNER-OWNED cache directory, before anything is copied into
# root-owned archives: a delete here needs no sudo, and nothing unverified ever
# reaches the directory dpkg installs from. apt re-fetches whatever is missing,
# so the worst outcome of a wrong delete is a download.
_verify_cached_debs() {
  local dir="$1" f base shown_name pkg ver key table="" want got verified=0 deleted=0 shown=0
  local -a specs=()
  _resolve_sha256_cmd
  if [ -z "$SHA256_CMD" ]; then
    rm -rf "$dir"/*.deb
    echo "::warning::apt .deb cache: no sha256 tool (sha256sum or shasum) on this runner, so no restored .deb can be checked against apt's index. They are DELETED and none is restored, rather than installed unverified (security review SR-M-1); apt downloads them normally this run."
    return 1
  fi
  for f in "$dir"/*.deb; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    read -r pkg ver _ <<<"$(_deb_key "$(basename "$f")")"
    [ -n "$pkg" ] && specs+=("${pkg}=${ver}")
  done
  [ "${#specs[@]}" -gt 0 ] && table="$(_index_table "${specs[@]}")"
  for f in "$dir"/*.deb; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    base="$(basename "$f")"
    key="$(_deb_key "$base")"
    want=""
    [ -n "$key" ] && want="$(printf '%s\n' "$table" | awk -v k="$key " 'index($0, k) == 1 { print $4; exit }')"
    # Only a regular file is read: a link to /dev/zero would never finish hashing.
    got=""
    if [ -n "$want" ] && [ -f "$f" ] && [ ! -L "$f" ]; then
      got="$(${SHA256_CMD} "$f" | awk '{print $1}')"
    fi
    if [ -n "$want" ] && [ "$want" = "$got" ]; then
      verified=$((verified + 1))
      continue
    fi
    rm -rf "$f"
    # A delete that failed leaves the file for the copy: then copy nothing.
    if [ -e "$f" ] || [ -L "$f" ]; then
      echo "::warning::apt .deb cache: could not delete an unverified file, so nothing from the cache is restored."
      return 1
    fi
    deleted=$((deleted + 1))
    if [ "$shown" -lt 5 ]; then
      shown=$((shown + 1))
      # Flattened (round 8 review, SR-L-24): the name comes from a restored
      # cache tarball, so a CR/LF in it would start a log line with `::…::`.
      shown_name="$(printf '%s' "$base" | tr '\r\n' '  ')"
      if [ -z "$want" ]; then
        echo "apt .deb cache: deleted ${shown_name} — apt's index has no SHA256 for it (unknown package, a version the index has moved past, or a name that is not apt's <pkg>_<version>_<arch>.deb). Unverifiable is treated as bad."
      else
        echo "::warning::apt .deb cache: deleted ${shown_name} — its SHA256 does NOT match apt's index (index ${want}, file ${got}). A cached .deb that differs from the index is exactly what SR-M-1 is about; apt will fetch this one itself."
      fi
    fi
  done
  [ "$deleted" -gt 5 ] && echo "apt .deb cache: ${deleted} deletions in total; the first 5 are named above."
  echo "apt .deb cache: verified ${verified} file(s) against apt's index, deleted ${deleted}."
}

# GNU coreutils 9 prints "behavior of -n is non-portable" for a no-clobber copy,
# and `--update=none` does not exist on macOS, where the guard tests also run. So
# the skip is explicit — but the skip COMPARES (round 4 review BM-M-1). Same
# basename is not same file: a destination copy that is stale or was truncated
# mid-write by an earlier run's kill would otherwise be kept, and apt would
# install it without ever re-downloading. `cmp -s` is the byte answer; the
# alternative (size) is exactly what the measured SR-M-1 tamper defeats.
_copy_new_debs() {
  local from="$1" to="$2" f base rc=0
  for f in "$from"/*.deb; do
    [ -e "$f" ] || continue
    base="$(basename "$f")"
    if [ -e "$to/$base" ] && cmp -s "$f" "$to/$base"; then
      continue
    fi
    ${SUDO} cp "$f" "$to/$base" || rc=1
  done
  return "$rc"
}

case "$MODE" in
restore)
  _park_archive_cleanup_hooks
  if [ ! -d "$DIR" ]; then
    echo "apt .deb cache: miss — ${DIR} does not exist. apt will download this run."
    exit 0
  fi
  have="$(_count_debs "$DIR")"
  if [ "$have" = "0" ]; then
    echo "apt .deb cache: miss — ${DIR} holds no .deb. apt will download this run."
    exit 0
  fi
  # Before the copy, never after: see _verify_cached_debs (SR-M-1).
  if ! _verify_cached_debs "$DIR"; then
    echo "apt .deb cache: miss — apt will download this run."
    exit 0
  fi
  have="$(_count_debs "$DIR")"
  if [ "$have" = "0" ]; then
    echo "apt .deb cache: miss — every cached .deb in ${DIR} failed the index check and was deleted, so none were restored. apt will download this run."
    exit 0
  fi
  if ! _copy_new_debs "$DIR" "$ARCHIVES"; then
    echo "::warning::apt .deb cache: could not copy ${have} file(s) from ${DIR} into ${ARCHIVES} — apt will download them instead."
    exit 0
  fi
  echo "apt .deb cache: restored ${have} file(s) into ${ARCHIVES} (now $(_count_debs "$ARCHIVES") there). apt re-uses these without downloading; expect 'Need to get 0 B' when the set matches."
  ;;
save)
  # FIRST, so that every exit path below is already past it: the install step is
  # over by the time `save` runs, so the parked cleanup hook has nothing left to
  # protect and the runner gets its own apt configuration back whatever else
  # this mode decides (CR-M-3a).
  _unpark_archive_cleanup_hooks
  have="$(_count_debs "$ARCHIVES")"
  if [ "$have" = "0" ]; then
    echo "::warning::apt .deb cache: nothing to save — ${ARCHIVES} holds no .deb. Either the install never downloaded (a cache hit, which is fine) or apt cleaned up."
    exit 0
  fi
  if ! mkdir -p "$DIR"; then
    echo "::warning::apt .deb cache: could not create ${DIR} — this run seeds no cache."
    exit 0
  fi
  if ! _copy_new_debs "$ARCHIVES" "$DIR"; then
    echo "::warning::apt .deb cache: could not copy ${have} file(s) from ${ARCHIVES} into ${DIR} — this run seeds no cache."
    exit 0
  fi
  # The runner, not root, must own what actions/cache tars.
  ${SUDO} chown -R "$(id -u):$(id -g)" "$DIR" || true
  echo "apt .deb cache: staged $(_count_debs "$DIR") file(s) in ${DIR} for actions/cache."
  ;;
*)
  echo "::warning::apt-deb-cache.sh: unknown mode '${MODE}' (expected restore or save). Doing nothing; apt will download normally."
  exit 0
  ;;
esac
