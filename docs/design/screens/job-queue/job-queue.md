# Screen: Job queue (CRM redesign v2, Task 6.2)

> Per-screen artifact (CRM redesign v2). Coder-ready spec on foundation v2 (`docs/design/foundation.md`,
> `docs/design/screens/_foundation/shell-v2.md`, `primitives-v2.md`). Headless agents rely only on this
> file and `assets/`. Frames: `assets/job-queue/*.png`, rendered by `assets/src/render.mjs`. The v1 design
> `docs/design/vacancy-queue.md` stays the source for behaviour this file does not change (scoping, warning
> taxonomy, per-senior states, keyset pagination).

| Field              | Value                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Screen             | `job-queue`                                                                                                               |
| Route / trigger    | `/job-queue` (`job-queue/index.tsx`); the card opens with `?card=<id>`                                                    |
| Roles              | `ADMIN`, `HR` (`route-access.ts`); the API also admits `MANAGER` on read and per-item actions (`job-queue.controller.ts`) |
| Plan task          | Task 6.2: the external job queue; swipe to dismiss only where the endpoint exists                                         |
| Status             | `captured`                                                                                                                |
| Last synced commit | `origin/main` at branch creation of `docs/design-w6-recruiting`                                                           |

## Assumptions

A1 decisions taken by the designer (reversible within one PR), recorded for the PR body:

- A1-1. Swipe to dismiss is drawn because the endpoints exist: `POST /job-queue/:id/dismiss` (ADMIN, HR,
  MANAGER) and `POST /job-queue/:id/undo`. The API requires a `reason` (`NOT_RELEVANT`, `SPAM`, `DEAD_LINK`),
  so the swipe does not hide at once: a left swipe reveals «Приховати», a tap (or a full swipe) opens the reason
  sheet, the choice hides the row and shows the undo snackbar. The row menu «Дії» offers the same «Приховати»
  for keyboard and screen-reader users (WCAG 2.5.1, no gesture-only action).
- A1-2. Swipe is drawn only on the «Нові» and «Подані» tabs. «Приховані» rows have no swipe: there is no
  restore endpoint other than the short `undo`, so a hidden row offers nothing to swipe to.
- A1-3. The undo snackbar keeps 6 s (owner rule). Today `DismissMenu` uses 8 s (`UNDO_MS`). The API `undo`
  has no window of its own in the controller (only a throttle), so 6 s is a UI choice.
- A1-4. The row is a three-line ListRow (title, company line, stack chips). The stack chips take one line plus
  «+N»: 2 chips at 320, 3 at 375, 4 on tablet, up to 5 on desktop.
- A1-5. The card stays a sheet (phone) / side panel (tablet, desktop); v1 used a full-screen Dialog under 640.
- A1-6. The title reads «Черга вакансій» on the page (bar, h1). The navigation label «Черга зовнішніх
  вакансій» stays (foundation nav, not this screen's to change); the rail keeps «Черга» (`RAIL_LABEL`).

## 1. Current (from the code)

### 1.1 Blocks

- **Page** (`job-queue/index.tsx`): status tabs «Нові» / «Подані» / «Приховані» with counts («999+» cap,
  `JobQueueStatusTabs`), search «Назва або компанія», `JobQueueFilters` (Джерело, Тип збігу, Зарплата with
  «Мінімум на місяць» and «Валюта», Статус на джерелі; «Застосувати», «Скинути фільтри», «Активних
  фільтрів: N»), sort «Спочатку нові» / «За релевантністю», the bookmarklet entry «Додати закладку «До CRM»»
  with `BookmarkletInstallDialog`, `ExternalSubmissionDialog` («Записати зовнішню подачу»).
- **Notices**: «З’явилися оновлення.» + «Показати оновлений список», «Список змінився», access lost («Немає
  доступу до цієї черги»), HR without a team («Вам не призначено жодної команди»).
- **Row** (`JobQueueRow`): triage badge «Потребує розгляду», seniority, title, source + company, stack chips
  «+K», publication age («Опубліковано …» / «Дата публікації невідома»), matched seniors count, «N подано»,
  «+N на інших джерелах».
- **Card** (`JobQueueCard`): title, company, salary, dates, `PossibleDuplicates`, `MatchedSeniors` (per
  senior: stack, «Записати подачу», tailored résumé controls, stop-list state, submitted state with «Скасувати
  подачу»), `AlsoSeenOn`, description, freshness notices, `DismissMenu` («Приховати» with three reasons);
  ADMIN: «Призначити команді…», «Приховати для всіх…» (confirm «Приховати для всієї студії?»).
- Loading «Завантажуємо чергу…», error «Не вдалося завантажити чергу» + «Спробувати ще раз», infinite scroll.

### 1.2 RBAC (API guards and the web constants)

| Action                                                | ADMIN        | HR         | MANAGER (API only) |
| ----------------------------------------------------- | ------------ | ---------- | ------------------ |
| Read queue, card, sources, seniors                    | yes (studio) | yes (team) | yes                |
| Submissions, cancel submission, dismiss, undo, opened | yes          | yes        | yes                |
| Manual add / parse / pick                             | yes          | yes        | yes                |
| Suppress («Приховати для всіх»)                       | yes          | no         | no                 |
| Team triage assign / remove, subscriptions, recompute | yes          | no         | no                 |

The web route admits only `ADMIN` and `HR`. Masked keys: HR never renders `hideAll`, `assignTeam`,
`matchStudio`, `reasonStudio`; ADMIN never renders `matchTeam`, `reasonTeam` (checked by `asserts.mjs`).

## 2. Design direction

A triage inbox. The row answers three questions in reading order: what is it (title), who and where (company,
source, age), does it fit us (match count on the right track, stack chips). Hiding is a fast, reversible
gesture; submitting is a deliberate act inside the card, per senior.

## 3. Layout per class

### 3.1 Phone (< 640)

- Tab screen, large title «Черга вакансій» (h1), no FAB (no create action on this screen; manual add stays in
  the bookmarklet flow, §11).
- Under the title: the segmented tabs (3 equal columns, count muted), the search field, then a chip row
  «Фільтри» (opens the filter sheet; reads «Фільтри: 2» and turns yellow when filters apply) and the sort chip.
- Row grid `40px | 1fr | 52px | 44px`: source tile, title (wraps), match count (users icon + number, right
  track), «Дії». Line 2: company, source, level, age, «+N джерела». Line 3: stack chips one line + «+N»; a
  triage row shows «Потребує розгляду» instead; a «Подані» row starts with the «N подано» pill; a «Приховані»
  row shows «Приховано» + the reason.
- Swipe: the row slides 96 px left over a red «Приховати» action (dark text, contrast ≥ 4.5).

### 3.2 Tablet (640–1023)

Rail («Черга» active) + one pane (max 640), same content as the phone. Card and filters open as the 400 px
side panel with a scrim; the reason picker and the confirm are centred dialogs.

### 3.3 Desktop (≥ 1024)

Header breadcrumb «Найм > Черга вакансій» (h1). Toolbar: tabs, search, «Фільтри», sort. Table in a card:
Вакансія (source icon, title link, «company, source», chip line) | Рівень 84 | Збіг 72 | Джерела 88 (only when
the table is ≥ 1180 wide) | Опубліковано 120 | Дії 48. The card is a 420 modal panel at 1024–1439 and a 480
non-modal panel at ≥ 1440 (the selected row keeps the yellow inset edge).

## 4. Card

Heading = title (h2, wraps). Label/value grid: Компанія, Джерело, Рівень, Зарплата, Опубліковано, Також на.
Sections: «Збіг стеку» (all chips, wrapping allowed here), «Сеньйори зі збігом» (one block per senior: name,
their matching chips one line + «+N», and on the right track one of «Записати подачу» / «Подано <date>» /
«Компанія в стоп-листі»), «Опис» (fade clamp + «Читати повністю»). Footer: primary «Відкрити на джерелі»
(grows), «Приховати» (labelled on tablet and desktop, icon button with `aria-label` on the phone), ADMIN «Дії»
menu (Призначити команді, Приховати для всіх). Possible duplicates, freshness and tailored résumé blocks keep
their v1 behaviour and sit between the grid and «Збіг стеку».

## 5. Hide flow

1. Swipe / «Дії» / card «Приховати» opens «Чому приховати?» with the scope line («Буде приховано для вашої
   команди» for HR, «Буде приховано для всієї студії» for ADMIN in the studio scope) and three reasons as
   radio options (48 px rows, the first one preselected; no chevrons: a chevron promises more, owner R10).
   The phone sheet ends with «Приховати» (primary) and «Скасувати», both full width; the tablet and desktop
   dialog ends with «Скасувати» and «Приховати» as equal halves of the footer (owner 2026-12-06).
2. «Приховати» hides the row at once; the list closes the gap.
3. The foundation snackbar (owner R1): one line «Вакансію приховано» + «Скасувати», 6 s progress line, bottom
   centre on every width (above the tab bar on the phone, 16 px gutters), no icon, no timeout while focused or
   hovered. «Скасувати» calls `undo`.
4. ADMIN «Приховати для всіх» (suppress, studio-wide) asks to confirm with a grid (Вакансія, Компанія,
   Причина); buttons «Приховати для всіх» (destructive text) and «Не приховувати» (bold).

## 6. States (matrix)

| State          | Frame              | Notes                                                                    |
| -------------- | ------------------ | ------------------------------------------------------------------------ |
| Loading        | `loading-*`        | tabs, search, chips stay; 5 skeleton rows of the row grid                |
| Empty          | `empty-*`          | «Нових вакансій немає»                                                   |
| Filtered-empty | `filtered-empty-*` | «Нічого не знайдено» + «Скинути фільтри»; the filter chip is on          |
| Error          | `error-*`          | `role=alert`, «Спробувати ще раз»                                        |
| Offline        | `offline-*`        | banner above the tabs, cached rows                                       |
| Updates        | `updates-*`        | banner under the toolbar with «Показати»; the list never moves by itself |
| Load more      | `load-more-*`      | 2 skeleton rows at the end (keyset pagination unchanged)                 |
| No team (HR)   | `hr-no-team-*`     | «Вам не призначено жодної команди»; no tabs or toolbar                   |
| Success        | `hide-undo-*`      | snackbar with «Скасувати»                                                |

## 7. Role variants

`list`/`card`/`reasons` are ADMIN (studio wording, ADMIN menu); `hr`, `hr-card`, `hr-reasons` are HR (team
wording, no ADMIN menu, no «Приховати для всіх»); `hr-no-team` is HR only. No MANAGER frame (#1530 not merged).

## 8. Accessibility

- Tabs: `tablist`; filter options: `radiogroup` / `checkbox` chips; the filter chip `aria-haspopup="dialog"`.
- The match count has `aria-label` («Сеньйорів зі збігом: 3» / «Сеньйорів вашої команди зі збігом: 3»).
- Swipe has a non-gesture twin in «Дії» (WCAG 2.5.1); the revealed action is a real button.
- Snackbar `role=status`, error `role=alert`, suppress confirm `role=alertdialog`.
- Targets ≥ 44 px under 1024, ≥ 24 px on desktop (measured).

### Dialog footers (owner 2026-12-06)

Tablet and desktop: a dialog or confirm with two footer buttons splits the footer into two equal halves
(IBM Carbon): the secondary or dismiss action on the left, the primary on the right, labels centred, never
wrapped (both halves take the width of the longer label; a dialog too narrow for that is widened). One button keeps its natural width, right-aligned. The phone (bottom sheet) keeps the buttons stacked
full width, primary on top. The rule lives once in the foundation (`base.mjs`, split-footer rule); the render
also fails when any child of a dialog, sheet or popover sits outside the container's padding box
(`_foundation/assets/src/overlay-fit.mjs`).

## 9. Strings (`uk` / `en`)

| Key             | uk                                                                           | en                                                                     |
| --------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `title`         | Черга вакансій                                                               | Job queue                                                              |
| `tabNew`        | Нові                                                                         | New                                                                    |
| `tabSubmitted`  | Подані                                                                       | Submitted                                                              |
| `tabHidden`     | Приховані                                                                    | Hidden                                                                 |
| `tabsLabel`     | Розділ черги                                                                 | Queue section                                                          |
| `search`        | Назва або компанія                                                           | Title or company                                                       |
| `filters`       | Фільтри                                                                      | Filters                                                                |
| `sortNew`       | Спочатку нові                                                                | Newest first                                                           |
| `sortLabel`     | Сортування                                                                   | Sort                                                                   |
| `colVacancy`    | Вакансія                                                                     | Vacancy                                                                |
| `colLevel`      | Рівень                                                                       | Level                                                                  |
| `colMatch`      | Збіг                                                                         | Match                                                                  |
| `colSources`    | Джерела                                                                      | Sources                                                                |
| `colPublished`  | Опубліковано                                                                 | Published                                                              |
| `actions`       | Дії                                                                          | Actions                                                                |
| `matchTeam`     | Сеньйорів вашої команди зі збігом                                            | Seniors of your team with a match                                      |
| `matchStudio`   | Сеньйорів зі збігом                                                          | Seniors with a match                                                   |
| `triage`        | Потребує розгляду                                                            | Needs review                                                           |
| `triageReason`  | Роботодавця не вдалося підтвердити                                           | The employer could not be confirmed                                    |
| `submittedN`    | подано                                                                       | submitted                                                              |
| `hiddenBy`      | Приховано                                                                    | Hidden                                                                 |
| `hide`          | Приховати                                                                    | Hide                                                                   |
| `restore`       | Повернути                                                                    | Restore                                                                |
| `reasonTitle`   | Чому приховати?                                                              | Why hide it?                                                           |
| `reasonTeam`    | Буде приховано для вашої команди                                             | It will be hidden for your team                                        |
| `reasonStudio`  | Буде приховано для всієї студії                                              | It will be hidden for the whole studio                                 |
| `rNotRelevant`  | Нерелевантна                                                                 | Not relevant                                                           |
| `rSpam`         | Спам                                                                         | Spam                                                                   |
| `rDeadLink`     | Мертве посилання                                                             | Dead link                                                              |
| `cancel`        | Скасувати                                                                    | Cancel                                                                 |
| `hiddenToast`   | Вакансію приховано                                                           | Vacancy hidden                                                         |
| `emptyTitle`    | Нових вакансій немає                                                         | No new vacancies                                                       |
| `emptyText`     | Тут з’являються вакансії з джерел, які мають збіг зі стеком ваших сеньйорів. | Vacancies from the sources that match your seniors’ stack appear here. |
| `noMatchTitle`  | Нічого не знайдено                                                           | Nothing found                                                          |
| `noMatchText`   | Змініть пошук або скиньте фільтри.                                           | Change the search or reset the filters.                                |
| `resetFilters`  | Скинути фільтри                                                              | Reset filters                                                          |
| `errorTitle`    | Не вдалося завантажити чергу                                                 | Could not load the queue                                               |
| `errorText`     | Спробуйте ще раз.                                                            | Try again.                                                             |
| `retry`         | Спробувати ще раз                                                            | Try again                                                              |
| `noTeamTitle`   | Вам не призначено жодної команди                                             | You are not assigned to any team                                       |
| `noTeamText`    | Черга з’явиться, коли адміністратор додасть вас до команди.                  | The queue appears when an administrator adds you to a team.            |
| `loading`       | Завантажуємо чергу                                                           | Loading the queue                                                      |
| `updates`       | З’явилися оновлення                                                          | There are updates                                                      |
| `showUpdates`   | Показати                                                                     | Show                                                                   |
| `loadingMore`   | Завантажуємо ще                                                              | Loading more                                                           |
| `filtersTitle`  | Фільтри                                                                      | Filters                                                                |
| `fSource`       | Джерело                                                                      | Source                                                                 |
| `fMatchType`    | Тип збігу                                                                    | Match type                                                             |
| `mAny`          | Будь-який                                                                    | Any                                                                    |
| `mStack`        | Збіг стеку                                                                   | Stack match                                                            |
| `mTriage`       | Потребує розгляду                                                            | Needs review                                                           |
| `fSalary`       | Зарплата, мінімум на місяць                                                  | Salary, minimum per month                                              |
| `fSalaryPh`     | Будь-яка                                                                     | Any                                                                    |
| `fSourceStatus` | Статус на джерелі                                                            | Status at the source                                                   |
| `sOpen`         | Відкрита                                                                     | Open                                                                   |
| `sAll`          | Усі                                                                          | All                                                                    |
| `optional`      | (необов’язково)                                                              | (optional)                                                             |
| `apply`         | Застосувати                                                                  | Apply                                                                  |
| `filtersOn`     | Фільтри: 2                                                                   | Filters: 2                                                             |
| `cardBar`       | Вакансія                                                                     | Vacancy                                                                |
| `close`         | Закрити                                                                      | Close                                                                  |
| `kCompany`      | Компанія                                                                     | Company                                                                |
| `kSource`       | Джерело                                                                      | Source                                                                 |
| `kSalary`       | Зарплата                                                                     | Salary                                                                 |
| `kPublished`    | Опубліковано                                                                 | Published                                                              |
| `kLevel`        | Рівень                                                                       | Level                                                                  |
| `kAlso`         | Також на                                                                     | Also on                                                                |
| `secStack`      | Збіг стеку                                                                   | Stack match                                                            |
| `secSeniors`    | Сеньйори зі збігом                                                           | Seniors with a match                                                   |
| `secText`       | Опис                                                                         | Description                                                            |
| `readMore`      | Читати повністю                                                              | Read in full                                                           |
| `submit`        | Записати подачу                                                              | Record submission                                                      |
| `submitted`     | Подано                                                                       | Submitted                                                              |
| `stopListed`    | Компанія в стоп-листі                                                        | Company on the stop list                                               |
| `resume`        | Резюме під вакансію                                                          | Tailored résumé                                                        |
| `openSource`    | Відкрити на джерелі                                                          | Open at the source                                                     |
| `assignTeam`    | Призначити команді                                                           | Assign to a team                                                       |
| `hideAll`       | Приховати для всіх                                                           | Hide for everyone                                                      |
| `hideAllTitle`  | Приховати для всієї студії?                                                  | Hide for the whole studio?                                             |
| `hideAllText`   | Вакансія зникне з черги для всіх команд.                                     | The vacancy leaves the queue for every team.                           |
| `kVacancy`      | Вакансія                                                                     | Vacancy                                                                |
| `kReason`       | Причина                                                                      | Reason                                                                 |
| `keep`          | Не приховувати                                                               | Keep it                                                                |
| `offline`       | Немає з’єднання. Показуємо збережену чергу.                                  | No connection. Showing the saved queue.                                |

## 10. Frame index

20 variants × 5 widths = 100 frames in `assets/job-queue/`: `list`, `loading`, `empty`, `filtered-empty`,
`error`, `offline`, `updates`, `load-more`, `submitted`, `hidden`, `swipe`, `reasons`, `hide-undo`, `filters`,
`card`, `hide-all`, `hr`, `hr-card`, `hr-reasons`, `hr-no-team`. On desktop `swipe` shows the plain list (no
gesture there; the menu is the path).

## 11. Not redrawn here (kept from v1, restyled with the primitives)

`ExternalSubmissionDialog` (form sheet / panel), `BookmarkletInstallDialog`, `TailoredResumeEditDialog`, the
ADMIN source block, the «Призначити команді» picker. They become foundation sheets / panels with the form field
primitive; their copy is unchanged.

## 12. Open points (owner: money / RBAC / data)

- MANAGER: the API already admits MANAGER on read and per-item actions, the web route does not. When the
  MANAGER scope PRs land, decide whether the route opens for MANAGER. Recommendation: open it with the HR
  variant (team wording, no ADMIN menu), since the API scoping already matches.
- Undo window 8 s → 6 s (A1-3) touches no data; listed only because the current value is a deliberate
  constant. Recommendation: 6 s, the owner rule.

## 13. For the coder

- One layout mounted; the list query key stays as today (keyset), `select` per layout.
- Swipe: a pointer gesture on the row only on touch classes (< 1024); the row menu stays everywhere.
- Hiding is optimistic: remove the row, show the snackbar, roll back on error with a toast.
