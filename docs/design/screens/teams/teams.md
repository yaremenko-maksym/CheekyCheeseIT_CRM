# Teams (team list and a team)

| Field             | Value                                                                                                                              |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Task              | CRM redesign v2, Task 2.3                                                                                                          |
| Routes            | `/team` (`routes/_authenticated/team/index.tsx`) and `/team/$teamId` (`routes/_authenticated/team/$teamId.tsx`), one shared layout |
| Audience          | `ADMIN`, `HR`, `SENIOR`, `DROP` (the route map shuts `JUNIOR` out of `/team`); MANAGER is not drawn (see Open questions)           |
| Reference         | `assets/teams/detail-admin-375.png`, `detail-hr-drop-960.png`, `detail-admin-1440.png` and the frame index below                   |
| Design status     | Draft for owner acceptance. Local Foundation v2 generator.                                                                         |
| Foundation        | `6b6c6dcf4`, owner-accepted Foundation v2                                                                                          |
| Current traced on | `origin/main` at `a7b6a907c`                                                                                                       |
| Generator         | `assets/src/teams.mjs` (one generator, whole matrix); checks `render.mjs` → `measure`, `contrast`, `strings`, `asserts`            |

## Current

`/team` (`index.tsx`) is a sticky header plus a vertical list of 56 px team cards. Each card: up to four
overlapping 28 px member avatars and «+N», the team name with a «Дроп» badge right after it (it floats after
the name), «HR: names» truncated to one line, then pills on the right: «В архіві», a Telegram link, «N учасників»,
«N проєктів». Above the list: «Створити сеньйора» (HR only), the «Активні / Усі / Архів» tabs (ADMIN only), a
search field «Пошук за назвою…» and a sort select («Назва А→Я», «Учасники ↓», «Проєкти ↓»). Empty: «Команд поки
немає» with a role-specific hint; no match: «Нічого не знайдено — скиньте фільтри». SENIOR, JUNIOR and DROP with
one team are redirected to it (`useEffect` → `navigate`).

`/team/$teamId` (`$teamId.tsx`): `TeamDetailHeader` (back button except for SENIOR, JUNIOR and DROP; h1 name;
«Команда дропа», «В архіві» / «Активна» badges after the name; «Дроп: name · Сеньйор: name» line on a drop team;
«Створено {date}»; a «Telegram-чат» button hidden from JUNIOR), then the header actions: «Змінити / Призначити
сеньйора» (drop team, ADMIN or the team's MANAGER), «Додати учасника», «Редагувати» (manager, not archived), «Архівувати» /
unarchive (ADMIN). Body: `MembersCard` (a 2-column grid on ≥ 640 of cards: avatar, name, role badge after the
name, technical roles or tech stack chips, email, Telegram, phone; a 28 px «Виключити» icon), and
`ActiveProjectsCard` (logo, project, company, the junior slot, an «Активний» badge on every row).

Dialogs: `EditTeamDialog` (name, Telegram link, notes, and for ADMIN «Частка сеньйора на рівні команди» with
«Скинути»), `AddMemberDialog` (multi-select, «Додати (N)»), `RotateSeniorDialog` (a select of seniors without an
active team, a warning sentence), `ArchiveConfirmDialog` (impact from `GET /teams/:id/archive-impact`),
`HrCreateSeniorDialog` (name, email, phone, «Фінанси та команда»: senior share %, HR «Ви (авто)»).

Presence: the API has **no** presence or last-activity field for members (`team-mapping.util.ts` returns
id, name, role, email, phone, Telegram, avatar, technical roles). The off-grid green dot the owner saw is the
emerald «Активна» / «Активний» badge and the green junior role badge floating after a wrapping name; there is no
real online signal today. This design adds one (Open question 1).

Dual-mount pairs (`grep -nE "hidden (sm|md|lg):(block|flex|grid)|(sm|md|lg):hidden"` over the team route files):
none. The only breakpoint switch is `sm:grid-cols-2` in `MembersCard`.

### Who sees and does what today (kept unchanged)

From `lib/route-access.ts` (`/team`: ADMIN, SENIOR, HR, DROP), `teams.controller.ts` + `teams.service.ts`
(`findAll`, `update`, `archive`, `addMember`, `removeMember`, `rotateSenior`, `create`) and `team-mapping.util.ts`.

| Viewer | List                                   | Detail extras                                                                     | Writes                                                                                                                                                          |
| ------ | -------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADMIN  | every team; tabs Активні / Усі / Архів | full roster                                                                       | edit (name, chat, notes, **senior share override**: ADMIN only), add / remove any non-senior non-junior member, rotate senior (drop team), archive, restore     |
| HR     | teams where they are an active HR      | full roster                                                                       | «Створити сеньйора» (creates a senior and a team with them as HR, sets the senior share), edit (no share), add member, remove only themselves (not the last HR) |
| SENIOR | their team; redirected to it           | junior rows removed by `mapTeam`; project junior slot reads «Джуніора призначено» | none                                                                                                                                                            |
| DROP   | their drop team; redirected to it      | member names are plain text (no profile access)                                   | none                                                                                                                                                            |
| JUNIOR | no access to `/team` (route map)       | (the API still answers `findAll` for them; not drawn)                             | none                                                                                                                                                            |

Masking is asserted per frame (`asserts.mjs`, `forbidden()` in `teams.mjs`): a key the viewer cannot see never
renders (tabs, «Створити сеньйора», manage actions, archive, junior role rows for SENIOR, drop keys on a senior team).

## Design

### One layout for both routes

The list is the master, the team is the detail; the same body component renders the phone page, the tablet
pane and the desktop panel (shell-v2 §Panes: «the detail pane is the pushed detail page body»).

| Class             | List                                                                        | Team                                                                                                                       |
| ----------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Phone < 640       | top bar «Команди» (h1, centred), tools, list rows, tab bar                  | pushed page: top bar «Команда» + back (not for SENIOR / DROP) + «Інші дії»; identity, sections; tab bar stays              |
| Tablet 640–899    | one pane (`list-*-768`)                                                     | pushes over the pane: pane head «Команда» with back                                                                        |
| Tablet ≥ 900      | list pane 440 (`list-*-960`), detail pane shows «Оберіть команду зі списку» | list pane + detail pane; the selected row carries the one selection cue (`--raised`, 2 px `--primary` bar, `aria-current`) |
| Desktop 1024–1439 | table                                                                       | the 420 side panel, modal over the scrim (primitives-v2 §2 Side panel)                                                     |
| Desktop ≥ 1440    | table (content capped at 1280)                                              | the 480 side panel, non-modal, under the page header; the table keeps its tracks and drops columns from the right          |

SENIOR and DROP have one team. Phone and 768: they land on the team (no back). ≥ 900: the list pane shows their
one row, selected. Desktop: the team as a page (identity on top, sections capped at 720), no table behind it.

### Team list row (phone and list pane)

Grid `36 | name (flexible, wraps) | 88 end track`, three lines, one row height (84):

1. the team name (600 weight, wraps, never cut) | the type or archive pill on the end track («Дроп», «В архіві»;
   empty for an active senior team). The pill never follows the name.
2. «Сеньйор: name» or «Дроп: name» | the member count («4 учасники») on the same end track.
3. «HR: names», across the name and end tracks.

The 36 team mark is a 10 px-radius square (a team, not a person); archived teams mute the mark and the name.

### Desktop table

Foundation dense table: header 36, rows ≥ 52 (two-line cells), `table-layout` by a computed column budget
(`deskCols`): Команда (flexible, ≥ 200, wraps) · Сеньйор або дроп 200 (name over its role) · HR 200 · Учасники 112
(right) · Проєкти 96 (right) · Статус 112 (pill). When the budget is short the columns leave in a fixed order:
Проєкти, then HR, then Учасники. Result: 1440 closed: all six; 1024: Команда · Сеньйор або дроп · Учасники ·
Статус; 1440 with the panel: Команда · Сеньйор або дроп · Статус. Toolbar: tabs (ADMIN) · search 280 · sort ·
count «3 команди» (`role="status"`, never wraps).

### The team body

1. **Identity** (phone, 768, desktop page): 56 / 64 team mark, the name as the page h1 (wraps), the type
   «Команда сеньйора» / «Команда дропа» under it. In the ≥ 900 pane and the desktop panel the pane header carries
   the type over the name (h2) and «Інші дії» or «Лише перегляд».
2. **Про команду** (key track: stacked on the phone, 144 in a pane, 128 in the panel): Дроп and Сеньйор (drop
   team; «Сеньйора не призначено» in `--warning` when empty) or Сеньйор · HR (one name per line) · Статус (pill
   «Активна» / «В архіві», on the value track, never after a name) · Створено · Telegram-чат «Відкрити чат» ·
   Нотатки. Names are links to the profile, plain text for a DROP viewer. Section action «Редагувати» (manager).
3. **Учасники**: member rows (below). Section action «Додати учасника» (manager, not archived).
4. **Активні проєкти**: rows `36 | project / company / junior line | chevron`; the junior line is the name, or
   «Джуніора призначено» for SENIOR, or «Джуніора не призначено» in `--warning`. No per-row «Активний» pill: the
   section title already says it. Empty: «Немає активних проєктів».

«Інші дії» (header): «Змінити сеньйора» / «Призначити сеньйора» (drop team, ADMIN or the team's MANAGER), «Архівувати» or «Відновити
з архіву» (ADMIN). One action slot on every class, as the foundation person detail.

### Member row and presence (owner 2026-11-30)

> **Owner 2026-12-05: presence NOT NOW.** No `users.last_active_at`, nothing new recorded. The mockups draw the
> member row without the presence track (36 avatar | name | [«⋯» 48]); the rules below are kept for a later
> separate task, if the owner asks for it.
> `asserts.mjs` now checks the opposite: no member row draws a presence track or an activity word (312 rows).

The users list row anatomy (users screen, PR #1392: avatar 36, the name wrapping, the role on its own line, the
email under it) is reused unchanged and gets one more track:

```
| 36 avatar | name (flexible, wraps)        | presence 104, end-aligned | [«⋯» 48 on ≥ 640, manager] |
|           | role                                                      |                            |
|           | email (breaks only before «@»)                            |                            |
```

- **Presence sits on a fixed column track, on line 1 of every row**, end-aligned to one edge, never under the
  name and never after it. `asserts.mjs` checks, in every member list of every frame, that each presence value has
  the same left and right edge and the same top as its name (312 checks over the matrix).
- **Words, not a colour alone:** «Онлайн» with an 8 px `--positive` dot before the word; otherwise the last
  activity as words: «25 хв тому», «2 год тому», «Учора», «4 дні тому», then a date «12 листопада» (same year) or
  «3 вересня 2025». The row's accessible name ends «, Активність: Онлайн» / «…: 2 год тому».
- «Онлайн» = an authenticated request in the last 5 minutes. Relative times up to 6 days, then the date.
- The whole row is the link to the profile (a `<div>` for a DROP viewer); «⋯» (remove from team) is a sibling in a
  reserved 48 px slot that stays empty on rows the viewer cannot act on, so every row keeps the same tracks.
- On the phone there is no «⋯»: removal lives in the profile and in a long-press menu (primitives-v2 Row actions).

## Edits

| Action                               | Who                                                                                                  | Behaviour                                                                                                                                                                  |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edit name, chat link, notes          | ADMIN, HR of the team                                                                                | sheet (phone) / dialog 480 (wider): «Редагувати команду»; saves at once, snackbar «Зміни збережено» + «Скасувати» 6 s (`flow-edit`, `flow-saved`)                          |
| Senior share in this team (override) | ADMIN only                                                                                           | money: on «Зберегти» the foundation money-edit confirm opens, «Змінити частку?», Було 30% / Стане 35% (`flow-confirm-share`); empty field = the profile share applies      |
| Add members                          | ADMIN, HR of the team                                                                                | sheet: search, multi-select rows, a senior is disabled with «У команді вже є сеньйор» when the team has one; «Додати: N»; snackbar after                                   |
| Remove a member                      | ADMIN (any member except the senior, a junior or the last HR), HR (only themselves, not the last HR) | «⋯» → «Виключити з команди»; removes at once, snackbar «Учасника виключено» + «Скасувати» 6 s (`flow-removed`)                                                             |
| Change / assign senior (drop team)   | ADMIN, the team's MANAGER                                                                            | sheet: «Новий сеньйор» select (seniors without an active team), then a «Було / Стане» grid before «Змінити» (`flow-rotate`); the sentence states the current senior leaves |
| Archive                              | ADMIN                                                                                                | confirm with the impact as a label/value grid: «Учасники втратять доступ 4», «Активні проєкти 2» (`flow-archive`)                                                          |
| Restore from archive                 | ADMIN                                                                                                | «Інші дії» → «Відновити з архіву»; restores at once, snackbar                                                                                                              |
| Create senior (and the team)         | HR                                                                                                   | sheet: name, work email, phone (optional), senior share %; HR is the viewer (`flow-create-senior`)                                                                         |

Confirms are label/value grids («Було / Стане»), never stacked text. The archive and rotate confirms stay because
both are hard to reverse (access is cut, a senior is detached), not because they are money.

## States

| State             | Frames                           | Rule                                                                                                                            |
| ----------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Loading list      | `state-list-loading-*`           | skeleton rows the exact size of a team row (84) / table row (52); `aria-busy`, «Завантажуємо команди» for readers               |
| Loading team      | `state-detail-loading-*`         | skeleton identity and key rows on the same tracks                                                                               |
| Empty (first run) | `state-list-empty-*` (HR)        | «Команд поки немає» + role hint (HR: create a senior; ADMIN: teams appear with a senior), left-aligned, not centred             |
| Filtered empty    | `state-no-results-*`             | «Нічого не знайдено», «Змініть запит або скиньте фільтр.», «Скинути»                                                            |
| Archive tab empty | not drawn                        | «В архіві немає команд», the same block                                                                                         |
| Error             | `state-list-error-*`             | `role="alert"`, «Спробувати ще раз»                                                                                             |
| Team not found    | `state-not-found-*`              | «Команду не знайдено», «До списку команд»                                                                                       |
| Offline           | `state-offline-*`                | the foundation offline banner above the tools; content never moves                                                              |
| Success           | `flow-saved-*`, `flow-removed-*` | the foundation snackbar (owner R1: one line, no icon, bottom centre, 16 px gutters), never pushes content, 6 s with «Скасувати» |

## Components and token map

ListRow (`.lrow`, group card), key track (`detail.mjs` `KEY.pane` 144 / `KEY.panel` 128), pill (`.pill`, tones
`ok`, `warn`), top bar, tab bar, tablet rail and panes, desktop sidebar and side panel, FormField (`field()`), sheet
and dialog, snackbar, money-edit confirm (`moneyEditConfirm`), offline banner. Colours only through tokens:
`--positive` (presence dot), `--warning` (missing senior / junior), `--raised` + `--primary` (selection),
`--yellow-subtle` (marks), `--muted-fg` (meta). Numbers in `tabular-nums` (`.num`).

## Accessibility

One h1 per frame (asserted). Member and team rows are single links with full accessible names (name, role,
activity). Presence is text plus a dot, so it does not rely on colour (WCAG 1.4.1). Targets ≥ 44 on touch,
≥ 24 on desktop (measured: 0 failures); inline name links get a 44 px hit area by vertical padding. Tabs are
`role="tablist"`. Snackbars are `role="status"`, errors `role="alert"`. Contrast minimum 5.49:1 over the matrix.

## Frame index

Widths: 320, 375, 768 (one-pane tablet), 960 (two-pane tablet), 1024, 1440. 26 bases × 6 = 156 PNGs in
`assets/teams/`, file `<base>-<width>.png`.

| Base                                                                                                                                         | Viewer          | Shows                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list-admin`, `list-admin-all`, `list-admin-archive`                                                                                         | ADMIN           | the three tabs                                                                                                                                           |
| `list-hr`                                                                                                                                    | HR              | own teams, «Створити сеньйора»                                                                                                                           |
| `detail-admin`, `detail-admin-drop`, `detail-admin-archived`                                                                                 | ADMIN           | senior team, drop team, archived team                                                                                                                    |
| `detail-hr`, `detail-hr-drop`                                                                                                                | HR              | manage own teams, «Ви» on own row; the drawn «Інші дії» (change senior) in `detail-hr-drop` is not for an HR (owner decision 2026-12-23)                 |
| `detail-senior`                                                                                                                              | SENIOR          | juniors hidden, read only, no back                                                                                                                       |
| `detail-drop`                                                                                                                                | DROP            | names as plain text, read only, no back                                                                                                                  |
| `state-list-loading`, `state-list-empty`, `state-no-results`, `state-list-error`, `state-detail-loading`, `state-not-found`, `state-offline` | ADMIN / HR      | states                                                                                                                                                   |
| `flow-edit`, `flow-confirm-share`, `flow-saved`, `flow-archive`, `flow-removed`                                                              | ADMIN           | edits                                                                                                                                                    |
| `flow-add-member`, `flow-create-senior`                                                                                                      | HR              | edits                                                                                                                                                    |
| `flow-rotate`                                                                                                                                | ADMIN / MANAGER | change senior; drawn with an HR viewer: the content holds, the viewer is ADMIN or MANAGER (owner decision 2026-12-23); the source now draws it for ADMIN |

## Open questions

1. **Presence data (data, A2). Owner 2026-12-05: not now; the column is hidden (open work, not design).** No member presence exists in the API. Recommendation: a `users.last_active_at`
   column touched by the JWT guard at most once a minute per user, returned on team members only; «Онлайн» when
   under 5 minutes. Who sees it: everyone who sees the row today (no new audience). Until it ships, the track shows
   nothing and keeps its width, so the rows do not change when it lands.
2. **MANAGER (RBAC, not drawn).** MANAGER is default-deny on `/team` today (`teams.service` deny tail). When its
   scope PRs land, the list and the team need a MANAGER variant here (likely the HR one without «Створити сеньйора»).
3. **JUNIOR on `/team` (RBAC).** The route map shuts JUNIOR out while `findAll` still answers them. Recommendation:
   keep the route closed (unchanged); no JUNIOR frame drawn.

### Dialog footers (owner 2026-12-06)

Tablet and desktop: a dialog or confirm with two footer buttons splits the footer into two equal halves
(IBM Carbon): the secondary or dismiss action on the left, the primary on the right, labels centred, never
wrapped (both halves take the width of the longer label; a dialog too narrow for that is widened). One button keeps its natural width, right-aligned. The phone (bottom sheet) keeps the buttons stacked
full width, primary on top. The rule lives once in the foundation (`base.mjs`, split-footer rule); the render
also fails when any child of a dialog, sheet or popover sits outside the container's padding box
(`_foundation/assets/src/overlay-fit.mjs`).

## Strings

| Key              | uk                                                                          | en                                                                   |
| ---------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `title`          | Команди                                                                     | Teams                                                                |
| `teamTitle`      | Команда                                                                     | Team                                                                 |
| `tabActive`      | Активні                                                                     | Active                                                               |
| `tabAll`         | Усі                                                                         | All                                                                  |
| `tabArchived`    | Архів                                                                       | Archive                                                              |
| `searchPh`       | Пошук за назвою                                                             | Search by name                                                       |
| `sort`           | Сортування                                                                  | Sort                                                                 |
| `createSenior`   | Створити сеньйора                                                           | Create senior                                                        |
| `colTeam`        | Команда                                                                     | Team                                                                 |
| `colType`        | Тип                                                                         | Type                                                                 |
| `colLead`        | Сеньйор або дроп                                                            | Senior or drop                                                       |
| `colHr`          | HR                                                                          | HR                                                                   |
| `colMembers`     | Учасники                                                                    | Members                                                              |
| `colProjects`    | Проєкти                                                                     | Projects                                                             |
| `colStatus`      | Статус                                                                      | Status                                                               |
| `leadSenior`     | Сеньйор:                                                                    | Senior:                                                              |
| `leadDrop`       | Дроп:                                                                       | Drop:                                                                |
| `hrLabel`        | HR:                                                                         | HR:                                                                  |
| `noSenior`       | Сеньйора не призначено                                                      | No senior assigned                                                   |
| `noHr`           | HR не призначено                                                            | No HR assigned                                                       |
| `pillDrop`       | Дроп                                                                        | Drop                                                                 |
| `pillSenior`     | Сеньйор                                                                     | Senior                                                               |
| `pillArchived`   | В архіві                                                                    | Archived                                                             |
| `pillActive`     | Активна                                                                     | Active                                                               |
| `typeSenior`     | Команда сеньйора                                                            | Senior team                                                          |
| `typeDrop`       | Команда дропа                                                               | Drop team                                                            |
| `about`          | Про команду                                                                 | About the team                                                       |
| `kSenior`        | Сеньйор                                                                     | Senior                                                               |
| `kDrop`          | Дроп                                                                        | Drop                                                                 |
| `kHr`            | HR                                                                          | HR                                                                   |
| `kCreated`       | Створено                                                                    | Created                                                              |
| `kChat`          | Telegram-чат                                                                | Telegram chat                                                        |
| `kStatus`        | Статус                                                                      | Status                                                               |
| `kNotes`         | Нотатки                                                                     | Notes                                                                |
| `openChat`       | Відкрити чат                                                                | Open chat                                                            |
| `members`        | Учасники                                                                    | Members                                                              |
| `projects`       | Активні проєкти                                                             | Active projects                                                      |
| `juniorSet`      | Джуніора призначено                                                         | Junior assigned                                                      |
| `juniorNone`     | Джуніора не призначено                                                      | No junior assigned                                                   |
| `noProjects`     | Немає активних проєктів                                                     | No active projects                                                   |
| `online`         | Онлайн                                                                      | Online                                                               |
| `presenceHead`   | Активність                                                                  | Activity                                                             |
| `roleSenior`     | Сеньйор                                                                     | Senior                                                               |
| `roleJunior`     | Джуніор                                                                     | Junior                                                               |
| `roleHr`         | HR                                                                          | HR                                                                   |
| `roleDrop`       | Дроп                                                                        | Drop                                                                 |
| `roleAdmin`      | Адміністратор                                                               | Admin                                                                |
| `you`            | Ви                                                                          | You                                                                  |
| `addMember`      | Додати учасника                                                             | Add member                                                           |
| `edit`           | Редагувати                                                                  | Edit                                                                 |
| `moreActions`    | Інші дії                                                                    | More actions                                                         |
| `rotateSenior`   | Змінити сеньйора                                                            | Change senior                                                        |
| `assignSenior`   | Призначити сеньйора                                                         | Assign senior                                                        |
| `archive`        | Архівувати                                                                  | Archive                                                              |
| `unarchive`      | Відновити з архіву                                                          | Restore from archive                                                 |
| `removeMember`   | Виключити з команди                                                         | Remove from team                                                     |
| `readOnly`       | Лише перегляд                                                               | View only                                                            |
| `selectHint`     | Оберіть команду зі списку                                                   | Choose a team from the list                                          |
| `loading`        | Завантажуємо команди                                                        | Loading teams                                                        |
| `loadingTeam`    | Завантажуємо команду                                                        | Loading the team                                                     |
| `emptyTitle`     | Команд поки немає                                                           | No teams yet                                                         |
| `emptyHr`        | Створіть сеньйора, і команда з’явиться тут.                                 | Create a senior and the team will appear here.                       |
| `emptyAdmin`     | Команда з’являється, коли в систему додають сеньйора.                       | A team appears when a senior is added.                               |
| `noResults`      | Нічого не знайдено                                                          | Nothing found                                                        |
| `noResultsHelp`  | Змініть запит або скиньте фільтр.                                           | Change the search or reset the filter.                               |
| `reset`          | Скинути                                                                     | Reset                                                                |
| `archiveEmpty`   | В архіві немає команд                                                       | No archived teams                                                    |
| `error`          | Не вдалося завантажити команди                                              | Could not load teams                                                 |
| `errorHelp`      | Перевірте з’єднання і спробуйте ще раз.                                     | Check your connection and try again.                                 |
| `retry`          | Спробувати ще раз                                                           | Try again                                                            |
| `notFound`       | Команду не знайдено                                                         | Team not found                                                       |
| `notFoundHelp`   | Можливо, її архівували або у вас немає доступу.                             | It may be archived, or you have no access to it.                     |
| `toList`         | До списку команд                                                            | Back to teams                                                        |
| `editTitle`      | Редагувати команду                                                          | Edit team                                                            |
| `fName`          | Назва                                                                       | Name                                                                 |
| `fChat`          | Посилання на Telegram-чат                                                   | Telegram chat link                                                   |
| `fChatHint`      | Починається з https://t.me/                                                 | Starts with https://t.me/                                            |
| `fNotes`         | Нотатки                                                                     | Notes                                                                |
| `optional`       | (необов’язково)                                                             | (optional)                                                           |
| `fShare`         | Частка сеньйора в команді                                                   | Senior share in this team                                            |
| `fShareHint`     | Порожньо: діє частка з профілю сеньйора                                     | Empty: the share from the senior profile applies                     |
| `save`           | Зберегти                                                                    | Save                                                                 |
| `cancel`         | Скасувати                                                                   | Cancel                                                               |
| `savedTeam`      | Зміни збережено                                                             | Changes saved                                                        |
| `undo`           | Скасувати                                                                   | Undo                                                                 |
| `removed`        | Учасника виключено                                                          | Member removed                                                       |
| `addTitle`       | Додати учасника                                                             | Add member                                                           |
| `addHelp`        | Оберіть, кого додати до команди.                                            | Choose who to add to the team.                                       |
| `addSearch`      | Ім’я або email                                                              | Name or email                                                        |
| `hasSenior`      | У команді вже є сеньйор                                                     | The team already has a senior                                        |
| `addCount`       | Додати: 2                                                                   | Add: 2                                                               |
| `rotateHelp`     | Поточного сеньйора буде знято з команди. Дроп та інші учасники залишаються. | The current senior leaves the team. The drop and other members stay. |
| `newSenior`      | Новий сеньйор                                                               | New senior                                                           |
| `was`            | Було                                                                        | Before                                                               |
| `next`           | Стане                                                                       | After                                                                |
| `rotateDo`       | Змінити                                                                     | Change                                                               |
| `archiveTitle`   | Архівувати команду?                                                         | Archive the team?                                                    |
| `archiveImpact`  | Що зміниться                                                                | What changes                                                         |
| `impactMembers`  | Учасники втратять доступ                                                    | Members lose access                                                  |
| `impactProjects` | Активні проєкти                                                             | Active projects                                                      |
| `archiveDo`      | Архівувати                                                                  | Archive                                                              |
| `csTitle`        | Створити сеньйора                                                           | Create senior                                                        |
| `csHelp`         | Буде створено акаунт сеньйора і команду, де ви HR.                          | This creates a senior account and a team where you are the HR.       |
| `csName`         | Ім’я та прізвище                                                            | Full name                                                            |
| `csEmail`        | Робоча пошта                                                                | Work email                                                           |
| `csPhone`        | Телефон                                                                     | Phone                                                                |
| `csShare`        | Частка сеньйора, %                                                          | Senior share, %                                                      |
| `csDo`           | Створити                                                                    | Create                                                               |
