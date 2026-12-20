# Rule: zsh word rules that produce a confident `0`

**Status:** On-demand (not auto-loaded: listed in `claudeMdExcludes`, `.claude/settings.json`). On macOS, read it before you write a shell check.
**Applies to:** every agent whose Bash tool runs zsh (the macOS host). Windows Git Bash is bash, but `${VAR}:path` is correct there too.

> Rationale and reproduction: `docs/architecture/rules-rationale/verification-integrity.md`

---

On macOS the Bash tool's shell is **zsh**, so zsh word rules apply to every command.

> **Write `${VAR}:path`, never `$VAR:path`.** After a bare `$VAR`, zsh reads what follows the colon as a modifier and mangles the word. Quoting does not help; braces do. Same family: `kill $VAR` does not word-split in zsh (`light-track.md`). Never discard the error that would show it.
>
> **Never name a shell variable `path`, `cdpath`, `fpath`, `manpath`, `PATH` or `PROMPT`.** In zsh
> `path` is an array tied to `PATH`: `path="dir/$f"` in a loop replaces the command search path, and
> every later command fails with `command not found` while the loop prints empty fields that read as
> zero. Use `file`, `blob` or `target`.

The advisory hook `pre:bash:swallowed-failure` notes the first trap as `ZSH-REVSPEC`, in ad-hoc commands only
(`.claude/rules/common/hook-gates.md`).

## Related rules

- `.claude/rules/common/verification-integrity.md` — the always-loaded rule this section came from.
- `.claude/rules/common/light-track.md` — the zsh `kill $VAR` gotcha masked by `2>/dev/null`.
- `.claude/skills/code-review-discipline/SKILL.md` — zsh's `jobs -p` prints job-table lines, not bare PIDs.
