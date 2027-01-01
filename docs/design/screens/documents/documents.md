# Screen: Documents (CRM redesign v2, Task 3.3)

> Per-screen artifact (CRM redesign v2). Coder-ready spec on foundation v2 (`docs/design/foundation.md`,
> `docs/design/screens/_foundation/shell-v2.md`, `primitives-v2.md`). Headless agents rely only on this
> file and `assets/`. Frames: `assets/documents/*.png`, rendered by `assets/src/render.mjs`.

| Field              | Value                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------- |
| Screen             | `documents`                                                                           |
| Route / trigger    | `/documents` (`apps/web/app/routes/_authenticated/documents.tsx`)                     |
| Roles              | `ADMIN`, `SENIOR`, `JUNIOR`, `HR`, `DROP` (`route-access.ts`); `MANAGER` default-deny |
| Plan task          | Task 3.3: list rows by category; upload through `enqueueUpload`; preview in a sheet   |
| Status             | `captured`                                                                            |
| Last synced commit | `d8aafcb7e` (`origin/main`)                                                           |

## Assumptions

A1 decisions taken by the designer (reversible within one PR), recorded for the PR body:

- A1-1. The grid-of-cards view (`?view=grid`) is dropped. One list layout per class; the thumbnail moves into
  the row's leading tile. Reason: two views double every state and the grid cannot keep one column track. This
  removes a legacy capability, so it is listed for the owner as Q3 (§12).
- A1-2. The upload action reads «Додати файл», the download action «Скачати». Today both read «Завантажити»
  (upload in the header, download in the detail dialog), which is ambiguous in Ukrainian. Copy-reviewer gate.
- A1-3. Rows are grouped by category with sticky section headers on every class (plan Task 3.3). The category
  Select stays as a filter («Категорія: усі»); the sort Select stays («Спочатку нові»); the sort applies inside
  each section.
- A1-4. Long list: the client renders rows in batches of **50** (not 40 as in PR #1561), the size the
  foundation desktop pager uses. See §4.
- A1-5. Preview of an `INVOICE` keeps today's behaviour: the row opens the invoice detail (signatures) owned by
  the invoices screen; this screen draws only the generic preview.
- A1-6. The phone preview sheet titles the bar with the category («Договір»); the file name is the first
  heading of the body. A file name is long and must wrap; the 52 px sheet bar cannot hold three lines.

## 1. Current (from the code)

### 1.1 Blocks

- Header (`DocumentsHeader.tsx`): title, the owner filter (ADMIN, HR), «Завантажити файл» when the role has an
  uploadable category (`UPLOADABLE_PER_ROLE`), which opens `UploadDocumentDialog`.
- Toolbar (`DocumentsToolbar.tsx`): search «Пошук за назвою…», category Select (default «Все категории» ⇒ all
  the role may see), owner Select (ADMIN, HR), sort Select (6 keys, default `date_desc`), list / grid toggle.
- ADMIN only: a status toggle «Усі / Активні / Архів» (`includeDeleted=true` on the list query for «Усі» and «Архів»).
- Counter (`DocumentsCounterText.tsx`): «N документів», «в архіві», «усі».
- List (`DocumentsListSection.tsx`, `components/documents/document-list.tsx`): cards (grid) or rows; per-category
  empty states (Чеки, Рахунки point to Фінанси; Аватари, Логотипи point to profiles / projects).
- Detail: `DocumentDetailDialog` (preview, Хто завантажив, Дата, Розмір, Формат, Проєкт, Підписант, Дата
  підписання; Закрити, Завантажити, Видалити with «Перенести в архів?» confirm; ADMIN in the archive: Відновити,
  Видалити назавжди with a confirm). `INVOICE` rows open `InvoiceDetailDialog` instead.
- Deep links: `?openDocId=<uuid>` opens the detail; `?category=…` preselects the filter; `?view=`.
- Dual mounts: none on this route (`grep` for `hidden sm:…` / `sm:hidden` finds nothing in the route files).
- No-access branch: a role with zero visible categories sees «Документи вам не відкриті. Потрібен доступ —
  напишіть адміну».
- Long list: every row renders at once; 620 rows froze the page. PR #1561 (open) adds batches of 40 with
  «Показати ще».

### 1.2 RBAC (API guards and the web constants)

| Role    | Sees (web `TAB_VISIBILITY`, API `buildListWhere`)                              | Upload (`assertCanUpload`)                        | Delete (soft)        | Archive, restore, hard delete |
| ------- | ------------------------------------------------------------------------------ | ------------------------------------------------- | -------------------- | ----------------------------- |
| ADMIN   | all categories incl. Аватари, Логотипи; owner filter                           | Резюме, Скан, Договір for anyone; Аватар, Логотип | any                  | yes (`@Roles('ADMIN')`)       |
| SENIOR  | Резюме, Скани (any owner), Договори, Чеки, Рахунки (own and linked)            | Резюме, Скан for anyone; Договір, Чек for self    | own (owner == actor) | no                            |
| JUNIOR  | Резюме, Скани, Договори, Рахунки (own)                                         | Резюме, Скан for self                             | own                  | no                            |
| HR      | Резюме, Скани (any owner), Договори (team scope); owner filter                 | Резюме, Скан for anyone; Логотип                  | own                  | no                            |
| DROP    | own only (API forces `ownerId = self`): Резюме, Скани, Договори, Чеки, Рахунки | Резюме, Скан, Договір for self                    | own                  | no                            |
| MANAGER | nothing (`TAB_VISIBILITY.MANAGER = []`, default-deny, #1530)                   | `assertManagerMayUpload` (scope PRs not merged)   | n/a                  | no                            |

No MANAGER variant is drawn. When the manager scope PRs merge, a MANAGER variant is needed here: its row set
(scoped owners), its owner filter and its upload categories come from `assertManagerMayUpload`.

## 2. Design direction

A quiet file list. One row anatomy everywhere (foundation §12.0): the file-type tile on line 1, the file name
wrapping in its track, the date on the trailing edge of line 1; line 2 holds the owner and size, and the status
pill ends on the date's end edge. Sections by category with the full count on the right. No cards, no hero.

## 3. Layout per class

### 3.1 Phone (< 640): `list-320`, `list-375`

- Foundation tab screen: top bar (bell only; the search lives in the list), large title «Документи» (`h1`).
- Toolbar (scrolls with the list): search field (44 px, 16 px text), then the chip group, which wraps as a
  group: «Категорія: усі ▾», «Власник: усі ▾» (ADMIN, HR), «Архів» toggle (ADMIN), «Спочатку нові ▾».
- Sections: sticky `sechead` (overline label left, the section's full count right, `tabular-nums`).
- Row (`.doc`): grid `40px | minmax(0,1fr) | max-content | 44px` (36 px tile at 320), min-height 64, the inset
  separator starts at the title track. Title 16/22 wraps with no limit; date 14/22 muted, `nowrap`. Line 2: owner
  (roles that see other owners: ADMIN, SENIOR, HR) and size, 13/18 muted, wrapping; status pill 18 px on the
  trailing edge. Trailing 44 px «…» (`aria-label` «Дії: {name}», `aria-haspopup="menu"`): a file row has no
  pushed detail (foundation §12 «Row actions»). Tap on the row opens the preview sheet.
- Row menu: Переглянути, Скачати, Видалити (when allowed); in the archive (ADMIN): Відновити, Видалити назавжди.
- «+» FAB (`aria-label` «Додати файл») opens the system file picker directly (no «Створити» menu): every role
  that can open the screen can upload something. Foundation issue F-1.

### 3.2 Tablet (640–1023): `list-768`

Rail + one pane (foundation `tablet`), the pane capped at 640 px and start-aligned. The rail «+» is «Додати
файл». Same toolbar and rows as the phone, touch sizes. The preview and upload open in the 400 px side panel,
modal over the scrim (`preview-768`, `upload-768`).

### 3.3 Desktop (≥ 1024): `list-1024`, `list-1440`

- Sidebar (Робота › Документи active), header with the breadcrumb (`h1` «Документи»), the bell and the primary
  «Додати файл».
- Toolbar (32 px controls): search with `/` hint, «Категорія: усі», «Власник: усі» (ADMIN, HR), «Архів» toggle
  (ADMIN), «Спочатку нові». No counter in the toolbar: the range shows once, in the pager under the table
  (owner R3).
- Table, `table-layout: fixed`, one `tbody` per category with a group header row (label + full count):
  Назва (icon + name, wraps) | Власник 170 (ADMIN, SENIOR, HR) | Дата 76 | Розмір 84 (only when the table is
  ≥ 1180 px wide, so 1024 drops it) | Статус 164 | 48 px «…» column. Rows 40 px min, grow on wrap.
- Preview and upload: the side panel, 420 px modal at 1024–1439, 480 px non-modal at ≥ 1440 (the table keeps its
  tracks and the selected row carries the one selection cue).

## 4. Long list (the batch rule)

The list query returns every document the role may see (no server paging today), so the data is in memory and
only the DOM is limited:

1. Render the first **50** rows (in section order, sorted inside each section).
2. A sentinel after the last row appends the next 50 when it comes within one viewport of the end
   (`IntersectionObserver`). While a batch mounts, the footer shows 3 skeleton rows (`role="status"`
   «Завантаження ще документів»), the size of real rows (`long-loading-*`).
3. Phone and tablet: the footer always shows «Показано 50 з 620» (`role="status"`, updates per batch) and a
   «Показати ще 50» button (`long-more-*`) for keyboard users and when the observer did not fire. At the end
   both go. The count shows only there, never also above the list.
   3a. Desktop (≥ 1024, owner R3): standard pages of 50 instead of «Показати ще», as the finance list: under the
   table, right-aligned, «З 1 до 50 із 620» (`role="status"`), «‹», page numbers (first pages, a gap, the last
   page; the current one `aria-current="page"`), «›». Prev is disabled on page 1, next on the last page. The
   pager hides while every row fits on one page. `long-loading-1024/1440` draw page 2, `long-more-1024/1440`
   the last page; desktop has no batch skeleton (the rows are in memory, a page switch is instant).
4. Search, category, owner and sort run over **all** rows in memory, then the result is batched the same way,
   so a search never says «not found» for a row that is only not rendered yet.
5. Section headers show the full count of the section, not the rendered count.
6. Back from a preview keeps the scroll position and every rendered batch.
7. 620 rows: at most 50 rows mount per step; each row is one grid element with no per-row query. Thumbnails
   load lazily (`loading="lazy"`) only for image files in the viewport; other files show the type icon.

## 5. Upload (`enqueueUpload`)

1. «Додати файл» opens the system file picker (one file; the API takes one file per request).
2. The picked file lands in the short form «Новий файл» (phone: sheet; ≥ 640: side panel): the file row with
   «Замінити», Категорія (segmented, only the categories the role may upload: ADMIN, SENIOR, DROP: Резюме, Скан,
   Договір; JUNIOR, HR: Резюме, Скан), Власник (picker; ADMIN, SENIOR, HR, and only for Резюме and Скан; the
   hint «Резюме і скан можна додати іншій людині.»). JUNIOR and DROP have no Власник field (`junior-upload-*`).
   Договір for anyone but self is ADMIN only; the picker hides other people when Договір is chosen by SENIOR.
   Проєкт (picker, required): shown only when Договір is chosen, as in the legacy form; the API rejects a
   `CONTRACT` without `projectId`. «Додати» stays disabled until a project is picked (`upload-contract-*`).
3. «Додати» closes the form at once and calls `enqueueUpload`. The shell's upload pill shows the ring, «Додається»,
   the file name and the percent (`upload-pill-*`); a tap opens the queue. The list does not move.
4. On success the row appears at the top of its section; the pill ends with the foundation success state.
   On failure the pill turns to the foundation failed state with «Повторити»; the form data is kept by the queue.
5. Offline: «Додати файл» stays enabled; the queue holds the job and the offline banner says adding is not
   possible now (foundation offline rule).

## 6. Preview (`ResponsiveSheet`)

- Phone: the large sheet (`preview-320`, `preview-375`): «Закрити» leading, the category as the centred title,
  nothing top-right. Body: the file name (`h2`, wraps), the preview box (PDF first page or the image, fixed
  height 200 / 260, skeleton of the same size), then the label/value grid: Категорія, Власник (roles that see
  owners), Додав, Дата, Розмір, Статус, Проєкт; signed contracts add Підписант and Дата підписання.
  Footer: «Скачати» and «Відкрити» (new tab) side by side, «Видалити» on its own row under them when allowed.
- Tablet / desktop: the side panel (`preview-768`, `preview-1024`, `preview-1440`) with the same body; the header
  holds the name and a ✕ (36 px fine pointer, 44 px touch).
- Deep link `?openDocId=` opens the same sheet / panel.

## 7. States (matrix)

Every state is drawn at 320 / 375 / 768 / 1024 / 1440. The toolbar is the same in every state (nothing jumps);
only the area under it changes.

| State             | Frames                          | Notes                                                                                                                                                                                                                                                                                                                    |
| ----------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| loaded            | `list-*`                        | ADMIN                                                                                                                                                                                                                                                                                                                    |
| loading           | `loading-*`                     | skeleton rows the size of real rows; the toolbar stays live                                                                                                                                                                                                                                                              |
| empty             | `empty-*`                       | «Ще немає документів» + what appears here; no button (the «+» / header button is it)                                                                                                                                                                                                                                     |
| filtered-empty    | `filtered-empty-*`              | «Нічого не знайдено», the line naming the query and the category, «Скинути фільтри»                                                                                                                                                                                                                                      |
| error             | `error-*`                       | `role="alert"`, «Повторити» re-reads only                                                                                                                                                                                                                                                                                |
| offline           | `offline-*`                     | banner in the foundation slot above the toolbar; cached rows stay                                                                                                                                                                                                                                                        |
| batch loading     | `long-loading-*`                | §4                                                                                                                                                                                                                                                                                                                       |
| batch end         | `long-more-*`                   | §4                                                                                                                                                                                                                                                                                                                       |
| preview           | `preview-*`                     | §6                                                                                                                                                                                                                                                                                                                       |
| upload form       | `upload-*`, `upload-contract-*` | §5                                                                                                                                                                                                                                                                                                                       |
| upload in flight  | `upload-pill-*`                 | §5                                                                                                                                                                                                                                                                                                                       |
| deleted with undo | `delete-undo-*`                 | ADMIN only: soft delete runs at once; the foundation snackbar (owner R1: one line «Документ видалено» + «Скасувати», no icon, bottom centre above the tab bar, 16 px gutters, the FAB moves up above it, no timeout while focused or hovered) for 6 s; the undo calls `POST /documents/:id/restore`, which is ADMIN-only |
| delete confirm    | `senior-delete-*`               | non-ADMIN owner: today's confirm «Перенести в архів?» as a label/value grid (Файл, Категорія); no undo, only ADMIN restores                                                                                                                                                                                              |
| archive (ADMIN)   | `archive-*`                     | «Архів» on; deleted rows with the «Видалено» pill; menu: Відновити, Видалити назавжди                                                                                                                                                                                                                                    |
| hard delete       | `hard-delete-*`                 | the confirm is a label/value grid (Файл, Власник, Видалено); focus on «Скасувати»; centred on the screen on every width, the scrim covers the rail too (owner R2)                                                                                                                                                        |

## 8. Role variants

| Variant | Frames                                            | What differs                                                                                                                                                                                                                                            |
| ------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADMIN   | every frame above                                 | all categories, owner filter, Архів, delete any, restore, hard delete                                                                                                                                                                                   |
| SENIOR  | `senior-*`, `senior-preview-*`, `senior-delete-*` | own contracts, receipts, invoices; any résumé and scan; no owner filter, no Архів; `senior-preview` draws another person's scan (Марта Демо's passport); preview of another person's résumé or scan has no «Видалити» (owner R15; visibility unchanged) |
| JUNIOR  | `junior-*`, `junior-empty-*`, `junior-upload-*`   | own documents only, no owner line, no Чеки; empty text names what an admin adds; upload Резюме, Скан, no Власник                                                                                                                                        |
| HR      | `hr-*`                                            | résumés and scans of anyone, team contracts; owner filter; no Чеки, Рахунки, no Архів                                                                                                                                                                   |
| DROP    | `drop-*`                                          | own documents only (the API forces it), no owner line, no owner filter                                                                                                                                                                                  |

`asserts.mjs` checks per frame that the keys a role must not see never render (`FORBID` in `documents.mjs`).

## 9. Accessibility

- One `h1` per frame (the large title, the tablet pane title, the desktop breadcrumb leaf).
- Targets: 44 px under 1024 (rows' «…», chips, sheet buttons), ≥ 24 px on desktop (36 px «…», 32 px toolbar).
- Rows: the name is the accessible name of the row's open action; «…» reads «Дії: {name}».
- The preview box is `role="img"` named «Попередній перегляд: {name}».
- The upload ring is a `progressbar` with the value; the pill's status text is announced politely.
- Hard delete and the non-ADMIN delete confirm: `role="alertdialog"`, focus on «Скасувати», Enter does not delete.
- Contrast: measured per frame (`contrast.mjs`), minimum 5.06:1.

### Dialog footers (owner 2026-12-06)

Tablet and desktop: a dialog or confirm with two footer buttons splits the footer into two equal halves
(IBM Carbon): the secondary or dismiss action on the left, the primary on the right, labels centred, never
wrapped (both halves take the width of the longer label; a dialog too narrow for that is widened). One button keeps its natural width, right-aligned. The phone (bottom sheet) keeps the buttons stacked
full width, primary on top. The rule lives once in the foundation (`base.mjs`, split-footer rule); the render
also fails when any child of a dialog, sheet or popover sits outside the container's padding box
(`_foundation/assets/src/overlay-fit.mjs`).

## 10. Strings (`uk` / `en`)

Placeholders: «Показано {shown} з {total}», «Показати ще {n}» (n = min(50, rest)), «Пошук «{q}» у категорії
«{category}»». The rows below are the rendered examples; `strings.mjs` checks every key against this table.

| Key               | uk                                                                                                  | en                                                                                               |
| ----------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `title`           | Документи                                                                                           | Documents                                                                                        |
| `add`             | Додати файл                                                                                         | Add file                                                                                         |
| `search`          | Пошук за назвою                                                                                     | Search by name                                                                                   |
| `catAll`          | Категорія: усі                                                                                      | Category: all                                                                                    |
| `catContracts`    | Категорія: договори                                                                                 | Category: contracts                                                                              |
| `ownerAll`        | Власник: усі                                                                                        | Owner: all                                                                                       |
| `archive`         | Архів                                                                                               | Archive                                                                                          |
| `sortNew`         | Спочатку нові                                                                                       | Newest first                                                                                     |
| `sortLabel`       | Сортування                                                                                          | Sort                                                                                             |
| `secContract`     | Договори                                                                                            | Contracts                                                                                        |
| `secResume`       | Резюме                                                                                              | Résumés                                                                                          |
| `secScan`         | Скани                                                                                               | Scans                                                                                            |
| `secReceipt`      | Чеки                                                                                                | Receipts                                                                                         |
| `secInvoice`      | Рахунки                                                                                             | Invoices                                                                                         |
| `secAvatar`       | Аватари                                                                                             | Avatars                                                                                          |
| `catResume`       | Резюме                                                                                              | Résumé                                                                                           |
| `catScan`         | Скан                                                                                                | Scan                                                                                             |
| `catContract`     | Договір                                                                                             | Contract                                                                                         |
| `stDraft`         | Чернетка                                                                                            | Draft                                                                                            |
| `stReady`         | Очікує підпису                                                                                      | Awaiting signature                                                                               |
| `stSigned`        | Підписано                                                                                           | Signed                                                                                           |
| `stPending`       | Очікує валідації                                                                                    | Awaiting validation                                                                              |
| `stValidated`     | Валідовано                                                                                          | Validated                                                                                        |
| `stDeleted`       | Видалено                                                                                            | Deleted                                                                                          |
| `shown`           | Показано 50 з 620                                                                                   | Showing 50 of 620                                                                                |
| `showMore`        | Показати ще 50                                                                                      | Show 50 more                                                                                     |
| `shownPage`       | З 1 до 50 із 620                                                                                    | 1 to 50 of 620                                                                                   |
| `pageRange`       | З 51 до 100 із 620                                                                                  | 51 to 100 of 620                                                                                 |
| `pageRangeEnd`    | З 601 до 620 із 620                                                                                 | 601 to 620 of 620                                                                                |
| `prevPage`        | Попередня сторінка                                                                                  | Previous page                                                                                    |
| `nextPage`        | Наступна сторінка                                                                                   | Next page                                                                                        |
| `pageN`           | Сторінка                                                                                            | Page                                                                                             |
| `loadingMore`     | Завантаження ще документів                                                                          | Loading more documents                                                                           |
| `emptyTitle`      | Ще немає документів                                                                                 | No documents yet                                                                                 |
| `emptyText`       | Тут з’являться резюме, скани й договори, які ви додасте.                                            | Résumés, scans and contracts you add will appear here.                                           |
| `emptyReadText`   | Тут з’являться ваші договори й рахунки, щойно їх додасть адміністратор.                             | Your contracts and invoices will appear here once an administrator adds them.                    |
| `noMatchTitle`    | Нічого не знайдено                                                                                  | Nothing found                                                                                    |
| `noMatchText`     | Пошук «акт» у категорії «Договори»                                                                  | Search «акт» in «Contracts»                                                                      |
| `resetFilters`    | Скинути фільтри                                                                                     | Reset filters                                                                                    |
| `errorTitle`      | Не вдалося завантажити документи                                                                    | Could not load documents                                                                         |
| `errorText`       | Сервер не відповів. Нічого не змінено. Спробуйте ще раз.                                            | The server did not respond. Nothing changed. Try again.                                          |
| `retry`           | Повторити                                                                                           | Retry                                                                                            |
| `offline`         | Немає з’єднання. Показано останні завантажені документи. Додати чи видалити файл зараз не вдасться. | No connection. Showing the documents loaded last. Adding or deleting a file is not possible now. |
| `close`           | Закрити                                                                                             | Close                                                                                            |
| `download`        | Скачати                                                                                             | Download                                                                                         |
| `view`            | Переглянути                                                                                         | View                                                                                             |
| `openTab`         | Відкрити                                                                                            | Open                                                                                             |
| `delete`          | Видалити                                                                                            | Delete                                                                                           |
| `kCategory`       | Категорія                                                                                           | Category                                                                                         |
| `kOwner`          | Власник                                                                                             | Owner                                                                                            |
| `kUploader`       | Додав                                                                                               | Added by                                                                                         |
| `kDate`           | Дата                                                                                                | Date                                                                                             |
| `kSize`           | Розмір                                                                                              | Size                                                                                             |
| `kStatus`         | Статус                                                                                              | Status                                                                                           |
| `kProject`        | Проєкт                                                                                              | Project                                                                                          |
| `kFile`           | Файл                                                                                                | File                                                                                             |
| `kDeleted`        | Видалено                                                                                            | Deleted                                                                                          |
| `previewAlt`      | Попередній перегляд                                                                                 | Preview                                                                                          |
| `newDoc`          | Новий файл                                                                                          | New file                                                                                         |
| `cancel`          | Скасувати                                                                                           | Cancel                                                                                           |
| `replace`         | Замінити                                                                                            | Replace                                                                                          |
| `addSubmit`       | Додати                                                                                              | Add                                                                                              |
| `ownerHint`       | Резюме і скан можна додати іншій людині.                                                            | A résumé or a scan can be added for another person.                                              |
| `uploading`       | Додається                                                                                           | Adding                                                                                           |
| `deletedToast`    | Документ видалено                                                                                   | Document deleted                                                                                 |
| `restore`         | Відновити                                                                                           | Restore                                                                                          |
| `hardDelete`      | Видалити назавжди                                                                                   | Delete forever                                                                                   |
| `hardDeleteTitle` | Видалити файл назавжди?                                                                             | Delete the file forever?                                                                         |
| `hardDeleteText`  | Файл зникне зі сховища. Відновити його не вийде.                                                    | The file leaves storage. It cannot be restored.                                                  |
| `archiveTitle`    | Перенести в архів?                                                                                  | Move to the archive?                                                                             |
| `archiveText`     | Документ піде в архів. Повернути його може адмін.                                                   | The document goes to the archive. An admin can restore it.                                       |
| `archiveSubmit`   | Перенести в архів                                                                                   | Move to the archive                                                                              |
| `colName`         | Назва                                                                                               | Name                                                                                             |
| `colOwner`        | Власник                                                                                             | Owner                                                                                            |
| `colDate`         | Дата                                                                                                | Date                                                                                             |
| `colSize`         | Розмір                                                                                              | Size                                                                                             |
| `colStatus`       | Статус                                                                                              | Status                                                                                           |
| `actions`         | Дії                                                                                                 | Actions                                                                                          |

## 11. Frame index

23 variants × 5 widths = 115 frames in `assets/documents/`: `list`, `loading`, `empty`, `filtered-empty`,
`error`, `offline`, `long-loading`, `long-more`, `preview`, `upload`, `upload-contract`, `upload-pill`,
`delete-undo`, `archive`, `hard-delete`, `senior`, `senior-preview`, `senior-delete`, `junior`, `junior-empty`, `junior-upload`, `hr`, `drop`, each at
`-320`, `-375`, `-768`, `-1024`, `-1440`.

Run: `node docs/design/screens/documents/assets/src/render.mjs [filter]` (needs `LUCIDE_ICONS_DIR` and
`PLAYWRIGHT_MODULE` when the worktree has no `node_modules`).

## 12. Open points (owner: money / RBAC / data)

- Q1 (data, RBAC). Settled, now drawn as today: `POST /documents/:id/restore` is ADMIN-only, so a non-ADMIN
  owner cannot undo a delete. ADMIN deletes at once with the 6 s «Скасувати» (`delete-undo-*`); a non-ADMIN
  owner keeps today's confirm «Перенести в архів?» (`senior-delete-*`). Giving owners an undo would need an
  API change (owner restore, or a delete deferred until the window ends); not proposed here.
- Q2 (RBAC). The API lets the owner delete their own document even when ADMIN uploaded it (a contract of a
  JUNIOR or DROP). Recommendation: keep the API as is for résumés and scans; hide «Видалити» on contracts and
  invoices for non-ADMIN owners (needs an API change, a separate task).

- Q3 (capability). The legacy grid view (`?view=grid`) is dropped (A1-1). An old `?view=grid` link opens the
  list (the param is ignored). Recommendation: keep it dropped; the list row carries the same thumbnail and
  keeps one column track on every class.

## 12a. Open work (not design)

Owner answers of 2026-12-05. The mockups draw today's behaviour until these land:

- Documents Q1 (API task): the owner wants a non-ADMIN owner's delete to run at once with a 6 s «Скасувати»
  (the owner may restore their own document inside the undo window). Until that API exists the mockup keeps
  today's confirm «Перенести в архів?» (`senior-delete-*`); only ADMIN gets the undo (`delete-undo-*`).
- Documents Q2 (API task + RBAC, security review): a non-ADMIN owner may not delete a contract or an invoice
  that ADMIN uploaded. The server refuses it and the UI hides «Видалити» on those rows and in their preview.
  Until it lands the UI keeps today's rule (the owner sees «Видалити» on their own documents).

## 13. For the coder

Build with our components and the foundation primitives; the PNGs are the fidelity reference. Do not copy the
generator HTML.
