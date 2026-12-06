# Screen: Pending decisions (CRM redesign v2, Task 5.3)

> Per-screen artifact (CRM redesign v2). Coder-ready spec on foundation v2 (`docs/design/foundation.md`,
> `docs/design/screens/_foundation/shell-v2.md`, `primitives-v2.md`). Headless agents rely only on this
> file and `assets/`. Frames: `assets/pending/*.png`, rendered by `assets/src/render.mjs`.

| Field              | Value                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------- |
| Screen             | `pending`                                                                              |
| Route / trigger    | `/pending` (`apps/web/app/routes/_authenticated/pending/index.tsx`)                    |
| Roles              | every role (`route-access.ts`: `ALL_ROLES`); the API decides which items a viewer gets |
| Plan task          | Task 5.3: Pending                                                                      |
| Status             | `captured`                                                                             |
| Last synced commit | `d8aafcb7e` (`origin/main`)                                                            |

## Assumptions

- A1-1. The share line «Зараз 30% → пропонують 35%» becomes a «Було / Стане» grid under the title (owner rule
  for money changes). The four ICU wordings stay in the catalog for notifications; this screen uses the grid.
- A1-2. Item titles come from `PENDING_TITLE_MESSAGES` (`packages/shared`) as today; the frames show them as
  invented rendered titles, not as new strings.
- A1-3. Confirming a share proposal from the row needs no second dialog: the row already shows the
  «Було / Стане» grid next to «Підтвердити». After it the row leaves and a snackbar «Частку підтверджено»
  shows (`senior-confirmed`). Rejecting asks for a required reason (as today).
- A1-4. Cancelling one's own share proposal (money) asks to confirm with a «Діюча / Пропозиція» grid and
  «Діюча частка не зміниться.» (`cancel-proposal`), as today, now as a grid.
- A1-5. The reject placeholder drops its «:» lead-in: «Наприклад, помилилися з розрахунком». «Причина відмови *»
  becomes «Причина відмови, обов’язково» (the asterisk is not read out).

## 1. Current (from the code)

- `pending/index.tsx`: one query; two zones «Очікують вашого рішення» (`mine`) and «Очікують рішення інших»
  (`proposedByMe`); inside each, `PendingKindSection` groups by kind: Проєкти (`PROJECT_APPROVAL`), Частки
  (`SHARE_APPROVAL`), Контракти (`CONTRACT_TO_SIGN`), Інше (unknown kinds, title «Запит на дію»).
- Row (`components/pending/PendingItemRow.tsx`): kind icon, title, meta («Пропонує {name}», «Чекаємо: {names}»,
  relative time, «Ваша частка: {n}%»), actions: «Відкрити» (project, contract, unknown), «Підтвердити» /
  «Відхилити» (`SeniorShareApprovalActions`, reason dialog), «Скасувати пропозицію» (`cancel-pending-share`,
  confirm dialog).
- States: loading skeleton, error «Не вдалося завантажити, що чекає на рішення» with «Повторити», empty
  «Нічого не чекає на ваше рішення».
- Dual mount: none.

## 2. Design direction

An inbox, not a dashboard: decisions first, grouped by who must act, then by kind. Each row says what, who
asked and when, and puts the decision buttons in one fixed place: under the text on touch, in a right
column of fixed width (260) from 1024.

## 3. Layout per class

- Phone (< 640): tab screen (reached from «Ще», the rail and the sidebar), large title (h1). Zone headings
  (t-head with count), kind headings (overline with count), rows `pd` (tile 36 | text; actions on their own
  line under the text, starting on the text track).
- Tablet (640–1023): rail + one pane (max 680); the phone row.
- Desktop (≥ 1024): one card (max 960) with the same zones; row `36 | 1fr | 260`, actions right-aligned in the
  260 column. Reject opens the side panel; cancel confirm is a centred alert dialog.

## 4. States (matrix)

| State     | Frame              | Notes                                                       |
| --------- | ------------------ | ----------------------------------------------------------- |
| list      | `list`             | ADMIN: both zones                                           |
| loading   | `loading`          | skeleton rows the size of a real row (action slot included) |
| empty     | `empty`            |                                                             |
| error     | `error`            | `role="alert"`                                              |
| offline   | `offline`          | banner above the zones; decisions disabled                  |
| cancel    | `cancel-proposal`  | money confirm grid                                          |
| reject    | `senior-reject`    | required reason                                             |
| confirmed | `senior-confirmed` | snackbar                                                    |

## 5. Role variants

- ADMIN `list`: project approvals and contracts in «mine»; own share and project proposals in «others».
- SENIOR `senior`: a share proposal to confirm, a project approval with «Ваша частка».
- JUNIOR `junior`: a contract to sign and an unknown kind («Запит на дію»).
- HR and DROP get the same row kinds the API returns them (projects for HR, shares for DROP); they reuse
  the ADMIN and SENIOR rows, so no extra frame. MANAGER: default-deny today; when its scope merges it gets
  the ADMIN rows it is party to.

## 6. Accessibility

- Zones are `section` with an accessible name; kind headings are h3 under the zone h2.
- The «Було / Стане» grid is real text (no arrow glyph). Buttons keep their full labels.
- Targets 44 px below 1024, 24 px from 1024.

### Dialog footers (owner 2026-12-06)

Tablet and desktop: a dialog or confirm with two footer buttons splits the footer into two equal halves
(IBM Carbon): the secondary or dismiss action on the left, the primary on the right, labels centred, never
wrapped (both halves take the width of the longer label; a dialog too narrow for that is widened). One button keeps its natural width, right-aligned. The phone (bottom sheet) keeps the buttons stacked
full width, primary on top. The rule lives once in the foundation (`base.mjs`, split-footer rule); the render
also fails when any child of a dialog, sheet or popover sits outside the container's padding box
(`_foundation/assets/src/overlay-fit.mjs`).

## 7. Strings (`uk` / `en`)

<!-- STRINGS -->

| Key              | uk                                                                       | en                                                                          |
| ---------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `title`          | Чекають рішення                                                          | Awaiting decision                                                           |
| `zoneMine`       | Очікують вашого рішення                                                  | Awaiting your decision                                                      |
| `zoneOthers`     | Очікують рішення інших                                                   | Awaiting others’ decision                                                   |
| `kProjects`      | Проєкти                                                                  | Projects                                                                    |
| `kShares`        | Частки                                                                   | Shares                                                                      |
| `kContracts`     | Контракти                                                                | Contracts                                                                   |
| `kOther`         | Інше                                                                     | Other                                                                       |
| `proposes`       | Пропонує                                                                 | Proposed by                                                                 |
| `waitingFor`     | Чекаємо                                                                  | Waiting for                                                                 |
| `yourShare`      | Ваша частка                                                              | Your share                                                                  |
| `was`            | Було                                                                     | Was                                                                         |
| `becomes`        | Стане                                                                    | Becomes                                                                     |
| `open`           | Відкрити                                                                 | Open                                                                        |
| `confirm`        | Підтвердити                                                              | Confirm                                                                     |
| `reject`         | Відхилити                                                                | Reject                                                                      |
| `cancelProposal` | Скасувати пропозицію                                                     | Cancel the proposal                                                         |
| `actionRequest`  | Запит на дію                                                             | Action request                                                              |
| `emptyTitle`     | Нічого не чекає на ваше рішення                                          | Nothing awaits your decision                                                |
| `emptyText`      | Нові проєкти, частки та контракти з’являться тут.                        | New projects, shares and contracts will appear here.                        |
| `loading`        | Завантаження рішень                                                      | Loading decisions                                                           |
| `errorTitle`     | Не вдалося завантажити, що чекає на рішення                              | Could not load what awaits a decision                                       |
| `errorText`      | Сервер не відповів. Нічого не змінено. Спробуйте ще раз.                 | The server did not respond. Nothing changed. Try again.                     |
| `retry`          | Повторити                                                                | Retry                                                                       |
| `offline`        | Немає з’єднання. Показано останній список. Рішення зараз не збережуться. | No connection. Showing the list loaded last. Decisions cannot be saved now. |
| `rejectTitle`    | Відхилити пропозицію щодо частки                                         | Reject the share proposal                                                   |
| `rejectNote`     | Адмін побачить причину й зможе запропонувати інший відсоток.             | The admin sees the reason and can propose another percent.                  |
| `reasonLabel`    | Причина відмови, обов’язково                                             | Reason, required                                                            |
| `reasonPh`       | Наприклад, помилилися з розрахунком                                      | For example, the calculation was wrong                                      |
| `cancel`         | Скасувати                                                                | Cancel                                                                      |
| `cancelTitle`    | Скасувати пропозицію 35%?                                                | Cancel the 35% proposal?                                                    |
| `current`        | Діюча                                                                    | Current                                                                     |
| `proposed`       | Пропозиція                                                               | Proposed                                                                    |
| `cancelNote`     | Діюча частка не зміниться.                                               | The current share does not change.                                          |
| `keep`           | Залишити                                                                 | Keep                                                                        |
| `confirmedToast` | Частку підтверджено                                                      | Share confirmed                                                             |
| `kShare`         | Частка                                                                   | Share                                                                       |

<!-- /STRINGS -->

## 8. Frame index

<!-- FRAMES -->

| Frame              | Widths                    |
| ------------------ | ------------------------- |
| `list`             | 320, 375, 768, 1024, 1440 |
| `loading`          | 320, 375, 768, 1024, 1440 |
| `empty`            | 320, 375, 768, 1024, 1440 |
| `error`            | 320, 375, 768, 1024, 1440 |
| `offline`          | 320, 375, 768, 1024, 1440 |
| `cancel-proposal`  | 320, 375, 768, 1024, 1440 |
| `senior`           | 320, 375, 768, 1024, 1440 |
| `senior-reject`    | 320, 375, 768, 1024, 1440 |
| `senior-confirmed` | 320, 375, 768, 1024, 1440 |
| `junior`           | 320, 375, 768, 1024, 1440 |

Files: `assets/pending/<frame>-<width>.png` (50 frames).

<!-- /FRAMES -->

## 9. Checks

`node assets/src/render.mjs`: `measure`, `contrast`, `strings`, `asserts` (as in `projects`).

## 10. Open questions for the owner (money / RBAC / data)

- Q1 (money). Confirming a share proposal from the inbox row without a second dialog (A1-3). Recommendation:
  keep one tap, because the row already shows «Було / Стане»; the alternative is a confirm sheet repeating the
  same grid. **Owner 2026-12-05: one tap, as today**, with the snackbar after (`senior-confirmed`).
