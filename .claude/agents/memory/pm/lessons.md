# PM Lessons (orchestrator lessons — the PM role was merged into Master 2026-10-05)

Accumulated lessons from past PM tasks. Format: `YYYY-MM-DD [task-id] lesson`.
See [`../README.md`](../README.md) for rules and examples.

---

2026-05-22 [P1] [retro-session-after-archive-pr] #approval #communication Sequence intent ≠ approval. "First we merge X, then Y" is a plan, not a command to merge X now; PR #35 was merged too early on that reading. In doubt ask one question: "merge X right now?".
2026-05-22 [P1] [retro-session-after-archive-pr] #visual #communication Short visual feedback (a screenshot + 3 words, or no words) has several readings. Before dispatching Coder, send the owner your reading as one question: "align the cells between columns or the contents inside a row?". A wrong guess cost a double iteration.
2026-11-12 [P1] [task-vacancy-7-4b] #review #github Before a review round check `mergeable`: a conflicting head forces a rebase, which makes every verdict stale. Read posted verdicts with `gh api --paginate`: the reviews API is paginated, and a verdict on a later page looks missing.
2026-11-12 [P2] [task-vacancy-7-4b] #panel Free panel reviewers read other files under `.scratch/` despite the brief and repeat Master's own fix list as findings. Score such a review "not independent" in the Council table.
2026-11-12 [P2] [task-vacancy-7-4b] #wsl #t3 From Git Bash, `wsl.exe` path arguments and `git show <rev>:<path>` need `MSYS_NO_PATHCONV=1`. A fix round via `t3_thread_send` needs the `childThreadId` exactly as the dispatch returned it, not a rebuilt or decoded id.
2026-11-12 [P1] [task-vacancy-7-6a] #mutation #seed `apps/api/src/database/seed/**` is inside the mutation gate (only the schema is excluded). A seed change needs data-pinning specs and fake-db specs for the insert code before the first push, or the gate reports every literal as a survivor. Say so in the task file.
2026-11-12 [P2] [task-vacancy-7-6] #git `.claude/tasks/*.md` is gitignored apart from the backlog and handoffs; a task file meant for the repo is added with `git add -f <path>`.
