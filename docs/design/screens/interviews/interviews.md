# Screen: Interviews (CRM redesign v2, Task 6.3)

> Per-screen artifact (CRM redesign v2). Coder-ready spec on foundation v2 (`docs/design/foundation.md`,
> `docs/design/screens/_foundation/shell-v2.md`, `primitives-v2.md`). Headless agents rely only on this
> file and `assets/`. Frames: `assets/interviews/*.png`, rendered by `assets/src/render.mjs`. This file
> replaces the October design (`kanban.md` and its PNGs), which predated foundation v2.

| Field              | Value                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------- |
| Screen             | `interviews`                                                                                 |
| Route / trigger    | `/interviews` (`interviews/index.tsx`), `/interviews/unmatched` (`interviews/unmatched.tsx`) |
| Roles              | `ADMIN`, `SENIOR`, `HR`, `MANAGER` (`route-access.ts`); unmatched recordings: `ADMIN`        |
| Plan task          | Task 6.3: status-segmented list on the phone; the board stays on desktop                     |
| Status             | `captured`                                                                                   |
| Last synced commit | `origin/main` at branch creation of `docs/design-w6-recruiting`                              |

## Assumptions

A1 decisions taken by the designer (reversible within one PR), recorded for the PR body:

- A1-1. Phone and tablet show one stage at a time: a scrollable chip row of the nine stages (label plus count),
  the list below shows the interviews of the selected stage. The default stage is the first non-empty active
  stage. Desktop keeps the board (nine columns, horizontal scroll inside the board, never the page).
- A1-2. Moving an interview on phone and tablet goes through «Дії > Перемістити» (a stage list sheet / dialog);
  drag and drop stays desktop only. A move saves at once with a snackbar «Перенесено на стадію «Технічна»» and
  «Скасувати» (6 s) (owner R1: the foundation snackbar, one line, no icon, bottom centre on every width with 16 px gutters, above the tab bar on the phone; the FAB moves up above it; no timeout while focused or hovered). Today the board saves on drop with a toast and no undo. The first move to «Найнято»
  (the card has no linked project) is the exception: it opens the project form first and has no undo (§5), because
  it creates other records.
- A1-3. The detail sheet becomes a read view with a «Стадія» row that opens the same stage list, a primary
  «Приєднатися до дзвінка» (when `callUrl` exists) and «Редагувати» (opens today's edit form). The unsaved
  changes dialog («Незбережені зміни») stays with the form.
- A1-4. The card shows company, senior (ADMIN, HR, MANAGER), HR, the date, and «Дзвінок» when a call link exists.
- A1-5. The unmatched page is a pushed screen on the phone and a breadcrumb page on desktop; the action
  «Прив’язати» sits under the row content so a long meeting title never shares its line with a button.

## 1. Current (from the code)

### 1.1 Blocks

- **Board** (`interviews/index.tsx`, `KanbanColumn`): nine stage columns (`interviewStageSchema`: SUBMITTED,
  HR_SCREEN, ENGLISH_CHECK, TECH_INTERVIEW, FINAL_INTERVIEW, CLIENT_INTERVIEW, OFFER_RECEIVED, HIRED,
  REJECTED; labels in `interviews/constants.ts`), drag and drop (`DndContext`, `DragOverlay`), a card per
  interview (company, HR, call link, vacancy link).
- **Header**: senior selector (ADMIN with seniors, HR, MANAGER), «Профіль», «Нова співбесіда», ADMIN «Неприв'язані
  записи».
- **Dialogs**: `InterviewDetailSheet` (Основне, Компанія, Вакансія, Дзвінок, Стадія, Домен, Стек технологій, Тип
  оплати, Розмір команди, Бенефіти, Корпоративна техніка, Перегляд зарплати, Нотатки сеньйора, Загальні
  нотатки; «Зберегти»; «Видалити співбесіду?»), `CreateInterviewDialog`, `CreateProjectFromHiredDialog`
  («Створити проєкт — {senior}»), `LinkRecordingDialog`, `RecordingDetailDialog`, `RejoinTeamDialog`.
- **Move to HIRED** (`interviews.service.ts` `move()`, BIZ-07, `project-interview-seed.service.ts`): for any
  role that may move, the move to HIRED carries the project (name, client, rate) and creates it as a DRAFT with
  a senior approval in the same transaction. The rate is required and is never saved as 0 (owner,
  2026-12-27); a first hire without the project is refused. A card that already has `created_project_id`
  creates nothing new.
- **Teamless SENIOR**: «У вас немає активної команди» + «Створити або обрати команду».
- **Unmatched** (`unmatched.tsx`, ADMIN): lead text, recording rows with transcript and analysis status,
  «Можливий збіг» / «Збіг не знайдено», «Прив'язати»; empty «Неприв'язаних записів немає»; error with
  «Повторити».

### 1.2 RBAC (API guards and the web constants)

| Action                                                      | ADMIN       | HR          | SENIOR              | MANAGER          |
| ----------------------------------------------------------- | ----------- | ----------- | ------------------- | ---------------- |
| See the board                                               | all seniors | all seniors | own interviews only | seniors in scope |
| Senior selector, «Профіль»                                  | yes         | yes         | no                  | yes              |
| Create, edit, move (incl. terminal)                         | yes         | yes         | yes                 | where `canWrite` |
| Drag on desktop                                             | yes         | yes         | no (menu only)      | where `canWrite` |
| Delete                                                      | yes         | yes         | no                  | no               |
| Move to «Найнято» (creates a draft project and an approval) | yes         | yes         | yes                 | where `canWrite` |
| Team pickers (HR, juniors) in the project form of a hire    | yes         | yes         | no                  | yes              |
| Unmatched recordings                                        | yes         | no          | no                  | no               |

Masked keys (checked): HR never renders `unmatched`; SENIOR never renders `unmatched`, `seniorAll`, `profile`,
`delete`, `kSenior`; the teamless SENIOR also never renders `add`.

## 2. Design direction

A pipeline seen through one stage at a time on small screens, and as a whole on large ones. The stage is the
filter, so the rows stay calm: company first, people second, the date on the right track, the call as the only
yellow accent.

## 3. Layout per class

### 3.1 Phone (< 640)

- Tab screen, large title «Співбесіди» (h1), FAB «+» = «Нова співбесіда» (not for a teamless SENIOR).
- ADMIN / HR / MANAGER: a chip row «Сеньйор: усі» (listbox) and ADMIN «Неприв’язані записи 3» (link).
- Stage chips: one scrollable row of nine chips, 44 px, the selected one yellow-subtle.
- Row grid `40px | 1fr | 96px | 44px` (`36 | 1fr | 88 | 44` under 360): company initial tile, company
  (wraps), date and time on the right track, «Дії». Line 2: senior and HR as a wrapping group, «Дзвінок» on
  the right edge of the same track in every row.

### 3.2 Tablet (640–1023)

Rail + one pane (max 640) with the phone layout. The detail and the form are the 400 px side panel; the stage
list, the delete confirm and the project form of a hire are centred dialogs.

### 3.3 Desktop (≥ 1024)

Header breadcrumb «Робота > Співбесіди» (h1), bell, primary «Нова співбесіда». A toolbar row: senior selector
and «Профіль» left, ADMIN «Неприв’язані записи 3» right. The board: nine 236 px columns (header label + count),
cards stacked, the board scrolls horizontally inside its region. The detail opens as a 420 modal panel at
1024–1439 and a 480 non-modal panel at ≥ 1440 (the selected card keeps the yellow inset edge).

## 4. Detail

Heading = company (h2, wraps). Action row: «Приєднатися до дзвінка» (primary, grows; hidden without
`callUrl`), «Редагувати». Grid: Стадія (button, opens the stage list), Сеньйор (ADMIN, HR, MANAGER), HR, Вакансія
(«Відкрити вакансію» link), Домен, Стек технологій, Тип оплати, Розмір команди, Створено. «Нотатки сеньйора»
(fade clamp, «Читати повністю»). Footer: «Видалити співбесіду» (ADMIN, HR) → confirm with the grid Компанія /
Сеньйор / Стадія.

## 5. Stage move and «Найнято»

- Stage list: nine rows, the current one marked «зараз» with a check. Picking another stage moves at once
  and shows the snackbar, except the first move to «Найнято» (no linked project yet).
- Picking «Найнято» for a card with no linked project (`createdProjectId` is null; any role, menu or desktop
  drop) first opens the project form (`CreateProjectFromHiredDialog`; it replaces the plain confirm drawn in
  `hired-confirm-*`, owner 2026-12-27). «Створити проєкт» sends the one move that carries the project;
  «Скасувати» returns the card to its stage and nothing is sent. The domain starts from the card's note. A
  SENIOR gets no team pickers: a SENIOR cannot list users, so ADMIN, MANAGER or HR adds the members. No snackbar undo after the move: reverting the stage would leave the
  project and the approval behind.
- A card that already has a linked project (`createdProjectId` set, e.g. HIRED → REJECTED → HIRED): `move()`
  creates nothing (BIZ-07 is idempotent), so «Найнято» is an ordinary move: no form, the snackbar with
  «Скасувати» (6 s).
- A move out of «Найнято» is an ordinary move: `move()` only changes the stage; the linked project, its
  members and the approval stay as they are, and `createdProjectId` stays set. Its «Скасувати» moves the card
  back to «Найнято», which creates nothing (the project is already linked), so the undo is safe.
- The form says, for every role, that saving moves the card to «Найнято», that the project waits for the
  senior's decision, and that it stays when the card goes back to «Оффер». There is no prompt after the move:
  the «Створити проєкт?» prompt drawn in `hired-*` is gone.

## 6. Unmatched recordings (ADMIN)

Lead text, then one row per recording: mic tile, meeting title (wraps), the start date and time, the
transcript and analysis states, the match line («Можливий збіг» pill + «company, senior», or «Збіг не
знайдено»), and «Прив’язати» under the content (opens `LinkRecordingDialog` as a sheet / panel).

## 7. States (matrix)

| State           | Frame               | Notes                                                          |
| --------------- | ------------------- | -------------------------------------------------------------- |
| Loading         | `loading-*`         | chips stay; skeleton rows; desktop columns with skeleton cards |
| Empty stage     | `empty-stage-*`     | «На цій стадії немає співбесід»; desktop keeps the board       |
| Error           | `error-*`           | `role=alert`, «Спробувати ще раз»                              |
| Success         | `move-undo-*`       | snackbar with «Скасувати»                                      |
| Teamless SENIOR | `senior-no-team-*`  | «У вас немає активної команди» + «Створити або обрати команду» |
| Unmatched empty | `unmatched-empty-*` | «Неприв’язаних записів немає»                                  |

## 8. Role variants

ADMIN (`list` and every overlay), HR (`hr`: no unmatched link), SENIOR (`senior`, `senior-detail`: own rows,
no senior line, no selector, no delete), teamless SENIOR (`senior-no-team`). MANAGER has no frame: the HR variant,
with only the boards in scope and writes only where `canWrite` is set (§12).

## 9. Accessibility

- Stage chips: `radiogroup`; the board: a `list` of `listitem` columns labelled by stage.
- Drag and drop always has the menu twin «Перемістити» (WCAG 2.5.7 dragging movements).
- Snackbar `role=status`; error `role=alert`; delete confirm `role=alertdialog`.
- Targets ≥ 44 px under 1024 (the whole row is the link), ≥ 24 px on desktop (the whole card is the link).

### Dialog footers (owner 2026-12-06)

Tablet and desktop: a dialog or confirm with two footer buttons splits the footer into two equal halves
(IBM Carbon): the secondary or dismiss action on the left, the primary on the right, labels centred, never
wrapped (both halves take the width of the longer label; a dialog too narrow for that is widened). One button keeps its natural width, right-aligned. The phone (bottom sheet) keeps the buttons stacked
full width, primary on top. The rule lives once in the foundation (`base.mjs`, split-footer rule); the render
also fails when any child of a dialog, sheet or popover sits outside the container's padding box
(`_foundation/assets/src/overlay-fit.mjs`).

## 10. Strings (`uk` / `en`)

`hiredTitle` to `hcText` exist only in the drawn frames `hired` and `hired-confirm`: the app opens the project
form instead (§5).

| Key                | uk                                                                                                       | en                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `title`            | Співбесіди                                                                                               | Interviews                                                                                                 |
| `add`              | Нова співбесіда                                                                                          | New interview                                                                                              |
| `stageLabel`       | Стадія                                                                                                   | Stage                                                                                                      |
| `SUBMITTED`        | Надіслано                                                                                                | Submitted                                                                                                  |
| `HR_SCREEN`        | HR-скринінг                                                                                              | HR screen                                                                                                  |
| `ENGLISH_CHECK`    | Англійська                                                                                               | English                                                                                                    |
| `TECH_INTERVIEW`   | Технічна                                                                                                 | Technical                                                                                                  |
| `FINAL_INTERVIEW`  | Фінальна                                                                                                 | Final                                                                                                      |
| `CLIENT_INTERVIEW` | З клієнтом                                                                                               | Client                                                                                                     |
| `OFFER_RECEIVED`   | Оффер                                                                                                    | Offer                                                                                                      |
| `HIRED`            | Найнято                                                                                                  | Hired                                                                                                      |
| `REJECTED`         | Відмова                                                                                                  | Rejected                                                                                                   |
| `seniorAll`        | Сеньйор: усі                                                                                             | Senior: all                                                                                                |
| `profile`          | Профіль                                                                                                  | Profile                                                                                                    |
| `unmatched`        | Неприв’язані записи                                                                                      | Unmatched recordings                                                                                       |
| `actions`          | Дії                                                                                                      | Actions                                                                                                    |
| `call`             | Дзвінок                                                                                                  | Call                                                                                                       |
| `move`             | Перемістити                                                                                              | Move                                                                                                       |
| `moveTitle`        | Перемістити на стадію                                                                                    | Move to stage                                                                                              |
| `current`          | зараз                                                                                                    | now                                                                                                        |
| `cancel`           | Скасувати                                                                                                | Cancel                                                                                                     |
| `movedToast`       | Перенесено на стадію «Технічна»                                                                          | Moved to the «Technical» stage                                                                             |
| `emptyTitle`       | На цій стадії немає співбесід                                                                            | No interviews at this stage                                                                                |
| `emptyText`        | Співбесіда з’явиться тут, коли її перемістять на цю стадію.                                              | An interview appears here once it is moved to this stage.                                                  |
| `errorTitle`       | Не вдалося завантажити співбесіди                                                                        | Could not load interviews                                                                                  |
| `errorText`        | Перевірте з’єднання та спробуйте ще раз.                                                                 | Check the connection and try again.                                                                        |
| `retry`            | Спробувати ще раз                                                                                        | Try again                                                                                                  |
| `loading`          | Завантаження співбесід                                                                                   | Loading interviews                                                                                         |
| `noTeamTitle`      | У вас немає активної команди                                                                             | You have no active team                                                                                    |
| `noTeamText`       | Доступ до співбесід відкриється, щойно ви створите або оберете команду.                                  | Interviews open once you create or choose a team.                                                          |
| `noTeamAction`     | Створити або обрати команду                                                                              | Create or choose a team                                                                                    |
| `detailBar`        | Співбесіда                                                                                               | Interview                                                                                                  |
| `close`            | Закрити                                                                                                  | Close                                                                                                      |
| `kSenior`          | Сеньйор                                                                                                  | Senior                                                                                                     |
| `kHr`              | HR                                                                                                       | HR                                                                                                         |
| `kStage`           | Стадія                                                                                                   | Stage                                                                                                      |
| `kVacancy`         | Вакансія                                                                                                 | Vacancy                                                                                                    |
| `kDomain`          | Домен                                                                                                    | Domain                                                                                                     |
| `kStack`           | Стек технологій                                                                                          | Tech stack                                                                                                 |
| `kPay`             | Тип оплати                                                                                               | Payment type                                                                                               |
| `kTeam`            | Розмір команди                                                                                           | Team size                                                                                                  |
| `kCreated`         | Створено                                                                                                 | Created                                                                                                    |
| `openVacancy`      | Відкрити вакансію                                                                                        | Open vacancy                                                                                               |
| `join`             | Приєднатися до дзвінка                                                                                   | Join the call                                                                                              |
| `edit`             | Редагувати                                                                                               | Edit                                                                                                       |
| `notesSenior`      | Нотатки сеньйора                                                                                         | Senior notes                                                                                               |
| `notesGeneral`     | Загальні нотатки                                                                                         | General notes                                                                                              |
| `readMore`         | Читати повністю                                                                                          | Read in full                                                                                               |
| `delete`           | Видалити співбесіду                                                                                      | Delete interview                                                                                           |
| `delTitle`         | Видалити співбесіду?                                                                                     | Delete interview?                                                                                          |
| `delText`          | Співбесіду буде видалено безповоротно.                                                                   | The interview will be deleted for good.                                                                    |
| `kCompany`         | Компанія                                                                                                 | Company                                                                                                    |
| `deleteShort`      | Видалити                                                                                                 | Delete                                                                                                     |
| `hiredTitle`       | Створити проєкт?                                                                                         | Create a project?                                                                                          |
| `hiredText`        | Проєкт буде створено на основі цієї співбесіди.                                                          | The project will be created from this interview.                                                           |
| `hiredYes`         | Так, перейти                                                                                             | Yes, continue                                                                                              |
| `hiredNo`          | Ні                                                                                                       | No                                                                                                         |
| `hcTitle`          | Перемістити на стадію «Найнято»?                                                                         | Move to the «Hired» stage?                                                                                 |
| `hcText`           | Буде створено чернетку проєкту і запит на погодження для сеньйора. Скасувати цей перехід потім не вийде. | This creates a draft project and an approval request for the senior. The move cannot be undone afterwards. |
| `hcYes`            | Перемістити                                                                                              | Move                                                                                                       |
| `formTitle`        | Нова співбесіда                                                                                          | New interview                                                                                              |
| `fCompany`         | Назва компанії                                                                                           | Company name                                                                                               |
| `fCompanyPh`       | Наприклад, Northwind Pay                                                                                 | For example, Northwind Pay                                                                                 |
| `fVacancy`         | Посилання на вакансію                                                                                    | Vacancy link                                                                                               |
| `fSenior`          | Сеньйор                                                                                                  | Senior                                                                                                     |
| `fStage`           | Стадія                                                                                                   | Stage                                                                                                      |
| `optional`         | (необов’язково)                                                                                          | (optional)                                                                                                 |
| `create`           | Створити                                                                                                 | Create                                                                                                     |
| `unTitle`          | Неприв’язані записи                                                                                      | Unmatched recordings                                                                                       |
| `unLead`           | Записи Meeting Recorder, для яких співбесіду потрібно обрати вручну.                                     | Meeting Recorder recordings that need an interview chosen by hand.                                         |
| `back`             | Співбесіди                                                                                               | Interviews                                                                                                 |
| `trReady`          | Транскрипт готовий                                                                                       | Transcript ready                                                                                           |
| `trWork`           | Транскрипт обробляється                                                                                  | Transcript in progress                                                                                     |
| `anReady`          | Аналіз готовий                                                                                           | Analysis ready                                                                                             |
| `anWork`           | Аналіз обробляється                                                                                      | Analysis in progress                                                                                       |
| `maybe`            | Можливий збіг                                                                                            | Possible match                                                                                             |
| `noMatch`          | Збіг не знайдено                                                                                         | No match found                                                                                             |
| `link`             | Прив’язати                                                                                               | Link                                                                                                       |
| `unEmptyTitle`     | Неприв’язаних записів немає                                                                              | No unmatched recordings                                                                                    |
| `unEmptyText`      | Кожен запис уже прив’язано до співбесіди.                                                                | Every recording is linked to an interview.                                                                 |

## 11. Frame index

17 variants × 5 widths = 85 frames in `assets/interviews/`: `list`, `loading`, `empty-stage`, `error`,
`detail`, `create`, `move`, `move-undo`, `hired-confirm`, `hired`, `delete-confirm`, `hr`, `senior`, `senior-detail`,
`senior-no-team`, `unmatched`, `unmatched-empty`.

## 12. Open points (owner: money / RBAC / data)

- MANAGER: decided. The interviews API admits ADMIN, SENIOR, HR and MANAGER. A MANAGER reads the boards of the
  seniors in scope, and creates, edits and moves only on those that are the MANAGER's alone (`canWrite`).
  Deleting stays with ADMIN and HR.
- «Найнято»: decided by the owner 2026-12-27. Whoever hires, SENIOR included, enters the project rate in the
  form.

## 13. For the coder

- One layout mounted per class: the board under `lg` is not rendered (no hidden board on the phone).
- One query for the board; the phone list is a `select` by stage on the same key.
- Stage moves: optimistic, snackbar undo calls the inverse move within 6 s. Not for the first move to
  «Найнято» (`createdProjectId` null): the project form first, no optimistic move, no undo. A re-hire with a linked
  project and a move out of «Найнято» keep the undo (§5).
