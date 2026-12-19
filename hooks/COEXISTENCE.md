# Hooks: two sets

## Active: the project's hooks

`.claude/hooks/*.sh`, registered in `.claude/settings.json`. That registration is the list of live
hooks; it is not repeated here. How the gates decide and how they are tested:
`.claude/rules/common/hook-gates.md`.

## Reference: the ECC catalogue (read-only)

`hooks/hooks.json`, `hooks/memory-persistence/` and `hooks/README.md` are a copy from ECC v2.0.0-rc.1,
kept as a format and pattern reference. They are not registered in `.claude/settings.json`, so nothing
runs them. Do not edit or register them: a new hook goes into
`.claude/hooks/`.

## Source

- `docs/architecture/2026-05-31-ecc-migration-design.md`: the migration ADR (historical)
