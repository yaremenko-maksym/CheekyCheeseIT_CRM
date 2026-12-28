#!/usr/bin/env bash
#
# scan-api-permission-denied.sh — the runner-side driver of the standing 42501 watch.
# Opens ONE plain `ssh` session with the watch's OWN key and pipes the answer STRAIGHT into
# check-api-permission-denied.sh. Nothing is captured or rendered on the way: this log is public.
# The pipe's exit status is the checker's (0 clean / 1 hit / 2 blind), or ssh's if that is worse.
#
# THE KEY CAN DO ONE THING (backlog 245). Its line in authorized_keys on the VPS is
#   restrict,command="cat /opt/crm/privilege-journal/journal.jsonl && echo JOURNAL_READ" ssh-ed25519 …
# and a forced command ignores what the client asks for. So the command asked for here never runs
# there: when its text comes back, the key is NOT pinned, and the checker goes red on it.
#
# Why not appleboy/ssh-action: it prints a banner into its own stdout, writes every captured chunk
# twice, folds remote stderr into it, and downloads its binary at runtime without a checksum.
#
# Env (the workflow supplies them; secrets arrive via env: and are never interpolated):
#   VPS_HOST VPS_USER PERMISSION_WATCH_SSH_KEY   required secrets
#   VPS_KNOWN_HOSTS                              required repo VARIABLE (public host-key lines): without
#                                                it an on-path attacker could answer as the VPS and forge
#                                                a clean journal
#   SSH_PORT                                     optional, default 22 (tests)
# NOTHING here creates, rotates or installs a credential: it reads the existing key into
# a 0600 temp file removed on exit.
set -uo pipefail

CHECKER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/check-api-permission-denied.sh"

die() { echo "::error title=API permission-denied watch is BLIND::$1"; exit 2; }

for v in VPS_HOST VPS_USER PERMISSION_WATCH_SSH_KEY VPS_KNOWN_HOSTS; do
  [ -n "${!v:-}" ] || die "required input $v is empty (a missing secret must not look like a clean scan)"
done
# These land on an ssh command line: no leading '-', no whitespace, no shell syntax.
printf '%s' "$VPS_HOST" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$' || die "VPS_HOST has an unexpected shape"
printf '%s' "$VPS_USER" | grep -Eq '^[A-Za-z_][A-Za-z0-9._-]{0,31}$' || die "VPS_USER has an unexpected shape"

WORK="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/permdenied-XXXXXX")" || die "could not create a temp dir"
trap 'rm -rf "$WORK"' EXIT
umask 077
printf '%s\n' "$PERMISSION_WATCH_SSH_KEY" >"$WORK/key"
printf '%s\n' "$VPS_KNOWN_HOSTS" >"$WORK/known_hosts"

ssh -n -i "$WORK/key" -p "${SSH_PORT:-22}" \
  -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=20 \
  -o ServerAliveInterval=15 -o ServerAliveCountMax=4 \
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$WORK/known_hosts" \
  -o LogLevel=ERROR \
  "${VPS_USER}@${VPS_HOST}" 'echo KEY_NOT_PINNED' \
  | bash "$CHECKER"
