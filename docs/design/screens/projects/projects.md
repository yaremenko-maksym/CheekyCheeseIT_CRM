# Screen: Projects list and project detail (CRM redesign v2, Task 5.1)

> Per-screen artifact (CRM redesign v2). Coder-ready spec on foundation v2 (`docs/design/foundation.md`,
> `docs/design/screens/_foundation/shell-v2.md`, `primitives-v2.md`). Headless agents rely only on this
> file and `assets/`. Frames: `assets/projects/*.png`, rendered by `assets/src/render.mjs`.

| Field              | Value                                                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Screen             | `projects`                                                                                                                               |
| Route / trigger    | `/projects`, `/projects/$projectId` (`apps/web/app/routes/_authenticated/projects.tsx`, `projects/index.tsx`, `projects/$projectId.tsx`) |
| Roles              | `ADMIN`, `SENIOR`, `HR` (`route-access.ts`); `JUNIOR` is redirected to `/project` (screen `my-project`); `MANAGER` default-deny          |
| Plan task          | Task 5.1: projects list and project detail                                                                                               |
| Status             | `captured`                                                                                                                               |
| Last synced commit | `d8aafcb7e` (`origin/main`)                                                                                                              |

## Assumptions

A1 decisions taken by the designer (reversible within one PR), recorded for the PR body:

- A1-1. The list keeps one row layout on phone and tablet (the `prj` row) and one table on desktop. The
  dual-mount of the status filter in `projects/index.tsx` (a `lg:hidden` mobile `SegmentedToggle` plus a
  `hidden lg:grid` desktop one) becomes one `ByDevice` switch over one query key: a filter chip
  «Статус: активні» below 1024, a segmented tab bar from 1024.
- A1-2. The search placeholder «Пошук за компанією, проєктом, сеньйором…» becomes «Компанія або проєкт»:
  no «…» (owner rule), and it fits one line at 320. Search still matches the senior name.
- A1-3. The phone row shows the junior count («2») next to the senior name, never the junior names: the
  people line stays one line at 320. Names live in the detail «Склад» tab and in the desktop table tooltip.
- A1-4. Archiving keeps today's confirm (`ArchiveConfirmDialog`), drawn with v2 primitives: the impact text
  (from `GET /projects/:id/archive-impact`, which for a project returns only `activeMembersCount`), the
  project name as a label/value row and the typed project name. No pending-payout list: today's dialog shows
  it only for a user or a team. No instant
  archive with undo: `archive` sets `leftAt` on the active members, so unarchive is not a lossless reverse
  (owner rule: undo only where an endpoint can undo). Unarchive keeps today's cascade modal.
- A1-5. A rate change in the edit form asks to confirm with a «Було / Стане» grid (money). Every other field
  of the edit form saves at once with a snackbar.
- A1-6. The «Загальні нотатки» text is clamped to 3 lines with «Читати повністю» (user-written free text,
  the only clamp the owner rules allow).
- A1-7. The revenue split card («Розподіл доходу на прикладі») drops the «(50 / 50)» numerals from its
  heading; the partners row reads «Двом партнерам, порівну» and shows both halves.

## 1. Current (from the code)

### 1.1 Blocks

- List (`projects/index.tsx`): title, «Новий проєкт» (canManage: ADMIN, HR, MANAGER), status
  `SegmentedToggle` (ADMIN: Активні / На підтвердженні / Відхилені / Архів; SENIOR: Активні / На
  підтвердженні; others: none), toolbar with search, «Усі відповідальні» Select, sort Select (За компанією /
  За ставкою / За датою початку) and a direction toggle. Rows: `components/projects/ProjectRow.tsx` (logo,
  company, project, senior, juniors, rate and start date, status pills «Очікує рішення» / «Відхилений» with the
  rejection reason / «В архіві»). Empty states per tab; error «Не вдалося завантажити проєкти».
- Teamless SENIOR (DROP phase 1): an empty state «У вас немає активної команди» with «Створити або обрати
  команду» (`RejoinTeamDialog`).
- Create: `components/ProjectCreateDialog.tsx` (logo, name, company, domain, payment type, rate, senior and
  drop shares, notes, senior, drop).
- Detail (`$projectId.tsx`): `ProjectHero` (logo, company, project, «Проєкт з дропом», rate, start, archived
  since, domain; «Редагувати» for canOpenEdit, «Архівувати» / unarchive for ADMIN), tabs Огляд / Склад /
  Фінанси, `ProjectOverviewTab` (details, notes, shares with override captions, team summary),
  `ProjectTeamCards` (revenue split example, members, link/unlink drop), `ProjectTransactions`, approval
  banners for the senior share proposal (`ProjectApprovalBanners`: Підтвердити / Відхилити with a required
  reason).
- Dialogs: `ProjectEditDialog`, `ProjectMemberDialogs` (add, remove), `ProjectDropDialogs` (link, unlink),
  `ProjectUnarchive` (cascade), the reject-reason dialog.
- Dual mount: the status filter (`projects/index.tsx`, `lg:hidden` + `hidden lg:grid`). Converted to
  `ByDevice` (A1-1).

### 1.2 RBAC (web constants and permissions hook)

| Capability                      | ADMIN | SENIOR        | HR  | Source                                  |
| ------------------------------- | ----- | ------------- | --- | --------------------------------------- |
| See `/projects`                 | yes   | yes (own)     | yes | `route-access.ts`                       |
| Status tabs                     | 4     | 2             | 0   | `projects/index.tsx` `allowedTabs`      |
| «Відповідальний» filter         | yes   | no            | yes | toolbar                                 |
| «Новий проєкт»                  | yes   | no            | yes | `canManageProjects`                     |
| Rate on the list and detail     | yes   | yes           | yes | API masks it only for JUNIOR            |
| Tab «Фінанси»                   | yes   | yes           | no  | `canSeeProjectFinance`                  |
| «Редагувати»                    | yes   | no            | yes | `canOpenEdit`                           |
| «Архівувати» / unarchive        | yes   | no            | no  | `ProjectHero.tsx` (`isAdmin`)           |
| Add to team / remove from team  | yes   | no            | add | `canAddMembers` / `canRemoveMembers`    |
| Edit share overrides, pay type  | yes   | no            | no  | `canEditOverride`, `canEditPaymentType` |
| Confirm a senior share proposal | no    | yes (subject) | no  | `ProjectApprovalBanners`                |

MANAGER: `canManageProjects` and `canAddMembers` already include it; no variant is drawn (its scope PRs are
not merged). When they merge, MANAGER needs the ADMIN list without the «Відхилені» / «Архів» tabs and the HR
detail; see §12.

## 2. Design direction

A work list, not a card gallery: one row per project, company first (the client is how people name a
project), the rate on the first line's right edge in tabular numbers, people on one quiet line. The detail is
a left-aligned document: identity block, tabs, then sections as cards. Nothing is centred except the phone
bar title and empty states.

## 3. Layout per class

### 3.1 Phone (< 640): `list-320`, `list-375`, `view-*-320`, `view-*-375`

- Tab screen: large title «Проєкти» (h1), search field, one scrolling chip row: «Статус: активні» (ADMIN,
  SENIOR), «Відповідальний: усі» (ADMIN, HR), sort «За компанією». The chip row scrolls sideways and never
  wraps, so the list starts at the same y in every state.
- Row `prj` (grid `40px | 1fr | max-content`, 36 px tile at 320): line 1 company (16/600) and rate (right,
  tabular); line 2 project name (wraps, never clipped) and the status pill slot (right edge, the same track in
  every row); line 3 the people line (senior name, junior count, «З дропом»), one line. The whole row is one
  link (min 72 px).
- FAB «Новий проєкт» (ADMIN, HR) above the tab bar.
- Detail: pushed screen; back chevron in the bar, «Дії з проєктом» menu (Редагувати, Архівувати) on the right
  when the role may edit; large title = company (h1); identity block (tile 56, project name, «З дропом», rate);
  segmented tabs; sections as cards.

### 3.2 Tablet (640–1023): `*-768`

Rail + one pane (max 680). The list uses the phone row; the detail replaces the pane with a back button in the
pane header. Create opens the 400 px side panel; the rate confirm is a centred alert dialog.

### 3.3 Desktop (≥ 1024): `*-1024`, `*-1440`

- Header: breadcrumb «Робота › Проєкти», bell, «Новий проєкт» (primary) at the right; on the detail
  «Редагувати» (secondary) and «Архівувати» (ghost, ADMIN) sit in the same place.
- List: segmented status tabs, then the toolbar (search 280, «Відповідальний: усі», sort, «Показано 6 з 6»),
  then the table: Проєкт (tile + company + project) | Сеньйор | Джуніори (≥ 1440) | Ставка | Старт (≥ 1440) |
  Статус (pills stacked, left edge on one track).
- Detail at 1440: two columns, overview sections left, «Склад» right. At 1024 one column (max 760).
- Create: side panel (420 modal at 1024, 480 non-modal at 1440, the table drops the optional columns).

## 4. Flows

- Create: FAB / «Новий проєкт» opens the sheet (phone) or the side panel. Fields: Компанія, Назва проєкту,
  Ставка, Тип оплати (ADMIN only; others see the hint «Змінює лише адміністратор.»), Сеньйор, Дата старту.
  The full field set of today's dialog (logo, domain, shares, notes, drop) stays; the frames show the first
  six fields, the rest scroll.
- Edit: the same form prefilled. A rate change asks to confirm (`view-rate-confirm`: «Було 2 400 USD / Стане
  2 700 USD», «Зберегти» / «Скасувати»). A share override change is also money and uses the same grid.
- Archive (ADMIN): «Архівувати» opens today's confirm (`view-archive-confirm`): phone sheet, dialog on ≥ 640.
  «Архівувати» stays disabled until the typed name matches; focus starts on the name field; no undo after.
- Senior share proposal (SENIOR, the subject): a highlighted section at the top of «Огляд» with the grid
  «Частка сеньйора: Було 30% / Стане 35%», the note «Діє попередня частка, поки ви не підтвердите нову.» and
  «Підтвердити» / «Відхилити». «Відхилити» opens today's reason dialog (reason required).

## 5. States (matrix)

| State           | Frame                                        | Notes                                                               |
| --------------- | -------------------------------------------- | ------------------------------------------------------------------- |
| list            | `list`                                       | ADMIN, 6 active projects                                            |
| loading         | `loading`                                    | toolbar stays; 5 skeleton rows the size of a real row               |
| empty           | `empty`                                      | «Проєктів поки немає»; text for creators, read-only text for others |
| filtered-empty  | `filtered-empty`                             | search «оптика»; «Скинути фільтри»                                  |
| error           | `error`                                      | `role="alert"`, «Повторити»                                         |
| offline         | `offline`                                    | banner above the toolbar; the list shows the cached rows            |
| pending tab     | `pending`                                    | «Очікує рішення» pill in the status slot                            |
| archive tab     | `archive`                                    | «В архіві» pill                                                     |
| create          | `create`                                     | sheet / side panel                                                  |
| detail          | `view-overview`, `view-team`, `view-finance` | identity block and tabs never move between tabs                     |
| rate confirm    | `view-rate-confirm`                          | money confirm grid                                                  |
| archive confirm | `view-archive-confirm`                       | typed name, impact text, project name; no undo                      |
| teamless        | `senior-teamless`                            | SENIOR without a team                                               |

The «Відхилені» tab uses the archive layout with the «Відхилений» pill and the reason on line 2 (as today);
it is not drawn separately.

## 6. Role variants

- ADMIN: every frame without a prefix.
- SENIOR: `senior` (own projects, «Статус» chip, no «Відповідальний», no create), `senior-teamless`,
  `view-senior-proposal` (no edit menu, «Фінанси» tab present).
- HR: `hr` (no status chip, create present), `view-hr` (edit present, no «Архівувати», no «Фінанси» tab).
- JUNIOR: not on this route (screen `my-project`). DROP: not on this route (nav has no `/projects`).

## 7. Accessibility

- Every row is one link with the company as its accessible name start; status pills are text, not colour.
- Status tabs: `nav` with `aria-current="page"`; the phone chip is a `listbox` trigger.
- Detail tabs: `nav aria-label="Розділи проєкту"`.
- Confirm grids: `role="alertdialog"`; the money values are tabular numbers.
- Targets: 44 px below 1024, 24 px from 1024 (checked by `measure.mjs`).

### Dialog footers (owner 2026-12-06)

Tablet and desktop: a dialog or confirm with two footer buttons splits the footer into two equal halves
(IBM Carbon): the secondary or dismiss action on the left, the primary on the right, labels centred, never
wrapped (both halves take the width of the longer label; a dialog too narrow for that is widened). One button keeps its natural width, right-aligned. The phone (bottom sheet) keeps the buttons stacked
full width, primary on top. The rule lives once in the foundation (`base.mjs`, split-footer rule); the render
also fails when any child of a dialog, sheet or popover sits outside the container's padding box
(`_foundation/assets/src/overlay-fit.mjs`).

## 8. Strings (`uk` / `en`)

<!-- STRINGS -->

| Key             | uk                                                                                                                                                                       | en                                                                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`         | Проєкти                                                                                                                                                                  | Projects                                                                                                                                                                  |
| `add`           | Новий проєкт                                                                                                                                                             | New project                                                                                                                                                               |
| `search`        | Компанія або проєкт                                                                                                                                                      | Company or project                                                                                                                                                        |
| `stActive`      | Статус: активні                                                                                                                                                          | Status: active                                                                                                                                                            |
| `stPendingF`    | Статус: на підтвердженні                                                                                                                                                 | Status: pending approval                                                                                                                                                  |
| `stArchiveF`    | Статус: архів                                                                                                                                                            | Status: archive                                                                                                                                                           |
| `tabsLabel`     | Фільтр проєктів за статусом                                                                                                                                              | Filter projects by status                                                                                                                                                 |
| `tabActive`     | Активні                                                                                                                                                                  | Active                                                                                                                                                                    |
| `tabPending`    | На підтвердженні                                                                                                                                                         | Pending approval                                                                                                                                                          |
| `tabRejected`   | Відхилені                                                                                                                                                                | Rejected                                                                                                                                                                  |
| `tabArchive`    | Архів                                                                                                                                                                    | Archive                                                                                                                                                                   |
| `respAll`       | Відповідальний: усі                                                                                                                                                      | Owner: all                                                                                                                                                                |
| `sortCompany`   | За компанією                                                                                                                                                             | By company                                                                                                                                                                |
| `sortLabel`     | Сортування                                                                                                                                                               | Sort                                                                                                                                                                      |
| `pillDrop`      | З дропом                                                                                                                                                                 | With a drop                                                                                                                                                               |
| `pillPending`   | Очікує рішення                                                                                                                                                           | Awaiting decision                                                                                                                                                         |
| `pillRejected`  | Відхилений                                                                                                                                                               | Rejected                                                                                                                                                                  |
| `pillArchived`  | В архіві                                                                                                                                                                 | Archived                                                                                                                                                                  |
| `colProject`    | Проєкт                                                                                                                                                                   | Project                                                                                                                                                                   |
| `colSenior`     | Сеньйор                                                                                                                                                                  | Senior                                                                                                                                                                    |
| `colJuniors`    | Джуніори                                                                                                                                                                 | Juniors                                                                                                                                                                   |
| `colRate`       | Ставка                                                                                                                                                                   | Rate                                                                                                                                                                      |
| `colStart`      | Старт                                                                                                                                                                    | Start                                                                                                                                                                     |
| `colStatus`     | Статус                                                                                                                                                                   | Status                                                                                                                                                                    |
| `shown`         | Показано 6 з 6                                                                                                                                                           | Showing 6 of 6                                                                                                                                                            |
| `loading`       | Завантаження проєктів                                                                                                                                                    | Loading projects                                                                                                                                                          |
| `emptyTitle`    | Проєктів поки немає                                                                                                                                                      | No projects yet                                                                                                                                                           |
| `emptyText`     | Створіть перший проєкт, щоб призначити сеньйора й джуніорів.                                                                                                             | Create the first project to assign a senior and juniors.                                                                                                                  |
| `emptyReadText` | Тут з’являться проєкти, до яких вас додасть адміністратор.                                                                                                               | Projects an administrator adds you to will appear here.                                                                                                                   |
| `noMatchTitle`  | Нічого не знайдено                                                                                                                                                       | Nothing found                                                                                                                                                             |
| `noMatchText`   | Пошук «оптика» серед активних                                                                                                                                            | Search «оптика» among active                                                                                                                                              |
| `resetFilters`  | Скинути фільтри                                                                                                                                                          | Reset filters                                                                                                                                                             |
| `errorTitle`    | Не вдалося завантажити проєкти                                                                                                                                           | Could not load projects                                                                                                                                                   |
| `errorText`     | Сервер не відповів. Нічого не змінено. Спробуйте ще раз.                                                                                                                 | The server did not respond. Nothing changed. Try again.                                                                                                                   |
| `retry`         | Повторити                                                                                                                                                                | Retry                                                                                                                                                                     |
| `offline`       | Немає з’єднання. Показано останні завантажені проєкти. Зміни зараз не збережуться.                                                                                       | No connection. Showing the projects loaded last. Changes cannot be saved now.                                                                                             |
| `teamlessTitle` | У вас немає активної команди                                                                                                                                             | You have no active team                                                                                                                                                   |
| `teamlessText`  | Створіть свою команду або приєднайтеся до команди дропа, щоб бачити проєкти.                                                                                             | Create your own team or join a drop’s team to see projects.                                                                                                               |
| `teamlessAct`   | Створити або обрати команду                                                                                                                                              | Create or choose a team                                                                                                                                                   |
| `back`          | Проєкти                                                                                                                                                                  | Projects                                                                                                                                                                  |
| `more`          | Дії з проєктом                                                                                                                                                           | Project actions                                                                                                                                                           |
| `edit`          | Редагувати                                                                                                                                                               | Edit                                                                                                                                                                      |
| `archiveAct`    | Архівувати                                                                                                                                                               | Archive                                                                                                                                                                   |
| `secTabs`       | Розділи проєкту                                                                                                                                                          | Project sections                                                                                                                                                          |
| `tOverview`     | Огляд                                                                                                                                                                    | Overview                                                                                                                                                                  |
| `tTeam`         | Склад                                                                                                                                                                    | Team                                                                                                                                                                      |
| `tFinance`      | Фінанси                                                                                                                                                                  | Finance                                                                                                                                                                   |
| `hDetails`      | Деталі проєкту                                                                                                                                                           | Project details                                                                                                                                                           |
| `hShares`       | Частки                                                                                                                                                                   | Shares                                                                                                                                                                    |
| `hNotes`        | Загальні нотатки                                                                                                                                                         | General notes                                                                                                                                                             |
| `readMore`      | Читати повністю                                                                                                                                                          | Read in full                                                                                                                                                              |
| `kCompany`      | Компанія                                                                                                                                                                 | Company                                                                                                                                                                   |
| `kProject`      | Проєкт                                                                                                                                                                   | Project                                                                                                                                                                   |
| `kRate`         | Ставка                                                                                                                                                                   | Rate                                                                                                                                                                      |
| `kPay`          | Тип оплати                                                                                                                                                               | Payment type                                                                                                                                                              |
| `kStart`        | Старт                                                                                                                                                                    | Start                                                                                                                                                                     |
| `kDomain`       | Домен                                                                                                                                                                    | Domain                                                                                                                                                                    |
| `kSeniorShare`  | Частка сеньйора                                                                                                                                                          | Senior share                                                                                                                                                              |
| `kDropShare`    | Частка дропа                                                                                                                                                             | Drop share                                                                                                                                                                |
| `byDefault`     | за замовчуванням                                                                                                                                                         | default                                                                                                                                                                   |
| `override`      | для цього проєкту                                                                                                                                                        | for this project                                                                                                                                                          |
| `payMonthly`    | Щомісячно                                                                                                                                                                | Monthly                                                                                                                                                                   |
| `rSenior`       | Сеньйор                                                                                                                                                                  | Senior                                                                                                                                                                    |
| `rJunior`       | Джуніор                                                                                                                                                                  | Junior                                                                                                                                                                    |
| `rDrop`         | Дроп                                                                                                                                                                     | Drop                                                                                                                                                                      |
| `addMember`     | Додати до складу                                                                                                                                                         | Add to team                                                                                                                                                               |
| `removeMember`  | Прибрати                                                                                                                                                                 | Remove                                                                                                                                                                    |
| `leftHead`      | Залишили проєкт                                                                                                                                                          | Left the project                                                                                                                                                          |
| `leftOn`        | Вийшов                                                                                                                                                                   | Left on                                                                                                                                                                   |
| `hSplit`        | Розподіл доходу на прикладі                                                                                                                                              | Income split, an example                                                                                                                                                  |
| `splitBase`     | Дохід проєкту                                                                                                                                                            | Project income                                                                                                                                                            |
| `splitSenior`   | Сеньйору, 30%                                                                                                                                                            | To the senior, 30%                                                                                                                                                        |
| `splitDrop`     | Дропу, 10%                                                                                                                                                               | To the drop, 10%                                                                                                                                                          |
| `splitPartners` | Двом партнерам, порівну                                                                                                                                                  | To the two partners, equally                                                                                                                                              |
| `hTxns`         | Транзакції проєкту                                                                                                                                                       | Project transactions                                                                                                                                                      |
| `cType`         | Тип                                                                                                                                                                      | Type                                                                                                                                                                      |
| `cParty`        | Сторони                                                                                                                                                                  | Parties                                                                                                                                                                   |
| `cAmount`       | Сума                                                                                                                                                                     | Amount                                                                                                                                                                    |
| `cDate`         | Дата                                                                                                                                                                     | Date                                                                                                                                                                      |
| `cStatus`       | Статус                                                                                                                                                                   | Status                                                                                                                                                                    |
| `tIncome`       | Дохід                                                                                                                                                                    | Income                                                                                                                                                                    |
| `tPayout`       | Виплата                                                                                                                                                                  | Payout                                                                                                                                                                    |
| `sDone`         | Проведено                                                                                                                                                                | Completed                                                                                                                                                                 |
| `sWait`         | Очікує                                                                                                                                                                   | Pending                                                                                                                                                                   |
| `propTitle`     | Адміністратор пропонує нову частку                                                                                                                                       | The administrator proposes a new share                                                                                                                                    |
| `was`           | Було                                                                                                                                                                     | Was                                                                                                                                                                       |
| `becomes`       | Стане                                                                                                                                                                    | Becomes                                                                                                                                                                   |
| `propNote`      | Діє попередня частка, поки ви не підтвердите нову.                                                                                                                       | The previous share applies until you confirm the new one.                                                                                                                 |
| `confirm`       | Підтвердити                                                                                                                                                              | Confirm                                                                                                                                                                   |
| `reject`        | Відхилити                                                                                                                                                                | Reject                                                                                                                                                                    |
| `rateTitle`     | Змінити ставку проєкту?                                                                                                                                                  | Change the project rate?                                                                                                                                                  |
| `rateNote`      | Нова ставка діє для транзакцій від сьогодні.                                                                                                                             | The new rate applies to transactions from today.                                                                                                                          |
| `save`          | Зберегти                                                                                                                                                                 | Save                                                                                                                                                                      |
| `cancel`        | Скасувати                                                                                                                                                                | Cancel                                                                                                                                                                    |
| `archTitle`     | Архівувати проєкт                                                                                                                                                        | Archive the project                                                                                                                                                       |
| `archText`      | Проєкт піде в архів, від нього буде відвʼязано 2 активних джуніорів. Сеньйор і команда в архів не підуть. Фінансова історія (транзакції, рахунки) залишається доступною. | The project goes to the archive, and 2 active juniors get detached from it. The senior and the team stay. The financial history (transactions, invoices) stays available. |
| `kProjectName`  | Проєкт                                                                                                                                                                   | Project                                                                                                                                                                   |
| `archType`      | Для підтвердження введіть назву проєкту                                                                                                                                  | To confirm, type the project name                                                                                                                                         |
| `archiveAct2`   | Архівувати                                                                                                                                                               | Archive                                                                                                                                                                   |
| `newTitle`      | Новий проєкт                                                                                                                                                             | New project                                                                                                                                                               |
| `fCompany`      | Компанія                                                                                                                                                                 | Company                                                                                                                                                                   |
| `fName`         | Назва проєкту                                                                                                                                                            | Project name                                                                                                                                                              |
| `fRate`         | Ставка, USD                                                                                                                                                              | Rate, USD                                                                                                                                                                 |
| `fPay`          | Тип оплати                                                                                                                                                               | Payment type                                                                                                                                                              |
| `fSenior`       | Сеньйор                                                                                                                                                                  | Senior                                                                                                                                                                    |
| `fStart`        | Дата старту                                                                                                                                                              | Start date                                                                                                                                                                |
| `payHint`       | Змінює лише адміністратор.                                                                                                                                               | Only an administrator changes it.                                                                                                                                         |
| `create`        | Створити                                                                                                                                                                 | Create                                                                                                                                                                    |
| `close`         | Закрити                                                                                                                                                                  | Close                                                                                                                                                                     |

<!-- /STRINGS -->

## 9. Frame index

<!-- FRAMES -->

| Frame                  | Widths                    |
| ---------------------- | ------------------------- |
| `list`                 | 320, 375, 768, 1024, 1440 |
| `loading`              | 320, 375, 768, 1024, 1440 |
| `empty`                | 320, 375, 768, 1024, 1440 |
| `filtered-empty`       | 320, 375, 768, 1024, 1440 |
| `error`                | 320, 375, 768, 1024, 1440 |
| `offline`              | 320, 375, 768, 1024, 1440 |
| `pending`              | 320, 375, 768, 1024, 1440 |
| `archive`              | 320, 375, 768, 1024, 1440 |
| `create`               | 320, 375, 768, 1024, 1440 |
| `view-overview`        | 320, 375, 768, 1024, 1440 |
| `view-team`            | 320, 375, 768, 1024, 1440 |
| `view-finance`         | 320, 375, 768, 1024, 1440 |
| `view-rate-confirm`    | 320, 375, 768, 1024, 1440 |
| `view-archive-confirm` | 320, 375, 768, 1024, 1440 |
| `senior`               | 320, 375, 768, 1024, 1440 |
| `senior-teamless`      | 320, 375, 768, 1024, 1440 |
| `view-senior-proposal` | 320, 375, 768, 1024, 1440 |
| `hr`                   | 320, 375, 768, 1024, 1440 |
| `view-hr`              | 320, 375, 768, 1024, 1440 |

Files: `assets/projects/<frame>-<width>.png` (95 frames).

<!-- /FRAMES -->

## 10. Checks

`node assets/src/render.mjs` renders every frame and runs: `measure` (no overflow, one track per column in
every row, target sizes, centred phone bar title, no wrapped control), `contrast` (≥ 4.5:1 text), `strings`
(every visible string mapped, the Strings table matches, no «·» «—» «…»), `asserts` (masked keys per role,
one h1, identity block and bars do not move).

## 11. For the coder

- One query key for the list; the status tab is a client filter as today (no new API param).
- `ByDevice`: rows below 1024, the table from 1024; same data, same `limit`.
- The archive confirm is today's `ArchiveConfirmDialog` logic (impact from `GET /projects/:id/archive-impact`,
  typed name) in the v2 sheet / dialog; no undo (A1-4).

## 12. Open questions for the owner (money / RBAC / data)

- Q1 (RBAC, money). HR sees the project rate on the list and the detail today (the API masks it only for
  JUNIOR), while HR cannot see the «Фінанси» tab. Recommendation: keep it (HR negotiates rates with clients);
  drawn as today.
- Q2 (RBAC). HR can edit a project but not archive it. Recommendation: keep it; drawn as today.
- Q3 (RBAC). MANAGER (when its scope PRs merge): recommendation, the ADMIN list without «Відхилені» and
  «Архів», create allowed, the HR detail.
