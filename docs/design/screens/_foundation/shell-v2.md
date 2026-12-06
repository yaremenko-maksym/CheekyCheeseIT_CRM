# App shell v2 — Foundation (Wave 0)

> Per-screen artifact (CRM redesign v2). Coder-ready spec on our shadcn/ui + tokens. Headless agents rely
> ONLY on this file + `assets/` (no browser access). Visual and interaction language:
> `docs/design/foundation.md` v2. Program: `docs/superpowers/specs/2026-11-11-crm-redesign-v2-design.md`.
> Scoring: `docs/design/rubric-calibration.md`. The v1 shell (`app-shell.md`) is superseded by this file.
>
> **The mockups are a visual reference, not code to paste.** Build with our components per this spec.

| Field          | Value                                                                                                                                               |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Screen         | App shell v2: mobile tab bar + More sheet + quick-add, tablet rail, desktop sidebar + header + Cmd+K + `?` sheet, shell states                      |
| Routes         | `apps/web/app/routes/__root.tsx`, `apps/web/app/routes/_authenticated/route.tsx` (`CrmLayout`) — inherited by every screen                          |
| Existing parts | `components/crm/nav-sidebar.tsx`, `components/crm/StickyPageHeader.tsx`, notifications bell, impersonation banner, `ui/command.tsx`, `ui/sheet.tsx` |
| Roles          | ADMIN · SENIOR · SENIOR without a team · JUNIOR · HR · DROP (ACCOUNTANT retired on main, OD round)                                                  |
| design-gate    | **degraded** — Playwright renders of HTML prototypes (`assets/src/`), Claude Design not driven                                                      |
| Status         | `captured` (council r8 passed 2026-11-28, owner approval pending (PR #1520); the 2026-11-12 owner approval at 9d1a2348f is superseded)              |
| Sample data    | invented (names, amounts, counts)                                                                                                                   |
| Contact sheets | `assets/shell-v2/_contact-sheet.png` (phones) · `assets/shell-v2/_contact-sheet-wide.png` (tablet / desktop)                                        |

---

## 1. Navigation model per role

Destinations = `route-access` ∩ the existing `NAV_ITEMS` (labels = the existing uk catalog strings). The
tab bar holds **4 destinations + «Ще»**. «Ще» holds everything else, grouped, plus the profile at the top.

| Role             | Tab 1      | Tab 2       | Tab 3      | Tab 4     | In «Ще»                                                                                                      | Context «+» (direct on the tab · menu elsewhere)                                                    |
| ---------------- | ---------- | ----------- | ---------- | --------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| ADMIN            | Фінанси    | Користувачі | Статистика | Адмін     | Дашборд · Чекають рішення · Команда · Проєкти · Співбесіди · Документи · Вакансії · Черга зовнішніх вакансій | Фінанси → Нова транзакція · Користувачі → Новий користувач · elsewhere menu of all 4                |
| SENIOR           | Дашборд    | Фінанси     | Команда    | Проєкти   | Чекають рішення · Співбесіди · Документи                                                                     | Фінанси → Нова транзакція · Співбесіди → Нова співбесіда · elsewhere menu (транзакція · співбесіда) |
| SENIOR (no team) | Дашборд    | Фінанси     | Команда    | Документи | Чекають рішення                                                                                              | Нова транзакція on every tab (one action)                                                           |
| JUNIOR           | Мій проєкт | Фінанси     | Легенда    | Документи | Чекають рішення                                                                                              | none (no «+»)                                                                                       |
| HR               | Дашборд    | Співбесіди  | Вакансії   | Команда   | Фінанси · Чекають рішення · Проєкти · Документи · Черга зовнішніх вакансій                                   | Співбесіди → Нова співбесіда · Вакансії → Нова вакансія · elsewhere menu (співбесіда · вакансія)    |
| DROP             | Дашборд    | Фінанси     | Документи  | Команда   | Чекають рішення                                                                                              | Нова транзакція on every tab (one action)                                                           |

- **ADMIN tab 4 is «Адмін»** (`/admin`, which redirects to `/admin/contracts`, the contract-template
  editor): editing contracts is a daily owner task, the dashboard is not. «Дашборд» moves to «Ще» → Огляд.
- **Profile** is the first row of «Ще» (avatar, name, «Профіль», «<role>»), not a tab.
- **«Ще» badge** = the sum of badges of the destinations it hides (today: «Чекають рішення»).
- Quick-add actions are existing create actions only (verified against `canCreate` / route-access,
  2026-11-11). **Context «+»:** on a tab that owns one of the role's create actions, «+» opens that
  action directly (`aria-label` = its name, «Нова транзакція»); on any other tab it opens the role's
  action menu (`aria-label` «Створити», `aria-haspopup="dialog"`). A role with one action always opens
  it directly. None: no «+».
- **Groups** (sidebar and «Ще»): Огляд · Гроші · Люди · Робота · Найм · Система. Empty groups are hidden.

---

## 2. Mobile (< 640 px)

### Tab bar

- `nav` landmark, `aria-label="Основна навігація"`; each tab is a link with `aria-current="page"` when
  active. 50 px + bottom safe area, top `border-border`, a 94% opaque near-`card` fill with a 20 px
  backdrop blur (the iOS bar convention: content scrolling under it stays legible as motion, not text).
  Under `prefers-reduced-transparency` the bar is fully opaque.
- Each tab: 24 px Lucide icon over a 10.5/13 label (10 at 320). Active: icon `text-primary`, label
  `text-foreground` **and semibold (650)**; inactive: `text-muted-foreground`, 500. The weight change is
  the non-colour cue (SC 1.4.1). Hit area = full tab cell (≥ 64 × 50).
- Badge: yellow pill (`bg-primary`, `text-primary-foreground`, 17 px), announced as part of the tab name
  ("Ще, 3 нових").
- Tab switch is **instant** (no animation). Re-tapping the active tab scrolls to top, then pops to root.

### Top bar

- Tab root: large title 28/34 that collapses into a 44 px inline bar on scroll; bell (and search where the
  screen has it) on the right. **Magnifier (R3-22):** on a screen with an inline search field the bar
  carries the magnifier at rest and collapsed, always left of the bell (the bell never leaves the bar); a
  tap focuses that one search, never a second search, and **never scrolls the list** (R7-08: the binding
  behaviour is the next rule, «focus the search in place»; `listrow-sticky-320`, `ptr-pulling-375`,
  `search-inplace-375`). **Where search lives when scrolled (R5-26, the
  one rule):** the inline field scrolls with the list on every class (phone and tablet list pane); scrolled,
  the way back is the bar's magnifier on a phone, and on a tablet a 44 px magnifier that appears in the
  pane header left of the bell once the field has scrolled out; both **focus the search in place (R6-26)**: the field drops in under the bar over the list, the list keeps its scroll position, and the list is replaced by results only once a query is typed; Esc or «Скасувати» puts the field back and leaves the position as it was (`search-inplace-375`: the field open over a list scrolled to «Вчора»). At scroll 0 the inline field itself takes focus, which is the same thing: it is already in place. A screen without an inline search (Статистика, Дашборд) draws no magnifier
  (`chart-mobile-375`).
- Pushed screen: 44 px bar, back chevron (44 × 44 `<button>`, `aria-label="Назад"`) + a 17/22 title
  **centred on the bar, not on the space left over** (iOS): the title is absolutely positioned and
  inset on both sides by the wider side, the back button or the trailing actions (`--topbar-side`,
  56 px with back only, 104 with «Зберегти», 168 with «Редагувати» + «Інші дії»), and never truncates: a title
  that does not fit between the insets is not drawn (the rule below; OD-7). The product measures the trailing slot (one `ResizeObserver`) rather than hard-coding
  the inset. **The inline title needs at least 120 px between the insets (R5-04);** when the slot leaves
  less (every phone with «Редагувати» + «Інші дії»: 320 − 2 × 168 = −16, 375 → 39), the bar stays
  title-less on scroll and keeps both actions, and a 32 px identity line under the bar names the record (the title, wrapping to a second line if it must, then the signed amount, never cut; R6-24, OD-7) once its amount and summary have scrolled out (`detail-txn-scrolled-320`); no action moves into a menu. A detail page has no title at rest (`primitives-v2.md` detail page).

### Quick-add FAB

- 56 px yellow circle (context «+», §1), bottom right, inset 16, 16 px above the tab bar. **A money list has no FAB** (R1-04, D-8): on a Фінанси phone the one create entry is the docked 48 px «Нова транзакція» button in a 64 px strip above the tab bar (under a 600 px viewport a compact 44 px button in a 52 px strip, R5-27: `tabbar-admin-320`), with the red dot or count when drafts need attention, so nothing floats over an amount (primitives-v2 §12 «Create entry»). Hidden while
  the keyboard is open and while a sheet is open. **Never dimmed or disabled**, offline included.
- **FAB and pill on scroll (the one rule; R5-06).** Scrolling down slides the FAB (where there is one) and a plain upload pill out below the tab bar;
  they come back on scroll-up or after **1 s** without scrolling. **An unacknowledged money result never
  slides** (saved, failed, unknown, the drafts count): it stays in its slot on every tab until acknowledged,
  in its one-line form (`primitives-v2/pill-scrolled-375`). On Фінанси the pill and its own pinned row may
  both be in view at rest: the row is the list entry, the pill is the one global slot (the live region, ✕,
  the 6 s Undo) and is never hidden by the row's position, so it does not flicker in and out as the list scrolls. Transform only (`translateY`, 200 ms
  standard easing); under `prefers-reduced-motion` they fade instead. They never hide while one of them
  holds keyboard focus (SC 2.4.11). Mid-scroll the large title has collapsed into the 44 px inline bar («Фінанси» centred, a hairline under the bar, the dock stays) (`state-scrolled-375`, drawn on Фінанси, so no FAB; the dock never slides away).
- **Floating-layer stacking:** toasts and the upload pill sit left of the FAB slot (inset 12 left, 80 right,
  16 above the tab bar), so neither covers the other; on Фінанси, where the dock replaces the FAB, they span
  the width (inset 12 both sides) and sit 16 px above the dock.
- **Bottom padding (R3-12, the one formula):** every phone scroller ends with bottom padding equal to
  everything fixed over its bottom edge, plus 16. Measured above the tab bar: a tab-root list with the FAB
  ends with 56 + 16 = **72 px**; a money list with the dock ends with 64 + 16 = **80 px**; while a toast or
  the pill shows, its stack height + 16 is added on top, so it never covers the last row
  (`primitives-v2/board-undo-375`). A pushed page has no tab bar: its sticky footer (8 + 44 + 8) plus the
  safe area plus 16. Every other file points here.
- **No FAB band (R1-04, supersedes F0-29).** No row gets a per-row trailing inset for the FAB: the only
  tab-root list a trailing amount can sit under the FAB on is a money list, and its create action is docked, so every row
  keeps the normal 16 px inset and an amount never truncates (`toast-undo-320`, `state-empty-375`).
- **Keyboard open (F0-30).** On the phone the tab bar and the FAB hide while the software keyboard is up
  (the `visualViewport` height drops by more than 150 px); a form footer or the bottom submit bar rides
  on the keyboard, positioned from `visualViewport.height + offsetTop`, never from `100vh`. The tab bar
  returns when the keyboard closes, not on blur, so moving between fields does not flash it. On the
  tablet the rail never hides (it is beside the content, not under it); the side panel footer rides on
  the keyboard the same way. **Coarse desktop (R5-12):** at ≥ 1024 under a coarse pointer the same rule
  holds for the panel footer, a dialog footer and Cmd+K: each is bounded by `visualViewport`, the focused
  field is scrolled into the part above the keyboard, and only a list body scrolls
  (`desktop-cmdk-keyboard-1180`).
- Menu (`quick-add-admin-375`, drawn from Статистика, a tab with no create action of its own;
  `quick-add-hr-320` from Дашборд): a medium sheet listing the role's actions (icon, label, one-line
  hint). Each row 64 px.
- `quick-add-txn-keyboard-375`: «Нова транзакція» opens as the canonical money form
  (`primitives-v2.md` §4; source `assets/src/money-form.mjs`): «Скасувати» top-left («Згорнути» while
  the draft is armed, failed or unknown), title centred,
  nothing top-right; the amount is focused with the decimal keyboard up and the bottom submit bar riding
  on it. The bar above the keys is **iOS Safari's own accessory bar**, drawn and labelled "system" only;
  we do not build one. The type toggle is the role's create set (ADMIN: Витрата / Дохід / Переказ); the
  optional fields sit in the Деталі group: Дата «Сьогодні, 11.11.2026», Проєкт, Опис (primitives-v2 §12 Forms). The frame is illustrative; the
  Wave 1 finance spec owns the form.
- **Armed save** (save during a receipt upload). The primary stays an active button (no
  `aria-disabled`: it acts) whose label says what a tap does: «Зберегти після завантаження чека». A tap
  **freezes the payload and arms** (`quick-add-txn-armed-375`, `quick-add-txn-armed-320`): the button
  turns into a progress fill reading «Збережеться −1 250,50 USD після завантаження чека» with «чек 62%» as a
  `progressbar` (no `aria-pressed`; only arm, disarm and result are announced). The armed primary is
  `aria-disabled="true"` (not `disabled`: it keeps focus and its name); a repeat tap toggles nothing
  and explains the wait. Disarm is the separate 44 px text button «Не зберігати автоматично» under it,
  any field edit, or replacing / removing the receipt. While armed the leading control reads **«Згорнути»**: it closes the sheet and the save stays
  armed (a drag down and a scrim tap do the same); the global upload pill then carries «Збережеться −1 250,50 USD» / «62%», «Відкрити чернетку» (`primitives-v2/upload-pill-armed-375`). At 100% exactly one
  request is sent, so a form without an idempotency key still sends exactly once; while it is **in
  flight** the pill reads «Зберігаємо −1 250,50 USD» (the spinner says it runs; owner rule: no «…»). A success is the snackbar «Збережено −1 250,50 USD» / «Відкрити» (6 s); only an unresolved result **stays in the slot, keyed by its write id, until tapped**
  («Не збережено −1 250,50 USD» / «14:32», «Відкрити»; «Результат невідомий» / «−1 250,50 USD», «14:32», «Відкрити»,
  `primitives-v2/upload-pill-unknown-375`); no sheet opens by itself. **Several drafts, one model**
  (foundation §11 is the single source): one pill slot shows the highest state, **unknown > failed >
  in flight > armed**, with the amount for one draft and a count for more («Збережуться 2 транзакції» / «Після завантаження чеків», «Відкрити»; two or more failed or unknown drafts read «2 потребують перевірки»); «+2 чеки» counts only
  uploads that belong to no draft; Фінанси pins one row per unresolved draft (failed, unknown; an armed or in-flight draft lives in the pill only, R9-08) (`primitives-v2/drafts-two-375`).
  An armed or in-flight draft blocks nothing: «+» opens a new form. The rest of the «+» behaviour, what each create control opens while drafts exist, the «Чернетки» section of the menus (at most 2 draft rows), the red dot and the accessible names, has one source: foundation §11 («+» never blocks) and primitives-v2 §12 Drafts and money rows. On Фінанси the create control is the docked button (the phone has no FAB there), the rail «+», the header «Нова транзакція» and `C`. Discard is offered for a failed
  or unknown draft and is unavailable only while its request is in flight. Every money create writes
  its page-kill marker `{ t, phase: 'sent' }` at send (an armed one writes `armed` first);
  backgrounding does not disarm; a page kill is reported at the next boot with one alert per phase
  (`armed` and `failed`: not saved; `sent`: check the list, no resubmit). An upload failure on an armed draft makes it **failed**
  (foundation §11), never a silent disarm: the error sits on the receipt card with «Повторити» /
  «Замінити» («Повторити» re-arms it: the payload and the intent are kept, so one tap retries the upload and arms the same save again), and with the sheet closed the pill reads «Не збережено −1 250,50 USD» / «14:32», «Відкрити»
  (`primitives-v2/form-receipt-failed-375`). A failed or unknown draft closes with «Згорнути» (a drag or
  a scrim tap does the same) and is kept; «Видалити чернетку» under the primary discards it after the
  named confirm. An unknown draft is read-only until it leaves that state, its optional fields expanded as read-only
  text. A `failed` marker lives as long as its draft. The receipt is mandatory (a file or a link; USDT: an explorer link only), so no path saves
  without one (primitives-v2 §4).

### More sheet

- Large bottom sheet, `--radius-sheet` top corners, drag handle, close button (44 px), drag-to-dismiss.
- Grouped rows (56 px) in `bg-card` group containers; section overlines; trailing chevrons; badges.
- **Reachability (R4-01, R5-02, R5-03; the one rule for every bottom sheet with a list body: More,
  quick-add, the drafts menu, pickers):** the sheet body is its own vertical scroller
  (`overscroll-behavior: contain`) **whose scrollport ends above the bottom safe area**: the sheet
  background continues under the home indicator, the scroller does not, so no row is painted there at any
  scroll position, the initial one included (`more-sheet-admin-375`). The last group keeps 16 px below it
  (`scroll-padding-bottom` the same). Every permitted destination and «Вийти з акаунта» scroll fully into
  view on every phone, 320 × 568 included (`more-sheet-admin-end-320`, `more-sheet-admin-end-375`; the
  quick-add drafts menu: `quick-add-drafts-three-320`, the menu fits whole at 320 × 568 (R10-17)). A sheet whose
  content fits does not scroll. `measure.mjs` asserts it per frame: `reach` (the drawn rows equal
  `moreItems(role)` + sign-out, and every control of every sheet scrolls inside its scroller and above the
  safe area) and `home` (nothing interactive is painted in the home-indicator band as drawn).

### Notifications panel (all sizes)

- **Where:** the bell in the phone top bar, the tablet header and the desktop header. Phone: a medium sheet
  over the page the bell was tapped on (`notifications-375`). Tablet and desktop: a non-modal popover
  anchored under the bell, 400 px wide, no scrim; Esc, an outside click or the bell close it
  (`notifications-1440`). The bell reads «Сповіщення, 14 нових» and carries the unread dot while anything is unread. The popover is **non-modal**: Tab past its last control closes it and moves on to the next control after the bell; Esc closes it and returns focus to the bell.
- **Content:** one newest-first list from the existing feed (`GET /api/notifications?limit=10`). The count line «Непрочитаних: N» (muted body text, `tabular-nums`; not a section overline) takes N from the response's server-computed `unreadCount`, never from the loaded rows, so it reads «Непрочитаних: 14» while the first page holds two unread rows; it and «Позначити все прочитаним» show only while N > 0. The panel pages inside itself with the List footer auto-load (primitives-v2 §3): reaching the end loads the next 10 (skeleton row, then the inline «Не вдалося завантажити ще», «Повторити» on failure). The feed has no cursor yet: a keyset `before` cursor `(created_at, id)` of the last row on the same endpoint is a Wave 1 API AC (a time alone skips rows that share it). **Poll:** the 30 s poll refetches only the first page (limit 10) and `unreadCount`, and merges rows by id; older pages are never refetched, and pages load only while the panel is open. **New while open:** a row that arrives while the panel is open never shifts the list; it waits behind a top chip «1 нове», «Показати» (a 44 px button; it inserts the new rows and keeps focus where it was). A row: icon tile (a yellow dot on its corner while unread), title (600 while unread; wraps, never truncates) and one muted line that starts with the relative time (`tabular-nums`) and wraps, so an amount is never cut. The link «Усе, що чекає рішення» is pinned under the list (it never scrolls away while pages load) and opens Чекають рішення.
- **States:** the unread list; **empty**: «Сповіщень немає» and «Тут з’являться події за вашими проєктами,
  грошима та документами», with no «Позначити все прочитаним» and no bell dot; the pinned link «Усе, що чекає рішення» **stays in every state** (empty, loading, error: it is the shipped always-available way to the decisions page, R7-07) (`notifications-empty-375`, `notifications-loading-375`, `notifications-error-375`);
  **loading**: the real header, the count line and four skeleton rows (`notifications-loading-375`); **error**: `role="alert"` «Не вдалося
  завантажити сповіщення» with «Повторити», which re-reads only; a list loaded before stays visible under
  it (`notifications-error-375`). The tablet popover is the desktop one at touch sizes (`notifications-768`).
- **Mark read:** opening a row marks it read (optimistic; the dot goes at once). «Позначити все прочитаним» (a change: the shipped label is «Прочитати все»; the rename needs the catalog update) is a text button in the list header (a 44 px hit area that adds no height); it shows only while N > 0 and marks every unread row read **on the server** (`PATCH /api/notifications/read-all`), loaded or not, so N drops to 0 and the bell dot goes. It asks nothing, because nothing is lost. The existing per-row delete stays. Phone: a trailing swipe, plus a visible 44 px «…» («Дії зі сповіщенням») and a long-press that open the same menu; this is the pattern for a row without a pushed detail (primitives-v2 §3), because the target page carries no delete. At ≥ 640: a trailing delete icon that hover or focus reveals at a fine pointer and that is always visible at 44 px under a coarse pointer (foundation §13; `notifications-768` draws it).
  **Undo outlives the panel (R4-09):** the delete's undo toast (D-3, 6 s, R10-05) lives in the panel while it is
  open; when the panel closes inside the window (Esc, back, an outside press, a navigation), the same
  toast hands off to the shell toast slot with the time that is left, so «Скасувати» stays reachable
  (`notifications-undo-closed-375`). The row and the unread count leave at once (optimistic); if the
  delete fails, the row comes back in place, the unread count is restored and one `role="alert"`
  announces «Не вдалося видалити сповіщення».
  **Undo collisions (R5-05, R6-08, R7-04; the one rule for every undo toast).** Every pending Undo stays
  reachable for its full window; nothing replaces it, commits it early or shortens it. (1) **Notification deletes
  merge:** a delete inside a live batch joins it; the batch has one toast («Видалено 2 сповіщення», «Скасувати»), one
  deadline = the latest delete + 6 s, and **every** row of the batch is sent together at that deadline, never one by
  one; «Скасувати» restores every row (`notifications-undo-batch-375`). The pending ids form a set that every poll
  merge subtracts until the batch settles (2xx, or a failure that restores the rows with the failed-delete alert), so
  a poll never brings a row back early. (2) **A different undoable action stacks:** a board move or a transaction
  delete gets its own toast 8 px above the live one (newest on top), with its own 6 s; the older toast keeps its slot,
  its «Скасувати» and the time it has left (`notifications-undo-second-375`). Each «Скасувати» undoes only its own
  action; ⌘Z undoes the newest live one. (3) **Above three** live undo toasts the oldest ones fold into the top
  toast's «Ще {n}» (the banner fold pattern, primitives-v2 §12 Banner stack), which expands the stack in place;
  folding never pauses or commits a timer. A toast's timer pauses on focus, hover and touch (primitives-v2 §5).
  **A failed read (R5-07).** Mark read and «Позначити все прочитаним» are optimistic too; if the request fails, the dots and
  the count come back and one `role="alert"` announces «Не вдалося позначити сповіщення як прочитані».
- **Open the target:** a row is a link to its target (deep link). The panel closes, the target page is
  pushed, and back returns to the page the bell was opened on, never to the panel. A target the viewer
  can no longer see opens that page's own not-found state. **A row with no target (R3-24, R5-10)** (a system notice) is not a link: while unread it is a `<button>` («Позначити як прочитане: …») that marks it read in place, navigates nowhere and has no chevron; once read it is plain text (not focusable), and **focus moves to the nearest actionable row (R6-09)**: the next
  focusable row, else the previous one, else the panel heading (`tabindex="-1"`); never to plain text or nowhere. The panel stays open. Drafts and markers are untouched (foundation §11, row «Open a notification»). With a dirty form open, the row's navigation first runs the dirty-close confirm (foundation §11, row «Navigate away with a dirty form»).
- **A11y:** sheet and popover are `role="dialog"` «Сповіщення». Keyboard focus moves to the first row (no ring on touch); **with no row (R7-10)** it moves to the panel heading (`tabindex="-1"`) while loading and when empty, and to «Повторити» on an error without a loaded list. The phone sheet is modal (focus trap; Esc or the close button returns focus to the bell). The ≥ 640 popover is non-modal: no trap; Tab past its last control closes it and focus moves on in page order; Esc closes it and returns focus to the bell. A notification that arrives
  while the panel is open is announced once, politely («1 нове сповіщення»), and never moves focus or the rows (the «1 нове», «Показати» chip above).

### Shell states

- **Loading** (`state-loading-375`): shell renders immediately; content area shows a layout-matching
  skeleton. The tab bar is interactive during loading.
- **Empty** (`state-empty-375`): a centred block (icon tile, title, one line) carries no create button of its own on a Фінанси phone, where the docked «Нова транзакція» button is the one create entry (D-8; the tablet and desktop empty blocks keep the role's own create button inside them), and a role without create (JUNIOR) gets no button and no instruction, only what will appear (`primitives-v2/state-empty-readonly-375`). Every create entry point stays enabled and in its place. A filtered-empty list is different: it offers
  «Скинути фільтри» (`primitives-v2/listrow-empty-error-375`). Tablet and desktop: `primitives-v2/state-empty-768`,
  `state-empty-1440`, `state-error-768`, `state-error-1440` (the real header, search and chips stay).
- **Error** (`state-error-375`): `role="alert"` block «Не вдалося завантажити транзакції» + «Нічого не
  змінено» + «Повторити». The retry re-runs the read query only (safe); it is never a money write.
- **Offline** (`state-offline-375`): a slim `role="status"` banner in the one banner slot under the title and the toolbar (R10-03; copy: primitives-v2 §12 Strings
  `offline-banner.1`), cached content stays visible, the create control (the FAB, or the docked button on a Фінанси phone) stays enabled, writes queue nothing (spec §4.5b: no queued write survives a close; the open form's input survives a session expiry as the D-1 restore copy). A
  save attempt shows the definite inline alert with every value kept (`primitives-v2/save-failure-offline-375`).
- **Session expired** (`primitives-v2/alert-session-expired-375`): a 401 is its own state, never a save, load
  or upload error, and it is rare because the session slides (foundation §11 Wave 1 AC). The app goes to
  sign-in directly only when no draft exists in any state (armed, in flight, failed or unknown) and no form is
  dirty. Otherwise, on any tab, sheet open or closed, the alert «Сесія завершилася. Увійдіть знову, щоб
  продовжити.» shows «Увійти знову» and «Не зараз», and its body says what happens to each item, one line each, and never says «втрачено» (owner
  decision D-1: the typed data is kept on this device and comes back after sign-in; the lines are in foundation §11, row «Session expired», strings `session-alert-money-form.1`, `session-alert.3` and `money-save-and-drafts-r4.1`). When the body names anything,
  the initial focus is on «Не зараз». It waits for an in-flight create. Draft markers survive the sign-in,
  and «Увійти знову» turns `armed` ones into `failed` (foundation §11). After «Не зараз» the app pauses polls and background refetches, and the persistent banner «Сесія завершилася», «Увійти знову» takes the one banner slot under the anchored toolbar (R10-03) (`session-banner-375`); only a user-started request brings the alert back. While the banner shows, opening a create or edit form («+», `C`, an edit action) or the banner's «Увійти знову» runs the loss check first: a named loss brings the alert back, no loss goes straight to sign-in. **Banner stack (F0-15):** the banners share one slot under the top bar (phone), under the pane header
  (tablet) and above the toolbar (desktop): impersonation is pinned first, then «Сесія завершилася» (it never folds), then the newest of the rest;
  two show, the rest fold into one 44 px button «Ще {n}: {title}» (`aria-expanded`). Rule and frames:
  `primitives-v2.md` §12 «Banner stack».
- **Impersonation** (`state-impersonation-375`): the existing banner, in the one banner slot under the anchored toolbar (R10-03), with
  «Повернутися до свого профілю» (44 px); the tab bar shows the impersonated role's tabs, and on the tablet and desktop the identity chip and the breadcrumb («Робота › Співбесіди») are the impersonated role's too (`primitives-v2/banner-stack-768`, `banner-stack-1440`).

---

## 3. Tablet (640–1023 px)

- 80 px **navigation rail** on the left: quick-add button on top, then **every role destination that
  fits by height** (the tab-bar set first, then the rest in sidebar group order), icon over label, the
  avatar (profile) at the bottom; the avatar opens the account menu (`primitives-v2/account-menu-768`). The active item is `--raised` with a yellow icon (the nav-active cue; row selection is the §12.0 cue, which also uses `--raised`). At 768 × 1024 all 12
  ADMIN destinations fit (`tablet-rail-768`).
- «Ще» appears **only on overflow** (a short window: Split View, Stage Manager, landscape) and opens a
  **modal dialog** anchored to the rail (R10-15: a scrim, focus trapped; it closes on ✕, a scrim tap, Esc and
  system back, and focus returns to «Ще») with the destinations that did not fit (`tablet-rail-more-768`, a 768 × 700
  window). It lists the overflow destinations only: «Профіль» and «Вийти з акаунта» live in the account menu on the avatar, never here. While it is open «Ще» is pressed (`aria-expanded`, an inset ring), and the current destination keeps its own active cue (R2-35). The fit is a height budget (status 24 + brand and «+» 120 + avatar 64 + home indicator 20);
  Wave 0 measures the real row heights.
- **Panes:** one pane at 640–899 (the list takes the full width; the detail pushes; no selected-row
  highlight); list + detail side by side only from **≥ 900** (`tablet-two-pane-1000`: rail 80, list
  **440** (R6-12: at 400 a title beside the amount and «…» wrapped and lost its distinguishing word), detail 480 at 1000, the selected row carries the one selection cue, `--raised` + a 2 px `--primary` bar + `aria-current`, primitives-v2 §12.0). Touch heights (inputs 48, buttons 44): density follows `(pointer: coarse)`,
  not width.
- **The detail pane at ≥ 900 is the pushed detail page body**, not a second layout: the same
  component renders both (`primitives-v2/detail-txn-375` and the right pane of
  `tablet-two-pane-1000`). Its anatomy is foundation §8.1 (the one detail pattern, R12-02): the record title and the type over the amount, the status chip beside the amount, the sections with their keys; the pane header carries «Редагувати» + «Інші дії». Under 900 the same body is pushed as a page.
- **The list pane:** search and chips are sticky at its head (R10-07); the rest scrolls (search, chips, section heads and group cards in one
  scroller): a group card never shrinks to the pane height and never clips its last row.
- **The rail «+» follows the phone FAB per role (F0-24):** a role with several create actions gets «+»
  «Створити» with a menu (`aria-haspopup`); a role with one gets that action directly as the name; a
  role with none (JUNIOR) gets no «+» at all, and the rail starts with its destinations. Every role
  draws its own rail; `tablet-rail-hr-768` shows HR (Співбесіди, Вакансії) beside ADMIN's `tablet-rail-768`.
- **The detail-pane actions follow the role and the record state (F0-24):** «Редагувати» and «Інші дії»
  show only when the viewer may edit the record; a read-only viewer sees the status line «Лише перегляд»
  in their place (`primitives-v2/detail-readonly-1000`, JUNIOR).
- **Row actions:** every list row at ≥ 640 has the «…» trigger in its reserved trailing slot, 44 px under touch; the rule, the slot and the menu position are primitives-v2 §12 «Row actions and the «…» trigger» (`primitives-v2/row-menu-768`). A swipe is a phone-only shortcut.
- **Key hints** (Esc, ⌘↵, letters) never show on the touch tablet (F0-04); the rail «Ще» overflow (R3-21) is a modal `role="dialog"` «Ще» with a 44 px ✕ over a `--scrim` that
  dims the page and the rail, «Ще» included (`tablet-rail-more-768`); focus moves to its first row
  and is trapped. **R4-04:** it is bounded to the safe viewport (24 px above and below) and its rows
  scroll inside it under a fixed header (`tablet-rail-more-short-768`, 768 × 600; `measure.mjs` `reach`).
  It closes by its own controls only: ✕, a scrim tap (a tap on the dimmed «Ще» lands on the scrim, so it
  closes like any scrim tap), Esc and system back; focus returns to «Ще». **The current route inside «Ще»
  (R5-25):** when the rail's height (a rotation, a short window) pushes the current destination into the
  overflow, the «Ще» item takes the active cue (the same `--raised` tile and yellow icon) and the row
  inside the dialog carries `aria-current="page"` and the selected-row bar.

---

## 4. Desktop (≥ 1024 px)

### Sidebar

- 248 px, `bg-card`, grouped (overlines), 36 px rows (one value; `primitives-v2.md` §3 agrees), active row `--raised` + yellow icon + 2 px yellow leading bar (`aria-current="page"`). Footer: user row (avatar, name, role) opening
  the profile menu.
- **Table selected row** uses the one selection cue (primitives-v2 §12.0): `--raised` + a 2 px `--primary` leading bar + `aria-selected`; `bg-accent` is only the pressed and hover tone
  (`desktop-sidebar-1440`).
- **Touch density** (`shell-touch-1180`, an iPad in landscape): the layout follows the width (sidebar,
  header, table), the density follows `(pointer: coarse)`: sidebar rows and group headers 44, table rows 52 / header 44,
  filter chips, bell and page action 44, search 48 with 16 px text.
- **Collapsible** to a 64 px icon rail (toggle at the top, or the single key `[`, which the SC 2.1.4 toggle in the `?` sheet can turn off and
  which never fires inside a text field; the `?` sheet lists the same key); every icon gets a tooltip with the
  label and, where the entry has one, its `G` shortcut (five do: «Фінанси G F», Статистика, Користувачі, Вакансії, Дашборд; the others show the label only). Under a coarse pointer the collapsed rail keeps 44 px targets (`shell-touch-collapsed-1180`). State stored on the device. The collapsed rail keeps
  every entry the full sidebar has (F0-25): a 40 px search button «Пошук або команда (⌘K)» on top, the
  «Чекають рішення» count as a visible number badge (the name reads «Чекають рішення, 3»), and the avatar
  footer «Віктор Кравець, Адміністратор. Меню профілю» under the expand toggle
  (`desktop-sidebar-collapsed-1024`). **A short window (R2-29):** the header stays fixed, the groups scroll in their own region with a fade at its bottom edge, and the footer (the expand toggle and the avatar) is pinned with a 12 px bottom inset, so the avatar target is always whole (`shell-touch-collapsed-1180`).
- **Short height (F0-02):** the group list scrolls inside the sidebar (`overflow-y: auto`,
  `overscroll-behavior: contain`); the brand, the search and the profile footer stay pinned
  (`shell-touch-1180`, 44 px rows under a coarse pointer).

### Header

- Breadcrumb «Група / Сторінка», bell, the page's primary action as a yellow button with its single-key
  hint (for example «Нова транзакція» `C`).

### Command palette (Cmd+K)

- `ui/command.tsx` in a centred dialog (640 px; 560 at 1024). Opened by ⌘K on macOS and Ctrl+K elsewhere
  (the platform is read once from `navigator.userAgentData.platform`, falling back to `navigator.platform`).
  Groups: **Дії** (the page action, then the role's quick-add actions from the same list the FAB and the
  rail «+» read, `nav.mjs` `QUICK_ADD`; JUNIOR gets no «Дії» group), **Перейти** (role destinations),
  **На цій сторінці** (search over the loaded rows only).
- **Filter (F0-26):** only matching rows stay; a group with no match is dropped; the match is bold. With
  no match at all the list shows one line and the way out, never a blank box: «За запитом «{query}» нічого не знайдено» / «Палітра шукає дії, розділи й рядки, завантажені на цій сторінці.» (`desktop-cmdk-empty-1440`). **A typed query has a clear button (R6-25)** in the query row («Очистити запит», an icon button; focus stays in the field, so the next query is typed at once).
- **No cross-entity server search** (spec §4.5b). Each row shows its shortcut keys. Footer shows ↑↓ / ↵ / Esc.
- **Sizing (R5-13).** The palette is bounded by the visual viewport minus its top offset (and 16 px): the
  query row and the footer stay, only the results body scrolls (`desktop-cmdk-keyboard-1180`); the
  notification popover follows the same rule under its bell (`notifications-short-1024`).
- **Coarse pointer (R4-05, R5-11).** On a touch device at ≥ 1024 (iPad landscape) the palette options are 44 px
  with 16 px text, and the shortcut sheet's switch keeps its 44 × 26 track inside a 52 × 44 hit box; the
  query is 16 px at every pointer. Option rows show no key caps; the footer is one focusable 44 px button
  «Клавіатурні скорочення» (no key hints) that opens the shortcut sheet, and the sheet keeps every binding
  with its key caps, for a hardware keyboard (`desktop-cmdk-touch-1180`, `desktop-shortcuts-touch-1180`). **A coarse pointer also gets a named 44 px «Закрити»** at the end of the query row (R6-27; `desktop-cmdk-keyboard-1180`): scrim and Escape are not the only exits on a touch screen.

### Shortcut sheet (⌘/ or `?`)

- 880 px dialog «Клавіатурні скорочення», three columns: Загальні · Перехід · Списки. Top: a switch «Односимвольні скорочення»
  (single-key shortcuts on/off), stored on the device (SC 2.1.4). With it off, only modifier shortcuts work,
  **`?` included (R6-07, WCAG 2.1.4 covers punctuation keys)**: the sheet that turns them back on stays one chord
  away on **⌘/ / Ctrl+/**, which the switch never turns off, and has a visible entry: the palette footer reads
  «⌘ / усі скорочення» under a fine pointer and is the 44 px button «Клавіатурні скорочення» under a coarse one
  (both reached by ⌘K); the sheet's row lists «⌘ / Ctrl» «/» або «?».
  «Списки» lists `M` «Змінити етап картки» (a focused board card, primitives-v2 §3).
- **One registry (F0-26).** Every shortcut lives in one table that the sheet, the tooltips, the palette rows and the key handler all read; a key is bound once per scope. **Role-aware (R4-06):** the «Перехід» chords, the G-chord handler and the
  sidebar read ONE role-filtered destination list (`allowed(role)`), so a chord to a destination the role
  lacks is neither drawn nor bound (`desktop-shortcuts-senior-teamless-1440`: no Користувачі, Статистика or
  Вакансії). ⌘↵ saves the open form and ⌘Z undoes the last action only while its undo toast («…», «Скасувати») is alive (R1-24; both rows list under «Загальні» in the sheet, `desktop-shortcuts-1440`).

  | Scope  | Key                                  | Action                                                  | Single-key (off with the switch) |
  | ------ | ------------------------------------ | ------------------------------------------------------- | -------------------------------- |
  | Global | ⌘K / Ctrl+K                          | Палітра команд                                          | no                               |
  | Global | `/`                                  | Пошук на сторінці                                       | yes                              |
  | Global | ⌘/ / Ctrl+/                          | Клавіатурні скорочення                                  | no                               |
  | Global | `?`                                  | Клавіатурні скорочення                                  | yes                              |
  | Global | Esc                                  | Закрити панель або діалог                               | no                               |
  | Global | `[`                                  | Згорнути бічну панель                                   | yes                              |
  | Global | `G` then `F` / `S` / `U` / `V` / `H` | Фінанси / Статистика / Користувачі / Вакансії / Дашборд | yes                              |
  | List   | `J` / `K`                            | Наступний / попередній рядок                            | yes                              |
  | List   | ↵                                    | Відкрити рядок                                          | no                               |
  | List   | `C`                                  | Створити (the page action)                              | yes                              |
  | List   | `F`                                  | Фільтр                                                  | yes                              |
  | Board  | `M`                                  | Змінити етап картки                                     | yes                              |
  | Form   | ⌘↵ / Ctrl+↵                          | Зберегти форму                                          | no                               |
  | Global | ⌘Z / Ctrl+Z                          | Скасувати останню дію                                   | no                               |

  **The `G` chord:** `G` opens a 1 s window; the next key is read as the destination and nothing else
  fires; an unknown key or the timeout ends the window silently. Outside the window `F` is «Фільтр», so
  `G F` and `F` never collide.
  Key hints show only under `(pointer: fine)` (F0-04): the touch tablet and the touch desktop
  (`shell-touch-1180`) draw no `Esc`, `⌘↵` or letter hints.

### Money drafts per size (one model, three placements)

The draft state model is the same everywhere (`foundation.md` §11 money drafts); only the placement
changes.

| Concern                                  | Phone (< 640)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Tablet (640–1023)                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Desktop (≥ 1024)                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where a new draft starts                 | The docked «Нова транзакція» button on Фінанси (the phone has no FAB there), or the FAB's quick-add menu elsewhere                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | The rail «+» (top of the rail), the same action                                                                                                                                                                                                                                                                                                                                                                                                                                        | The header primary «Нова транзакція» (`C`), or Cmd+K → Дії                                                                                                                                                                                                                                                                                                                                |
| The start control with unresolved drafts | Never blocks: on Фінанси every «+» opens a new form directly; on a tab whose FAB is quick-add, the FAB keeps «+», gains a red dot (the count from two) and the name «Створити, 2 чернетки потребують уваги», and a tap opens the quick-add sheet: the «Чернетки» section on top, then the role's normal actions (`primitives-v2/quick-add-drafts-375`); a non-money page FAB (Користувачі «Новий користувач») never changes and gets no dot                                                                                                                                                                 | On Фінанси the rail «+» opens a new form directly; elsewhere it gains the dot and the name and opens its quick-add menu beside it: the «Чернетки» section on top, then the role's normal actions; at most 2 draft rows, from 3 «Усі чернетки (N)» as a text button in the section header; «Нова транзакція» takes the initial focus, with no ring on touch (`:focus-visible` only); key hints are hidden under `(pointer: coarse)` (`primitives-v2/drafts-chooser-768`, on Співбесіди) | The header «Нова транзакція» keeps its label and gains the dot and the name; on Фінанси it and `C` open a new form directly; on the other pages that carry it (Статистика) they open the compact menu under the button (the «Чернетки» section, «Нова транзакція» last); «Нова транзакція» takes the initial focus, so `C` then Enter still creates (`primitives-v2/drafts-chooser-1440`) |
| Form container                           | Large sheet (`quick-add-txn-*`) or the pushed page (`form-money-375`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Side panel, 400 px, the same `moneyBody()` (`primitives-v2/sheet-panel-768`)                                                                                                                                                                                                                                                                                                                                                                                                           | Side panel, width per primitives-v2 §2 (`sheet-panel-1024`, `sheet-panel-1440`)                                                                                                                                                                                                                                                                                                           |
| The pill slot                            | Above the tab bar, left of the FAB slot; on Фінанси, where the dock replaces the FAB, full width 16 px above the dock (§2 floating-layer stacking)                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Bottom-right, 24 px from both edges, 320 wide (`primitives-v2/upload-pill-768`); toasts (420 wide) stack above it in the same corner; the scroller gets bottom padding = the stack height + 24; with a side panel open the corner moves left of the panel                                                                                                                                                                                                                              | Bottom-right of the main area, 24 px from both edges (`primitives-v2/drafts-desktop-1440`); toasts stack above it in the same corner; the same bottom padding and the same move left of an open side panel                                                                                                                                                                                |
| Pinned draft rows                        | Top of the Фінанси list, unresolved drafts only (R9-08): up to three rows; from four on, two rows, then «Ще N чернеток», «Показати» (N ≥ 2) (toggles to «Згорнути», resets on a route change); each a `txnRow` (the state as its title, the signed amount in the trailing track, type and send time on line 2, «Відкрити» as accent text on line 3 (R12-12); the §12.0 row rule: data wraps with no line limit, the time and the amount never wrap; F0-32 / F0-35); «Відкрити» is accent text (`primitives-v2/drafts-two-unresolved-375`; four drafts collapsed: `primitives-v2/drafts-four-collapsed-375`) | Top of the Фінанси list pane                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Top of the Фінанси table: one full-width 40 px row with the amount, state · type and a tonal «Відкрити» (`primitives-v2/drafts-desktop-1440`)                                                                                                                                                                                                                                             |
| Results chooser «Результати збереження»  | Modal content-sized sheet (`results-chooser-375`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Non-modal popover above the pill stack, 360 wide (`results-chooser-768`)                                                                                                                                                                                                                                                                                                                                                                                                               | The same popover, 32 px controls under a fine pointer; one rule: `foundation.md` §11 «Results chooser»                                                                                                                                                                                                                                                                                    |
| «Перевірити список» (form is open)       | The check sheet «Нові записи», which replaces the form sheet (the form stays in memory; primitives-v2 §12 Dismissal)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | A centred 560 px dialog «Нові записи» over the side panel; the panel stays mounted and keeps the draft                                                                                                                                                                                                                                                                                                                                                                                 | The same 560 px dialog over the side panel (`primitives-v2/check-dialog-1024`)                                                                                                                                                                                                                                                                                                            |
| Focus after the check closes             | Back to «Перевірити список»                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Back to «Перевірити список» in the panel                                                                                                                                                                                                                                                                                                                                                                                                                                               | Same                                                                                                                                                                                                                                                                                                                                                                                      |
| Receipt switch (empty receipt)           | «Файл» / «Посилання», 44 px segmented above the tile                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | The same switch, 44 px, in the panel (`sheet-panel-768`)                                                                                                                                                                                                                                                                                                                                                                                                                               | The same switch; 36 px on `(pointer: fine)`, 44 on `(pointer: coarse)`                                                                                                                                                                                                                                                                                                                    |
| Receipt, effective currency USDT         | The explorer-link field only, no switch (`form-receipt-usdt-empty-375`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Same                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Same                                                                                                                                                                                                                                                                                                                                                                                      |

### Shell migration map (F0-33)

What each shipped shell piece becomes in v2. «Keep» = the component stays, restyled to the v2 tokens;
«Retire» = removed once the last screen moves off it (the screen specs own the order).

| Shipped piece                                 | v2                                                                                                  |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `ui/dialog.tsx`                               | Keep: the base of the centred dialogs ≥ 640 («Нові записи», the shortcut sheet, Cmd+K)              |
| `ui/alert-dialog.tsx`                         | Keep: every confirm ≥ 640 and the session alert; the phone confirm is the action sheet over it      |
| `ui/crm-dialog.tsx`                           | Retire: forms move to the side panel ≥ 640 and the sheet or pushed page < 640                       |
| `ui/sheet.tsx`                                | Keep as the side panel ≥ 640; the phone sheet is the new Base UI Drawer variant                     |
| `ui/tabs.tsx` (AnimatedTabs)                  | Keep for in-page sections; 2–3 filter values use the segmented control                              |
| `ui/dropdown-menu.tsx`                        | Keep: the row menu and the header compact menu ≥ 640; < 640 the action sheet                        |
| `ui/popover.tsx` + `ui/command.tsx`           | Keep: Picker ≥ 640, the DateField calendar, the notifications popover, Cmd+K                        |
| `ui/calendar.tsx`                             | Keep inside the new `DateField`                                                                     |
| `ui/date-picker.tsx`                          | Retire: replaced by `DateField` (the typed field, the popover calendar ≥ 640, the sheet < 640)      |
| `layout/notifications-bell.tsx`               | Keep as the bell trigger and its badge; its panel becomes the sheet < 640 and the popover ≥ 640     |
| The bell panel's «Усе, що чекає рішення» link | Keep: pinned under the list in every state, empty and error included (R7-07)                        |
| `ui/month-picker.tsx`                         | Keep for month periods (Статистика); a single day uses `DateField`                                  |
| `ui/phone-input.tsx`                          | Keep, restyled to 48 px / 16 px on touch                                                            |
| `ui/sonner.tsx`                               | Keep: the undo toast and the result toasts                                                          |
| `ui/alert.tsx`                                | Keep: the inline save errors and the banner bodies                                                  |
| `onboarding/TosUpdateBanner.tsx`              | Keep its content; it joins the banner stack (primitives-v2 §12 order) instead of its own slot       |
| Onboarding (no shell)                         | Keep: no tab bar, rail or sidebar; the banner stack still shows impersonation                       |
| `layout/ImpersonationBanner.tsx`              | Keep its content; it is the pinned first entry of the banner stack                                  |
| `crm/nav-sidebar.tsx`                         | Keep as the sidebar ≥ 1024 (groups, 36 / 44 px rows, collapse); below 1024 the rail and the tab bar |

---

## 5. Frames (all PNG under `assets/shell-v2/`)

| Frame                                        | Width | Shows                                                                                                                                                                                                          |
| -------------------------------------------- | ----: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tabbar-admin-375.png`                       |   375 | ADMIN tab bar (tab 4 «Адмін»), «Ще» badge, «+»                                                                                                                                                                 |
| `tabbar-senior-375.png`                      |   375 | SENIOR tab bar, own-project rows only                                                                                                                                                                          |
| `tabbar-senior-teamless-375.png`             |   375 | SENIOR without a team (Документи in slot 4)                                                                                                                                                                    |
| `tabbar-junior-375.png`                      |   375 | JUNIOR (no «+»), own salary rows only                                                                                                                                                                          |
| `tabbar-hr-375.png`                          |   375 | HR                                                                                                                                                                                                             |
| `tabbar-drop-375.png`                        |   375 | DROP, drop income and payout rows only                                                                                                                                                                         |
| `tabbar-admin-320.png`                       |   320 | ADMIN at the narrowest width (labels fit)                                                                                                                                                                      |
| `tabbar-hr-320.png`                          |   320 | HR at 320 (longest labels)                                                                                                                                                                                     |
| `more-sheet-admin-375.png`                   |   375 | More sheet, ADMIN (8; «Дашборд» in Огляд)                                                                                                                                                                      |
| `more-sheet-junior-375.png`                  |   375 | More sheet, JUNIOR (short)                                                                                                                                                                                     |
| `more-sheet-admin-320.png`                   |   320 | More sheet at 320                                                                                                                                                                                              |
| `quick-add-admin-375.png`                    |   375 | Quick-add menu from Статистика (4 actions)                                                                                                                                                                     |
| `quick-add-hr-320.png`                       |   320 | Quick-add menu at 320                                                                                                                                                                                          |
| `quick-add-txn-keyboard-375.png`             |   375 | Canonical money form, decimal keys + system bar                                                                                                                                                                |
| `quick-add-txn-project-375.png`              |   375 | Money form with the active «Проєкт: Альфа» filter as the project default: the Деталі row Проєкт reads «Альфа» (R12-11) (D-7)                                                                                   |
| `quick-add-txn-armed-375.png`                |   375 | Save armed: «Згорнути», separate disarm, 62%                                                                                                                                                                   |
| `quick-add-txn-armed-320.png`                |   320 | Armed at 320: 1 250 000,50 UAH, label wraps                                                                                                                                                                    |
| `state-loading-375.png`                      |   375 | Shell + skeleton                                                                                                                                                                                               |
| `state-scrolled-375.png`                     |   375 | Scrolled: inline title, the dock stays, amount readable                                                                                                                                                        |
| `state-empty-375.png`                        |   375 | Empty tab root: the dock is the one create entry, the block has no second button (D-8)                                                                                                                         |
| `state-error-375.png`                        |   375 | Load error with a safe re-fetch                                                                                                                                                                                |
| `state-offline-375.png`                      |   375 | Offline banner, the create control stays enabled                                                                                                                                                               |
| `state-impersonation-375.png`                |   375 | Impersonation banner                                                                                                                                                                                           |
| `tablet-rail-768.png`                        |   768 | Rail with every destination, one pane                                                                                                                                                                          |
| `tablet-rail-more-768.png`                   |   768 | 768 × 700 window: overflow «Ще» modal dialog                                                                                                                                                                   |
| `tablet-two-pane-1000.png`                   |  1000 | ≥ 900: rail 80 · list 440 · detail 480 (detail body)                                                                                                                                                           |
| `desktop-sidebar-1024.png`                   |  1024 | Sidebar + header + dense table                                                                                                                                                                                 |
| `desktop-sidebar-collapsed-1024.png`         |  1024 | Collapsed rail with tooltip                                                                                                                                                                                    |
| `desktop-sidebar-1440.png`                   |  1440 | Wide: extra column, selected-row bar                                                                                                                                                                           |
| `shell-touch-1180.png`                       |  1180 | iPad landscape: desktop layout, touch density                                                                                                                                                                  |
| `shell-touch-collapsed-1180.png`             |  1180 | iPad landscape, collapsed rail: 44 px icon targets (R1-12)                                                                                                                                                     |
| `desktop-cmdk-1440.png`                      |  1440 | Cmd+K palette                                                                                                                                                                                                  |
| `desktop-cmdk-1024.png`                      |  1024 | Cmd+K at the narrowest desktop                                                                                                                                                                                 |
| `desktop-shortcuts-1440.png`                 |  1440 | `?` shortcut sheet with the single-key toggle                                                                                                                                                                  |
| `session-banner-375.png`                     |   375 | After «Не зараз»: the persistent session banner, background requests paused                                                                                                                                    |
| `notifications-375.png`                      |   375 | Notifications panel, phone: medium sheet, «Непрочитаних: 14» (server count), «Позначити все прочитаним», next page loading, pinned link                                                                        |
| `notifications-empty-375.png`                |   375 | Notifications panel, empty: no mark-all, no bell dot                                                                                                                                                           |
| `notifications-1440.png`                     |  1440 | Notifications popover under the bell (no scrim)                                                                                                                                                                |
| `notifications-loading-375.png`              |   375 | Notifications, loading: real header, count line, four skeleton rows (F0-34)                                                                                                                                    |
| `notifications-undo-375.png`                 |   375 | Notification deleted: the row left at once, undo toast «Сповіщення видалено», «Скасувати» inside the sheet above the pinned link, 6 s timer (D-3, R3-17, R10-05)                                               |
| `notifications-undo-batch-375.png`           |   375 | R5-05: two deletes inside one window coalesce: one toast «Видалено 2 сповіщення», «Скасувати», one timer; Undo restores both rows                                                                              |
| `notifications-short-1024.png`               |  1024 | Short viewport (1024 × 560, R5-13): the popover is bounded by the viewport under its bell; only the list scrolls                                                                                               |
| `notifications-undo-768.png`                 |   768 | Notification deleted on the touch tablet: the undo toast sits inside the popover above the pinned link (R3-17), the bell count drops by one (D-3)                                                              |
| `more-sheet-admin-end-320.png`               |   320 | More sheet scrolled to the end at 320 × 568: every destination and «Вийти з акаунта» reachable (R4-01)                                                                                                         |
| `more-sheet-admin-end-375.png`               |   375 | More sheet scrolled to the end: sign-out above the home indicator (R4-01)                                                                                                                                      |
| `tablet-rail-more-short-768.png`             |   768 | Rail «Ще» at 768 × 600: bounded to the safe viewport, rows scroll under a fixed header (R4-04)                                                                                                                 |
| `desktop-cmdk-touch-1180.png`                |  1180 | Cmd+K under a coarse pointer: 44 px options, 16 px text (R4-05)                                                                                                                                                |
| `desktop-cmdk-keyboard-1180.png`             |  1180 | Cmd+K with the on-screen keyboard (R5-12): bounded by the visual viewport, footer button above the keyboard                                                                                                    |
| `desktop-shortcuts-touch-1180.png`           |  1180 | Shortcut sheet under a coarse pointer: 52 × 44 switch hit box (R4-05)                                                                                                                                          |
| `desktop-shortcuts-senior-teamless-1440.png` |  1440 | Shortcut sheet of a teamless SENIOR: «Перехід» lists only the role's destinations (R4-06)                                                                                                                      |
| `notifications-undo-closed-375.png`          |   375 | Panel closed inside the 6 s window: the undo toast moved to the shell slot (R4-09)                                                                                                                             |
| `notifications-undo-second-375.png`          |   375 | R7-04: a board move while the notification batch Undo is live: the move's toast stacks 8 px above (newest on top, full 6 s), the batch keeps its slot, its «Скасувати» and its 2 s left (§2 «Undo collisions») |
| `notifications-error-375.png`                |   375 | Notifications, load error with «Повторити» (F0-34)                                                                                                                                                             |
| `notifications-768.png`                      |   768 | Notifications popover on the touch tablet (F0-34)                                                                                                                                                              |
| `tablet-rail-hr-768.png`                     |   768 | HR rail: own destinations, «+» «Створити» for two actions (F0-24)                                                                                                                                              |
| `desktop-cmdk-empty-1440.png`                |  1440 | Cmd+K with no match: one line and the way out (F0-26)                                                                                                                                                          |

Re-render: `node assets/src/render.mjs shell [filter]`, then `assets/src/contact-sheet.sh shell`.

---

## 6. A11y critical paths

- Focus order (mobile): top bar → content → FAB → tab bar; on Фінанси the dock button takes the FAB stop. Tablet: rail «+» → rail destinations → avatar → list pane → detail pane (at ≥ 900). Desktop: skip link → sidebar → header → main.
- **Return focus (R1-13).** Closing the «Ще» modal dialog, the «+» menu, the account menu or a row menu returns focus to its trigger; «Назад» returns it to the row that opened the detail; Esc closes only the top layer.
- Tab bar and rail are `nav` landmarks; sidebar is `nav` with group headings as `h2` (visually overlines).
- More sheet and Cmd+K trap focus, close on Esc and scrim, and return focus to the trigger.
- The notifications sheet and popover close on Esc and return focus to the bell; a row with a target is a link, an unread notice without one is a button (R5-10, «Open the target» above).
- Every coarse-pointer target ≥ 44 × 44, whatever the width; fine-pointer desktop rows 36 px with a
  full-row hit area.
- Badge counts are in the accessible name; the offline banner is `role="status"`.
- Single-key shortcuts can be turned off (SC 2.1.4); they never fire inside text fields.

## 7. Edge cases

- Role with ≤ 4 destinations besides profile: still 4 tabs + «Ще» (profile lives there); no empty slot.
- Long uk labels at 320: a tab label fits whole at the default size (OD-7 controls); the copy is shortened, never cut
  (the rail mapping of R10-08 in §3).
- Impersonation of a role with no quick-add: the FAB disappears with the role.
- Badge > 99: «99+» on a count badge (the «Чекають рішення» destination). **Migration map (R3-24, R4-20): two behaviour changes from what ships today.** (1) The bell: today it carries a numeric badge (up to «99+»); v2 draws the unread dot of §3 instead and moves the count into the bell's accessible name «Сповіщення, {n} нових». (2) A notification with no target: today a press marks it read and closes the panel; v2 marks it read and keeps the panel open (no navigation, no chevron, §3 «A row with no target»).

## 8. Assumptions (A1, Task 0.8)

- SENIOR without a team loses `/projects`, so «Документи» takes tab slot 4.
- Tab labels reuse the existing nav strings («Дашборд» for Home). «Ще» and the six group headings are
  new strings (copy-reviewer gate in the Wave 0 implementation).
- The FAB sits above the tab bar, not inside it (tab bar = navigation only).
- Tablet uses a rail listing every destination that fits, with a modal «Ще» dialog only on overflow, not a
  bottom sheet.
- ADMIN tab 4 = «Адмін» (contract editing) and «Дашборд» in «Ще» (council R1 ruling).
- Sidebar collapse shortcut `[` and the `G <letter>` navigation shortcuts are proposals for the
  implementation task. `[` was chosen over ⌘\ (task review fix round 1) and is guarded like every
  single-key shortcut.
- Finance rows in the role frames are role-plausible sample data (SENIOR: own project; DROP: drop income
  and payouts; JUNIOR: own salary). What each role really sees is the existing RBAC, unchanged by v2.
- The armed save after an upload (frozen payload, kept across a sheet dismiss, carried by the pill)
  and the in-memory draft are proposals (a session expiry additionally keeps the open form on this device, D-1); the Wave 1 finance spec confirms them per form. The draft row
  is drawn (`primitives-v2/listrow-draft-375`). The two unknown-outcome exits are owner-approved 2026-11-12.
- The notifications list needs a keyset `before` cursor `(created_at, id)` on `GET /api/notifications` to page (Wave 1 API AC); the 30 s poll refetches the first page and `unreadCount` only, merged by id; `unreadCount` and `PATCH /read-all` already exist.
