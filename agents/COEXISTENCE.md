# Agents: two sets of prompts

## Active: the project's agents

`.claude/agents/*.md`. The current list and roles are in `.claude/agents/README.md`; they are not
repeated here. Of the `CLAUDE-*.md` files only `.claude/agents/CLAUDE-legal.md` is alive (operational
notes of the legal agent).

## Reference: the ECC catalogue (read-only)

`agents/*.md` is a copy of the ECC v2.0.0-rc.1 agent catalogue (pinned in `ecc-pin.txt`), kept as a
format example and as a source for single calls. Do not edit it: it is an upstream reference.
Names in the catalogue can match ours (`architect`, `code-reviewer`); ours live in `.claude/agents/`.

## Sources

- `.claude/agents/README.md`: the current agent registry
- `docs/architecture/2026-05-31-ecc-migration-design.md`: the migration ADR (historical)
