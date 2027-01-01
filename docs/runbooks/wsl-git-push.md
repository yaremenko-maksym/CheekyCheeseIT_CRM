# Runbook: pushing from WSL without a hung credential prompt

**Is WSL needed at all?** No. A push from native Windows (Git Bash) runs the same pre-push hook, and the
`@crm/api` suite passes there. The cases that start the real resume sandbox (`/bin/sh` with `ulimit`) skip on
Windows, because the parser never runs without its limits; CI runs them on Linux. Use this runbook when you work
in WSL for another reason.

**Who:** any agent or person who fetches or pushes over HTTPS from a WSL shell.
**Symptom it prevents:** a fresh clone inside WSL with no credential helper waits forever for a username
on `git fetch` or `git push`. Nothing is printed, so it reads as a hung agent and is eventually cut off
by the stream watchdog with the work unpushed.

## The rules

1. **Make git fail instead of prompt.** Prefix every networked git command with
   `GIT_TERMINAL_PROMPT=0`. With it, a missing credential ends the command with an error in seconds
   instead of a prompt nobody can answer:

   ```bash
   GIT_TERMINAL_PROMPT=0 git fetch origin
   DATABASE_URL= GIT_TERMINAL_PROMPT=0 git push -u origin <branch>
   ```

   An error such as `could not read Username ... terminal prompts disabled` means this clone has no
   working credential. Go to rule 2; do not retry in a loop.

2. **Work in a worktree of the clone that has the credential helper.** The machine has one WSL clone
   whose git config already has a credential helper set up by the owner. Do not make a new clone for a
   task: add a worktree of that clone and work there, so fetch and push use its helper.

   ```bash
   git -C <configured-clone> worktree add <new-path> -b <branch> origin/main
   ```

   To tell whether a clone has a helper, check only that the setting exists:

   ```bash
   git config --get credential.helper >/dev/null && echo "helper: set" || echo "helper: none"
   ```

   **Never print, copy, log or paste the helper's value** or any token it returns, in a report, a PR, a
   commit or a chat. "set" or "none" is all a report needs.

3. **Fallback: hand the commits over as a bundle.** If no clone on the machine can push, do not try to
   configure a credential yourself. Pack the branch into a bundle and hand the file to a session or
   person who can push:

   ```bash
   git bundle create <branch>.bundle origin/main..<branch>
   git bundle verify <branch>.bundle
   ```

   The bundle names `origin/main` as a prerequisite, so the receiver first fetches `origin/main` (the
   import fails if the receiver's clone lacks the base commit), then imports the bundle and pushes:

   ```bash
   git fetch origin main
   git bundle verify <path>/<branch>.bundle
   git fetch <path>/<branch>.bundle <branch>:<branch>
   DATABASE_URL= git push -u origin <branch>
   ```

   A bundle holds commits only, never credentials, so it is safe to hand over.

## Verify

From a fresh WSL shell, following rules 1 and 2 pushes a branch with no interactive prompt, and
`git ls-remote origin <branch>` shows the commit you meant to push. A clone without a helper fails fast
under rule 1 instead of hanging.

## Related

- `.claude/rules/common/stream-watchdog.md` — why a silent wait loses work.
- `.claude/rules/common/git-policy.md` — `DATABASE_URL=` empty when pushing feature branches.
- `.claude/rules/common/verification-integrity.md` — check the push with `git ls-remote`, not the exit
  status.
