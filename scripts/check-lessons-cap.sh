#!/usr/bin/env bash
# Non-blocking warn: flags lessons.md files over the 20-line cap (RULES.md §6.4).
# Exit 0 ALWAYS — this is a nudge to consolidate (promote-and-prune), NOT a blocker.
set -euo pipefail
CAP=20
over=0
while IFS= read -r f; do
  [ -f "$f" ] || continue
  n=$(wc -l <"$f" | tr -d ' ')
  if [ "$n" -gt "$CAP" ]; then
    echo "⚠️  lessons-cap: $f = $n lines (> $CAP) → consolidate (promote-and-prune, RULES.md §6.4)"
    over=$((over + 1))
  fi
done < <(git ls-files '.claude/agents/memory/*/lessons.md')
[ "$over" -eq 0 ] || echo "⚠️  $over lessons.md over cap. No archive — history in git."
exit 0
