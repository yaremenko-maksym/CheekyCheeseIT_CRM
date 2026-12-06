# Screen: Terms of use (CRM redesign v2, Task 3.5)

> Per-screen artifact (CRM redesign v2). Coder-ready spec on foundation v2 (`docs/design/foundation.md`,
> `docs/design/screens/_foundation/shell-v2.md`, `primitives-v2.md`). Headless agents rely only on this
> file and `assets/`. Frames: `assets/tos/*.png`, rendered by `assets/src/render.mjs`.

| Field              | Value                                                                       |
| ------------------ | --------------------------------------------------------------------------- |
| Screen             | `tos`                                                                       |
| Route / trigger    | `/admin/tos`, `/admin/tos/new` (`admin/tos.index.tsx`, `admin/tos.new.tsx`) |
| Roles              | `ADMIN` only (inherits the admin layout gate, see `admin-layout.md`)        |
| Plan task          | Task 3.5: ToS index and new version                                         |
| Status             | `captured`                                                                  |
| Last synced commit | `d8aafcb7e` (`origin/main`)                                                 |

## Hard limit (this wave)

The ToS body is legal text. Every line in the frames is a neutral placeholder. Publishing, versioning and
what users accept (`POST /tos`, `/tos/accept` in onboarding) are unchanged.

## Assumptions

A1 decisions taken by the designer (reversible within one PR), recorded for the PR body:

- A1-1. The active text is a **formatted read view** (not a read-only CodeMirror): version pill, status pill,
  «Опубліковано {date}», then the text. Source markdown is shown only in the editor.
- A1-2. History is a list beside the text on desktop (280 px, 320 px at ≥ 1440) and above it on tablet and
  phone. The viewed version row has `aria-current` and the primary edge; status pills sit on one trailing
  track.
- A1-3. Viewing an archived version shows a status banner «Ви переглядаєте архівну версію» with «До активної
  версії» in the banner slot under the title; the title row and «Нова версія умов» never move.
- A1-4. Creating and publishing a version works on every class, as today (one layout on every class, §1.1).
  On the phone «Нова версія умов» is the «+» in the bar of the read view; `/admin/tos/new` is a stack screen
  with the same editor, «Опублікувати» and «Попередній перегляд» under it, and the same publish confirm as a
  bottom sheet.
- A1-5. The publish confirm is a label/value grid (Було, Стане, Зміни) with «Показати зміни» for the diff.
  Today's title with the version number («Опублікувати нову версію умов (v{n})?») and today's description
  (the current version is deactivated and kept in history; every user must accept the new version again)
  stay word for word, on every device class. «Користувачі побачать сповіщення.» is today's success toast,
  not the confirm text.
- A1-6. The empty state splits today's one sentence into a title and a text, with «Створити першу версію».

## 1. Current (from the code)

### 1.1 Blocks

- `tos.index.tsx` (209 lines): title «Умови використання», button «Нова версія умов», the displayed version
  in a read-only `CodeMirror` with a badge «активна» or «архів v{n}», «Історія версій» list of «Версія v{n}»
  buttons; clicking one previews it («Перегляд архівної версії v{n}», «До активної версії»). Empty: «Немає
  активної версії умов використання. Створіть першу версію.». `GET /tos/versions`.
- `tos.new.tsx` (254 lines): back («Назад до умов використання»), «Нова версія умов», «Перша версія» when
  none, a `CodeMirror` editor, «Попередній перегляд» (dialog «Попередній перегляд умов», «Фінальний вигляд
  документа «Умови використання» — як PDF.»), «Опублікувати» → confirm «Опублікувати нову версію умов
  (v{n})?» → `POST /tos`; toasts «Нову версію умов використання опубліковано. Користувачі побачать
  сповіщення.», «Помилка під час публікації версії умов використання».
- One layout on every class (no dual mount).

### 1.2 RBAC

API `/tos` writes are admin-guarded; the page sits under the admin layout. No change.

## 2. Design direction

Same language as the contract editor (Task 3.2): read view for reading, monospace source only while
editing, one confirm in front of publishing.

## 3. Layout per class

- Phone (< 640): stack screen «Умови використання» in the admin tab; «+» (44 px, label «Нова версія умов»)
  trailing in the bar; meta row, text, history. New version: stack screen «Нова версія умов» without the tab
  bar; kicker «Нова версія» with the version pill, the editor (340 px), «Опублікувати» (primary, full width)
  and «Попередній перегляд» below. Publish opens the confirm as a bottom sheet («Опублікувати», «Скасувати»,
  «Показати зміни»); success is the snackbar above the tab bar.
- Tablet (640–1023): admin strip; title row with «Нова версія умов» (44 px); history list; text card.
- Desktop (≥ 1024): admin strip; title row; banner slot; text card and the history column side by side.
- New version (tablet, desktop): back link, kicker «Нова версія», h2 «Нова версія умов» with the version it
  will get, «Попередній перегляд» and «Опублікувати» at the top right, CodeMirror below.

## 4. Behaviour

- Shortcut guard (plan Review Focus 4) applies inside the editor, as in Task 3.2.
- Publish: confirm, then the snackbar «Нову версію умов опубліковано» with the new version; the page returns
  to the index showing the new active version. Failure keeps the confirm open with the inline error.
- History rows are links (`#v{n}` today a state toggle; a `?v=` search param is fine and makes it shareable).

## 5. States (matrix)

| State    | Frames              |
| -------- | ------------------- |
| loaded   | `list-*`            |
| loading  | `loading-*`         |
| empty    | `empty-*`           |
| error    | `error-*`           |
| archived | `archived-*`        |
| new      | `new-*`             |
| confirm  | `publish-confirm-*` |
| success  | `published-*`       |

## 6. Role variants

`ADMIN` only. No `MANAGER` variant.

## 7. Accessibility

- History: `nav` with the label «Історія версій»; the current row `aria-current="true"`.
- The read view is an `article` labelled «Текст умов»; the editor has the same label.
- Banner `role="status"`; confirm `alertdialog`; targets 44 px touch, 32–36 px desktop.

### Dialog footers (owner 2026-12-06)

Tablet and desktop dialogs with two footer buttons split the footer into two equal halves (foundation
`base.mjs` split-footer rule). Owner 2026-12-06: kept as drawn (exception): `publish-confirm` keeps «Показати
зміни» as a link-style action left of «Скасувати» / «Опублікувати» in one row, as contracts `publish-confirm`.

## 8. Strings (`uk` / `en`)

| Key               | uk                                                                                                                                  | en                                                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `admin`           | Адмін                                                                                                                               | Admin                                                                                                                                  |
| `navLabel`        | Розділи адміністратора                                                                                                              | Admin sections                                                                                                                         |
| `tabContracts`    | Контракти                                                                                                                           | Contracts                                                                                                                              |
| `tabTos`          | Умови використання                                                                                                                  | Terms of use                                                                                                                           |
| `tabCompany`      | Компанія                                                                                                                            | Company                                                                                                                                |
| `tabLoginAs`      | Увійти як                                                                                                                           | Log in as                                                                                                                              |
| `tabIntegrations` | Інтеграції                                                                                                                          | Integrations                                                                                                                           |
| `tabSources`      | Джерела                                                                                                                             | Sources                                                                                                                                |
| `version`         | Версія                                                                                                                              | Version                                                                                                                                |
| `stActive`        | Активна                                                                                                                             | Active                                                                                                                                 |
| `stArchive`       | Архів                                                                                                                               | Archive                                                                                                                                |
| `published`       | Опубліковано                                                                                                                        | Published                                                                                                                              |
| `newVersion`      | Нова версія умов                                                                                                                    | New terms version                                                                                                                      |
| `history`         | Історія версій                                                                                                                      | Version history                                                                                                                        |
| `textLabel`       | Текст умов                                                                                                                          | Terms text                                                                                                                             |
| `archivedBanner`  | Ви переглядаєте архівну версію                                                                                                      | You are viewing an archived version                                                                                                    |
| `toActive`        | До активної версії                                                                                                                  | Back to the active version                                                                                                             |
| `emptyTitle`      | Активної версії ще немає                                                                                                            | No active version yet                                                                                                                  |
| `emptyText`       | Створіть першу версію умов використання.                                                                                            | Create the first version of the terms of use.                                                                                          |
| `firstVersion`    | Створити першу версію                                                                                                               | Create the first version                                                                                                               |
| `errorTitle`      | Не вдалося завантажити умови                                                                                                        | Could not load the terms                                                                                                               |
| `errorText`       | Перевірте з’єднання і спробуйте ще раз.                                                                                             | Check the connection and try again.                                                                                                    |
| `retry`           | Спробувати ще                                                                                                                       | Try again                                                                                                                              |
| `loadingLabel`    | Завантаження                                                                                                                        | Loading                                                                                                                                |
| `back`            | Умови використання                                                                                                                  | Terms of use                                                                                                                           |
| `willBe`          | Нова версія                                                                                                                         | New version                                                                                                                            |
| `preview`         | Попередній перегляд                                                                                                                 | Preview                                                                                                                                |
| `publish`         | Опублікувати                                                                                                                        | Publish                                                                                                                                |
| `confirmTitle`    | Опублікувати нову версію умов (v4)?                                                                                                 | Publish new Terms version (v4)?                                                                                                        |
| `confirmText`     | Поточна версія умов буде деактивована (збережеться в історії). Усі користувачі мають прийняти нову версію умов використання заново. | The current Terms version will be deactivated (kept in history). All users will need to accept the new Terms of Service version again. |
| `kWas`            | Було                                                                                                                                | Was                                                                                                                                    |
| `kWillBe`         | Стане                                                                                                                               | Will be                                                                                                                                |
| `kChanges`        | Зміни                                                                                                                               | Changes                                                                                                                                |
| `showDiff`        | Показати зміни                                                                                                                      | Show changes                                                                                                                           |
| `cancel`          | Скасувати                                                                                                                           | Cancel                                                                                                                                 |
| `close`           | Закрити                                                                                                                             | Close                                                                                                                                  |
| `publishedToast`  | Нову версію умов опубліковано                                                                                                       | New terms version published                                                                                                            |

## 9. Frame index and checks

40 frames: `list`, `loading`, `empty`, `error`, `archived`, `new`, `publish-confirm`, `published` at 320 /
375 / 768 / 1024 / 1440. Checks as in `admin-layout.md` §9.

## 10. Open points (owner: money / RBAC / data)

None. Publishing stays on every class, phone included (A1-4); no capability is removed.

## 11. For the coder

- Replace the read-only `CodeMirror` on the index with the markdown read view (react-markdown).
- Below `sm`, `/admin/tos/new` renders the note; the CodeMirror chunk does not load.
- The two toasts become the foundation snackbar; the publish error moves into the confirm.
