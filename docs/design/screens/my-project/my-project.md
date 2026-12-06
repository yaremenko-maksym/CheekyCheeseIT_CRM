# Screen: My project and legend (CRM redesign v2, Task 5.2)

> Per-screen artifact (CRM redesign v2). Coder-ready spec on foundation v2 (`docs/design/foundation.md`,
> `docs/design/screens/_foundation/shell-v2.md`, `primitives-v2.md`). Headless agents rely only on this
> file and `assets/`. Frames: `assets/my-project/*.png`, rendered by `assets/src/render.mjs`.

| Field              | Value                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------- |
| Screen             | `my-project`                                                                           |
| Route / trigger    | `/project`, `/legend` (`apps/web/app/routes/_authenticated/project.tsx`, `legend.tsx`) |
| Roles              | `JUNIOR` only (`route-access.ts`); `/project` is the JUNIOR home (`ROLE_HOME`)         |
| Plan task          | Task 5.2: My project + legend, the JUNIOR surfaces; masking allowlist unchanged        |
| Status             | `captured`                                                                             |
| Last synced commit | `d8aafcb7e` (`origin/main`)                                                            |

## Assumptions

- A1-1. The masking allowlist is unchanged. The frames draw only what the API gives a JUNIOR today; no new
  field, no new request.
- A1-2. «Ставку не призначено» / «Ставку ще не змінювали» / «Виплат ще не було» keep today's meaning; only the
  filled state is drawn (the empty variants reuse the muted one-line pattern of «HR не призначений»).
- A1-3. «Персона не заповнена. Натисніть «Створити».» becomes «Персону ще не заповнено» with a «Заповнити»
  button in the section header: the hint no longer names a button by its label.
- A1-4. The event-log placeholder drops its «—» and «…»: «Що сталося? Наприклад, клієнт запитав про освіту.»
- A1-5. Saving the persona or the cover story saves at once with a snackbar and «Скасувати» (6 s): the save
  is `PUT /projects/:projectId/legend` (an upsert), so «Скасувати» puts the previous values back with the same
  call. The first persona save has no «Скасувати» (a plain success snackbar, `legend-saved-first`): there is no
  previous legend to put back, `fullName` is required (`min(1)`) and the legend has no DELETE endpoint. A log
  entry is append-only: `POST /projects/:projectId/legend/entries` has no edit or delete
  endpoint, so «Зберегти» in the entry form asks to confirm first («Додати запис до журналу?», the entry and
  its date as a label/value grid) and has no undo.

## 1. Current (from the code)

### 1.1 The masking allowlist (what a JUNIOR receives)

| Source                                      | Fields a JUNIOR gets                                                                                                                               | Masked (never drawn)                                                                |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `apps/api/src/projects/project-map.util.ts` | `name`, `companyName`, `domain`, `logoDocumentId` / `logoExternalUrl`, `startDate`, `seniorName` = legend persona full name, `seniorPresentedRole` | real `seniorId`, `dropId`, drop name, rate, currency, shares, members (empty array) |
| hr-contact endpoint                         | HR `displayName`, `telegram`, `phone`                                                                                                              | ids, roles, finance                                                                 |
| salary meta + `['transactions','salary']`   | the JUNIOR's own salary amount, change date, own payouts with status                                                                               | anybody else's money                                                                |
| `ProjectCredentialsSection`                 | label, login, the password on demand (show, copy, cooldown)                                                                                        | add, edit, delete (ADMIN / HR only)                                                 |

The generator's `FORBID` list (`kRate`, `kSeniorShare`, `kDropShare`, `tFinance`, `rDrop`, `pillDrop`,
`addMember`, `hTxns`, `hSplit`) is checked on every frame by `asserts.mjs`.

### 1.2 Blocks

- `/project`: sticky header «Мій проєкт», project picker («Вибір проєкту») when the JUNIOR is on more than one
  project, project card (logo, name, company, domain, start, status), «Контакт HR» («Ваш HR», or «HR не
  призначений»), «Сеньйор проєкту» (persona name and role) with «Відкрити легенду», «Моя зарплата» (amount
  «/ місяць», «Змінено …»), «Останні виплати» (Виплачено / Очікування), «Паролі проєкту». Empty: «Вас ще не
  додали до проєкту.»
- `/legend`: «Персона» (ПІБ, Дата народження, Адреса, Хобі; edit inline), «Кавер-сторі» (Посада для клієнта,
  Стек для клієнта, Бекстори; edit inline), «Журнал подій» (entries with author and date; «Додати запис»).
- Dual mount: none found in `project.tsx` / `legend.tsx`.

## 2. Design direction

A personal page, read top to bottom: who I am on this project (identity, project facts), who I talk to
(the persona senior, my HR), my money, my access. Sections are cards in one column; at 1440 they split
into «about the project» left and «mine» right. The legend is a dossier: two key/value cards and a dated log.

## 3. Layout per class

- Phone (< 640): tab screen, large title (h1), identity block (tile 56, project name, company), then cards.
  «Відкрити легенду» sits in the senior card header; edit actions sit in each legend card header (fixed
  place, never at the end of a long card).
- Tablet (640–1023): rail + one pane (max 680), the same cards.
- Desktop (≥ 1024): sidebar + header «Огляд › Мій проєкт»; one column (max 760) at 1024, two columns at 1440.
- Forms (persona, new log entry): sheet on the phone, side panel from 640 (400 / 420 modal / 480 non-modal).

## 4. Interaction

- Passwords: eye toggles the value in place (the row grows by nothing: the masked and the clear value share
  one line), copy shows the snackbar «Пароль скопійовано». The cooldown text «Доступно через {n}с» replaces
  the masked value while it runs.
- Payout rows: date | amount (tabular, right) | status pill, one track per column.
- Project picker (owner R9): with 2 to 4 projects a segmented control above the identity block (full width
  on the phone, fit-content from 640), a dropdown only above 4 projects, hidden with one project
  (`project-switch` draws two).

## 5. States (matrix)

| State         | Frame                                     | Notes                                                                                                                       |
| ------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| filled        | `view-project`, `legend`                  |                                                                                                                             |
| loading       | `project-loading`                         | skeleton cards the size of the real ones                                                                                    |
| none          | `project-none`                            | «Вас ще не додали до проєкту»                                                                                               |
| error         | `project-error`                           | `role="alert"`, «Повторити»                                                                                                 |
| offline       | `view-project-offline`                    | banner under the identity block; passwords unavailable                                                                      |
| picker        | `project-switch`                          | 2 to 4 projects: segmented control; above 4: dropdown                                                                       |
| copied        | `view-project-copied`                     | value shown, snackbar                                                                                                       |
| empty         | `legend-empty`                            | persona, cover story and log empty                                                                                          |
| forms         | `legend-persona-edit`, `legend-new-entry` |                                                                                                                             |
| entry confirm | `legend-entry-confirm`                    | confirm before an append-only entry; no undo                                                                                |
| first save    | `legend-saved-first`                      | plain success snackbar, no «Скасувати» (nothing to restore)                                                                 |
| saved         | `legend-saved`                            | the foundation snackbar (owner R1): one line «Персону збережено» + «Скасувати» (6 s), no icon, bottom centre, progress line |

## 6. Role variants

JUNIOR only. No other role reaches these routes; no MANAGER variant is needed.

## 7. Accessibility

- Password buttons carry the account name in their label («Показати пароль: Jira клієнта»).
- Pills are text. Money is tabular. One h1 per frame.
- Targets 44 px below 1024, 24 px from 1024.

### Dialog footers (owner 2026-12-06)

Tablet and desktop: a dialog or confirm with two footer buttons splits the footer into two equal halves
(IBM Carbon): the secondary or dismiss action on the left, the primary on the right, labels centred, never
wrapped (both halves take the width of the longer label; a dialog too narrow for that is widened). One button keeps its natural width, right-aligned. The phone (bottom sheet) keeps the buttons stacked
full width, primary on top. The rule lives once in the foundation (`base.mjs`, split-footer rule); the render
also fails when any child of a dialog, sheet or popover sits outside the container's padding box
(`_foundation/assets/src/overlay-fit.mjs`).

## 8. Strings (`uk` / `en`)

<!-- STRINGS -->

| Key                 | uk                                                                           | en                                                                          |
| ------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `title`             | Мій проєкт                                                                   | My project                                                                  |
| `legendTitle`       | Легенда                                                                      | Legend                                                                      |
| `pickLabel`         | Вибір проєкту                                                                | Choose a project                                                            |
| `hProject`          | Проєкт                                                                       | Project                                                                     |
| `kCompany`          | Компанія                                                                     | Company                                                                     |
| `kDomain`           | Домен                                                                        | Domain                                                                      |
| `kStart`            | Старт                                                                        | Start                                                                       |
| `kStatus`           | Статус                                                                       | Status                                                                      |
| `stActive`          | Активний                                                                     | Active                                                                      |
| `hSenior`           | Сеньйор проєкту                                                              | Project senior                                                              |
| `openLegend`        | Відкрити легенду                                                             | Open the legend                                                             |
| `hHr`               | Ваш HR                                                                       | Your HR                                                                     |
| `kTelegram`         | Telegram                                                                     | Telegram                                                                    |
| `kPhone`            | Телефон                                                                      | Phone                                                                       |
| `noHr`              | HR не призначений                                                            | No HR assigned                                                              |
| `hSalary`           | Моя зарплата                                                                 | My salary                                                                   |
| `perMonth`          | на місяць                                                                    | per month                                                                   |
| `changedOn`         | Змінено                                                                      | Changed on                                                                  |
| `hPayouts`          | Останні виплати                                                              | Recent payouts                                                              |
| `paid`              | Виплачено                                                                    | Paid                                                                        |
| `waiting`           | Очікує                                                                       | Pending                                                                     |
| `hPasswords`        | Паролі проєкту                                                               | Project passwords                                                           |
| `kLogin`            | Логін                                                                        | Login                                                                       |
| `show`              | Показати пароль                                                              | Show password                                                               |
| `copy`              | Копіювати пароль                                                             | Copy password                                                               |
| `copied`            | Пароль скопійовано                                                           | Password copied                                                             |
| `noPasswords`       | Немає збережених паролів                                                     | No saved passwords                                                          |
| `noneTitle`         | Вас ще не додали до проєкту                                                  | You are not on a project yet                                                |
| `noneText`          | Зв’яжіться з вашим HR, щоб він додав вас до проєкту.                         | Contact your HR to be added to a project.                                   |
| `loading`           | Завантаження проєкту                                                         | Loading the project                                                         |
| `errorTitle`        | Не вдалося завантажити проєкт                                                | Could not load the project                                                  |
| `errorText`         | Сервер не відповів. Нічого не змінено. Спробуйте ще раз.                     | The server did not respond. Nothing changed. Try again.                     |
| `retry`             | Повторити                                                                    | Retry                                                                       |
| `offline`           | Немає з’єднання. Показано останні завантажені дані. Паролі зараз недоступні. | No connection. Showing the data loaded last. Passwords are unavailable now. |
| `hPersona`          | Персона                                                                      | Persona                                                                     |
| `kFullName`         | ПІБ                                                                          | Full name                                                                   |
| `kBirth`            | Дата народження                                                              | Date of birth                                                               |
| `kAddress`          | Адреса                                                                       | Address                                                                     |
| `kHobby`            | Хобі                                                                         | Hobbies                                                                     |
| `hCover`            | Кавер-сторі                                                                  | Cover story                                                                 |
| `kRole`             | Посада для клієнта                                                           | Role for the client                                                         |
| `kStack`            | Стек для клієнта                                                             | Stack for the client                                                        |
| `kBackstory`        | Бекстори                                                                     | Backstory                                                                   |
| `readMore`          | Читати повністю                                                              | Read in full                                                                |
| `edit`              | Редагувати                                                                   | Edit                                                                        |
| `create`            | Заповнити                                                                    | Fill in                                                                     |
| `personaEmpty`      | Персону ще не заповнено                                                      | The persona is not filled in yet                                            |
| `coverEmpty`        | Кавер-сторі ще не заповнено                                                  | The cover story is not filled in yet                                        |
| `hLog`              | Журнал подій                                                                 | Event log                                                                   |
| `addEntry`          | Додати запис                                                                 | Add an entry                                                                |
| `logEmpty`          | Записів ще немає                                                             | No entries yet                                                              |
| `entryPh`           | Що сталося? Наприклад, клієнт запитав про освіту.                            | What happened? For example, the client asked about education.               |
| `kEntry`            | Запис                                                                        | Entry                                                                       |
| `kEventDate`        | Дата події, необов’язково                                                    | Event date, optional                                                        |
| `save`              | Зберегти                                                                     | Save                                                                        |
| `cancel`            | Скасувати                                                                    | Cancel                                                                      |
| `editPersona`       | Персона                                                                      | Persona                                                                     |
| `newEntry`          | Новий запис                                                                  | New entry                                                                   |
| `savedToast`        | Персону збережено                                                            | Persona saved                                                               |
| `entryConfirmTitle` | Додати запис до журналу?                                                     | Add the entry to the log?                                                   |
| `entryConfirmText`  | Змінити чи видалити запис потім не вийде.                                    | The entry cannot be edited or deleted afterwards.                           |
| `kDate`             | Дата                                                                         | Date                                                                        |
| `addSubmit`         | Додати                                                                       | Add                                                                         |

<!-- /STRINGS -->

## 9. Frame index

<!-- FRAMES -->

| Frame                  | Widths                    |
| ---------------------- | ------------------------- |
| `view-project`         | 320, 375, 768, 1024, 1440 |
| `project-loading`      | 320, 375, 768, 1024, 1440 |
| `project-none`         | 320, 375, 768, 1024, 1440 |
| `project-error`        | 320, 375, 768, 1024, 1440 |
| `view-project-offline` | 320, 375, 768, 1024, 1440 |
| `project-switch`       | 320, 375, 768, 1024, 1440 |
| `view-project-copied`  | 320, 375, 768, 1024, 1440 |
| `legend`               | 320, 375, 768, 1024, 1440 |
| `legend-empty`         | 320, 375, 768, 1024, 1440 |
| `legend-persona-edit`  | 320, 375, 768, 1024, 1440 |
| `legend-new-entry`     | 320, 375, 768, 1024, 1440 |
| `legend-entry-confirm` | 320, 375, 768, 1024, 1440 |
| `legend-saved-first`   | 320, 375, 768, 1024, 1440 |
| `legend-saved`         | 320, 375, 768, 1024, 1440 |

Files: `assets/my-project/<frame>-<width>.png` (70 frames).

<!-- /FRAMES -->

## 10. Checks

`node assets/src/render.mjs`: `measure`, `contrast`, `strings`, `asserts` (as in `projects`); `asserts`
also proves no finance or real-identity key renders (§1.1).

## 11. Open questions for the owner (money / RBAC / data)

- None new. The allowlist is unchanged by design. Note: the JUNIOR sees their own salary and payouts today;
  drawn as today.
