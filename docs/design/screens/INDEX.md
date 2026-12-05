# CRM Redesign — Screen Registry

> Registry of design mockups for the CRM redesign. Each row is a surface (route / modal / shell part):
> its artifact in the repo and its lifecycle status.
> **Current program: v2** — `docs/superpowers/specs/2026-11-11-crm-redesign-v2-design.md` (mobile-first,
> three device classes, council gate). Visual and interaction language: `docs/design/foundation.md` v2.
> Scoring: `docs/design/rubric-calibration.md`. Per-screen template: `docs/design/screens/_TEMPLATE.md`.
> The v1 program (2026-06-22) is kept below under **v1 (archived)**.

## Status lifecycle

| Status        | Meaning                                                                                                                                                     |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pending`     | Planned for capture, no mockup yet                                                                                                                          |
| `captured`    | Mockup created (Claude Design, or Playwright HTML prototype when degraded) + artifact in the repo                                                           |
| `approved`    | **Owner visually approved the mockup** (v2: after the mockup-gate council ≥ 9.5; ≥ 9.0 for rows approved before 2026-11-17) — precondition for the dev loop |
| `implemented` | Code matches the mockup (after the feature merges; v2: implementation gate ≥ 9.5)                                                                           |
| `stale`       | Code has moved ahead of the mockup — refresh capture needed                                                                                                 |

**Rule (design-gate):** for a registered screen the orchestrator does NOT dispatch a coder until the
status is `approved` (see `.claude/rules/common/design-gate.md`). The mockup leads, the code follows.

---

## v2 roadmap

37 route screens + the app shell + shared dialogs (spec §7). Wave 0 gates all others. Waves 1–2 are
sequential; from wave 3 on, design of wave N+1 may overlap implementation of wave N. Council scores and
the per-round table go into each screen's row (spec §5) — the "Council" column.

| Wave  | Scope                                                                                | Wave status                                                                                                                                    |
| ----- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **0** | Foundation: PWA hardening, app shell, primitives, `foundation.md` v2, showcase route | in progress — shell + primitives `captured`: council r8 passed 2026-11-28, owner approval pending (PR #1520); owner decisions D-1..D-8 applied |
| **1** | Finance                                                                              | pending                                                                                                                                        |
| **2** | People                                                                               | pending                                                                                                                                        |
| **3** | Contracts & documents                                                                | pending                                                                                                                                        |
| **4** | Stats & home                                                                         | pending                                                                                                                                        |
| **5** | Projects & work                                                                      | pending                                                                                                                                        |
| **6** | Recruiting                                                                           | pending                                                                                                                                        |
| **7** | Admin                                                                                | pending                                                                                                                                        |
| **8** | Auth, system, final pass                                                             | pending                                                                                                                                        |

Paths: relative to `apps/web/app/routes/_authenticated/` unless they start with `__root`, `login` or
`invoice` (directly in `apps/web/app/routes/`). A layout route (`*/route.tsx`) belongs to the wave of its
first child screen. The modals / sheets of each screen are added in step 1 of the per-screen loop.

### Wave 0 — Foundation

| Surface                                                            | File                             | Artifact                                                                                                                                                                                                              | Status                                                                                             | Council                                                                                                                         |
| ------------------------------------------------------------------ | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Foundation v2 (tokens, rules)                                      | —                                | `docs/design/foundation.md`                                                                                                                                                                                           | `captured`                                                                                         | —                                                                                                                               |
| Rubric calibration                                                 | —                                | `docs/design/rubric-calibration.md` (anchors reviewed; benchmark calibration before Task 0.9)                                                                                                                         | `captured`                                                                                         | —                                                                                                                               |
| App shell v2 (tab bar, More, quick-add, rail, sidebar, Cmd+K, `?`) | `_authenticated/route.tsx`       | `docs/design/screens/_foundation/shell-v2.md`                                                                                                                                                                         | `captured` (council r8 passed 2026-11-28, owner approval pending (PR #1520))                       | r8: GPT-6.2 Sol 9.6 / 9.8 / 9.8 · Claude Opus 5.5 9.5 / 9.5 / 9.5 · Claude Fable 5.2 9.6 / 9.6 / 9.6 (phone / tablet / desktop) |
| Nav sidebar (desktop + collapsed)                                  | `components/crm/nav-sidebar.tsx` | `shell-v2.md` (`desktop-sidebar-*`)                                                                                                                                                                                   | `captured` (part of App shell v2: council r8 passed 2026-11-28, owner approval pending (PR #1520)) | see App shell v2                                                                                                                |
| Impersonation banner                                               | shell                            | `shell-v2.md` (`state-impersonation-375`); `primitives-v2.md` (`banner-stack-*`)                                                                                                                                      | `captured` (part of App shell v2: council r8 passed 2026-11-28, owner approval pending (PR #1520)) | see App shell v2                                                                                                                |
| Notifications bell (panel)                                         | shell                            | `shell-v2.md` (`notifications-375`, `notifications-empty-375`, `notifications-1440`, `notifications-768`, `notifications-undo-375`, `notifications-undo-768`, `notifications-loading-375`, `notifications-error-375`) | `captured` (part of App shell v2: council r8 passed 2026-11-28, owner approval pending (PR #1520)) | see App shell v2                                                                                                                |
| Root / PWA hardening                                               | `__root.tsx`                     | — (no visual surface beyond the shell states)                                                                                                                                                                         | `pending`                                                                                          | —                                                                                                                               |
| Primitives v2                                                      | `components/ui/*`                | `docs/design/screens/_foundation/primitives-v2.md`                                                                                                                                                                    | `captured` (council r8 passed 2026-11-28, owner approval pending (PR #1520))                       | r8: GPT-6.2 Sol 9.6 / 9.8 / 9.8 · Claude Opus 5.5 9.5 / 9.5 / 9.5 · Claude Fable 5.2 9.6 / 9.6 / 9.6 (phone / tablet / desktop) |
| Showcase route                                                     | new (Wave 0 implementation)      | renders `primitives-v2.md`                                                                                                                                                                                            | `pending`                                                                                          | —                                                                                                                               |

### Wave 1 — Finance

| Surface                        | File                                   | Artifact                                                     | Status     | Council |
| ------------------------------ | -------------------------------------- | ------------------------------------------------------------ | ---------- | ------- |
| Finance (transactions)         | `finance/index.tsx` (+ its components) | `docs/design/screens/finance-list/finance-list.md`           | `captured` | —       |
| Add / edit transaction (sheet) | finance dialogs (Task 1.3)             | `docs/design/screens/transaction-sheet/transaction-sheet.md` | `captured` | —       |
| Public invoice                 | `invoice.v.$transactionId.tsx`         | `docs/design/screens/public-invoice/public-invoice.md`       | `captured` | —       |

### Wave 2 — People

| Surface       | File                  | Artifact                                   | Status     | Council |
| ------------- | --------------------- | ------------------------------------------ | ---------- | ------- |
| Users         | `users/index.tsx`     | `docs/design/screens/users/users.md`       | `captured` | —       |
| My profile    | `profile/index.tsx`   | `docs/design/screens/profiles/profiles.md` | `captured` | —       |
| Other profile | `profile/$userId.tsx` | `docs/design/screens/profiles/profiles.md` | `captured` | —       |
| Teams         | `team/index.tsx`      | `docs/design/screens/teams/teams.md`       | `captured` | —       |
| Team detail   | `team/$teamId.tsx`    | `docs/design/screens/teams/teams.md`       | `captured` | —       |

### Wave 3 — Contracts & documents

| Surface                       | File                        | Artifact                                           | Status     | Council |
| ----------------------------- | --------------------------- | -------------------------------------------------- | ---------- | ------- |
| Admin layout + tab navigation | `admin/route.tsx`           | `docs/design/screens/admin-layout/admin-layout.md` | `captured` | —       |
| Contract templates            | `admin/contracts.index.tsx` | `docs/design/screens/contracts/contracts.md`       | `captured` | —       |
| Contract editor (per role)    | `admin/contracts.$role.tsx` | `docs/design/screens/contracts/contracts.md`       | `captured` | —       |
| Documents                     | `documents.tsx`             | `docs/design/screens/documents/documents.md`       | `captured` | —       |
| Onboarding layout             | `onboarding/route.tsx`      | `docs/design/screens/onboarding/onboarding.md`     | `captured` | —       |
| Onboarding contract flow      | `onboarding/index.tsx`      | `docs/design/screens/onboarding/onboarding.md`     | `captured` | —       |
| ToS list                      | `admin/tos.index.tsx`       | `docs/design/screens/tos/tos.md`                   | `captured` | —       |
| New ToS                       | `admin/tos.new.tsx`         | `docs/design/screens/tos/tos.md`                   | `captured` | —       |

### Wave 4 — Stats & home

| Surface                             | File                       | Artifact                             | Status     | Council |
| ----------------------------------- | -------------------------- | ------------------------------------ | ---------- | ------- |
| Stats (partner balance, net profit) | `stats.tsx`                | `docs/design/screens/stats/stats.md` | `captured` | —       |
| Home (role dashboards)              | `_authenticated/index.tsx` | `docs/design/screens/home/home.md`   | `captured` | —       |
| Routing (redirect to `/`)           | `routing.tsx`              | `docs/design/screens/home/home.md`   | `captured` | —       |

### Wave 5 — Projects & work

| Surface         | File                      | Artifact                                       | Status     | Council |
| --------------- | ------------------------- | ---------------------------------------------- | ---------- | ------- |
| Projects layout | `projects.tsx`            | `docs/design/screens/projects/projects.md`     | `captured` | —       |
| Projects list   | `projects/index.tsx`      | `docs/design/screens/projects/projects.md`     | `captured` | —       |
| Project detail  | `projects/$projectId.tsx` | `docs/design/screens/projects/projects.md`     | `captured` | —       |
| My project      | `project.tsx`             | `docs/design/screens/my-project/my-project.md` | `captured` | —       |
| Legend          | `legend.tsx`              | `docs/design/screens/my-project/my-project.md` | `captured` | —       |
| Pending         | `pending/index.tsx`       | `docs/design/screens/pending/pending.md`       | `captured` | —       |

### Wave 6 — Recruiting

| Surface              | File                       | Artifact                                       | Status     | Council |
| -------------------- | -------------------------- | ---------------------------------------------- | ---------- | ------- |
| Vacancies            | `vacancies/index.tsx`      | `docs/design/screens/vacancies/vacancies.md`   | `captured` | —       |
| Vacancy detail       | `vacancies/$vacancyId.tsx` | `docs/design/screens/vacancies/vacancies.md`   | `captured` | —       |
| External job queue   | `job-queue/index.tsx`      | `docs/design/screens/job-queue/job-queue.md`   | `captured` | —       |
| Interviews (kanban)  | `interviews/index.tsx`     | `docs/design/screens/interviews/interviews.md` | `captured` | —       |
| Unmatched interviews | `interviews/unmatched.tsx` | `docs/design/screens/interviews/interviews.md` | `captured` | —       |

### Wave 7 — Admin

| Surface        | File                           | Artifact                                       | Status     | Council |
| -------------- | ------------------------------ | ---------------------------------------------- | ---------- | ------- |
| Admin home     | `admin/index.tsx`              | `docs/design/screens/admin-home/admin-home.md` | `captured` | —       |
| Integrations   | `admin/integrations.index.tsx` | `docs/design/screens/admin-home/admin-home.md` | `captured` | —       |
| Login as       | `admin/login-as.tsx`           | `docs/design/screens/login-as/login-as.md`     | `captured` | —       |
| Sources        | `admin/sources.index.tsx`      | `docs/design/screens/sources/sources.md`       | `captured` | —       |
| Source detail  | `admin/sources.$sourceId.tsx`  | `docs/design/screens/sources/sources.md`       | `captured` | —       |
| Company wallet | `admin/wallet.index.tsx`       | `docs/design/screens/admin-home/admin-home.md` | `captured` | —       |

### Wave 8 — Auth, system, final pass

| Surface                         | File                                    | Artifact                               | Status     | Council |
| ------------------------------- | --------------------------------------- | -------------------------------------- | ---------- | ------- |
| Login                           | `login.tsx`                             | `docs/design/screens/login/login.md`   | `captured` | —       |
| 404                             | `apps/web/app/components/not-found.tsx` | `docs/design/screens/system/system.md` | `captured` | —       |
| Error boundaries / empty states | route error boundaries                  | `docs/design/screens/system/system.md` | `captured` | —       |
| Whole-app consistency council   | —                                       | —                                      | `pending`  | —       |

---

## v1 (archived)

> The v1 program (`docs/superpowers/specs/2026-06-22-crm-redesign-program.md`, "restyle only"). Kept for
> history; its statuses are not updated any more. The v1 foundation it refers to was replaced by
> `foundation.md` v2; its app shell by `_foundation/shell-v2.md`.

### Phase roadmap

| Phase | Scope                                                          | Phase status                               |
| ----- | -------------------------------------------------------------- | ------------------------------------------ |
| **0** | Foundation / direction + app-shell (nav-sidebar/header/chrome) | **implemented** (#287, 2026-06-23)         |
| **1** | Interviews (kanban + 5 modals)                                 | in progress — kanban approved (2026-06-23) |
| **2** | Team & Users                                                   | pending                                    |
| **3** | Projects                                                       | pending                                    |
| **4** | Finance / Invoices / Accountant                                | pending                                    |
| **5** | Documents / Contracts / Onboarding                             | pending                                    |
| **6** | Profiles                                                       | pending                                    |
| **7** | Dashboards (admin / HR / role)                                 | ADMIN done outside the registry (#280)     |
| **8** | Auth/login, empty/404/error, final polish                      | pending                                    |

Phase 0 gates phases 1–8 (the direction is approved by the owner on the north-star screens).

### Phase 0 — Foundation

Direction source: `docs/design/foundation.md`. Artifacts: `docs/design/screens/_foundation/assets/`.

| Surface                               | Artifact                                                             | Claude Design URL                                                                   | Status        | Last synced |
| ------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------- | ----------- |
| App-shell (nav-sidebar+header+chrome) | `docs/design/screens/_foundation/app-shell.md`                       | [CRM global shell](https://claude.ai/design/p/cb5277cf-5b56-44ff-9a6a-4404d8c92cea) | `implemented` | `04ffd90b`  |
| Dense data-table (north-star)         | covered by the showcase in `app-shell.md` (the "Пользователи" table) | —                                                                                   | `n/a`         | —           |
| Key dialog/form (north-star, opt.)    | deferred — generated on demand during domain phases                  | —                                                                                   | `n/a`         | —           |

> **Variant A "restrained" + flat navigation approved by the owner 2026-06-23.** The dashboard north-star
> is de facto closed by the merged ADMIN dashboard (#280); the dense table is shown inside the app-shell showcase;
> we do not duplicate separate data-table/dialog north-star mockups (domains are generated on demand later).

### Done outside the registry (pre-registry)

| Surface         | PR                                                                      | Status        | Notes                                                           |
| --------------- | ----------------------------------------------------------------------- | ------------- | --------------------------------------------------------------- |
| ADMIN dashboard | [#280](https://github.com/yaremenko-maksym/CheekyCheeseIT_CRM/pull/280) | `implemented` | First designer-first run (Claude Design → coder → Mode B → UT). |

### Phase 1 — Interviews (kanban)

Source: `apps/web/app/routes/_authenticated/interviews/`. The functional reference (faithful screenshots of the real
screen) is already captured in `assets/` — used as a functionality checklist for the brief, NOT as the output.

| Surface (route/modal)             | File                               | Artifact                                                                                     | Status     |
| --------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------- | ---------- |
| Kanban board (`/interviews`)      | `index.tsx` + `KanbanColumn.tsx`   | removed 2026-12-04, replaced by the v2 design `docs/design/screens/interviews/interviews.md` | `approved` |
| Archive                           | — (component removed 2026-11-14)   | removed 2026-12-04, replaced by the v2 design `docs/design/screens/interviews/interviews.md` | `pending`  |
| Interview detail (sheet)          | `InterviewDetailSheet.tsx`         | removed 2026-12-04, replaced by the v2 design `docs/design/screens/interviews/interviews.md` | `pending`  |
| Create interview (modal)          | `CreateInterviewDialog.tsx`        | removed 2026-12-04, replaced by the v2 design `docs/design/screens/interviews/interviews.md` | `pending`  |
| Create project from hired (modal) | `CreateProjectFromHiredDialog.tsx` | removed 2026-12-04, replaced by the v2 design `docs/design/screens/interviews/interviews.md` | `pending`  |

<!-- Domains 2–8 are added as sections as each phase approaches (domain by domain). -->
