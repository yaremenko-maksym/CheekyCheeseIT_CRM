# Screen: Vacancies (CRM redesign v2, Task 6.1)

> Per-screen artifact (CRM redesign v2). Coder-ready spec on foundation v2 (`docs/design/foundation.md`,
> `docs/design/screens/_foundation/shell-v2.md`, `primitives-v2.md`). Headless agents rely only on this
> file and `assets/`. Frames: `assets/vacancies/*.png`, rendered by `assets/src/render.mjs`.

| Field              | Value                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------ |
| Screen             | `vacancies`                                                                                |
| Route / trigger    | `/vacancies` (`vacancies/index.tsx`), `/vacancies/$vacancyId` (`vacancies/$vacancyId.tsx`) |
| Roles              | `ADMIN`, `HR` (`route-access.ts`, API `@Roles('ADMIN', 'HR')`); `MANAGER` default-deny     |
| Plan task          | Task 6.1: vacancies list and vacancy detail                                                |
| Status             | `captured`                                                                                 |
| Last synced commit | `origin/main` at branch creation of `docs/design-w6-recruiting`                            |

## Assumptions

A1 decisions taken by the designer (reversible within one PR), recorded for the PR body:

- A1-1. The card grid (`VacancyCard`, two columns on `lg`) becomes one list on phone and tablet and one table on
  desktop. Reason: the card grid cannot keep one column track (owner rule «one grid»).
- A1-2. The detail page drops the inline edit form. The `Деталі` tab is a read view (label/value grid);
  «Редагувати» opens the same form as «Нова вакансія» (the `VacancySheet` fields, already shared through
  `VacancyFormFields`). The form keeps its explicit «Зберегти»: it is a multi-field draft, not a single edit.
- A1-3. «Закрити вакансію» and «Відновити» save at once with a snackbar and «Скасувати» (6 s): each has an
  inverse transition (PUBLISHED → CLOSED, CLOSED → PUBLISHED). «Опублікувати» asks to confirm first and has no
  undo: `VALID_TRANSITIONS` has no PUBLISHED → DRAFT, so an undo would answer 409 with the vacancy public.
- A1-4. The phone status filter shortens nothing. Today the phone shows «Опубл.», «Черн.», «Закр.»; v2 uses one
  scrollable chip row with full labels and a separate count, so the labels never change per class.
- A1-5. The application status (Новий / Переглянуто / Відмова) moves from the row's Select into the application
  sheet as a segmented control. The row shows the status as a pill on one track edge.
- A1-6. The desktop table shows «+N» next to the applications count when new applications exist (the count of
  `NEW`), using data the list already has per vacancy only if the API returns it. If it does not, the «+N»
  is dropped; no new field is requested (Global Constraints: no new business data).
- A1-7. Cover letters are clamped with a fade (no «…» glyph) and «Читати повністю» opens the full text.

## 1. Current (from the code)

### 1.1 Blocks

- **List** (`vacancies/index.tsx`): `PageHeader` without a title (the nav names the page), «Створити вакансію»
  button (phone: «Створити»), a `SegmentedToggle` status filter in two dual-mounted copies (`sm:hidden` with
  short labels, `hidden sm:grid` with full labels), then a grid of `VacancyCard`.
- **Card** (`VacancyCard.tsx`): title, domain, seniority, location, salary, status, applications count;
  actions «Опублікувати» (draft), «Відгуки», «Відновити» (closed), «Редагувати вакансію» (icon), a «Ще дії»
  menu with «Закрити вакансію» and «Видалити» (AlertDialog «Видалити вакансію?»).
- **Create / edit** (`VacancySheet.tsx`): a Sheet with `VacancyFormFields`, `VacancySalaryFields`,
  `VacancyTranslationFields`, `VacancySeoFields`.
- **Detail** (`vacancies/$vacancyId.tsx`): back link «Всі вакансії», title, status, «На сайті», «Закрити
  вакансію» / «Відновити»; `AnimatedTabs` «Деталі» / «Відгуки · N». Деталі = inline form («Загальна
  інформація», translations tabs, SEO), side cards «Статус» (with «Опублікувати»), «Статистика»
  («Відгуків», «Створено»), «Небезпечна зона» (delete). Відгуки = a second dual-mounted status filter and
  `CandidateCard` list.
- **Application** (`CandidateCard.tsx`): name, contacts, «Супровідний лист», «Перегляд» (resume preview dialog),
  «Завантажити резюме», «Резюме видалено (минув термін зберігання)», status Select, «Видалити відгук»
  (AlertDialog).
- **Empty**: «Поки немає вакансій» with «Створити першу вакансію»; filtered: «Немає вакансій із таким статусом».
- Loading: header skeletons plus two card skeletons. No error state is drawn today (the query error falls
  through to the empty state).

### 1.2 RBAC (API guards and the web constants)

| Action                                        | ADMIN | HR  | Others |
| --------------------------------------------- | ----- | --- | ------ |
| See list, detail, applications                | yes   | yes | no     |
| Create, edit, publish, close, restore, delete | yes   | yes | no     |
| Change application status, delete application | yes   | yes | no     |
| Resume preview / download                     | yes   | yes | no     |

`ADMIN` and `HR` see the same screen; there is no masked key (`forbid: []`). `MANAGER`: default-deny today;
when its scope PR lands, this screen needs a decision (see §12).

## 2. Design direction

A recruiting desk, not a job board. The list reads like a ledger of openings: one row per vacancy, the
applications count in a fixed right column, the status pill on one track edge. The detail is a working page:
title left-aligned, actions in a fixed row under it, then the two tabs. Brand yellow marks only the primary
action, the selected filter and new applications.

## 3. Layout per class

### 3.1 Phone (< 640): `list-320`, `list-375`, `detail-*`, `applications-*`

- Tab screen of the foundation (`tabScreen`): large title «Вакансії» (the page h1), no search (a short list),
  the FAB «+» = «Нова вакансія».
- Status chips: one row, `overflow-x: auto`, chips 44 px high, label plus muted count. The selected chip is the
  foundation `chip.on`.
- Row (ListRow, grid `40px | 1fr | 52px | 44px`): domain tile, title (wraps, never clipped), applications count
  in the 52 px track (users icon plus number), the «Дії» menu. Line 2: level, location, salary (wrap as a
  group) and the status pill pinned to the right edge of the same track in every row. The whole row is the
  link (stretched link, 44 px hit), the menu sits above it.
- Detail is a pushed screen: back chevron, centred bar title «Вакансія», tab bar kept. Under the bar: the
  vacancy title (h1, wraps), the status pill with domain and salary, then the action row: «Редагувати» (grows),
  «На сайті» (icon button, label in `aria-label`), «Дії» (menu: Опублікувати / Закрити вакансію / Відновити
  by status, Видалити вакансію). Then the segmented tabs «Деталі» / «Відгуки N».
- Application row: initials avatar, the name across both tracks (wraps), line 2 the received date and the
  status pill.

### 3.2 Tablet (640–1023): `*-768`

Rail plus one pane (max 640). List and detail as on the phone. The detail pane header is a back button with
«Вакансії». Sheets become the 400 px side panel with a scrim.

### 3.3 Desktop (≥ 1024): `*-1024`, `*-1440`

- Header: breadcrumb «Найм > Вакансії» (the h1 on the list), the bell, the primary «Нова вакансія».
- List: segmented filter, then a table in a card: Вакансія (icon, title link, line 2 «level, employment,
  location») | Зарплата 150 | Відгуки 96 | Опубліковано 116 (≥ 1440 only) | Статус 132 | Дії 48.
- Detail: breadcrumb «Найм > Вакансії > Вакансія», the title block (h1) with labelled actions, the tabs,
  then the read view (max 760) or the applications table: Кандидат (name plus email) | Отримано 112 |
  Резюме 104 | Статус 132 | Дії 48.
- Panels: 420 modal with scrim at 1024–1439; 480 non-modal beside the table at ≥ 1440 (the selected row keeps
  the yellow inset edge).

## 4. Detail read view (`Деталі`)

Sections, each a `t-over` heading:

- «Основне»: label/value grid (one key track): Напрям, Рівень, Зайнятість, Локація, Зарплата, Опубліковано,
  Відгуків.
- «Опис»: the Markdown description rendered, clamped to five lines with a fade, «Читати повністю» expands
  in place.
- «Переклади»: one row per site language with «Готово» (pill) or «Немає перекладу».
- «Видалити вакансію»: a ghost destructive button at the end (the old «Небезпечна зона» card).

SEO fields live only in the form («Переклади та SEO» disclosure row).

## 5. Form (`Нова вакансія` / `Редагування`)

Phone: large sheet, «Скасувати» leading, title centred, primary «Створити чернетку» / «Зберегти» at the bottom.
Tablet and desktop: side panel with «Скасувати» + primary in the footer. Fields in order: Назва, Напрям
(picker), Рівень (segmented Senior / Lead), Зайнятість (picker), Локація, Зарплата на місяць (необов’язково):
від, до, currency pill, Опис (textarea, hint «Підтримує Markdown»), «Переклади та SEO» (pushes the
translations and SEO step). Every field keeps the reserved 18 px hint slot (foundation OD-4). A new vacancy is
always created as a draft.

## 6. Application (`Відгук`)

Phone sheet / side panel: name (heading), status segmented control (saves at once, snackbar with
«Скасувати»), contacts grid (Email, Telegram, LinkedIn, GitHub, Отримано), «Супровідний лист» (clamped, fade,
«Читати повністю»), «Резюме» with «Переглянути» and «Скачати» (equal widths). A purged resume replaces the two
buttons with «Файл видалено: минув термін зберігання 180 днів.». «Видалити відгук» sits in the footer and
asks to confirm with a label/value grid (Кандидат, Отримано, Резюме), the same pattern as §7.

## 7. Confirm and snackbar

- «Видалити вакансію?»: phone action sheet, tablet/desktop dialog 440. Text «Вакансію буде видалено
  назавжди. Цю дію не можна скасувати.» plus the grid Вакансія / Статус / Відгуків. Buttons «Видалити»
  (destructive text) and «Скасувати» (bold).
- «Опублікувати вакансію?» (`publish-confirm-*`): phone action sheet, tablet/desktop dialog 440. Text «Вона
  зʼявиться на сайті. Повернути її в чернетку не вийде, її можна лише закрити.» plus the grid Вакансія / Було
  (Чернетка) / Стане (Опублікована). Buttons «Опублікувати» (primary) and «Скасувати». No snackbar undo after.
- «Вакансію закрито» + «Скасувати», 6 s progress line (owner R1: the foundation snackbar, one line, no icon, bottom centre on every width with 16 px gutters, above the tab bar on the phone; the FAB moves up above it; no timeout while focused or hovered). «Вона зникла із сайту» is no longer shown (two lines at most). Never pushes content.

## 8. States (matrix)

| State          | Phone / tablet                                        | Desktop                 | Frame                  |
| -------------- | ----------------------------------------------------- | ----------------------- | ---------------------- |
| Loading        | chips stay, 5 skeleton rows of the row's exact grid   | 5 skeleton table rows   | `loading-*`            |
| Empty          | chips with zero counts, «Поки немає вакансій», action | same in the card        | `empty-*`              |
| Filtered-empty | «Немає закритих вакансій», «Показати всі»             | same                    | `filtered-empty-*`     |
| Error          | `role=alert` block, «Спробувати ще раз» (new)         | same                    | `error-*`              |
| Offline        | banner under the title, cached list                   | banner above the filter | `offline-*`            |
| Apps empty     | «Поки немає відгуків», «На сайті»                     | same                    | `applications-empty-*` |
| Success        | snackbar (close / restore)                            | same                    | `close-undo-*`         |

The filter, the title block and the tabs never move between states (nothing jumps).

## 9. Role variants

`ADMIN` and `HR` are identical (§1.2). `hr-*` frames prove the HR navigation (HR tab set and sidebar) around
the same content. No MANAGER frame (#1530 not merged).

## 10. Accessibility

- The filter is a `radiogroup` (one choice); the detail tabs are a `tablist`.
- Row: the title is the link; the menu button has `aria-label="Дії: <title>"`; the count has
  `aria-label="Відгуків: N"`.
- «На сайті» as an icon button keeps its label in `aria-label`; it opens a new tab.
- Touch targets ≥ 44 px under 1024, ≥ 24 px on desktop (measured, §11).
- Snackbar `role=status`; error `role=alert`; confirm `role=alertdialog`.

### Dialog footers (owner 2026-12-06)

Tablet and desktop: a dialog or confirm with two footer buttons splits the footer into two equal halves
(IBM Carbon): the secondary or dismiss action on the left, the primary on the right, labels centred, never
wrapped (both halves take the width of the longer label; a dialog too narrow for that is widened). One button keeps its natural width, right-aligned. The phone (bottom sheet) keeps the buttons stacked
full width, primary on top. The rule lives once in the foundation (`base.mjs`, split-footer rule); the render
also fails when any child of a dialog, sheet or popover sits outside the container's padding box
(`_foundation/assets/src/overlay-fit.mjs`).

## 11. Strings (`uk` / `en`)

Every visible string of the frames; the checker (`strings.mjs`) compares this table with the generator.

| Key               | uk                                                                                      | en                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `title`           | Вакансії                                                                                | Vacancies                                                                              |
| `add`             | Нова вакансія                                                                           | New vacancy                                                                            |
| `fAll`            | Усі                                                                                     | All                                                                                    |
| `fPublished`      | Опубліковані                                                                            | Published                                                                              |
| `fDraft`          | Чернетки                                                                                | Drafts                                                                                 |
| `fClosed`         | Закриті                                                                                 | Closed                                                                                 |
| `filterLabel`     | Статус вакансії                                                                         | Vacancy status                                                                         |
| `stPublished`     | Опублікована                                                                            | Published                                                                              |
| `stDraft`         | Чернетка                                                                                | Draft                                                                                  |
| `stClosed`        | Закрита                                                                                 | Closed                                                                                 |
| `colVacancy`      | Вакансія                                                                                | Vacancy                                                                                |
| `colSalary`       | Зарплата                                                                                | Salary                                                                                 |
| `colApps`         | Відгуки                                                                                 | Applications                                                                           |
| `colPublished`    | Опубліковано                                                                            | Published on                                                                           |
| `colStatus`       | Статус                                                                                  | Status                                                                                 |
| `actions`         | Дії                                                                                     | Actions                                                                                |
| `appsCount`       | Відгуків                                                                                | Applications                                                                           |
| `emptyTitle`      | Поки немає вакансій                                                                     | No vacancies yet                                                                       |
| `emptyText`       | Створіть першу вакансію. Після публікації вона з’явиться на сайті в розділі «Вакансії». | Create the first vacancy. Once published, it appears on the website under «Vacancies». |
| `emptyAction`     | Створити вакансію                                                                       | Create vacancy                                                                         |
| `noMatchTitle`    | Немає закритих вакансій                                                                 | No closed vacancies                                                                    |
| `noMatchText`     | Закрита вакансія зникає із сайту, але зберігає відгуки.                                 | A closed vacancy leaves the website but keeps its applications.                        |
| `showAll`         | Показати всі                                                                            | Show all                                                                               |
| `errorTitle`      | Не вдалося завантажити вакансії                                                         | Could not load vacancies                                                               |
| `errorText`       | Перевірте з’єднання та спробуйте ще раз.                                                | Check the connection and try again.                                                    |
| `retry`           | Спробувати ще раз                                                                       | Try again                                                                              |
| `loading`         | Завантаження вакансій                                                                   | Loading vacancies                                                                      |
| `back`            | Вакансії                                                                                | Vacancies                                                                              |
| `detailBar`       | Вакансія                                                                                | Vacancy                                                                                |
| `tabDetails`      | Деталі                                                                                  | Details                                                                                |
| `tabApps`         | Відгуки                                                                                 | Applications                                                                           |
| `onSite`          | На сайті                                                                                | On the website                                                                         |
| `edit`            | Редагувати                                                                              | Edit                                                                                   |
| `publish`         | Опублікувати                                                                            | Publish                                                                                |
| `close`           | Закрити вакансію                                                                        | Close vacancy                                                                          |
| `restore`         | Відновити                                                                               | Restore                                                                                |
| `secMain`         | Основне                                                                                 | Main                                                                                   |
| `secText`         | Опис                                                                                    | Description                                                                            |
| `secLang`         | Переклади                                                                               | Translations                                                                           |
| `kDomain`         | Напрям                                                                                  | Domain                                                                                 |
| `kLevel`          | Рівень                                                                                  | Level                                                                                  |
| `kEmployment`     | Зайнятість                                                                              | Employment                                                                             |
| `kLocation`       | Локація                                                                                 | Location                                                                               |
| `kSalary`         | Зарплата                                                                                | Salary                                                                                 |
| `kPublished`      | Опубліковано                                                                            | Published on                                                                           |
| `kCreated`        | Створено                                                                                | Created                                                                                |
| `kApps`           | Відгуків                                                                                | Applications                                                                           |
| `readMore`        | Читати повністю                                                                         | Read in full                                                                           |
| `langEn`          | Англійська                                                                              | English                                                                                |
| `langUk`          | Українська                                                                              | Ukrainian                                                                              |
| `trReady`         | Готово                                                                                  | Ready                                                                                  |
| `trNone`          | Немає перекладу                                                                         | No translation                                                                         |
| `dangerDelete`    | Видалити вакансію                                                                       | Delete vacancy                                                                         |
| `aAll`            | Усі                                                                                     | All                                                                                    |
| `aNew`            | Нові                                                                                    | New                                                                                    |
| `aViewed`         | Переглянуті                                                                             | Viewed                                                                                 |
| `aRejected`       | Відмова                                                                                 | Rejected                                                                               |
| `appsFilterLabel` | Статус відгуку                                                                          | Application status                                                                     |
| `stNew`           | Новий                                                                                   | New                                                                                    |
| `stViewed`        | Переглянуто                                                                             | Viewed                                                                                 |
| `stRejected`      | Відмова                                                                                 | Rejected                                                                               |
| `colCandidate`    | Кандидат                                                                                | Candidate                                                                              |
| `colReceived`     | Отримано                                                                                | Received                                                                               |
| `colResume`       | Резюме                                                                                  | Résumé                                                                                 |
| `resumeYes`       | PDF                                                                                     | PDF                                                                                    |
| `resumeGone`      | Видалено                                                                                | Removed                                                                                |
| `appsEmptyTitle`  | Поки немає відгуків                                                                     | No applications yet                                                                    |
| `appsEmptyText`   | Відгуки з’являються тут, коли кандидат надсилає форму на сайті.                         | Applications appear here when a candidate sends the form on the website.               |
| `appBar`          | Відгук                                                                                  | Application                                                                            |
| `kEmail`          | Email                                                                                   | Email                                                                                  |
| `kTelegram`       | Telegram                                                                                | Telegram                                                                               |
| `kLinkedin`       | LinkedIn                                                                                | LinkedIn                                                                               |
| `kGithub`         | GitHub                                                                                  | GitHub                                                                                 |
| `kReceived`       | Отримано                                                                                | Received                                                                               |
| `kStatus`         | Статус                                                                                  | Status                                                                                 |
| `cover`           | Супровідний лист                                                                        | Cover letter                                                                           |
| `resume`          | Резюме                                                                                  | Résumé                                                                                 |
| `view`            | Переглянути                                                                             | View                                                                                   |
| `download`        | Скачати                                                                                 | Download                                                                               |
| `resumeExpired`   | Файл видалено: минув термін зберігання 180 днів.                                        | File removed: the 180-day retention period has passed.                                 |
| `deleteApp`       | Видалити відгук                                                                         | Delete application                                                                     |
| `formNew`         | Нова вакансія                                                                           | New vacancy                                                                            |
| `formEdit`        | Редагування                                                                             | Editing                                                                                |
| `fTitle`          | Назва                                                                                   | Title                                                                                  |
| `fTitlePh`        | Наприклад, Senior Go Engineer                                                           | For example, Senior Go Engineer                                                        |
| `fDomain`         | Напрям                                                                                  | Domain                                                                                 |
| `fLevel`          | Рівень                                                                                  | Level                                                                                  |
| `fEmployment`     | Зайнятість                                                                              | Employment                                                                             |
| `fLocation`       | Локація                                                                                 | Location                                                                               |
| `fSalary`         | Зарплата на місяць                                                                      | Salary per month                                                                       |
| `fSalaryFrom`     | від                                                                                     | from                                                                                   |
| `fSalaryTo`       | до                                                                                      | to                                                                                     |
| `fText`           | Опис                                                                                    | Description                                                                            |
| `fTextHint`       | Підтримує Markdown                                                                      | Markdown supported                                                                     |
| `fMore`           | Переклади та SEO                                                                        | Translations and SEO                                                                   |
| `optional`        | (необов’язково)                                                                         | (optional)                                                                             |
| `lvSenior`        | Senior                                                                                  | Senior                                                                                 |
| `lvLead`          | Lead                                                                                    | Lead                                                                                   |
| `createDraft`     | Створити чернетку                                                                       | Create draft                                                                           |
| `save`            | Зберегти                                                                                | Save                                                                                   |
| `cancel`          | Скасувати                                                                               | Cancel                                                                                 |
| `closedToast`     | Вакансію закрито                                                                        | Vacancy closed                                                                         |
| `closedSub`       | Вона зникла із сайту                                                                    | It is off the website                                                                  |
| `delTitle`        | Видалити вакансію?                                                                      | Delete vacancy?                                                                        |
| `delText`         | Вакансію буде видалено назавжди. Цю дію не можна скасувати.                             | The vacancy will be deleted for good. This cannot be undone.                           |
| `delVacancy`      | Вакансія                                                                                | Vacancy                                                                                |
| `pubTitle`        | Опублікувати вакансію?                                                                  | Publish the vacancy?                                                                   |
| `pubText`         | Вона зʼявиться на сайті. Повернути її в чернетку не вийде, її можна лише закрити.       | It appears on the website. It cannot go back to a draft; it can only be closed.        |
| `pubWas`          | Було                                                                                    | Was                                                                                    |
| `pubBecomes`      | Стане                                                                                   | Becomes                                                                                |
| `delStatus`       | Статус                                                                                  | Status                                                                                 |
| `delApps`         | Відгуків                                                                                | Applications                                                                           |
| `delete`          | Видалити                                                                                | Delete                                                                                 |
| `offline`         | Немає з’єднання. Показуємо збережений список.                                           | No connection. Showing the saved list.                                                 |

## 12. Frame index

16 variants × 5 widths (320, 375, 768, 1024, 1440) = 80 frames in `assets/vacancies/`:
`list`, `loading`, `empty`, `filtered-empty`, `error`, `offline`, `create`, `hr`, `detail`, `edit`,
`close-undo`, `publish-confirm`, `delete-confirm`, `applications`, `applications-empty`, `application`.

Checks (`node assets/src/render.mjs`): measure (overflow, off-grid rows, targets, wrapped controls, centred
phone title), contrast, strings (table, unmapped copy, «·» «—» «…» over the whole page), asserts (one h1,
stable bars per width).

## 13. Open points (owner: money / RBAC / data)

- MANAGER: when the MANAGER scope PRs land, decide whether MANAGER sees vacancies. Recommendation: no
  (recruiting stays ADMIN and HR; the job queue already lists MANAGER on the API, this screen does not).
- «+N» new applications on the list (A1-6) needs a per-vacancy `NEW` count. Recommendation: drop «+N» unless
  the list endpoint already returns it; do not add a field for it.

## 14. For the coder

- One layout mounted per class; the dual-mounted `SegmentedToggle` pairs go away (one filter component, one
  query key `['vacancies']`, `select` per layout).
- Reuse `VacancyFormFields`, `VacancySalaryFields`, `VacancyTranslationFields`, `VacancySeoFields` in the
  form sheet/panel; do not duplicate field JSX.
- Close and restore: optimistic, snackbar with «Скасувати» calls the inverse PATCH within 6 s. Publish: confirm
  first, then PATCH; no undo (no PUBLISHED → DRAFT transition).
- New strings go through Lingui (`uk` + `en`).
