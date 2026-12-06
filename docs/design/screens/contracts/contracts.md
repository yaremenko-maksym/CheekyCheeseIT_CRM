# Screen: Contract templates and editor (CRM redesign v2, Task 3.2)

> Per-screen artifact (CRM redesign v2). Coder-ready spec on foundation v2 (`docs/design/foundation.md`,
> `docs/design/screens/_foundation/shell-v2.md`, `primitives-v2.md`). Headless agents rely only on this
> file and `assets/`. Frames: `assets/contracts/*.png`, rendered by `assets/src/render.mjs`.

| Field              | Value                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------- |
| Screen             | `contracts`                                                                                             |
| Route / trigger    | `/admin/contracts`, `/admin/contracts/$role` (`admin/contracts.index.tsx`, `admin/contracts.$role.tsx`) |
| Roles              | `ADMIN` only (inherits the admin layout gate, see `admin-layout.md`)                                    |
| Plan task          | Task 3.2: desktop-first CodeMirror editor; read-optimised phone view with safe variable edits           |
| Status             | `captured`                                                                                              |
| Last synced commit | `d8aafcb7e` (`origin/main`)                                                                             |

## Assumptions

A1 decisions taken by the designer (reversible within one PR), recorded for the PR body:

- A1-1. The template list becomes a table (tablet, desktop) and a grouped list (phone), one row per
  `contractTargetRoleSchema` option, in schema order. The raw enum badge (`SENIOR`) is dropped; the localised
  role label stays. Status is one pill track: «Активний» or «Не налаштовано».
- A1-2. The `MANAGER` option is in `contractTargetRoleSchema` today, so its row appears (drawn as «Не
  налаштовано»). It is template data, not a viewer variant; no MANAGER viewer is drawn.
- A1-3. Phone editor is **read-optimised**: the template renders as formatted text with variables as
  highlighted tokens; the raw markdown and CodeMirror do not load below 640 px. A note says where the text
  is edited. The phone keeps two actions in a bottom bar: «Змінні» and the preview (icon button).
- A1-4. The phone «Змінні» sheet edits only **custom variables' label and default value**. Keys, system
  variables and the body text are read-only on the phone (they can break the template).
- A1-5. Tablet keeps the full CodeMirror editor; the variables panel opens as the foundation side panel
  («Змінні» button) instead of sitting beside the editor (688 px is too narrow for both).
- A1-6. The publish confirm is a label/value grid (Роль, Було, Стане, Зміни) with «Показати зміни» opening
  today's `MarkdownDiff`; the diff is no longer a wall inside the confirm.
- A1-7. Desktop «Додати змінну» opens a centred dialog (key, label, default value), as today's
  `AddCustomVariableDialog`, restyled.

## 1. Current (from the code)

### 1.1 Blocks

- `contracts.index.tsx`: a card grid, one `Card` per `contractTargetRoleSchema.options` role (HR, SENIOR,
  JUNIOR, DROP, MANAGER): role label, enum `Badge`, active version and date (`formatDate`) or «Шаблон не
  налаштовано» (amber), and an edit `Button` linking to `/admin/contracts/$role`.
- `contracts.$role.tsx` (620 lines): back button («Назад до списку»), title, «Поточна версія: v{n}» badge,
  «Попередній перегляд» (opens a `Dialog` with `PdfPreview`), «Опублікувати» (opens a confirm `Dialog` with
  «Опублікувати нову версію (v{n+1})?» and a `MarkdownDiff`). A lazy CodeMirror editor (`LazyEditor`,
  `Skeleton h-[520px]` fallback). Below: «Змінні шаблону» with `VariablesPanel` (system variables from
  `CONTRACT_VARIABLE_DESCRIPTIONS`, insert at cursor; custom variables `{ key, label, defaultValue }`).
- Toasts: «Шаблон договору для ролі «{role}» опубліковано», «Не вдалося опублікувати шаблон».
- One layout on every class (no dual mount).

### 1.2 RBAC

API: `/contracts/templates/*` admin-guarded; the web route sits under the admin layout (ADMIN only). No
change.

## 2. Design direction

An editor that respects legal text: monospace source on the wide classes with variables tinted in the
primary token, a calm reading view on the phone. Publishing is the one consequential action; it is fixed at
the top right of the title row on every wide class and always passes through the confirm.

## 3. Layout per class

### 3.1 Phone (< 640): `*-320`, `*-375`

- List: stack screen inside the admin tab (bar «Контракти», back to the hub). Hint line, then one group of
  rows: lead icon, role label (16/22), second line «Версія {n}, {date}» or «Налаштувати», status pill on the
  trailing track, chevron. Row min height 64 px.
- Editor: kicker «Шаблон договору», role (h2 role), version pill; the note (monitor icon); the formatted text.
  Bottom bar above the tab bar: «Змінні» (grows) and the preview icon button (44 px).

### 3.2 Tablet (640–1023): `*-768`

Admin strip, then the list table (Роль, Версія, Оновлено, Статус, action button 152 px fixed width) or the
editor: back link, title row with «Змінні», «Попередній перегляд», «Опублікувати» (44 px), then CodeMirror at
full width.

### 3.3 Desktop (≥ 1024): `*-1024`, `*-1440`

As tablet, 36 px buttons, and the variables panel beside the editor (300 px, 340 px at ≥ 1440).

## 4. Editor behaviour

- CodeMirror keeps markdown, line numbers, the current-line tint and `{{var}}` highlighting
  (`contractTokenHighlight.ts`).
- Shortcut guard (plan Review Focus 4): single-key shortcuts (`c`, `/`, `?`) never fire while focus is in the
  editor or any field; re-verify inside the editor (Task 0.10 test `ignores keys from editable targets`).
- Variables panel: a click inserts `{{key}}` at the cursor and returns focus to the editor.
- Publish: always confirm. Success shows the snackbar (no undo: publishing is a new version, not an edit).
  Failure keeps the confirm open with the inline error «Не вдалося опублікувати шаблон».

## 5. States (matrix)

| State     | Frames                               | Notes                                                 |
| --------- | ------------------------------------ | ----------------------------------------------------- |
| loaded    | `list-*`, `editor-*`                 |                                                       |
| loading   | `list-loading-*`, `editor-loading-*` | skeleton rows / lines the size of the content         |
| error     | `list-error-*`                       | retry; editor load error reuses the same block        |
| variables | `variables-*`                        | phone sheet, tablet side panel, desktop «Нова змінна» |
| confirm   | `publish-confirm-*`                  | label/value grid                                      |
| success   | `published-*`                        | snackbar, never pushes content                        |

Empty does not exist: the list always has one row per target role. Offline: the publish button stays
enabled; publishing offline fails into the inline error (foundation rule).

## 6. Role variants

`ADMIN` only. A future `MANAGER` viewer scope (#1530) would need a read-only editor; none drawn.

## 7. Accessibility

- Table with `scope="col"` headers; the action column header is visually hidden («Дії»).
- The editor has `aria-label` «Текст шаблону»; the read view is an `article` with the same label.
- Targets: 44 px touch, 32–36 px desktop; the variable rows 52 px touch, 44 px desktop.
- The confirm is an `alertdialog`; focus starts on «Скасувати» on desktop, on the sheet title on phone.

### Dialog footers (owner 2026-12-06)

Tablet and desktop: a dialog or confirm with two footer buttons splits the footer into two equal halves
(IBM Carbon): the secondary or dismiss action on the left, the primary on the right, labels centred, never
wrapped (both halves take the width of the longer label; a dialog too narrow for that is widened). One button keeps its natural width, right-aligned. The phone (bottom sheet) keeps the buttons stacked
full width, primary on top. The rule lives once in the foundation (`base.mjs`, split-footer rule); the render
also fails when any child of a dialog, sheet or popover sits outside the container's padding box
(`_foundation/assets/src/overlay-fit.mjs`).

Owner 2026-12-06: kept as drawn (exception). `publish-confirm` keeps its three footer actions in one row (the link
«Показати зміни» + «Скасувати» / «Опублікувати»); the 50/50 footer rule does not apply to it.

## 8. Strings (`uk` / `en`)

The template body is not product copy and is not translated here. Fixture lines are neutral placeholders.

| Key               | uk                                                                             | en                                                                               |
| ----------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `admin`           | Адмін                                                                          | Admin                                                                            |
| `navLabel`        | Розділи адміністратора                                                         | Admin sections                                                                   |
| `tabContracts`    | Контракти                                                                      | Contracts                                                                        |
| `tabTos`          | Умови використання                                                             | Terms of use                                                                     |
| `tabCompany`      | Компанія                                                                       | Company                                                                          |
| `tabLoginAs`      | Увійти як                                                                      | Log in as                                                                        |
| `tabIntegrations` | Інтеграції                                                                     | Integrations                                                                     |
| `tabSources`      | Джерела                                                                        | Sources                                                                          |
| `listTitle`       | Шаблони договорів                                                              | Contract templates                                                               |
| `listHint`        | Один активний шаблон на роль. Нова версія діє для нових підписань.             | One active template per role. A new version applies to new signings.             |
| `colRole`         | Роль                                                                           | Role                                                                             |
| `colVersion`      | Версія                                                                         | Version                                                                          |
| `colUpdated`      | Оновлено                                                                       | Updated                                                                          |
| `colStatus`       | Статус                                                                         | Status                                                                           |
| `actions`         | Дії                                                                            | Actions                                                                          |
| `version`         | Версія                                                                         | Version                                                                          |
| `stActive`        | Активний                                                                       | Active                                                                           |
| `stMissing`       | Не налаштовано                                                                 | Not set up                                                                       |
| `open`            | Відкрити                                                                       | Open                                                                             |
| `setUp`           | Налаштувати                                                                    | Set up                                                                           |
| `errorTitle`      | Не вдалося завантажити шаблони                                                 | Could not load the templates                                                     |
| `errorText`       | Перевірте з’єднання і спробуйте ще раз.                                        | Check the connection and try again.                                              |
| `retry`           | Спробувати ще                                                                  | Try again                                                                        |
| `editorKicker`    | Шаблон договору                                                                | Contract template                                                                |
| `preview`         | Попередній перегляд                                                            | Preview                                                                          |
| `publish`         | Опублікувати                                                                   | Publish                                                                          |
| `variables`       | Змінні                                                                         | Variables                                                                        |
| `varsTitle`       | Змінні шаблону                                                                 | Template variables                                                               |
| `varsHint`        | Натисніть, щоб вставити в місце курсора.                                       | Tap to insert at the cursor.                                                     |
| `varsSystem`      | Із профілю                                                                     | From the profile                                                                 |
| `varsCustom`      | Власні змінні                                                                  | Custom variables                                                                 |
| `addVar`          | Додати змінну                                                                  | Add variable                                                                     |
| `vEmployeeName`   | ПІБ співробітника (юридичне ім’я)                                              | Employee full legal name                                                         |
| `vRole`           | Роль співробітника                                                             | Employee role                                                                    |
| `vOnboardingDate` | Дата підписання                                                                | Signing date                                                                     |
| `vCompanyName`    | Назва компанії                                                                 | Company name                                                                     |
| `vSharePercent`   | Частка співробітника, %                                                        | Employee share, %                                                                |
| `editorLabel`     | Текст шаблону                                                                  | Template text                                                                    |
| `readOnlyNote`    | Текст редагується на планшеті або комп’ютері. Тут можна змінити власні змінні. | Edit the text on a tablet or computer. Here you can change custom variables.     |
| `vKey`            | Ключ                                                                           | Key                                                                              |
| `vLabel`          | Назва                                                                          | Label                                                                            |
| `vDefault`        | Значення за замовчуванням                                                      | Default value                                                                    |
| `optional`        | (необов’язково)                                                                | (optional)                                                                       |
| `keyHint`         | Латиниця, цифри і _ ; починається з літери                                     | Latin letters, digits and _ ; starts with a letter                               |
| `newVar`          | Нова змінна                                                                    | New variable                                                                     |
| `cancel`          | Скасувати                                                                      | Cancel                                                                           |
| `add`             | Додати                                                                         | Add                                                                              |
| `done`            | Готово                                                                         | Done                                                                             |
| `close`           | Закрити                                                                        | Close                                                                            |
| `confirmTitle`    | Опублікувати нову версію?                                                      | Publish a new version?                                                           |
| `confirmText`     | Підписані договори не зміняться. Нова версія діє для наступних підписань.      | Signed contracts stay as they are. The new version applies to the next signings. |
| `kRole`           | Роль                                                                           | Role                                                                             |
| `kWas`            | Було                                                                           | Was                                                                              |
| `kWillBe`         | Стане                                                                          | Will be                                                                          |
| `kChanges`        | Зміни                                                                          | Changes                                                                          |
| `showDiff`        | Показати зміни                                                                 | Show changes                                                                     |
| `publishedToast`  | Шаблон опубліковано                                                            | Template published                                                               |
| `back`            | Контракти                                                                      | Contracts                                                                        |
| `loadingLabel`    | Завантаження                                                                   | Loading                                                                          |

## 9. Frame index and checks

40 frames: `list`, `list-loading`, `list-error`, `editor`, `editor-loading`, `variables`, `publish-confirm`,
`published`, each at 320 / 375 / 768 / 1024 / 1440. Checks as in `admin-layout.md` §9 (`measure`,
`contrast`, `strings`, `asserts`; the admin strip and the title bar keep one box per width).

## 10. Open points (owner: money / RBAC / data)

- Q1 (data). Phone «Змінні» → «Опублікувати» publishes a new template version (there are no drafts today), so
  a phone edit of a custom variable's default value changes what the next signers get. Recommendation: allow
  it, through the same confirm as desktop. **Owner 2026-12-05: allowed.** The phone publishes through the
  same publish confirm as desktop (`publish-confirm-320/375`), as drawn.
- Q2 (data). The confirm text says signed contracts stay as they are and the new version applies to the next
  signings. That matches the versioned template model; confirm before the copy-review gate.

## 11. For the coder

- Below `sm`, render the read view (react-markdown already in the route) instead of `LazyEditor`; do not
  load the CodeMirror chunk.
- Tablet/desktop: one editor component; the variables panel is beside it at `lg`, a side panel below `lg`.
- Keep test ids `contract-template-card-*` → move to the table rows (`contract-template-row-*`) with an alias
  until the E2E is updated; keep `publish-confirm-dialog`.
