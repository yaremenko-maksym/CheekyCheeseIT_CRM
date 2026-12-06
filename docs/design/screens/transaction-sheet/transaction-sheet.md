# Transaction sheet (add / edit with receipt) — finance

> Per-screen artifact (CRM redesign v2, Task 1.3). Coder-ready spec on our shadcn/ui + tokens.
> Headless agents rely ONLY on this file + `assets/` (they have no browser access). Template:
> `docs/design/screens/_TEMPLATE.md`. Plan: `docs/superpowers/plans/2026-11-11-crm-redesign-v2.md`
> (Task 1.3). Spec: `docs/superpowers/specs/2026-11-11-crm-redesign-v2-design.md` §4.5b / §4.6.

| Field              | Value                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Screen             | `transaction-sheet` — the add / edit transaction sheet with receipt                                                        |
| Route / trigger    | Opens over `/finance` (and the other entry points in "Current"); no route of its own                                       |
| Roles              | ADMIN, SENIOR, DROP (create); ADMIN (admin edit); SENIOR (edit of a rejected income). ACCOUNTANT retired; MANAGER: OP 21   |
| Claude Design URL  | none — `design-gate: degraded` (Claude Design is not drivable headless; HTML prototypes + Playwright)                      |
| Status             | `captured`, refreshed onto foundation d8ec91b for owner review on a local build                                            |
| Last synced commit | `d8ec91b780ba1149579d258e4ce2c04871be28a4` (foundation v2, PR #1520)                                                       |
| Gate               | **Task 1.1** (an idempotency key on every create) gates the keyed create path; the keyless path below holds until it ships |

**In one paragraph.** One sheet replaces the create dialog, both edit dialogs and the attach-receipt sheet.
It is a full-height `ResponsiveSheet` on the phone and a right side panel from 640 px. The form body
is the same at every width. Kind, amount with currency, receipt, and details follow the foundation money-form order. Two create paths exist, and the spec holds on either owner decision about
Task 1.1. **Keyed** (every kind after Task 1.1; today DIVIDEND, USDT income, SENIOR_INCOME,
DROP_INCOME and SALARY): a save closes the sheet at once and shows an optimistic row; a failed or
unknown save keeps the draft as a pinned row, a pill and a dot on «+», and an unknown draft is resent
only by hand with the same key. **Keyless** (EXPENSE, non-USDT ADMIN_INCOME, ADMIN_TRANSFER and the
company deposit until Task 1.1 ships): the sheet waits for the answer, there is no optimistic row, and
an unknown outcome is never resent: «Перевірити список» opens the foundation check sheet. Edits (admin
edit, senior edit, attach / replace receipt) are never optimistic, carry no key and keep their outcome
on the edited row. Success uses the foundation snackbar. Failed or unknown writes stay in the
results queue until acknowledged. The owner reviews this round on a local build.

## Assumptions

Master decisions for council round 2 (M1–M14) and the designer's own reversible decisions (A1). Each
line names where the body shows it.

- **M1** Outcome classes are the foundation's, word for word (`primitives-v2.md` §5). Definite = an
  answer with the app's error envelope (any 4xx; a 500 / 503 only on an endpoint Wave 1 verified to
  commit in one DB transaction) or offline before the request left. Unknown = 502 / 504 from the
  gateway, 524, a 5xx without the envelope (or an enveloped 500 / 503 on an unverified endpoint), a
  connection dropped after the request left, a client timeout. «не збережено» appears only for a
  definite failure. → "Save behaviour", Strings, `rollback-*`, `error-definite-*`,
  `confirm-discard-unknown-375`.
- **M2** Edits (admin edit, senior edit, attach / replace receipt) have their own lifecycle: not
  optimistic, no idempotency key, never retried automatically. The outcome marker sits on the edited
  transaction's own row and in the pill, never as a pinned draft row; the wording is edit wording and
  names the transaction by kind and signed amount (the finance list row-write contract, Task 1.2 §9.2).
  → "Edit lifecycle", `edit-*` frames.
- **M3** An unknown edit is never resent blind: the screen refetches the transaction and compares the
  sent fields (all match → saved; none match → not saved, the form reopens with the entered values
  and a manual save; a failed refetch keeps the marker with «Повторити»). An admin save after an
  unknown always runs a fresh cascade preview. A 400 `FINANCE_EDIT_REJECTED_ONLY` or 409
  `FINANCE_CASCADE_PREVIEW_STALE` after an unknown reads "check the row", never «не збережено».
  → "Edit lifecycle", `edit-unknown-*`, `edit-unknown-resolved-375`.
- **M4** Hard field and state parity for admin edit: date-change reason (+ its server error), receipt
  for ADMIN_INCOME / SENIOR_INCOME / EXPENSE only, stale preview (409) with refresh, preview loading
  and error, save unavailable while stale / loading / blocked, a blocked state that names the next
  step; strings from today's catalog. → "Field parity", `admin-edit-*` frames, Strings.
- **M5** Senior edit keeps today's field set: rejection-reason panel, project as read-only text, no
  date row, no defaults row. → `senior-edit-rejected-*`.
- **M6** Attach receipt keeps today's shape: no project field; title and primary switch to the replace
  wording when a receipt exists; «Замінити наявний чек?» confirms a replace; the primary uses the armed
  label while uploading. → `attach-receipt-*`, `attach-replace-375`, `attach-replace-confirm-375`.
- **M7** Task 1.1 gates the keyed create path; the keyless contingency is drawn (no optimistic close,
  no resend, «Перевірити список» → check sheet). → header, "Save behaviour", `unknown-keyless-*`,
  `unknown-check-375`.
- **M8** Tablet is its own class: no bare dash in the 640–1023 column; 900–1023 rendered
  (`default-1000`, `edit-unknown-1000`); the panel stays modal below 1440 under the foundation rule,
  and the self-score quotes the anchor. → States, "Layout per device class", Self-score.
- **M9** A reload or tab kill while a write is in flight is reported at the next boot (foundation page
  kill). → States, `reload-while-saving-375`.
- **M10** Two plan test names are replaced (open point 10); the plan file is not edited here.
- **M11** Every `{amount}` in an outcome, pill, pinned-row, armed-button and confirm string is signed;
  a field's own value, an "old → new" pair, a cascade row's value, a salary part and an amount
  quoted inside a rejection reason are unsigned on purpose. → Strings.
- **M12** A locked (sent) draft is a record: sent values at full contrast, an absolute date and the send
  time, no «змінити». → `inflight-*`, `unknown-resubmit-*`, `unknown-keyless-*`; open point 20 and
  request 8.11.
- **M13** Fixtures: one date constant (11 листопада 2026, the foundation list's «сьогодні») for sheet
  and list; the shell shows the viewer's role; the highlighted row behind an edit is the edited
  transaction; 422 frames keep the entered values; DROP frames show only DROP's rows; invented names.
- **M14** Foundation files are not edited; each deviation is an open point with a recommendation.
- **A1-1** Frames render with Inter from `@fontsource/inter` (`INTER_DIR`), the product font; the round 1
  PNGs had fallen back to system-ui. Every frame is re-rendered, so line breaks moved.
- **A1-2** A partial match after an unknown edit (some sent fields equal, some not, or the row changed
  since) is "check the row", like a 400 / 409 after an unknown (open point 13).
- **A1-3** An unknown edit closes the sheet, as a finance-list row write does; the entered values stay in
  memory under the row marker until it is resolved.
- **A1-4** The permission-limited fixture is a PAYOUT row in the glossary's direction (M20): a senior
  pays the company, «Сеньйор 1 → CheekyCheeseIT», so the banner's payout reason is literally true. The
  `+` sign is the designer's reading (money into the company); the code shows the direction, not a sign.
- **A1-5** Round 1 wording the council did not flag is kept (senior edit «Виправити дохід» /
  «Зберегти й надіслати», admin edit «Редагування» / «Зберегти зміни»). Attach takes today's pair
  «Прикріпити чек» / «Замінити чек» with the primaries «Прикріпити» / «Замінити», because M6 needs the
  replace wording and round 1's «Додати чек» had no replace form.
- **A1-6** The 422 frames use a real catalog error, `FINANCE_TX_DATE_IN_FUTURE` («Для виконаної
  операції дата не може бути в майбутньому»), on a date of 14 листопада 2026. The foundation's
  «Жовтень уже закрито…» text is marked invented in `primitives-v2.md`, so it is not copied (open point
  15). → `error-422-*`.
- **A1-7** `edit-failed-375` is the senior edit, definite failure (offline before send): the sheet stays
  open with the values and the primary «Зберегти й надіслати». Admin edit's definite failure is
  `admin-edit-error-*`. → "Edit lifecycle".
- **A1-8** The blocked admin edit names a next step and offers it as one tap: «Повернути +1 200,00
  USD» puts the old amount back, so the other changes can be saved. Today's dialog has no such
  action; the wording is new (open point 16). → `admin-edit-blocked-*`.
- **Owner decision 2026-11-18 (open point 16, closed).** The blocked admin edit offers both next
  steps: «Повернути {amount}» first and filled, «Відкрити заявку» second as a ghost button. «Відкрити
  заявку» opens the blocking payout request in a dialog over the sheet, keeps every unsaved edit and
  returns focus to itself on close; it shows only to a viewer who can read that request and only for
  `LINKED_TO_PAYOUT_REQUEST`. → "Save behaviour", Cascade block; `admin-edit-blocked-375`, `-768`,
  `-1440`; Strings.
- **Owner decision 2026-11-18 (open point 17, closed).** Option A: the senior edit title is «Виправити
  дохід» and its primary «Зберегти й надіслати» (en «Fix income» / «Save and resubmit»), replacing
  today's «Виправити транзакцію» / «Надіслати повторно». → `senior-edit-rejected-*`, `edit-failed-*`,
  Strings.
- **A1-9** An unavailable save (blocked, stale or loading preview) is a flat `--secondary` fill with
  `--muted-fg` text (about 5:1), not a dimmed primary. The foundation has no `--muted` surface token.
  → `admin-edit-blocked-*`, `admin-edit-stale-*`, `admin-edit-preview-*`.

Master decisions for council round 3 (M15–M30). M1–M14 stay in force.

- **M15** The pinned draft row and its pill always carry the send time «14:32», visibly and in the
  accessible name («…, надіслано о 14:32»). Drawn on the amount line of the pinned row and in the
  pill's second line, because the foundation status line is truncated and full at 375. Open point 14
  closes; the accessible-name half is foundation request 8.8. → "Save behaviour", `rollback-*`,
  `unknown-closed-*`, `keyless-saving-*`.
- **M16** The in-flight primary keeps its own label («Зберегти», «Зберегти зміни», …) with a spinner inside,
  `aria-disabled` + `aria-busy`, on every class and in every write kind (create, admin edit, senior edit,
  attach); «Зберігаємо» is the screen-reader status in a separate live region (a pending button never changes
  its label, Master A1 2026-12-06). → `inflight-*`, `admin-edit-saving-*`, Strings.
- **M17** The lifecycle sections ("Save behaviour", "Edit lifecycle") are the only source for what a
  write does after submit; "For the coder" points to them and restates nothing. → "For the coder".
- **M18** Target size follows the pointer, not the width: confirm-dialog buttons are 44 px under
  `(pointer: coarse)` on every width and 36 px under `(pointer: fine)`. The foundation already says so
  (`foundation.md`, "Density follows the pointer, not the width" and "Coarse-pointer hit areas
  (binding)"); no change request. The mockup tool draws the pointer by width (1024 and up = fine) as a
  stand-in. → "Layout per device class", `dirty-close-*`, `confirm-discard-*`.
- **M19** A dirty form, an upload in flight and a write in flight each hold the service-worker reload
  through the plan's Task 0.6 guard; no `beforeunload` prompt. A user-initiated reload keeps M9.
  → "Closing", "Data".
- **M20** A `PAYOUT` row is a senior paying the company (`CONTEXT.md`); money given to a person is a
  settlement and is not drawn here. → `permission-limited-*`, A1-4.
- **M21** Tablet: `admin-edit-cascade`, `admin-edit-date-reason`, `transfer-admin`,
  `dividend`, `senior-edit-rejected` and `long-content` are drawn at 768 (`admin-income-accountant`
  left with the ACCOUNTANT role).
  Every 640–1023 cell that stays a rule names the frame that proves it; loading, permission-limited,
  attach and replace stay rules. The panel is 400 / 420 / 480 px (`primitives-v2.md` §2, Side panel).
  → States, "Layout per device class".
- **M22** «Опис» (and admin edit «Примітки») is a multi-line field that grows with its content up to 6
  lines, then scrolls inside itself. The dividend subtitle is «Дивіденд адміністратору з рахунку
  компанії» and wraps. → "Form", `long-content-*`, `kind-picker-768`.
- **M23** EXPENSE has no «Проєкт» (`createExpenseSchema`): not in the defaults row, the expanded row,
  the record, the saved row or "Field parity". "An expense attributed to a project" is open point 19
  (the owner's, not drawn).
- **M24** Closed-sheet outcome states are drawn: edit saving, edit failed, edit «Перевірте
  транзакцію», refetch failed with «Повторити», keyless create saving. One sentence ranks the edit pill
  against the draft pills (request 8.9). → States, "Edit lifecycle", A11y, `edit-*-closed-*`,
  `edit-check-*`, `edit-refetch-failed-*`, `keyless-saving-*` (375, 768 and 1440 since round 3b).
- **M25** The check «Нові записи» is the shell-v2 dialog from 640: "A centred 560 px dialog «Нові
  записи» over the side panel; the panel stays mounted and keeps the draft" (`shell-v2.md` §4).
  → `unknown-check-768`, `unknown-check-1440`.
- **M26** (superseded by 8.14: the foundation table keeps «Проєкт» as muted text in «Опис») At ≥ 1440 the list beside the non-modal panel reflows: «Проєкт» goes first (the foundation
  table shows it only from a 1280 px window, `desktop.mjs`, and the list beside a 480 px panel at 1440
  is narrower than the list of a 1024 window), then the title truncates; «Сума», the amount and the
  code are never clipped (`primitives-v2.md` §10: titles truncate, amounts never truncate). Open point 9
  closes. → every 1440 open-panel frame.
- **M27** «Причина зміни дати» appears once the day differs from the stored one, with the 31-day hint;
  it is required past the 31-day window (`FINANCE_TX_DATE_EDIT_REASON_REQUIRED`); a locked row never
  shows it (`FINANCE_TX_DATE_LOCKED_ROW`). Source: `TxDateField.tsx` and its test. → "Admin edit, the
  other preview and date states".
- **M28** The page-kill marker extends to edits: the transaction id and the send time, never an amount
  or a field value. After boot the row carries «Перевірте транзакцію» until a refetch settles it; the
  entered values are lost. → "Edit lifecycle".
- **M29** The obligation preview reads «буде створено частку {amount}» / "a share of {amount} will be
  created"; the glossary's `_Avoid_` term is gone from the spec and the mockups. → `admin-income-usdt-*`,
  Strings.
- **M30** One fixture world: project «Альфа», category «Оплата послуги», no date after 11.11 (except the
  14.11 that is the 422 error itself), and no empty required field in an armed, saving, failed or
  confirm frame of a valid draft. Mockup profile cards show a role label, never a personal name.

## Current (what exists today)

Today's surfaces are Radix dialogs under the finance route's `components/dialogs/` plus the shared
`ReceiptInput` component. Inventory, by behaviour and symbol:

### Entry points

| Entry                                                | Who                              | Opens                                          |
| ---------------------------------------------------- | -------------------------------- | ---------------------------------------------- |
| Finance header «Нова транзакція» (icon-only < sm)    | `canCreate`: ADMIN, SENIOR, DROP | `CreateTransactionDialog`                      |
| SALARY row action «Додати частину зарплати»          | ADMIN (`canAddSalaryPart`)       | `CreateTransactionDialog` with `salaryPrefill` |
| DROP cabinet (`DropFinancePage`)                     | DROP                             | `CreateTransactionDialog` (DROP_INCOME only)   |
| Dashboard «В роботі» panel (`InProgressPanel`)       | roles that can create            | `CreateTransactionDialog`                      |
| Row «Редагувати» (`canAdminEdit`)                    | ADMIN                            | `AdminEditTransactionDialog`                   |
| Row «Редагувати» (`canEdit`, REJECTED SENIOR_INCOME) | SENIOR (author)                  | `EditSeniorIncomeDialog`                       |
| Row receipt icon / detail «Додати чек»               | `canAttachReceipt`               | `AttachReceiptSheet`                           |

### Create (`CreateTransactionDialog`)

- Container: centred Radix dialog `CrmDialogContent` (`sm:max-w-lg`) on every width — a desktop modal
  on the phone.
- Title «Нова транзакція»; «Додати частину зарплати» with `salaryPrefill`.
- Kinds per role (`availableTypes`):

  | Role       | Kinds                                                   |
  | ---------- | ------------------------------------------------------- |
  | ADMIN      | ADMIN_INCOME, EXPENSE, SALARY, ADMIN_TRANSFER, DIVIDEND |
  | SENIOR     | SENIOR_INCOME                                           |
  | DROP       | DROP_INCOME                                             |
  | JUNIOR, HR | none (no entry point)                                   |

- Field order: «Тип операції» → project (`ProjectSelectSection`) → kind-specific block → amount +
  currency (`AmountCurrencyInput`, all kinds except DIVIDEND; USDT locked for a USDT project) →
  «Дата транзакції» → receipt (`ReceiptField`) → «Примітки (необов’язково)» → field-error summary
  «Заповніть виділені поля» → error banner → footer «Скасувати» / «Створити транзакцію».
- Kind-specific blocks:
  - ADMIN_INCOME (ADMIN): «Рахунок отримувача» — an admin or «Рахунок компанії» (shows «Баланс рахунку
    компанії»). With a USDT project: `ObligationPreviewBanner`.
  - SALARY: «Співробітник», «Місяць», `ExistingSalaryParts` (parts already paid for that month).
  - EXPENSE: «Джерело коштів» — «Звичайна витрата» / «Списується з рахунку компанії (USDT)»;
    «Категорія» with suggestion chips (`EXPENSE_CATEGORIES`).
  - ADMIN_TRANSFER (≥ 2 admins): «Напрямок переказу» (надсилає / отримує); the sender is the ADMIN.
  - DIVIDEND: «Баланс рахунку компанії», «Отримувач (партнер)», «Сума (USDT)».
- Receipt: every kind except SALARY (SALARY is a reminder; its receipt is attached at pay time in
  `PaySalaryDialog`). Exactly one of a file or a link (`receiptMandatoryError`); USDT accepts an explorer
  link only.
- NBU rate: for a non-USD / non-USDT currency the form reads `['exchange-rate', date]` and shows the rate.
- Validation (`useCreateTransactionValidator`): amount > 0; project required for ADMIN_INCOME /
  SENIOR_INCOME / DROP_INCOME; receipt mandatory and currency-aware; receiver required for ADMIN_INCOME
  (ADMIN), SALARY, ADMIN_TRANSFER, DIVIDEND; DIVIDEND amount ≤ company balance.
- Idempotency: one key per dialog open for DIVIDEND, USDT income, SENIOR_INCOME, DROP_INCOME and SALARY.
  EXPENSE, non-USDT ADMIN_INCOME and ADMIN_TRANSFER are keyless today (Task 1.1 adds keys).
- Submit: `disabled={mutation.isPending}`, label «Створення…»; the dialog waits for the server (no
  optimistic row).
- Success (`useCreateTransactionMutation`): invalidates `['transactions']`, `['finance-summary']`, plus
  `['company-account']` for DIVIDEND and company-funded expenses. Toasts «Дохід зареєстровано, очікує
  валідації» (DROP) and «Дивіденди виведено».

### Receipt input (`ReceiptInput`)

- `ReceiptState` is an XOR: an uploaded file (`documentId`) or a link (`externalUrl`).
- Upload through `useUploadDocument`; the file / link mode switch is blocked while uploading; progress via
  `UploadProgress`.
- `accept="image/*,application/pdf"`, no `capture` attribute; hint «JPG, PNG або PDF, до 10 МБ».
- The upload is tied to the open dialog: closing the dialog abandons it.

### Edit

- `AdminEditTransactionDialog` (ADMIN; `canAdminEdit`: not deleted, not PAYOUT / PAYOUT_ADMIN, and status
  PENDING_PAYMENT or no `payoutRequestId`): title «Редагувати транзакцію», subtitle kind · amount;
  non-editable banner «Транзакцію не можна редагувати (це виплата або транзакція прив’язана до заявки на
  виплату)»; amount + currency (currency locked on a PAID row, amount lock reason note);
  `CascadeImpactPanel` (cascade preview; save blocked with «Зберегти не можна: по відмічених рядках суму
  не перерахувати, потрібне ручне рішення»); date (`TxDateField`); «Категорія» (EXPENSE, free text);
  «Місяць» (SALARY); «Примітки». Footer «Скасувати» / «Зберегти» («Збереження…»), disabled while pending,
  cascade-blocked or stale. Toasts «Рахунок не перевипущено: збережіть транзакцію ще раз» and «Рахунок
  розійшовся із сумою: потрібна ручна звірка».
- `EditSeniorIncomeDialog` (SENIOR author, SENIOR_INCOME with status REJECTED): amount, currency, receipt
  (sent only if changed), notes through `financeApi.updateSeniorIncome`; invalidates `['transactions']`
  and `['finance-summary']`.
- `AttachReceiptSheet`: `PATCH /transactions/:id/receipt`, gated by `canAttachReceipt` — ADMIN
  on any transaction; the author attaches when there is none and replaces while status ≠ PAID.

### Dual-mount pairs

- `CascadeImpactPanel` renders a mobile-only row (`sm:hidden`, test id prefix
  `cascade-derivative-mobile-row-`) inside its table next to the desktop columns. This is the one pair in
  these dialogs; the new sheet mounts one layout (see "Layout per device class").

### Baseline captures

- Device captures of today's dialogs: **pending** (Capture step, done separately).
- Network baseline (requests per open / submit): **pending** (Capture step, done separately).

## States

Mockups: `assets/transaction-sheet/<state>-<width>.png` (235 frames). The sample role is ADMIN and the
sample kind EXPENSE unless the row says otherwise. Widths: 320 and 375 (phone), 768 (tablet portrait,
the 640–899 layout), 1000 (tablet landscape, the 900–1023 layout), 1024 and 1440 (desktop). A cell that
names a **rule** instead of a frame names the two frames that prove it: the frame that draws the body,
and the frame that draws the container of that class (for the tablet, the 400 px panel of
`default-768`; for 1024–1439, the 420 px panel of `default-1024`; for ≥ 1440, the 480 px panel of
`default-1440`). Nothing else differs (M21). Since round 3b every State row has its own frame at 768,
and every row the desktop cell named as a rule has its own frame at 1440; the only rule left is the
replace-receipt confirm, which is the dialog of `confirm-discard-*`.

| State                                    | < 640                                                                                                                                                      | 640–1023                                                                                       | ≥ 1024                                                                | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| default (empty form)                     | `default-320` (full length), `default-375`, `default-keyboard-375` (typing the amount)                                                                     | `default-768`, `default-1000` (the panel over the detail pane, list column dimmed on the left) | `default-1024`, `default-1440`                                        | Receipt tile first, amount placeholder `0,00`, currency + kind pills, «Категорія» text field with suggestion chips, defaults row. Submit enabled: a tap on an invalid form focuses the first invalid field.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| loading (form data)                      | `loading-375`                                                                                                                                              | `loading-768`                                                                                  | `loading-1440`                                                        | Projects, receivers or the NBU rate are loading: skeletons in the pickers and the rate line; amount and receipt stay usable. A tap on the primary validates what is loaded: a required picker still loading counts as empty, takes focus and reads «Список ще завантажується»; no request leaves (R2-17).                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| long content                             | `long-content-320` (full), `long-content-375`, `long-content-collapsed-375`                                                                                | `long-content-768`                                                                             | `long-content-1440`                                                   | UAH `1 234 567,89` fits (34 px on the phone), the NBU rate line, a long description: «Опис» grows with its text up to 6 lines on every class, then scrolls inside the field (M22); `long-content-1440` shows the whole text. Collapsed: the defaults row wraps between items, never inside one, and «змінити» stays a 44 × 44 px target.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| receipt uploading                        | `receipt-uploading-375`                                                                                                                                    | `receipt-uploading-768` (no drop-zone hint: coarse pointer)                                    | `receipt-uploading-1440`                                              | Upload row with a progress bar; the percent is never truncated; the rest of the form stays editable. Primary «Зберегти після завантаження чека»: a tap arms the save.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| armed save                               | `armed-320`, `armed-375`                                                                                                                                   | `armed-768`                                                                                    | `armed-1440`                                                          | «Збережеться −1 250,50 USD після завантаження чека» + «Не зберігати автоматично». Lead «Згорнути»; the save fires when the upload ends.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| in flight                                | `inflight-375`                                                                                                                                             | `inflight-768`                                                                                 | `inflight-1440`                                                       | Reached two ways: a keyless create or an edit waits here with the sheet open after submit (lead «Згорнути» closes it into its pill); a keyed create closes at once and its saving draft reopens here from the pill. The sent values as a record under «Надіслано 11 листопада о 14:32», «змінити не можна» (full contrast, no inputs, M12); primary keeps «Зберегти» with a spinner inside, `aria-disabled` + `aria-busy` («Зберігаємо» is the screen-reader status) with a spinner and `aria-disabled="true"` (M16). No «Видалити чернетку».                                                                                                                                                                                                                                         |
| saving, keyed (sheet closed)             | `optimistic-row-375`                                                                                                                                       | `optimistic-row-768`                                                                           | `optimistic-row-1440`                                                 | Optimistic row in its date group, status «Зберігаємо» in `--muted-fg` (no opacity, `aria-busy="true"`), pill «Зберігаємо −1 250,50 USD», «Відкрити».                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| saving, keyless (sheet closed)           | `keyless-saving-375`                                                                                                                                       | `keyless-saving-768`                                                                           | `keyless-saving-1440` (the pinned first table row)                    | Until Task 1.1 merges, after «Згорнути» from `inflight`: pill «Зберігаємо −1 250,50 USD» / «Витрата», «14:32», «Відкрити»; a pinned row «−1 250,50 USD», «14:32» / «Зберігаємо», «Витрата» + «Відкрити»; no row in the list until the server answers, no dot on «+» (M24).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| saved                                    | `saved-375`                                                                                                                                                | `saved-768`                                                                                    | `saved-1440`                                                          | The server row replaces the optimistic one in place; pill «Збережено −1 250,50 USD», «Відкрити».                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| failed (sheet closed)                    | `rollback-375`                                                                                                                                             | `rollback-768`                                                                                 | `rollback-1440`                                                       | The optimistic row is removed. Pill «Не збережено −1 250,50 USD» / «Витрата», «14:32», «Відкрити»; a pinned draft row «−1 250,50 USD», «14:32» / «Не збережено», «Витрата» + «Відкрити» on top of the list (desktop: the first table row); a dot on «+». The send time is in each accessible name («…, надіслано о 14:32», M15). No toast.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| unknown outcome (sheet closed)           | `unknown-closed-375`, `unknown-closed-long-375`                                                                                                            | `unknown-closed-768`                                                                           | `unknown-closed-1440`                                                 | Pill «Результат невідомий» / «−1 250,50 USD», «14:32», «Відкрити» (the foundation «?» icon in `--primary`), a pinned warning row «−1 250,50 USD», «14:32» / «Результат невідомий», «Витрата», a dot on «+». The optimistic row is removed: it is not known to exist. `unknown-closed-long-375`: the list scrolled to its end; the last row clears the pill and «+».                                                                                                                                                                                                                                                                                                                                                                                                                   |
| field error (client-side)                | `field-error-375`                                                                                                                                          | `field-error-768`                                                                              | `field-error-1440`                                                    | Nothing was sent. The amount was left at 0 and the project never picked: each field shows its own message under it («Сума має бути більшою за нуль», «Виберіть проєкт»), red outline, `aria-invalid`. A touched field validates on blur; submit validates all and focuses the first invalid field in reading order (see "Form", validation).                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| error 422 (validation)                   | `error-422-375`                                                                                                                                            | `error-422-768`                                                                                | `error-422-1440`                                                      | The draft reopened: the catalog message `FINANCE_TX_DATE_IN_FUTURE` inline on «Дата» (14 листопада 2026): «Для виконаної операції дата не може бути в майбутньому» (A1-6). Values kept, no retry button, **no «Видалити чернетку»**. The draft is an ordinary dirty form again: pill and pinned row clear, lead «Скасувати», closing asks «Вийти без збереження?».                                                                                                                                                                                                                                                                                                                                                                                                                    |
| error, not sent (definite)               | `error-definite-320` (320 × 568, the first screen), `error-definite-inventory-320` (the whole scroll), `error-definite-375`, `error-definite-keyboard-375` | `error-definite-768`                                                                           | `error-definite-1440`                                                 | The request never left (offline): alert «Транзакцію не надіслано» / «Немає з’єднання…» + «Повторити збереження» (manual) + «Видалити чернетку». With the keyboard up the alert stays above it, the primary stays reachable and «Видалити чернетку» is hidden until the keyboard closes (R3-05). An enveloped definite answer uses this layout with «Транзакцію не збережено» and the catalog message.                                                                                                                                                                                                                                                                                                                                                                                 |
| confirm discard                          | `confirm-discard-375`, `confirm-discard-unknown-375`                                                                                                       | `confirm-discard-768` (440 px alert dialog)                                                    | `confirm-discard-1440`                                                | «Видалити чернетку −1 250,50 USD?» / «Сума, поля й чек зникнуть. Цю дію не можна скасувати.» / «Залишити» (initial focus) + «Видалити» (destructive). Unknown draft: «Сума, поля й чек зникнуть із пристрою. Якщо транзакцію вже збережено, вона залишиться в списку.» Phone: action sheet over the sheet. Wider: buttons 44 px under a coarse pointer, 36 px under a fine one (M18, "Layout per device class").                                                                                                                                                                                                                                                                                                                                                                      |
| unknown outcome, keyed                   | `unknown-resubmit-375`                                                                                                                                     | `unknown-resubmit-768`                                                                         | `unknown-resubmit-1440`                                               | Foundation alert «Невідомо, чи транзакцію збережено» / «Відповідь не надійшла. Надішліть ще раз: якщо транзакцію вже збережено, друга не з’явиться.»; the sent values as a locked record (M12). «Надіслати ще раз» resubmits with the same key; «Видалити чернетку». Never automatic.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| unknown outcome, keyless                 | `unknown-keyless-375`                                                                                                                                      | `unknown-keyless-768` (44 px buttons)                                                          | `unknown-keyless-1440`                                                | Until Task 1.1 merges. Alert «Невідомо, чи транзакцію збережено» / «Відповідь не надійшла. Форма й чек залишились. Перевірте список: якщо транзакції там немає, її можна створити ще раз.»; the locked record; **no resend**; primary «Перевірити список» + «Видалити чернетку».                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| check (keyless)                          | `unknown-check-320`, `unknown-check-375`                                                                                                                   | `unknown-check-768`                                                                            | `unknown-check-1440`                                                  | Phone: the foundation check sheet «Нові записи» **replaces** the form sheet (the form stays in memory and returns on close; ✕, system back and «Закрити» close the top layer; focus returns to «Перевірити список»). Tablet and desktop: the shell-v2 560 px dialog over the side panel, which stays mounted and keeps the draft (M25). Rows tagged «нова» / «раніше»; the two gated exits are the foundation's (foundation §5; its strings, quoted there). Variants (R5-09 rule): both the no-match (gated) and the match variant apply on every class, with the same content and exits; the phone frames draw no-match, the ≥ 640 frames draw a match, and the foundation draws the rest (`check-*`, `save-failure-unknown-match-375`). The container is the only class difference. |
| reload while saving                      | `reload-while-saving-375`                                                                                                                                  | `reload-while-saving-768`                                                                      | `reload-while-saving-1440`                                            | The foundation page-kill alert for phase `sent` from the D-5 marker `{t, phase, amount, currency}`: an action sheet on the phone, the centred 440 px alertdialog from 640 (R2-01). It names the signed amount and the time; exits «Оновити список» (the boot check sheet) and «Закрити». The `armed` / `failed` phases add «Створити ще раз». No draft form behind it. Copy: foundation `page-kill-*`.                                                                                                                                                                                                                                                                                                                                                                                |
| permission-limited                       | `permission-limited-375`                                                                                                                                   | `permission-limited-768`                                                                       | `permission-limited-1440`                                             | A payout (a senior paying the company, M20: «Виплата», «сеньйор → компанія», «Від» «Сеньйор 1», «Кому» «CheekyCheeseIT»), or a transaction tied to a payout request: the warning banner («Суму виплати підтверджено виконаним переказом. Для виправлення створіть сторнувальну транзакцію.» for a payout, «Транзакцію не можна редагувати: вона прив’язана до заявки на виплату.» for a tied row, e.g. a paid salary), then a read-only label / value list (no chevrons, no inputs), lead «Закрити», no footer.                                                                                                                                                                                                                                                                       |
| dirty close                              | `dirty-close-375`                                                                                                                                          | `dirty-close-768`                                                                              | `dirty-close-1440`                                                    | Phone: action sheet. Wider: the foundation 440 px alert dialog on `--scrim`, the initial-focus ring on the safe button; buttons 44 px under a coarse pointer, 36 px under a fine one (M18). «Вийти без збереження?» / «Залишитися» (initial focus) + «Вийти» (foundation `dirty-close-confirm.3`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| kind picker                              | `kind-picker-375`                                                                                                                                          | `kind-picker-768`                                                                              | `kind-picker-1440`                                                    | Phone: a picker sheet. ≥ 640: a listbox popover anchored under the kind pill; coarse pointer = 56 px rows with a subtitle and no keys (`kind-picker-768`), fine pointer = 36 px rows with the keys 1–5 (`kind-picker-1440`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ADMIN_INCOME, USDT                       | `admin-income-usdt-375`                                                                                                                                    | `admin-income-usdt-768`                                                                        | `admin-income-usdt-1440`                                              | Explorer link only, USDT locked, «Рахунок отримувача», the obligation preview «буде створено частку …» (M29).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| EXPENSE, company funded                  | `expense-company-top-375`, `expense-company-375`                                                                                                           | `expense-company-768`                                                                          | `expense-company-1440`                                                | ADMIN (was ACCOUNTANT before its retirement), USDT link, the currency pill locked to USDT, a category chip picked. `expense-company-top-375`: the top of the sheet (amount, locked USDT pill); `expense-company-375`: scrolled to the expanded defaults, «Джерело коштів» = «Рахунок компанії» with the company balance hint on one line.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| SALARY part                              | `salary-part-375`                                                                                                                                          | `salary-part-768`                                                                              | `salary-part-1440`                                                    | Prefilled from a SALARY row: «Співробітник», «Місяць», «Уже внесено за листопад», info «Чек для зарплати додається під час виплати.» No receipt block.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ADMIN_TRANSFER, ADMIN                    | `transfer-admin-375`                                                                                                                                       | `transfer-admin-768`                                                                           | `transfer-admin-1440`                                                 | The sender is fixed «Ви», «Адміністратор 1» (no chevron); only «отримує» picks; no swap button.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| DIVIDEND                                 | `dividend-375`                                                                                                                                             | `dividend-768`                                                                                 | `dividend-1440`                                                       | USDT locked, explorer link, «Отримувач (партнер)», the company balance with the limit note.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| SENIOR_INCOME                            | `senior-income-375`                                                                                                                                        | `senior-income-768` (the SENIOR shell)                                                         | `senior-income-1440`                                                  | SENIOR: no kind pill, title «Новий дохід», project, receipt uploading.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| DROP_INCOME                              | `drop-income-375`                                                                                                                                          | `drop-income-768`                                                                              | `drop-income-1440`                                                    | DROP: title «Новий дохід», USDT link, hint «Дохід очікуватиме валідації».                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| admin edit + cascade                     | `admin-edit-cascade-375`                                                                                                                                   | `admin-edit-cascade-768`                                                                       | `admin-edit-cascade-1440`                                             | Title «Редагування», subtitle «Дохід», «було +1 200,00 USD», amount + currency, «Що зміниться» (first row «Ця транзакція»), «Дата транзакції», «Примітки». No project or receiver picker. Primary «Зберегти зміни».                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| admin edit, date changed                 | `admin-edit-date-near-375`, `admin-edit-date-reason-375`                                                                                                   | `admin-edit-date-near-768`, `admin-edit-date-reason-768`                                       | `admin-edit-date-near-1440`, `admin-edit-date-reason-1440`            | The reason field appears as soon as the day differs from the stored one. Inside the 31-day window it is «Причина зміни дати (необов’язково)» (`-date-near`). Past it (`BACKDATE_LIMIT_DAYS`) it is «Причина зміни дати (обов’язково)» with `aria-required` and the hint «Дату змінено більш ніж на 31 день. Вкажіть причину.» (`-date-reason`). **Canonical validation is client-side** on blur and on submit: «Вкажіть причину зміни дати» (`admin-edit-reason-error-*`); the server code `FINANCE_TX_DATE_EDIT_REASON_REQUIRED` is only the fallback, shown with its catalog message if the client check was bypassed (M27, R4-12).                                                                                                                                                 |
| admin edit, reason missing               | `admin-edit-reason-error-375`                                                                                                                              | `admin-edit-reason-error-768`                                                                  | `admin-edit-reason-error-1440`                                        | The server's `FINANCE_TX_DATE_EDIT_REASON_REQUIRED`: the field focused with «Вкажіть причину зміни дати».                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| admin edit, preview loading              | `admin-edit-preview-loading-375`                                                                                                                           | `admin-edit-preview-loading-768`                                                               | `admin-edit-preview-loading-1440`                                     | `role="status"` «Перераховуємо пов’язані виплати» + row skeletons; the primary is `aria-disabled` and `aria-describedby` that status.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| admin edit, preview failed               | `admin-edit-preview-error-375`                                                                                                                             | `admin-edit-preview-error-768`                                                                 | `admin-edit-preview-error-1440`                                       | Alert «Перегляд недоступний. Спробуйте ще раз» + «Повторити»; the primary is `aria-disabled` and points at the alert.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| admin edit, preview stale                | `admin-edit-stale-375`                                                                                                                                     | `admin-edit-stale-768`                                                                         | `admin-edit-stale-1440`                                               | 409 `FINANCE_CASCADE_PREVIEW_STALE`: the catalog alert + «Оновити перегляд»; the primary is `aria-disabled` until a fresh preview loads.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| admin edit, blocked                      | `admin-edit-blocked-375`                                                                                                                                   | `admin-edit-blocked-768`                                                                       | `admin-edit-blocked-1440`                                             | Alert «Зберегти не можна» / «Суму в позначених рядках не можна перерахувати. Потрібне ручне рішення. Поверніть попередню суму, щоб зберегти інші зміни, або спершу вирішіть заявку на виплату.» + «Повернути +1 200,00 USD» (filled, first) and «Відкрити заявку» (ghost, second; owner decision, open point 16); the blocked row «120,00 USD, залишиться без змін» + «Входить у заявку на виплату, суму не можна змінити»; primary `aria-disabled`.                                                                                                                                                                                                                                                                                                                                  |
| admin edit, saving                       | `admin-edit-saving-375`                                                                                                                                    | `admin-edit-saving-768`                                                                        | `admin-edit-saving-1440`                                              | Admin edit waits for the server with the sheet open: lead «Згорнути», the sent values as a locked record, primary keeps «Зберегти зміни» with a spinner inside, `aria-disabled` + `aria-busy` («Зберігаємо» is the screen-reader status) (M16).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| admin edit, not saved (definite)         | `admin-edit-error-375`                                                                                                                                     | `admin-edit-error-768`                                                                         | `admin-edit-error-1440`                                               | Alert «Зміни не збережено» / «Нічого не змінено. Дані у формі залишились. Спробуйте ще раз.»; the form stays editable with the values; «Зберегти зміни» is manual.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| edit, unknown (sheet closed)             | `edit-unknown-375`                                                                                                                                         | `edit-unknown-768`, `edit-unknown-1000`                                                        | `edit-unknown-1440`                                                   | The edited row carries «Результат невідомий», «Перевіряємо» (`aria-busy`); pill «Невідомо, чи збережено зміни» / «Дохід +1 250,50 USD», «Відкрити». No pinned draft row, no dot on «+».                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| edit, unknown resolved as saved          | `edit-unknown-resolved-320`, `edit-unknown-resolved-375`                                                                                                   | `edit-unknown-resolved-768`                                                                    | `edit-unknown-resolved-1440`                                          | The refetch matched every sent field: the marker clears, the row shows +1 250,50; pill «Зміни збережено» / «Дохід +1 250,50 USD», «Відкрити» (below 360 px the second line is «+1 250,50 USD»), kept until dismissed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| edit, saving (sheet closed)              | `edit-saving-closed-375`                                                                                                                                   | `edit-saving-closed-768`                                                                       | `edit-saving-closed-1440`                                             | After «Згорнути» from `admin-edit-saving`: the row marker «Зберігається» (`aria-busy`), the amount still the server's +1 200,00; pill «Зберігаємо зміни» / «Дохід +1 250,50 USD», «Відкрити» (M24).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| edit, failed (sheet closed)              | `edit-failed-closed-375`                                                                                                                                   | `edit-failed-closed-768`                                                                       | `edit-failed-closed-1440`                                             | A definite failure after the sheet closed: the row marker «Зміни не збережено»; pill «Зміни не збережено» / «Дохід +1 250,50 USD», «Відкрити»; a tap reopens the edit with the values and the alert of `admin-edit-error`. No pinned draft row, no dot (M24).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| edit, check the row (sheet closed)       | `edit-check-375`                                                                                                                                           | `edit-check-768`                                                                               | `edit-check-1440`                                                     | The refetch settled but the row does not match every sent field: the marker «Перевірте транзакцію»; pill «Перевірте транзакцію» / «Дохід +1 250,50 USD», «Відкрити»; a tap opens the row as the server has it (M24).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| edit, refetch failed (sheet closed)      | `edit-refetch-failed-375`                                                                                                                                  | `edit-refetch-failed-768`                                                                      | `edit-refetch-failed-1440`                                            | The refetch itself failed: the marker «Перевірте транзакцію»; the pill «Не вдалося перевірити» / «Дохід +1 250,50 USD» is one button that opens the row; «Повторити» is a **sibling** 44 px control 8 px above the pill, never inside its box (R4-13, M24).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| senior edit (rejected)                   | `senior-edit-rejected-375`                                                                                                                                 | `senior-edit-rejected-768`                                                                     | `senior-edit-rejected-1440`                                           | Title «Виправити дохід». Banner «Дохід відхилено. Після збереження він знову піде на валідацію.» + «Причина відмови: у чеку інша сума: 2 040,00 USD.»; the project as text; amount, receipt, «Примітки»; primary «Зберегти й надіслати».                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| senior edit, not saved                   | `edit-failed-375`                                                                                                                                          | `edit-failed-768`                                                                              | `edit-failed-1440`                                                    | Offline before send (A1-7): alert «Зміни не збережено» / «Немає з’єднання. Нічого не змінено, дані у формі залишились.»; values kept; manual save.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| attach receipt                           | `attach-receipt-375`                                                                                                                                       | `attach-receipt-768`                                                                           | `attach-receipt-1440`                                                 | Title «Прикріпити чек». A summary card «+2 400,00 USD», «Дохід», «Проєкт «Альфа»», «9 листопада», the receipt (uploading), no project field; primary «Прикріпити після завантаження чека».                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| replace receipt                          | `attach-replace-375`, `attach-replace-confirm-375`                                                                                                         | `attach-replace-768`; the confirm is the 440 px alert dialog of `confirm-discard-768` (a rule) | `attach-replace-1440`; the confirm as `confirm-discard-1440` (a rule) | Title «Замінити чек», primary «Замінити». Confirm «Замінити наявний чек?» / «Старий файл або посилання буде видалено без можливості відновлення.» with the cancel focused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| replace receipt, picked                  | `attach-replace-picked-375`                                                                                                                                | `attach-replace-picked-768`                                                                    | `attach-replace-picked-1440`                                          | R4-11: «Поточний чек» (muted, «буде замінено») above «Новий чек». The current receipt has no ✕: it is never deleted here. The new pick's ✕ («Скасувати новий чек») drops only the new pick and returns to the current one. «Замінити» asks first (`attach-replace-confirm-375`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| attach saved, sheet closed               | `attach-saved-closed-375`                                                                                                                                  | `attach-saved-closed-768`                                                                      | `attach-saved-closed-1440`                                            | R4-16: the PATCH saved; the sheet closed; the saved pill «Чек прикріплено» joins the results queue; the row shows its receipt icon. Saving / failed / unknown follow the edit lifecycle (no optimism, outcome on the row). While the receipt still uploads, the primary reads «Прикріпити після завантаження чека» and a tap arms it (the create's armed model); closing the sheet then keeps the armed draft as a pinned row and pill.                                                                                                                                                                                                                                                                                                                                               |
| results queue: save under a failed draft | `saved-over-unresolved-320`, `-375`                                                                                                                        | `saved-over-unresolved-768`                                                                    | `saved-over-unresolved-1440`                                          | R4-03: the failed pill keeps the base slot; this save's saved pill sits above it with «Ще 1» (the earlier unacknowledged result); nothing is replaced.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| payout request (from a blocked edit)     | `admin-edit-request-375`                                                                                                                                   | `admin-edit-request-768`                                                                       | `admin-edit-request-1440`                                             | R4-17: «Відкрити заявку» opens the blocking request read-only over the kept edit (phone: a sheet over the sheet; ≥ 640: a 560 px dialog). Hidden when the preview has no request id (OP 22).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| definite failure, 320 initial viewport   | `error-definite-320` (320 × 568), inventory `error-definite-inventory-320`                                                                                 | —                                                                                              | —                                                                     | R4-09: the first screen the user sees; the inventory frame shows the whole scroll.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

There is no "empty" state: the sheet always opens on a form, and a role without kinds (JUNIOR, HR)
never sees an entry point. Whether the request left the device, and whether the create is keyed,
decide between «Повторити збереження» (not sent), «Надіслати ще раз» (unknown, keyed) and «Перевірити
список» (unknown, keyless).

### Coverage matrix (every kind and role that creates or edits today)

| Flow                      | ADMIN                                                                                                                                                                                                                                                                                                                                                                                                                                     | SENIOR                                                                                                                                                           | DROP                                 |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| EXPENSE                   | `default`, `loading`, `kind-picker`, `long-content(-collapsed)`, `armed`, `inflight`, `optimistic-row`, `saved`, `saved-over-unresolved`, `receipt-uploading`, `error-definite(-keyboard)`, `error-422`, `rollback`, `unknown-resubmit`, `unknown-closed(-long)`, `unknown-keyless`, `unknown-check`, `confirm-discard(-unknown)`, `dirty-close`, `reload-while-saving`, `keyless-saving`, `restored(-expanded)`, `expense-company(-top)` | —                                                                                                                                                                | —                                    |
| ADMIN_INCOME              | `admin-income-usdt`, `field-error`                                                                                                                                                                                                                                                                                                                                                                                                        | —                                                                                                                                                                | —                                    |
| SALARY (new, no prefill)  | spec-only ¹                                                                                                                                                                                                                                                                                                                                                                                                                               | —                                                                                                                                                                | —                                    |
| SALARY part (row prefill) | `salary-part`                                                                                                                                                                                                                                                                                                                                                                                                                             | —                                                                                                                                                                | —                                    |
| ADMIN_TRANSFER            | `transfer-admin`                                                                                                                                                                                                                                                                                                                                                                                                                          | —                                                                                                                                                                | —                                    |
| DIVIDEND                  | `dividend`                                                                                                                                                                                                                                                                                                                                                                                                                                | —                                                                                                                                                                | —                                    |
| SENIOR_INCOME             | —                                                                                                                                                                                                                                                                                                                                                                                                                                         | `senior-income`                                                                                                                                                  | —                                    |
| DROP_INCOME               | —                                                                                                                                                                                                                                                                                                                                                                                                                                         | —                                                                                                                                                                | `drop-income`                        |
| Admin edit                | `admin-edit-cascade`, `-date-reason`, `-reason-error`, `-preview-loading`, `-preview-error`, `-stale`, `-blocked`, `-saving`, `-error`, `edit-unknown`, `edit-unknown-resolved`, `edit-saving-closed`, `edit-failed-closed`, `edit-check`, `edit-refetch-failed`                                                                                                                                                                          | —                                                                                                                                                                | —                                    |
| Edit of a rejected income | —                                                                                                                                                                                                                                                                                                                                                                                                                                         | `senior-edit-rejected`, `edit-failed`                                                                                                                            | —                                    |
| Attach / replace receipt  | same sheet (any transaction, any status)                                                                                                                                                                                                                                                                                                                                                                                                  | `attach-receipt`, `attach-replace(-confirm)` (own rows: attach while there is no receipt, any status; replace while the status is not PAID — `canAttachReceipt`) | same sheet (own rows, the same rule) |
| Non-editable transaction  | `permission-limited`                                                                                                                                                                                                                                                                                                                                                                                                                      | —                                                                                                                                                                | —                                    |

¹ SALARY without a prefill is the `salary-part` layout with empty «Співробітник» / «Місяць» pickers.
ACCOUNTANT is retired on main (#1519, #1521, #1526, #1529): its column, the `admin-income-accountant-*`
and ACCOUNTANT `transfer-*` frames and the receiver toggle / swap control are gone; the company-funded
expense and the salary part are now drawn for ADMIN, who keeps both (`availableTypes`, `canAddSalaryPart`).
MANAGER (owner PR #1530) is not drawn: open point 21.

## Layout per device class

One layout is mounted at a time. The **form body is identical** in every class; only the container,
the header hints and the initial focus change. There is no `sm:hidden` / `hidden sm:block` pair
anywhere in the sheet (today's `CascadeImpactPanel` mobile row is replaced by one list, see below).

| Class                       | Container                                                                                                                                                                                                                                                                                                                                                                                                                                         | Header                                                                                                                                                                                      | Initial focus                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| < 640 (phone)               | `ResponsiveSheet` bottom sheet at full height over the role's «Фінанси» tab, grabber, safe-area insets, a sticky submit bar above the home indicator; the decimal keyboard pushes the bar up.                                                                                                                                                                                                                                                     | Text lead «Скасувати» / «Згорнути» / «Закрити» at every width (foundation v2). The title never truncates: it wraps to two lines at most and the header grows (r8 follow-up; `restored-320`) | The receipt tile; the keyboard does not open itself |
| 640–899 (tablet portrait)   | Right side panel, 400 px, **modal**: scrim, focus trap, Esc closes. The list behind is dimmed, not reachable.                                                                                                                                                                                                                                                                                                                                     | Text lead, title left-aligned; it wraps to two lines, never an ellipsis                                                                                                                     | The receipt tile                                    |
| 900–1023 (tablet landscape) | The same 400 px modal panel, laid over the detail pane: the list column stays visible (dimmed) on its left, so the user keeps their place. Drawn: `default-1000`, `edit-unknown-1000`.                                                                                                                                                                                                                                                            | Same as 640–899                                                                                                                                                                             | The receipt tile                                    |
| 1024–1439                   | Right side panel, 420 px, modal. Fine pointer: hints «Esc» and «⌘↵», receipt hint «Перетягніть файл сюди або оберіть».                                                                                                                                                                                                                                                                                                                            | Lead + `Esc` chip                                                                                                                                                                           | The amount field                                    |
| ≥ 1440                      | Right side panel, 480 px, **non-modal**: no scrim, no `aria-modal`; the panel sits in the shell's flex row and the foundation table reflows itself: below 1032 px of main «Проєкт» rides in «Опис» as muted text, below 800 px «Тип» does too; «Сума», the amount and the code are never clipped (foundation v2 `table(w)`, R7-05; change request 8.14 adopted). Clicking another row while the form is dirty first asks «Вийти без збереження?». | Same as 1024                                                                                                                                                                                | The amount field                                    |

**Pointer, not width, decides the input hints.** Hints that need a keyboard (`Esc`, `⌘↵`, the keys 1–5
in the kind popover) and the drop-zone hint show only under `(pointer: fine)`. The kind picker is a
picker sheet below 640; from 640 it is a listbox popover under the pill, with 56 px rows, a one-line
subtitle and no key hints under `(pointer: coarse)`, and 36 px rows with the keys 1–5 under
`(pointer: fine)`. A tablet with a keyboard and trackpad therefore gets the fine-pointer variant.
**Target size follows the pointer too** (`foundation.md`: "Density follows the pointer, not the
width."; "Coarse-pointer hit areas (binding)"): confirm-dialog buttons are 44 px under
`(pointer: coarse)` at every width, an iPad at 1180 or 1366 included, and 36 px under
`(pointer: fine)` (M18). The frames stand in for the pointer by width (1024 and up drawn as fine).

**Closed-sheet slots** (foundation money-draft model): on the Фінанси phone the create entry is the docked
«Нова транзакція» button (D-8) and the pill sits full width 16 px above the dock, and bottom-right (24 px inset, 320 × 52, above the content) on tablet and desktop.
Pinned draft rows sit at the top of the list on phone and tablet, and as a 40 px first table row on
desktop. The attention dot sits on the phone dock button, the tablet rail «+», and the desktop header
«Нова транзакція».

The panel width is a container, not a breakpoint inside the form: the form never switches to two
columns.

## Form (field order and behaviour)

1. **Kind.** The type trigger comes first and is available to roles that can choose a kind. Single-kind roles
   start with the amount. An edit fixes the kind of the saved record.
2. **Amount and currency.** One baseline-aligned unit, centered on the phone and left-aligned on wider classes.
   Reserve the width of the longest currency code. Use tabular figures, 44 px or 34 px for long values,
   `inputmode="decimal"`, and `0,00` as the empty value. Lock currency when the kind or project requires it.
   Show the NBU rate and equivalent when applicable, with the same space reserved while loading.
3. **Receipt.** The empty picker, selected file, upload progress and link occupy the same 60 px slot.
   The picker accepts `image/*,application/pdf` and offers camera, photo library and Files.
   A fine pointer may drop a file. SALARY attaches its receipt at pay time.
   USDT uses one explorer-link field across empty, filled and invalid states. Its label is inside
   the 60 px slot, with the inline error below. A currency switch preserves a selected file
   and disarms a frozen submit. Offer «Замінити посиланням» and «Видалити чек». The sheet header and
   amount stay anchored while receipt errors grow the scrolling body.
4. **Деталі.** «Дата» and, on kinds that use a project, «Проєкт» open their pickers directly.
   «Опис» edits in the value track in place and returns to the row on blur. The complete value wraps.
   Kind-specific controls follow in the same group. EXPENSE uses the free-text category with three
   suggestions and the funding choice. ADMIN_TRANSFER fixes the sender and provides a receiver picker.
   SALARY retains the employee, month and already-entered payments. Existing edit permissions govern
   which controls are available, with all date changes checked on blur and submit and server fallback.
5. **Save.** The bottom bar stays reachable above the keyboard and reports progress through its
   existing busy state. Use 8 px within each form group and 24 px between groups. Saved record edits
   validate before opening any applicable confirm.

**Smart prefill (device-local, no new business data).** The last kind, currency and project used on
this device are remembered in local storage and prefilled on the next open; the date defaults to
today. Nothing is sent to the server for it. A remembered project that the user can no longer see is
dropped silently. The SALARY row action prefills employee, month and kind exactly as today's
`salaryPrefill` does.

**Validation (inline, client-side; round 3b).** The rules stay today's `useCreateTransactionValidator`
("Current"); only the timing and the texts change (`field-error-*`).

- A field validates **on blur** once the user has touched it, and again on every change after it has
  shown an error, so the message clears the moment the value becomes valid. An untouched field stays
  quiet until submit.
- Submit validates every field, moves focus to the first invalid one in reading order and keeps the
  screen-reader summary «Заповніть виділені поля» (`role="alert"`, visually hidden). Nothing is sent
  while a field is invalid.
- Each message names its field and the fix; none is generic. The amount gets two: empty → «Вкажіть
  суму», zero or below → «Сума має бути більшою за нуль» (today's single «Вкажіть коректну суму»
  retires). The pickers keep today's «Виберіть проєкт», «Виберіть отримувача», «Виберіть
  співробітника», «Виберіть отримувача-партнера»; DIVIDEND keeps «Сума перевищує баланс рахунку
  компанії»; the receipt keeps `receiptMandatoryError`'s texts. All are in Strings.

**Keyboard order and Enter.** DOM order follows the layout on every class: header lead, kind,
amount and currency, receipt, details, save. Under a fine pointer,
Enter in a single-line field (amount, «Категорія», the receipt link) submits the form, as `⌘↵` /
`Ctrl+↵` does from anywhere, «Опис» included; Enter on a picker trigger opens it. Under a coarse
pointer Enter never submits: the amount and «Категорія» carry `enterkeyhint="next"` and move to the
next empty required field, the receipt link `enterkeyhint="done"`; the iOS decimal pad has no Enter,
so the amount keyboard closes with «Готово» on its bar or a tap outside it. With the keyboard up the
footer and its primary sit directly above the bar, and the body scrolls under them (`default-keyboard-375`,
`error-definite-keyboard-375`).

### Round 5 rules (focus, pickers, receipt input)

- **Initial focus per variant (R5-08).** Phone and tablet focus the receipt picker when present. Desktop focuses the amount.
  Exceptions: SALARY and the salary part have no receipt, so focus goes to the amount; the locked record
  and `permission-limited` have no input, so focus goes to the sheet title (`tabindex="-1"`); attach /
  replace has no amount, so focus goes to the receipt tile; a restored form (D-1) keeps its variant's target,
  because the restore note is a polite status and never takes focus (foundation).
- **A picker trigger announces the popup it opens (R5-08).** Below 640 every picker trigger (kind pill,
  project, receiver, transfer cards) opens the foundation picker sheet and carries
  `aria-haspopup="dialog"`; from 640 the same trigger opens the listbox popover and carries
  `aria-haspopup="listbox"`.
- **Top-layer Back on every class (R5-08).** System back, Esc and ✕ close only the top layer: the payout
  request dialog, the check sheet or dialog, a confirm, a picker. Focus returns to the control that opened it.
- **The open picker ≥ 640 (R5-13).** The listbox popover is anchored to its trigger (8 px below, left
  edges aligned) and flips above when the space below is shorter than its content; it never leaves the
  viewport (8 px margin) and scrolls inside past its max height (min(360 px, the space on the chosen
  side)). Coarse rows stay 56 px: the 44 px target plus the one-line subtitle the touch list shows.
- **Task 1.3 change to main's `ReceiptInput` (R5-07).** Today switching to explorer-link-only mode
  (USDT) clears a picked file. The sheet instead keeps the picked file visible with explicit «Замінити»
  and «Видалити чек», disarms any frozen armed payload (it re-arms only on a new tap), and sends nothing
  until the user chooses (foundation §11 upload rules).

## Save behaviour

**Gate: Task 1.1** (an idempotency key on every create) decides which create path a kind takes; the
spec holds either way. Today DIVIDEND, USDT ADMIN_INCOME, SENIOR_INCOME, DROP_INCOME and SALARY are
keyed; EXPENSE, non-USDT ADMIN_INCOME, ADMIN_TRANSFER and the company deposit are keyless. After Task
1.1 every create kind is keyed, EXPENSE included, so the `unknown-resubmit-*` frames (drawn on EXPENSE)
show the post-1.1 state and the `unknown-keyless-*` frames show the same EXPENSE draft before it.

- **Submit is never `disabled` for validity.** A tap on an invalid form moves focus to the first
  invalid field and shows its inline message. A tap while a write is in flight does nothing: the
  primary is `aria-disabled="true"` and announces «Зберігаємо» (one request per tap).
- **A tap while form data loads** (projects, receivers, the NBU rate: `loading-*`) validates what is
  loaded. A required picker that is still loading counts as empty: focus moves to it and its inline
  line reads «Список ще завантажується». No request leaves until the picker has a value.
- **Armed save.** A save tapped while the receipt uploads (primary «Зберегти після завантаження чека»)
  is queued: «Збережеться −1 250,50 USD після завантаження чека» with «Не зберігати автоматично» to
  cancel the queue. The lead becomes «Згорнути»; collapsing keeps the draft and the upload.

**Outcome classes** (foundation `primitives-v2.md` §5, word for word; every write on this sheet uses
them, create and edit):

| Class    | What the client saw                                                                                                                                                                                       | Was anything written? |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| 422      | A validation error on a field                                                                                                                                                                             | No                    |
| Definite | Another 4xx with the app's error envelope; a 500 / 503 with the envelope on an endpoint Wave 1 verified (one DB transaction, post-commit errors swallowed); or the app knew it was offline before sending | No                    |
| Unknown  | A 502 / 504 from the gateway, a Cloudflare 524, a 5xx without the envelope, an enveloped 500 / 503 on an unverified endpoint, a connection dropped after the request left, a client timeout               | Maybe                 |

«Транзакцію не збережено» and «Зміни не збережено» appear only for a definite failure (and the
checked "not saved" result of an unknown edit, below). An unknown outcome never says «не збережено».

**The closed-sheet lifecycle (keyed create).** One model at 375, 768, 1000 and 1440; only the slots
differ (see "Layout per device class"). Amounts carry the sign the list row uses: `−` for EXPENSE,
SALARY, DIVIDEND and PAYOUT, `+` for incomes, no sign for ADMIN_TRANSFER (money moves between admins).

| Step    | When                                          | List                                                                                                                                                  | Pill                                                                                  | Dot on «+» |
| ------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------- |
| saving  | Save tapped on a valid form; the sheet closes | Optimistic row in its date group, status «Зберігаємо» in `--muted-fg` (no opacity), `aria-busy="true"`                                                | «Зберігаємо −1 250,50 USD», «Відкрити», spinner                                       | no         |
| saved   | 2xx                                           | The server row replaces the optimistic row in place (no jump)                                                                                         | Snackbar «Збережено −1 250,50 USD» with «Відкрити» (6 s)                              | no         |
| failed  | A definite failure (table above)              | The optimistic row collapses (200 ms). A pinned draft row on top: «−1 250,50 USD», «14:32» / «Не збережено», «Витрата» + «Відкрити», destructive tone | «Не збережено −1 250,50 USD» / «Витрата», «14:32», «Відкрити»                         | yes        |
| unknown | An unknown outcome (table above)              | The optimistic row collapses: it is not known to exist. A pinned warning row «−1 250,50 USD», «14:32» / «Результат невідомий», «Витрата» + «Відкрити» | «Результат невідомий» / «−1 250,50 USD», «14:32», «Відкрити», «?» icon in `--primary` | yes        |

Every pinned draft row and every draft pill carries the send time «14:32», so two drafts of the
same amount differ (M15). On the pinned row it sits on the amount line, which never truncates; on the
pill it sits in the second line («Витрата», «14:32», «Відкрити», unknown «−1 250,50 USD», «14:32»,
«Відкрити»). The accessible names carry it too: «Відкрити чернетку −1 250,50 USD, надіслано о 14:32»
and «…, надіслано о 14:32. Відкрити». The foundation row has no time slot and no time in its name:
change request 8.8.

**The keyless create** (before Task 1.1). Nothing is shown optimistically: the sheet stays open in
the locked `inflight` state while the request runs. «Закрити» leaves the progress indicator visible
(`keyless-saving-*`). Draft rows and the create-action dot appear in armed, failed or unknown states. Saved and definite failure follow
the table above. An
unknown outcome keeps the draft read-only (`unknown-keyless-375`, `unknown-keyless-1440`): the
foundation alert «Невідомо, чи транзакцію збережено» / «Відповідь не надійшла. Форма й чек
залишились. Перевірте список: якщо транзакції там немає, її можна створити ще раз.», the sent values
as a record under «Надіслано 11 листопада о 14:32», «змінити не можна», **no resend button**, the
filled primary «Перевірити список» and «Видалити чернетку» under it. «Перевірити список» opens the
foundation check sheet «Нові записи», which **replaces the form sheet** on the phone (foundation §11, shell-v2
§8: the form stays in memory and returns when the check sheet closes; ✕, system back and «Закрити»
close the top layer only, and focus returns to «Перевірити список») (`unknown-check-375`, `-320`); on tablet and desktop
the shell-v2 560 px dialog over the panel, which stays mounted and keeps the draft (`unknown-check-768`,
`unknown-check-1440`; M25): «Шукаємо: −1 250,50 USD»,
«Витрата», «без опису», «надіслано 14:32», «Лише ваші записи з 14:27», the row tags and the two exits
«Є в списку: закрити чернетку» / «Немає: створити ще раз» (gated, foundation §5).

- **Results queue.** Failed and unknown results are identified and acknowledged by write ID.
  The active result holds the base slot. A sibling «Ще {n}» counts hidden unresolved writes and opens
  «Результати збереження». The failed create remains pinned immediately before the first day group.
- **Success snackbar.** One success appears at a time, 8 px above an active pill when present.
  Use 4 s without an action and 6 s with one. Pause on hover, focus and while the tab is hidden.
  A save over an unresolved result adds its normal row and displays a snackbar. The earlier result
  remains reachable in the queue. The −320,00 USD example is in `saved-over-unresolved-*`.

- **«Відкрити»** on a failed or unknown draft reopens the sheet in the matching state:
  - 422 → `error-422`: inline on the field; the draft becomes an ordinary dirty form (pill and pinned row
    clear, lead «Скасувати», closing asks «Вийти без збереження?» and leaving discards the draft);
  - definite, offline before sending → `error-definite`: «Транзакцію не надіслано» / «Немає
    з’єднання…», «Повторити збереження»;
  - definite, an enveloped answer (403, 409, a 4xx, a verified 500 / 503) → the same `error-definite`
    layout with the title «Транзакцію не збережено» and the catalog message for the server's error
    code; «Повторити збереження» stays (nothing was written, so a manual resend is safe), and so does
    «Видалити чернетку»;
  - unknown, keyed → `unknown-resubmit` («Надіслати ще раз», the same key, by hand only);
  - unknown, keyless → `unknown-keyless` («Перевірити список», no resend).

  On a saving draft it reopens `inflight`.

- **The title of a saved row.** The row title is the description; without one, the EXPENSE category;
  without either, the kind label. The sample has no description, so the row reads «Оплата послуги».
- **Nothing retries automatically.** Not a definite failure, not an unknown outcome, not a reconnect.
- **A reload or tab kill while a write is in flight** (`reload-while-saving-375`, `-768`, `-1440`). The draft lives in
  memory, so it is gone; the foundation page-kill marker `{t, phase, amount, currency}` (D-5: the
  signed amount and the currency, never a payload or a receipt) survives in local storage. At the next
  boot «Фінанси» shows the foundation page-kill alert for the phase: an action sheet on the phone, the
  centred 440 px alertdialog from 640 (R2-01, never an inline alert). `armed` / `failed` → «Транзакцію
  −1 250,50 USD не збережено: о 14:32 …» + «Створити ще раз» (opens a form with only that amount and
  currency) / «Зрозуміло»; `sent` → «Результат збереження транзакції −1 250,50 USD о 14:32 невідомий. …»
  - «Оновити список» (the boot check sheet) / «Закрити». The copy is the foundation's (`page-kill-*`,
    primitives-v2 §12). A reload while an edit is in flight or unknown leaves the same marker, extended to edits
    (M28): the transaction id and the send time, never an amount or a field value. After boot that row
    carries «Перевірте транзакцію» until a refetch settles it (the "check the row" rules below). The
    values entered in the edit are lost.

**«Видалити чернетку» (discard).** Shown only in `error-definite`, `unknown-resubmit` and
`unknown-keyless`, as a ghost destructive button under the primary. Never in 422 (the draft is an
ordinary form again; closing it asks «Вийти без збереження?»), never in flight. A tap opens a confirm:
«Видалити чернетку −1 250,50 USD?» / «Сума, поля й чек зникнуть. Цю дію не можна скасувати.», buttons
«Залишити» (initial focus) and «Видалити» (destructive) (`confirm-discard-*`). For an unknown draft the
description reads «Сума, поля й чек зникнуть із пристрою. Якщо транзакцію вже збережено, вона
залишиться в списку.» (`confirm-discard-unknown-375`). Phone: an action sheet over the sheet; wider: the
foundation 440 px alert dialog (buttons follow the pointer, "Layout per device class").

### Edit lifecycle (admin edit, senior edit, attach / replace receipt)

**Money edit confirm (owner, 2026-11-30).** After validation and any required cascade preview, a
changed amount or destination opens `edit-confirm-money-*` before sending. It is the foundation's structured
confirm (`moneyEditConfirm()`, owner look 2026-11-30: the old stacked lines were "just a wall of text"), three
proximity groups 32 apart, rows inside a group 8 apart: the record (title, the date as a muted caption); a
right-aligned tabular grid «Було» (muted, struck through), «Стане» (larger, bold), «Різниця» (signed); then the
actions. Phone: a bottom card over the sheet, actions stacked full width; ≥ 640: a 520 px centred dialog, the two
actions as equal halves of the footer (owner 2026-12-06; 44 px under a coarse pointer, 36 px under a fine one). For a destination change,
show both destination values and the full stored address and network when the destination is a wallet.
«Зберегти зміну» sends once. «Повернутися до форми», Esc or system Back close only the confirm, keep
the entered data and return focus to Save. Description, project, date and other non-money changes save
directly and show «Зміни збережено» with «Скасувати» for 6 s (`edit-details-saved-*`).

Edits are not creates: **never optimistic** (today's behaviour), **no idempotency key**, **never
retried automatically**. Their outcome lives on the edited transaction's own row and in the pill;
an edit never makes a pinned draft row and never puts a dot on «+». The row marker is the finance
list's (the finance-list screen spec, `finance-list.md` on its design branch: «Зберігається»,
«Результат невідомий»). The pill names the kind and the signed
amount of the edited transaction (the new amount when the edit changed it). Sample: admin edit of an
income, «Дохід +1 250,50 USD» (was 1 200,00).

| Step              | When                             | Sheet                                                                                                                                                                                                                                                                                                                                            | Pill (sheet collapsed or closed)                                   | Row marker                                                                                     |
| ----------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| saving            | «Зберегти зміни» on a valid form | Stays open, locked: lead «Закрити», the sent values as a record under «Надіслано 11 листопада о 14:32», «змінити не можна», primary keeps «Зберегти зміни» with a spinner inside, `aria-disabled` + `aria-busy`; «Зберігаємо» is the screen-reader status (`admin-edit-saving-*`). «Згорнути» closes it into the pill (`edit-saving-closed-375`) | «Зберігаємо зміни» / «Дохід +1 250,50 USD», «Відкрити»             | «Зберігається» (spinner)                                                                       |
| saved             | 2xx                              | Closes; focus returns to the row, which shows the new values                                                                                                                                                                                                                                                                                     | «Зміни збережено» / «Дохід +1 250,50 USD», «Відкрити»              | none                                                                                           |
| failed (definite) | A definite failure               | Stays open with the values: inline alert «Зміни не збережено» + the cause («Нічого не змінено. Дані у формі залишились. Спробуйте ще раз.» or the catalog message), primary «Зберегти зміни» (manual) (`admin-edit-error-*`; senior edit: `edit-failed-375`). If the sheet was collapsed: `edit-failed-closed-375`                               | «Зміни не збережено» / «Дохід +1 250,50 USD», «Відкрити»           | «Зміни не збережено» (`--warning`: the foundation row tag has a muted and a warning tone only) |
| unknown           | An unknown outcome               | Closes (A1-3); the entered values stay in memory under the marker                                                                                                                                                                                                                                                                                | «Невідомо, чи збережено зміни» / «Дохід +1 250,50 USD», «Відкрити» | «Результат невідомий» + «Перевіряємо»                                                          |

**Resolving an unknown edit** (M3). The screen refetches that one transaction at once; this is a read,
never a resend. It compares the fields the edit sent:

- **all match → saved** (`edit-unknown-resolved-375`, `-320`): the marker clears and the success snackbar shows
  «Зміни збережено» / «Дохід +1 250,50 USD», «Відкрити» (below 360 px the second line is «+1 250,50
  USD»; it waits to be dismissed, like every result);
- **none match → not saved**: the marker reads «Зміни не збережено», and «Відкрити» reopens the form
  unlocked with the entered values and the alert «Зміни не збережено» / «Транзакцію перевірено: змін у
  ній немає. Введене залишилось. Збережіть ще раз.» The save is manual; for admin edit it is
  unavailable until a fresh cascade preview has loaded;
- **some match, or the row changed since** (A1-2), **or** the refetch or a later save returns 400
  `FINANCE_EDIT_REJECTED_ONLY` / 409 `FINANCE_CASCADE_PREVIEW_STALE` → "check the row": the marker
  reads «Перевірте транзакцію», the pill «Перевірте транзакцію» / «Дохід +1 250,50 USD», «Відкрити»
  (`edit-check-375`), and
  «Відкрити» opens the sheet on the server's current values with the alert «Перевірте транзакцію» /
  «Частину змін могли зберегти, або транзакцію змінили. Звірте значення, перш ніж зберігати ще раз.»;
  never «не збережено»;
- **the refetch fails** (`edit-refetch-failed-375`): the marker reads «Перевірте транзакцію»; the pill
  reads «Не вдалося перевірити» / «Дохід +1 250,50 USD» with a separate 44 px «Повторити» on its second
  row (it repeats the refetch, not the edit); the pill body opens the row. «Повторити» does not move up
  to the first row: the foundation pill is 320 px wide on every class, and its first row has about
  110 px left after the icon, the padding and a «Повторити» button about 120 px wide, while «Не вдалося перевірити» needs about
  150 px (`edit-refetch-failed-375`, `-768`, `-1440`).

**Rank of edit pills in the one slot** (M24). The foundation ranks drafts only (unknown > failed > in
flight > armed > saved, foundation §11). An edit pill takes the rank of the draft state it matches: an
unknown edit, «Перевірте транзакцію» and «Не вдалося перевірити» rank as an unknown draft; a failed
edit as a failed draft; a saving edit as an in-flight draft; a saved edit as a saved draft. On a tie
the newer write shows. A hidden edit keeps its row marker, so it is never lost (change request 8.9).

| Flow           | Saving                                    | Notes                                                                                                                                                           |
| -------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin edit     | Waits, sheet locked (`admin-edit-saving`) | The server recomputes the derivatives (shares, invoice). A save after an unknown always runs a fresh cascade preview first.                                     |
| Senior edit    | Waits, sheet locked                       | `PATCH` of a REJECTED SENIOR_INCOME; a 400 `FINANCE_EDIT_REJECTED_ONLY` is definite when it is the first answer («Редагувати можна лише відхилені транзакції»). |
| Attach receipt | Waits, sheet locked                       | `PATCH /transactions/:id/receipt`; snackbar «Чек прикріплено» or «Чек замінено» (today's toasts).                                                               |

**Cascade block.** When a derivative row cannot be recomputed, the server marks the save as blocked:
alert «Зберегти не можна» / «Суму в позначених рядках не можна перерахувати. Потрібне ручне рішення. Поверніть попередню суму, щоб зберегти інші зміни, або спершу вирішіть заявку на виплату.» and two next steps under it (owner decision 2026-11-18, open point 16), in this order:

1. **«Повернути +1 200,00 USD»** — first and the stronger of the two (filled `secondary`, 44 px). It
   puts the old amount back in the form and reruns the preview; it saves nothing. The other edits
   («Дата транзакції», «Примітки», the receipt) stay, and «Зберегти зміни» becomes available once the
   new preview is not blocked.
2. **«Відкрити заявку»** — second, a ghost button (`aria-haspopup="dialog"`). It opens the payout
   request that blocks the save in today's `PayoutDetailDialog`, **over** the sheet: a centred dialog
   over the side panel from 640 (as the check dialog, M25), a full-height dialog over the edit sheet
   on the phone. The sheet stays mounted with every unsaved edit, so there is nothing to warn about
   and no «Вийти без збереження?». Closing the dialog («Закрити» / «Скасувати», `Esc`) returns focus
   to «Відкрити заявку». If the request changed while it was open (for example, a manual
   confirmation), the sheet reruns the preview on return; while it loads the rows show
   `admin-edit-preview-loading-*`.

The footer «Зберегти зміни» stays unavailable in both cases until the preview is no longer blocked.
Layout: the two buttons share one wrapping row (gap 8). At 1440 (480 px panel) they fit side by
side; at 375 and in the 400 px panel at 768 «Відкрити заявку» wraps to its own row under
«Повернути», left-aligned. DOM and focus order follow the visual order in both cases.

**Who sees «Відкрити заявку».** Only a viewer who may read that request: `GET /payout-requests/:id`
is `@Roles('ADMIN', 'SENIOR', 'DROP')` (main, after the ACCOUNTANT retirement), and the service narrows SENIOR and DROP to their
own requests. The admin edit's preview, `GET /transactions/:id/edit-preview`, is `@Roles('ADMIN')`, so
today the viewer is always an ADMIN and the button shows whenever the block names a request. It shows
only for the reason `LINKED_TO_PAYOUT_REQUEST`; `PAYOUT_FAMILY` and the ledger-fact reasons offer
«Повернути» alone. **Data gap:** the preview response carries `blockedReason` but no request id, so
the coder adds the blocking request's id to the response (see "Data"); until it exists, the button is
not shown and «Повернути» is the only step. The blocked row keeps its old value («120,00 USD, залишиться без змін») with the reason «Входить у заявку на виплату, суму не можна змінити» (destructive), and the primary is `aria-disabled` (`admin-edit-blocked`).
The reason line comes from today's `CASCADE_BLOCKED_REASON_OWN_MESSAGES`. A row that will not be
recomputed but does not block (an invoice) reads «…, залишиться без змін» + «Не перерахується
автоматично: потрібна ручна звірка» (warning).

**Admin edit, the other preview and date states.** «Зберегти зміни» needs a loaded, fresh preview.
While it loads, «Що зміниться» shows `role="status"` «Перераховуємо пов’язані виплати» and row
skeletons (`admin-edit-preview-loading-375`). When it fails it shows the alert «Перегляд недоступний.
Спробуйте ще раз» + «Повторити» (`admin-edit-preview-error-375`). After a 409
`FINANCE_CASCADE_PREVIEW_STALE` it shows the catalog alert «Дані змінилися після попереднього
перегляду. Оновіть його і збережіть ще раз» + «Оновити перегляд» (`admin-edit-stale-*`). In all three
the primary is a flat `--secondary` fill with `aria-disabled="true"` and `aria-describedby` on the
status or alert, never a dimmed primary (A1-9). «Причина зміни дати» (placeholder «Для дат давніших
за 31 день») appears under «Дата транзакції» as soon as the day differs from the stored one, as
today's `TxDateField` does; it is required only when the new date is older than the 31-day window
(`BACKDATE_LIMIT_DAYS`; the server's date policy) (M27, `admin-edit-date-reason-*`). A save past the
window without it returns `FINANCE_TX_DATE_EDIT_REASON_REQUIRED`, and the
field shows «Вкажіть причину зміни дати»
(`admin-edit-reason-error-375`). A definite failure keeps the form editable under «Зміни не збережено»
(`admin-edit-error-*`).

## Closing

| Situation                                                                             | Phone                                                                                                                                                                                        | Panel < 1440                                                                                                                                                                                                                                                                  | Panel ≥ 1440 (non-modal)                                                                  |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Clean form                                                                            | Drag down, scrim tap or «Скасувати» close                                                                                                                                                    | Esc, scrim, «Скасувати»                                                                                                                                                                                                                                                       | Esc, «Скасувати», or a click on another row                                               |
| Dirty form (typed, not saved; also 422)                                               | Action sheet «Вийти без збереження?»                                                                                                                                                         | The foundation 440 px alert dialog on `--scrim`, ring on «Залишитися»; buttons 44 px under a coarse pointer, 36 px under a fine one (M18)                                                                                                                                     | The same dialog; on a row click it asks before switching                                  |
| In flight (a keyless create or an edit waiting; a keyed draft reopened from its pill) | Lead «Закрити» closes. Progress stays in the saving indicator until the response.                                                                                                            | Same                                                                                                                                                                                                                                                                          | Same                                                                                      |
| A money draft (armed, failed, unknown outcome)                                        | «Згорнути» keeps the draft, no confirm                                                                                                                                                       | Same                                                                                                                                                                                                                                                                          | Same                                                                                      |
| The service worker has a new version (M19)                                            | A dirty form, an upload in flight and a write in flight each hold the reload through the plan's Task 0.6 guard: `useReloadGuard(active, 'dirty-form'                                         | 'upload')`for the form and the receipt,`holdReload('mutation')`for the write; busy =`isReloadHeld() \|\| queryClient.isMutating() > 0`. The reload waits for the next idle navigation. No `beforeunload` prompt. A user-initiated reload or tab kill is M9 ("Save behaviour") | Same                                                                                      | Same |
| Payout request dialog (R4-17)                                                         | ✕, «Закрити», system back, a scrim tap or a drag down close it; focus returns to «Відкрити заявку»; the edit stays as it was. Focus trap while open; reduced motion: no slide, a 150 ms fade | `Esc`, system back, ✕, «Закрити»; focus trap; focus returns to «Відкрити заявку»; reduced motion: a 150 ms fade                                                                                                                                                               | Same as < 1440: the dialog is modal over the non-modal panel (its scrim covers the panel) |

Tests that cover the reload guard, named as the plan has them (Task 0.6, Step 1): `does not reload on
visibilitychange while busy`, `reloads on the next idle navigation`, `still reloads on hide when idle`,
`release is idempotent`, `onReloadReleased fires once when the last hold drops`; Step 5 Simulator AC:
"open the transaction form, type an amount, trigger a deploy (bump SW), open and close the photo picker
→ no reload, amount intact; navigate → reload happens". Task 1.3 adds for this sheet: `submit is
disabled while the write is in flight`, `unknown outcome resubmits with the same idempotencyKey`,
`optimistic row is replaced by the server row`, `optimistic row is rolled back to a pill and a pinned row,
no toast, on failure` (open point 10), `balance, partner-stats and dashboard keys are invalidated after a create`; open point 10
amends two of them.

Focus returns to the element that opened the sheet (the header button, the row, or the pill). After a
create it moves to the optimistic row.

## Interaction and motion

- Phone sheet: slides up 280 ms `cubic-bezier(0.32, 0.72, 0, 1)`, follows the finger on drag, dismiss
  over 30 % of the height or a fast flick. Panel: slides in from the right 220 ms ease-out, scrim fades
  150 ms.
- The optimistic row fades in 150 ms. A failure collapses it 200 ms, then the pinned row slides in
  and the pill changes; no toast (the results queue holds unresolved outcomes).
- Date and project open their pickers from the value rows. The description swaps in place.
- `prefers-reduced-motion: reduce` replaces every slide and collapse with a 100 ms opacity fade; the
  upload progress bar keeps moving because it carries information.
- Keyboard (fine pointer): `⌘↵` / `Ctrl+↵` submits, Enter in a single-line field submits, `Esc`
  closes (or asks), the keys 1–5 pick a kind in the open kind popover. Tab order and the coarse-pointer
  Enter: "Form", keyboard order.

## Field parity (no capability removed)

| Today                                                                                                                                                                     | In the sheet                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| «Тип операції» select                                                                                                                                                     | Kind pill (picker sheet / listbox popover), prefilled with the last kind                                                                                                                                                                                                                                                                                                               |
| `ProjectSelectSection`                                                                                                                                                    | «Проєкт» picker in the kind block, only for the kinds that require a project; EXPENSE has no project field (`createExpenseSchema`; M23, open point 19)                                                                                                                                                                                                                                 |
| `AmountCurrencyInput`, USDT lock for a USDT project                                                                                                                       | Amount field + currency pill, lock icon on the pill                                                                                                                                                                                                                                                                                                                                    |
| «Дата транзакції», `TxDateField` (edit)                                                                                                                                   | «Дата» in the defaults row (create) or a field (admin edit); inline error for a closed month                                                                                                                                                                                                                                                                                           |
| `ReceiptField` / `ReceiptInput` (file XOR link, USDT link only)                                                                                                           | The receipt block, same XOR and USDT rule; the upload no longer dies with the dialog                                                                                                                                                                                                                                                                                                   |
| NBU rate                                                                                                                                                                  | The rate line under the amount                                                                                                                                                                                                                                                                                                                                                         |
| «Рахунок отримувача» + company balance (ADMIN_INCOME, ADMIN)                                                                                                              | Same picker; picking «Рахунок компанії» shows its balance                                                                                                                                                                                                                                                                                                                              |
| `ObligationPreviewBanner`                                                                                                                                                 | Obligation card under the receiver                                                                                                                                                                                                                                                                                                                                                     |
| ACCOUNTANT receiver toggle                                                                                                                                                | Retired with the ACCOUNTANT role on main (#1519); ADMIN picks «Рахунок отримувача», company included                                                                                                                                                                                                                                                                                   |
| SALARY «Співробітник», «Місяць», `ExistingSalaryParts`                                                                                                                    | Same fields + the list «Уже внесено за <місяць>» (manual / automatic parts)                                                                                                                                                                                                                                                                                                            |
| EXPENSE «Джерело коштів», «Категорія» (free text) + suggestion chips                                                                                                      | «Категорія» free-text field + suggestion chips; «Джерело коштів» in the expanded defaults, named in the row                                                                                                                                                                                                                                                                            |
| ADMIN_TRANSFER direction                                                                                                                                                  | Stacked picker cards; the ADMIN's sender is fixed (the ACCOUNTANT swap retired with the role)                                                                                                                                                                                                                                                                                          |
| DIVIDEND balance, partner, amount ≤ balance                                                                                                                               | Same, with the limit note under the balance                                                                                                                                                                                                                                                                                                                                            |
| «Примітки (необов’язково)»                                                                                                                                                | «Опис» in the defaults row (the same `notes` field); «Примітки» in admin edit                                                                                                                                                                                                                                                                                                          |
| Field-error summary «Заповніть виділені поля»                                                                                                                             | Focus moves to the first invalid field; the summary stays for screen readers (`role="alert"`)                                                                                                                                                                                                                                                                                          |
| `AdminEditTransactionDialog` fields: amount, currency, date, «Категорія» (EXPENSE), «Місяць» (SALARY), «Примітки»; the receipt for ADMIN_INCOME / SENIOR_INCOME / EXPENSE | Exactly that set; no project, receiver or kind picker. The receipt card shows for those three kinds only, with the text button «Замінити» and a 44 px ✕ icon button named «Видалити чек» (today «Видалити файл»). Removing only clears the field; nothing is saved before «Зберегти». Subtitle «<kind>», «було <signed old> <CODE>»; amount lock note and PAID currency lock unchanged |
| `CascadeImpactPanel` (table + `sm:hidden` mobile row)                                                                                                                     | One list «Що зміниться» at every width, first row «Ця транзакція»; the blocking message unchanged                                                                                                                                                                                                                                                                                      |
| Non-editable banner                                                                                                                                                       | `permission-limited` read-only view                                                                                                                                                                                                                                                                                                                                                    |
| Admin edit toasts (invoice not reissued / diverged)                                                                                                                       | Unchanged (they report a server-side follow-up, not the save itself)                                                                                                                                                                                                                                                                                                                   |
| Senior edit: receipt sent only if changed                                                                                                                                 | Unchanged                                                                                                                                                                                                                                                                                                                                                                              |
| DROP toast «Дохід зареєстровано, очікує валідації», DIVIDEND toast                                                                                                        | Replaced by the success snackbar; the DROP row carries its pending-validation status in the list                                                                                                                                                                                                                                                                                       |
| **Admin edit** (`AdminEditTransactionDialog`, against today's code)                                                                                                       |                                                                                                                                                                                                                                                                                                                                                                                        |
| Title «Редагувати транзакцію» + inline «<kind>», «<amount>»; sr-only description «Редагування транзакції»                                                                 | Title «Редагування» + subtitle «Дохід», «було +1 200,00 USD». Shortened so the phone header fits beside the lead (open point 12)                                                                                                                                                                                                                                                       |
| Amount + currency; amount lock note; currency locked on a PAID row                                                                                                        | Unchanged                                                                                                                                                                                                                                                                                                                                                                              |
| `TxDateField` + date-move reason                                                                                                                                          | «Дата транзакції» + «Причина зміни дати»: the reason field appears as soon as the day differs from the stored one and is required only past the 31-day window (`BACKDATE_LIMIT_DAYS`; M27) (`admin-edit-date-reason`, `admin-edit-reason-error`)                                                                                                                                       |
| «Категорія» (EXPENSE, placeholder «Категорія витрати»), «Місяць» (SALARY)                                                                                                 | Unchanged, shown only for those kinds                                                                                                                                                                                                                                                                                                                                                  |
| «Примітки», placeholder «Додаткова інформація»                                                                                                                            | Unchanged                                                                                                                                                                                                                                                                                                                                                                              |
| `CascadeImpactPanel`: loading «Перераховуємо пов’язані виплати» (Russian today), stale «Обновить предпросмотр» (Russian today), blocked «Зберегти не можна: »             | The same three states in uk: `admin-edit-preview-loading`, `admin-edit-stale` («Оновити перегляд»), `admin-edit-blocked`, plus the preview error with «Повторити» and the one-tap «Повернути +1 200,00 USD»                                                                                                                                                                            |
| Footer «Скасувати» / «Зберегти» («Збереження…»), `disabled` while pending, blocked or stale                                                                               | Lead «Скасувати»; primary «Зберегти зміни», `aria-disabled` with `aria-describedby` on the reason, never `disabled` (A1-9)                                                                                                                                                                                                                                                             |
| Toast «Зміни збережено»                                                                                                                                                   | The snackbar «Зміни збережено» with «Відкрити» or «Скасувати» according to what changed                                                                                                                                                                                                                                                                                                |
| **Senior edit** (`EditSeniorIncomeDialog`)                                                                                                                                |                                                                                                                                                                                                                                                                                                                                                                                        |
| Title «Виправити транзакцію», sr-only «Виправлення транзакції»                                                                                                            | Title «Виправити дохід»: the only kind it edits is an income (open point 17)                                                                                                                                                                                                                                                                                                           |
| Rejection panel «Причина відмови:» + `rejectionReason`                                                                                                                    | Banner «Дохід відхилено. Після збереження він знову піде на валідацію.» + «Причина відмови:» + the reason                                                                                                                                                                                                                                                                              |
| «Проєкт» as plain text                                                                                                                                                    | Unchanged (text, no picker)                                                                                                                                                                                                                                                                                                                                                            |
| Amount + currency, `ReceiptInput` (sent only if changed), «Примітки» / «Додаткова інформація»                                                                             | Unchanged                                                                                                                                                                                                                                                                                                                                                                              |
| Primary «Надіслати повторно» («Збереження…»), `disabled` while pending                                                                                                    | «Зберегти й надіслати» (open point 17: keep today's «Надіслати повторно» if the owner prefers the catalog), `aria-disabled` while saving                                                                                                                                                                                                                                               |
| **Attach / replace receipt** (`AttachReceiptSheet`)                                                                                                                       |                                                                                                                                                                                                                                                                                                                                                                                        |
| Title «Прикріпити чек» / «Замінити чек»                                                                                                                                   | Unchanged                                                                                                                                                                                                                                                                                                                                                                              |
| `AttachReceiptSheet` summary card (type badge + `fmtAmount(tx.amount, tx.currency)`)                                                                                      | The same read-only card, plus the project and the date: «+2 400,00 USD», «Дохід», «Проєкт «Альфа»», «9 листопада», so the user sees what the receipt belongs to (R3-11)                                                                                                                                                                                                                |
| `ReceiptInput` (file XOR link)                                                                                                                                            | The receipt block, same XOR and USDT rule                                                                                                                                                                                                                                                                                                                                              |
| Primary «Прикріпити» / «Замінити», `disabled` until a new receipt is set                                                                                                  | «Прикріпити» / «Замінити», never `disabled`: a tap without a receipt focuses the tile with today's «Прикріпіть чек або вкажіть посилання на підтвердження»; while uploading «Прикріпити після завантаження чека» (armed)                                                                                                                                                               |
| Confirm «Замінити наявний чек?» / «Старий файл/посилання буде видалено без можливості відновлення.»                                                                       | Unchanged (`attach-replace-confirm-375`), cancel focused                                                                                                                                                                                                                                                                                                                               |
| Toasts «Чек прикріплено» / «Чек замінено»                                                                                                                                 | The snackbar «Чек прикріплено» / «Чек замінено»                                                                                                                                                                                                                                                                                                                                        |

## Data (what each layout reads)

Every layout reads exactly the same queries; the container is the only difference. No new endpoint,
no new business field, no new KPI, with one exception the owner's decision on open point 16 needs:
the admin edit's preview response (`cascadeEditPreviewResponseSchema`, `GET
/transactions/:id/edit-preview`) gains the id of the payout request that blocks the save, `null`
unless `blockedReason` is `LINKED_TO_PAYOUT_REQUEST`. «Відкрити заявку» passes it to today's
`PayoutDetailDialog`, which reads `['payout-request', id]` (`GET /payout-requests/:id`) as it does
now. The field reaches only ADMIN (the preview route is `@Roles('ADMIN')`); the field name is the
coder's.

| Query                                           | Used for                                                                              | Notes                                                                                   |
| ----------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `['transactions']` (the finance list, Task 1.2) | The optimistic row and its rollback                                                   | The sheet writes into that cache through 1.2's key; this spec does not define its shape |
| `['projects']`                                  | «Проєкт» picker for the kinds that require one (not read for EXPENSE, M23), USDT lock | Unchanged                                                                               |
| `['exchange-rate', date]`                       | NBU rate line                                                                         | Unchanged; only for a non-USD / non-USDT currency                                       |
| The users / admins / partners queries of today  | Receiver, employee, partner, transfer cards                                           | Unchanged hooks                                                                         |
| `['company-account']`                           | Company balance (ADMIN_INCOME, EXPENSE, DIVIDEND)                                     | Unchanged                                                                               |
| Existing salary parts of today                  | «Уже внесено за <місяць>»                                                             | Unchanged                                                                               |

**Invalidations after a resolved save (exact keys).** Today `useCreateTransactionMutation`
invalidates `['transactions']` and `['finance-summary']`, plus `['company-account']` for DIVIDEND and
company-funded EXPENSE. The sheet keeps that and adds the creator's dashboard summary:

| Kind                       | Keys invalidated on success                                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EXPENSE (ordinary)         | `['transactions']`, `['finance-summary']`, role summary                                                                                                         |
| EXPENSE (company-funded)   | `['transactions']`, `['finance-summary']`, `['company-account']`, role summary                                                                                  |
| ADMIN_INCOME               | `['transactions']`, `['finance-summary']`, `['company-account']` (receiver may be the company), role summary                                                    |
| SALARY / SALARY part       | `['transactions']`, `['finance-summary']`, role summary                                                                                                         |
| ADMIN_TRANSFER             | `['transactions']`, `['finance-summary']`, `['company-account']` (partner balances), role summary                                                               |
| DIVIDEND                   | `['transactions']`, `['finance-summary']`, `['company-account']`, `['admin','summary']`                                                                         |
| SENIOR_INCOME, senior edit | `['transactions']`, `['finance-summary']`, `['senior','summary']`                                                                                               |
| DROP_INCOME                | `['transactions']`, `['finance-summary']`, `['drop','summary']`                                                                                                 |
| Admin edit                 | `['transactions']`, `['finance-summary']`, `['transaction', id]`, `['company-account']`, `['invoices']`, `['documents']` (today's set), + `['admin','summary']` |
| Attach receipt             | `['transactions']`, `['transaction', id]` (today's set; no amount changes)                                                                                      |

"Role summary" is the creator's key: `['admin','summary']` (ACCOUNTANT retired). The plan's
words map to these keys as: balance → `['company-account']`; partner stats → `['finance-summary']` +
`['company-account']` (`CompanyAndPartnersCard` reads both); dashboard → the role summary key.
`['pending']` is not touched: `/pending` carries no transaction items. Smart prefill is device-local
storage only.

## Components (mapping to our stack)

| Visual block                         | Our component                                                             | New?                                              |
| ------------------------------------ | ------------------------------------------------------------------------- | ------------------------------------------------- |
| Sheet / side panel                   | `ResponsiveSheet` (foundation)                                            | no                                                |
| Receipt tile, upload row, link input | `ReceiptInput` restyled to the foundation money form                      | no (restyle)                                      |
| Amount, currency pill                | Foundation money-form amount + pill                                       | no                                                |
| Kind pill + picker / listbox         | Pill + `ResponsiveSheet` picker (phone) / Radix `Popover` listbox (≥ 640) | **yes, foundation** — open point 7                |
| Category field + suggestion chips    | Foundation input + chips                                                  | no                                                |
| Segmented controls                   | Foundation segmented control                                              | no                                                |
| Defaults row                         | Foundation money-form detail rows (48 px, tab to each available control)  | no (rule added)                                   |
| Transfer cards                       | Two picker-trigger cards + ghost button, screen-local                     | yes, screen-local                                 |
| «Що зміниться» list                  | Foundation grouped list rows, screen-local content                        | yes, screen-local                                 |
| Read-only list                       | `<dl>` of label / value rows in a foundation group                        | no                                                |
| Info / warning / error cards         | Foundation `Alert` variants                                               | no                                                |
| Dirty-close and discard confirms     | Foundation action sheet (phone) / `CrmDialog` confirm (wide)              | no                                                |
| Pill, pinned draft row, dot          | Foundation money-draft model                                              | no (signed amounts: change request, open point 8) |

## Token-map

Foundation tokens only, no new token: `--popover` (sheet and panel surface), `--card` / `--raised`
(cards, upload row), `--border` / `--separator` / `--input-border`, `--fg` / `--muted-fg` /
`--placeholder` (text, `0,00`, the optimistic row status, the lock line), `--primary` / `--primary-fg`
(submit, «змінити», the unknown pill's «?» icon), `--yellow-subtle` (armed bar), `--warning`
(non-editable banner, «Не перерахується автоматично», the unknown pinned row), `--destructive` (422, failed pill and pinned
row, the dot, «Видалити», «Вийти без збереження»), `--positive` (saved pill icon), `--info` (salary
receipt note), `--scrim`, radii `--r-sheet` / `--r-lg` / `--r-md`.

## A11y (WCAG 2.2 AA)

- Every interactive target is ≥ 44 × 44 px under a coarse pointer: chips, pills,
  the transfer cards, «змінити» in the defaults row (a 44 px hit area
  around smaller text), the confirm and dialog buttons. Under a fine pointer the dialog buttons are
  36 px (M18; "Layout per device class"). The pointer, not the width, decides; the frames stand in for
  it by width. Inputs use 16 px text so iOS does not zoom.
- The sheet is `role="dialog"` with `aria-labelledby` the title; `aria-modal="true"` and a focus trap
  below 1440 only. The non-modal panel keeps the page reachable and returns focus on close.
- Every field has a visible `<label>`; errors are linked with `aria-describedby` and `aria-invalid`.
  The first invalid field receives focus on submit; a touched field validates on blur and its error
  clears as soon as the value is valid (`field-error-*`). The EXPENSE category chips are buttons that fill
  the labelled text field; the field, not the chip group, is the form control.
- The upload progress bar is `role="progressbar"` with `aria-valuenow`, **not** a live region (no
  chatter). Lifecycle changes are announced once by the pill (`role="status"`): «Транзакцію
  збережено», «Транзакцію не збережено», «Невідомо, чи транзакцію збережено». An edit pill announces
  its own state once: «Зберігаємо зміни», «Зміни збережено», «Зміни не збережено», «Невідомо, чи
  збережено зміни», «Перевірте транзакцію», «Не вдалося перевірити зміни» (M24). A closed-sheet edit
  row marker («Зберігається», «Зміни не збережено», «Результат невідомий», «Перевірте транзакцію») is
  part of the row's accessible name, not a live region. The definite and unknown-outcome alerts inside
  a reopened draft use `role="alert"`.
- Draft pills and pinned draft rows carry the send time in their accessible name (M15): «Відкрити
  чернетку −1 250,50 USD, надіслано о 14:32»; the unknown pill «Результат невідомий, −1 250,50
  USD, надіслано о 14:32. Відкрити».
- «Опис» (and «Примітки» in admin edit) is a `<textarea>` (`aria-multiline="true"`); Enter inserts a
  line break, it never submits (M22).
- The optimistic row is `aria-busy="true"` and readable at full contrast: its status is `--muted-fg`
  text, never a dimmed row.
- The dot on «+» is decorative; the button's name carries it: «Нова транзакція, 1 чернетка потребує
  уваги» («Створити, …» on the tablet rail).
- Submit in flight uses `aria-disabled="true"` (stays focusable and announced), never `disabled`. The
  locked form sets `aria-readonly` on its controls and shows the lock line as plain text.
- Confirms are `role="alertdialog"`; initial focus is on the safe button («Залишитися»,
  «Залишити»).
- The read-only view (`permission-limited`) is a `<dl>`: each label is a `<dt>`, each value a `<dd>`; no
  chevrons, nothing that looks pressable.
- Colour is never the only signal: errors carry an icon and text; the locked currency carries a lock
  icon and an accessible name «USDT, змінити не можна»; failed and unknown pinned rows carry their state
  in words.
- Contrast: body text on `--popover` ≥ 4.5:1; the `0,00` placeholder is a placeholder, not content.

### Dialog footers (owner 2026-12-06)

Tablet and desktop: a dialog or confirm with two footer buttons splits the footer into two equal halves
(IBM Carbon): the secondary or dismiss action on the left, the primary on the right, labels centred, never
wrapped (both halves take the width of the longer label; a dialog too narrow for that is widened). One button keeps its natural width, right-aligned. The phone (bottom sheet) keeps the buttons stacked
full width, primary on top. The rule lives once in the foundation (`base.mjs`, split-footer rule); the render
also fails when any child of a dialog, sheet or popover sits outside the container's padding box
(`_foundation/assets/src/overlay-fit.mjs`).

## Strings (uk / en)

Every string a frame shows, in three tables by source. Not strings: fixture values (names, amounts,
dates, descriptions, file names, sizes; M13), the device chrome (status bar, keyboard), and the shell,
list and detail-pane text behind the sheet (tab bar, list rows, the `*-1000` detail pane), which
`shell-v2.md` owns. `{amount}` is the signed, locale-formatted amount with its code (`−1 250,50 USD`
in uk, `−1,250.50 USD` in en, M11); `{value}` is a form field's own value, unsigned. Also unsigned: the «Що зміниться» rows (each
row's own value and its "old → new" pair; the row label names the kind), the salary parts list, and an
amount quoted inside a rejection reason (the validator's text). The en column is
written for meaning, not translated word by word; copy-reviewer gives the per-language verdict. A number and its unit are joined by a no-break space (U+00A0) in every size
string («до 10 МБ», «2,4 МБ», `{percent}%` excepted), so they never wrap apart (R3-04).

**New or changed strings**

| Key idea                                                      | uk                                                                                                                                                                | en                                                                                                                                                                            |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create title                                                  | Нова транзакція                                                                                                                                                   | New transaction                                                                                                                                                               |
| Single-kind title                                             | Новий дохід                                                                                                                                                       | New income                                                                                                                                                                    |
| Admin edit title                                              | Редагування                                                                                                                                                       | Edit transaction                                                                                                                                                              |
| Admin edit subtitle                                           | {kind} · було {amount}                                                                                                                                            | {kind} · was {amount}                                                                                                                                                         |
| Senior edit title                                             | Виправити дохід                                                                                                                                                   | Fix income                                                                                                                                                                    |
| Read-only title                                               | Транзакція                                                                                                                                                        | Transaction                                                                                                                                                                   |
| Receipt segments                                              | Файл / Посилання                                                                                                                                                  | File / Link                                                                                                                                                                   |
| Receipt hint, touch                                           | Камера, фото або файл                                                                                                                                             | Camera, photo or file                                                                                                                                                         |
| Receipt hint, fine pointer                                    | Перетягніть файл сюди або оберіть                                                                                                                                 | Drop a file here or choose one                                                                                                                                                |
| Receipt uploading (no frame)                                  | Завантаження чека / Завантаження · {percent}%                                                                                                                     | Uploading receipt / Uploading · {percent}%                                                                                                                                    |
| Receipt done                                                  | Чек додано                                                                                                                                                        | Receipt added                                                                                                                                                                 |
| Receipt actions (✕ name) (no frame)                           | Замінити / Видалити чек                                                                                                                                           | Replace / Remove receipt                                                                                                                                                      |
| Kind pill (SR)                                                | Тип: {kind}                                                                                                                                                       | Type: {kind}                                                                                                                                                                  |
| Currency pill (SR)                                            | Валюта: {currency}                                                                                                                                                | Currency: {currency}                                                                                                                                                          |
| Locked currency (SR)                                          | Валюта: {currency}, змінити не можна                                                                                                                              | Currency: {currency}, can’t be changed                                                                                                                                        |
| Kind subtitles                                                | Оренда, сервіси, збори · Оплата від клієнта за проєкт · Частина зарплати співробітника · Між адміністраторами · Дивіденд адміністратору з рахунку компанії        | Rent, services, fees · Client payment for a project · Part of an employee’s salary · Between admins · Dividend to an admin from the company account                           |
| Category chips (SR group) (no frame)                          | Підказки категорії                                                                                                                                                | Category suggestions                                                                                                                                                          |
| Category chips                                                | Оплата послуги / Банківський збір / Інше                                                                                                                          | Service payment / Bank fee / Other                                                                                                                                            |
| Defaults row                                                  | Деталі · Не вказано                                                                                                                                               | Details · Not set                                                                                                                                                             |
| Defaults row, company source                                  | Рахунок компанії                                                                                                                                                  | Company account                                                                                                                                                               |
| Description field                                             | Опис                                                                                                                                                              | Description                                                                                                                                                                   |
| Description, empty (read-only)                                | Без опису                                                                                                                                                         | No description                                                                                                                                                                |
| Picker placeholder (no frame)                                 | Оберіть                                                                                                                                                           | Choose                                                                                                                                                                        |
| Optional field hint (no frame)                                | Необов’язково                                                                                                                                                     | Optional                                                                                                                                                                      |
| Picker still loading (no frame)                               | Список ще завантажується                                                                                                                                          | The list is still loading                                                                                                                                                     |
| Company balance hint                                          | Списується з рахунку компанії ({currency}). Баланс {balance}                                                                                                      | Debited from the company account ({currency}). Balance {balance}                                                                                                              |
| Save while uploading                                          | Зберегти після завантаження чека                                                                                                                                  | Save once the receipt uploads                                                                                                                                                 |
| Armed save (no frame)                                         | Збережеться {amount} після завантаження чека                                                                                                                      | {amount} will save once the receipt uploads                                                                                                                                   |
| Cancel armed save                                             | Не зберігати автоматично                                                                                                                                          | Don’t save automatically                                                                                                                                                      |
| Collapse                                                      | Згорнути                                                                                                                                                          | Minimise                                                                                                                                                                      |
| In-flight status (screen reader; the primary keeps its label) | Зберігаємо                                                                                                                                                        | Saving                                                                                                                                                                        |
| Locked record line (no frame)                                 | Надіслано {date} о {time} · змінити не можна                                                                                                                      | Sent on {date} at {time} · can’t be changed                                                                                                                                   |
| Pinned row, failed                                            | {amount} · {time} / Не збережено · {kind} / Відкрити                                                                                                              | {amount} · {time} / Not saved · {kind} / Open                                                                                                                                 |
| Pinned row, unknown                                           | {amount} · {time} / Результат невідомий · {kind} / Відкрити                                                                                                       | {amount} · {time} / Outcome unknown · {kind} / Open                                                                                                                           |
| Draft pill, second line (failed)                              | {time} · Відкрити                                                                                                                                                 | {time} · Open                                                                                                                                                                 |
| Draft pill, second line, unknown                              | {amount} · {time} · Відкрити                                                                                                                                      | {amount} · {time} · Open                                                                                                                                                      |
| Pinned row (SR), with send time (M15)                         | Відкрити чернетку {amount}, надіслано о {time}                                                                                                                    | Open the {amount} draft, sent at {time}                                                                                                                                       |
| Draft pill (SR), with send time (M15)                         | {pill title} {amount}, {kind, lowercase}, надіслано о {time}. Відкрити                                                                                            | {pill title} {amount}, {kind, lowercase}, sent at {time}. Open                                                                                                                |
| Unknown pill (SR), with send time (M15)                       | Результат невідомий, {amount}, надіслано о {time}. Відкрити                                                                                                       | Outcome unknown, {amount}, sent at {time}. Open                                                                                                                               |
| Rail «+» with a draft (SR)                                    | Створити, 1 чернетка потребує уваги                                                                                                                               | Create, 1 draft needs attention                                                                                                                                               |
| Not sent                                                      | Транзакцію не надіслано                                                                                                                                           | Transaction not sent                                                                                                                                                          |
| Server refused (enveloped) (no frame)                         | Транзакцію не збережено                                                                                                                                           | Transaction not saved                                                                                                                                                         |
| Manual retry                                                  | Повторити збереження                                                                                                                                              | Try saving again                                                                                                                                                              |
| Unknown, keyed body                                           | Відповідь не надійшла. Надішліть ще раз: якщо транзакцію вже збережено, друга не з’явиться.                                                                       | No response came back. Send it again: if it was already saved, no second one will appear.                                                                                     |
| Unknown, keyed action                                         | Надіслати ще раз                                                                                                                                                  | Send again                                                                                                                                                                    |
| Discard draft                                                 | Видалити чернетку                                                                                                                                                 | Delete draft                                                                                                                                                                  |
| Discard confirm title                                         | Видалити чернетку {amount}?                                                                                                                                       | Delete the {amount} draft?                                                                                                                                                    |
| Discard confirm body                                          | Сума, поля й чек зникнуть. Цю дію не можна скасувати.                                                                                                             | The amount, fields and receipt will be gone. This can’t be undone.                                                                                                            |
| Discard confirm body, unknown                                 | Сума, поля й чек зникнуть із пристрою. Якщо транзакцію вже збережено, вона залишиться в списку.                                                                   | The amount, fields and receipt will be gone from this device. If it was already saved, it stays in the list.                                                                  |
| Discard confirm actions                                       | Залишити / Видалити                                                                                                                                               | Keep / Delete                                                                                                                                                                 |
| Dirty close                                                   | Вийти без збереження?                                                                                                                                             | Leave without saving?                                                                                                                                                         |
| Dirty close body                                              | Сума {amount} і чек не збережуться.                                                                                                                               | The {amount} and the receipt won’t be saved.                                                                                                                                  |
| Dirty close actions                                           | Залишитися / Вийти                                                                                                                                                | Stay / Leave                                                                                                                                                                  |
| Non-editable banner, request (no frame)                       | Транзакцію не можна редагувати: вона прив’язана до заявки на виплату.                                                                                             | This transaction can’t be edited: it is linked to a payout request.                                                                                                           |
| Read-only payout subtitle                                     | Виплата · сеньйор → компанія                                                                                                                                      | Payout · senior → company                                                                                                                                                     |
| Read-only payout labels                                       | Від / Кому                                                                                                                                                        | From / To                                                                                                                                                                     |
| Cascade list                                                  | Що зміниться                                                                                                                                                      | What will change                                                                                                                                                              |
| Cascade first row                                             | Ця транзакція                                                                                                                                                     | This transaction                                                                                                                                                              |
| Cascade row labels                                            | Частка · Рахунок · клієнт проєкту «{project}»                                                                                                                     | Share · Account · client of project “{project}”                                                                                                                               |
| Cascade row, values only (rule)                               | {label} · {name} ({percent}%) {old} → {new}                                                                                                                       | {label} · {name} ({percent}%) {old} → {new}                                                                                                                                   |
| Cascade row unchanged                                         | {value} Залишиться без змін                                                                                                                                       | {value} Will stay unchanged                                                                                                                                                   |
| Cascade row note                                              | Потрібна ручна звірка                                                                                                                                             | Manual reconciliation required                                                                                                                                                |
| Cascade loading (status)                                      | Перераховуємо пов’язані виплати                                                                                                                                   | Recalculating linked payouts                                                                                                                                                  |
| Cascade preview failed                                        | Перегляд недоступний. Спробуйте ще раз / Повторити                                                                                                                | Preview unavailable. Try again / Retry                                                                                                                                        |
| Cascade preview stale                                         | Дані змінилися після попереднього перегляду. Оновіть його і збережіть ще раз / Оновити перегляд                                                                   | The data changed after the preview. Refresh it and save again / Refresh preview                                                                                               |
| Cascade blocked title                                         | Зберегти не можна                                                                                                                                                 | Can’t save                                                                                                                                                                    |
| Cascade blocked body                                          | Суму в позначених рядках не можна перерахувати. Потрібне ручне рішення. Поверніть попередню суму, щоб зберегти інші зміни, або спершу вирішіть заявку на виплату. | The amount in the marked rows can’t be recalculated. They need a manual decision. Restore the previous amount to save the other changes, or resolve the payout request first. |
| Cascade blocked next step                                     | Повернути {amount}                                                                                                                                                | Restore {amount}                                                                                                                                                              |
| Cascade blocked, second step                                  | Відкрити заявку                                                                                                                                                   | Open payout request                                                                                                                                                           |
| Date field (admin edit)                                       | Дата                                                                                                                                                              | Date                                                                                                                                                                          |
| Edit primary                                                  | Зберегти зміни                                                                                                                                                    | Save changes                                                                                                                                                                  |
| Edit not saved                                                | Зміни не збережено                                                                                                                                                | Changes not saved                                                                                                                                                             |
| Edit not saved, offline                                       | Немає з’єднання. Нічого не змінено, дані у формі залишились.                                                                                                      | No connection. Nothing changed; your entries are still in the form.                                                                                                           |
| Edit not saved, server                                        | Нічого не змінено. Дані у формі залишились. Спробуйте ще раз.                                                                                                     | Nothing changed. Your entries are still in the form. Try again.                                                                                                               |
| Edit pill, saving                                             | Зберігаємо зміни / {kind} {amount} · Відкрити                                                                                                                     | Saving changes / {kind} {amount} · Open                                                                                                                                       |
| Edit row marker, saving                                       | Зберігається                                                                                                                                                      | Saving                                                                                                                                                                        |
| Edit pill / marker, unknown                                   | Невідомо, чи збережено зміни / {kind} {amount} · {time} · Відкрити                                                                                                | Not sure the changes were saved / {kind} {amount} · {time} · Open                                                                                                             |
| Edit row marker, checking                                     | Результат невідомий · Перевіряємо                                                                                                                                 | Outcome unknown · Checking                                                                                                                                                    |
| Edit pill, saved                                              | Зміни збережено / {kind} {amount} · Відкрити                                                                                                                      | Changes saved / {kind} {amount} · Open                                                                                                                                        |
| Edit pill / row marker, not saved                             | Зміни не збережено / {kind} {amount} · {time} · Відкрити                                                                                                          | Changes not saved / {kind} {amount} · {time} · Open                                                                                                                           |
| Edit pill (SR)                                                | {pill title}: {kind, lowercase} {amount}, надіслано о {time}. Відкрити / {pill title}: {kind, lowercase} {amount}. Відкрити                                       | {pill title}: {kind, lowercase} {amount}, sent at {time}. Open / {pill title}: {kind, lowercase} {amount}. Open                                                               |
| Edit check result (no frame)                                  | Транзакцію перевірено: змін у ній немає. Введене залишилось. Збережіть ще раз.                                                                                    | Transaction checked: it has no changes. Your entries are kept. Save again.                                                                                                    |
| Edit check the row (no frame)                                 | Перевірте транзакцію / Частину змін могли зберегти, або транзакцію змінили. Звірте значення, перш ніж зберігати ще раз.                                           | Check the transaction / Some changes may have been saved, or it was changed. Compare the values before saving again.                                                          |
| Edit refetch failed                                           | Не вдалося перевірити / {kind} {amount} / Повторити                                                                                                               | Couldn’t check / {kind} {amount} / Retry                                                                                                                                      |
| Edit refetch failed (SR)                                      | Не вдалося перевірити зміни                                                                                                                                       | Couldn’t check the changes                                                                                                                                                    |
| Senior resubmit primary                                       | Зберегти й надіслати                                                                                                                                              | Save and resubmit                                                                                                                                                             |
| Attach summary                                                | {amount} · {kind} · {project} · {date}                                                                                                                            | {amount} · {kind} · {project} · {date}                                                                                                                                        |
| Attach while uploading                                        | Прикріпити після завантаження чека                                                                                                                                | Attach once the receipt uploads                                                                                                                                               |
| Edit pill time rule                                           | The send time shows on a sent edit that is unknown or not saved; never while saving, never on «Зміни збережено» (foundation pill format)                          | The send time shows on a sent edit that is unknown or not saved; never while saving, never on "Changes saved"                                                                 |
| Attach saved pill                                             | Чек прикріплено / {kind} {amount} · Відкрити                                                                                                                      | Receipt attached / {kind} {amount} · Open                                                                                                                                     |
| Replace: current / new receipt                                | Поточний чек / Новий чек                                                                                                                                          | Current receipt / New receipt                                                                                                                                                 |
| Replace: current receipt after a pick                         | буде замінено                                                                                                                                                     | will be replaced                                                                                                                                                              |
| Replace: drop the new pick (SR)                               | Скасувати новий чек                                                                                                                                               | Remove the new receipt                                                                                                                                                        |
| Payout request dialog                                         | Заявка на виплату · Отримувач · Сума · Статус · Створено · Закрити                                                                                                | Payout request · Recipient · Amount · Status · Created · Close                                                                                                                |
| Payout request status                                         | Очікує на виплату                                                                                                                                                 | Awaiting payout                                                                                                                                                               |
| Payout request note                                           | Поки заявка не виплачена або не скасована, суму цієї транзакції не можна змінити.                                                                                 | Until the request is paid or cancelled, this transaction’s amount can’t change.                                                                                               |
| Cascade row, in a payout request                              | Входить у заявку на виплату, суму не можна змінити                                                                                                                | Part of a payout request, the amount can’t change                                                                                                                             |
| Date reason label                                             | Причина зміни дати (обов’язково) / Причина зміни дати (необов’язково)                                                                                             | Reason for the date change (required) / Reason for the date change (optional)                                                                                                 |
| Date reason hint                                              | Дату змінено більш ніж на 31 день. Вкажіть причину.                                                                                                               | The date moved by more than 31 days. Enter a reason.                                                                                                                          |
| Date reason error (client)                                    | Вкажіть причину зміни дати                                                                                                                                        | Enter the reason for the date change                                                                                                                                          |
| Funding source options                                        | Власні кошти / Рахунок компанії                                                                                                                                   | Own funds / Company account                                                                                                                                                   |
| Salary part title                                             | Частина зарплати                                                                                                                                                  | Salary part                                                                                                                                                                   |
| Date field, today                                             | Сьогодні, {day}                                                                                                                                                   | Today, {day}                                                                                                                                                                  |
| NBU rate, loading                                             | Курс НБУ                                                                                                                                                          | NBU rate                                                                                                                                                                      |
| Rejected income banner                                        | Дохід відхилено. Після збереження він знову піде на валідацію. · Причина відмови: {reason}                                                                        | Income rejected. Saving resubmits it for validation. · Rejection reason: {reason}                                                                                             |
| Attach pill (no frame)                                        | Чек прикріплено · {kind} {amount} / Чек замінено · {kind} {amount}                                                                                                | Receipt attached · {kind} {amount} / Receipt replaced · {kind} {amount}                                                                                                       |
| Replace confirm body                                          | Старий файл або посилання буде видалено без можливості відновлення.                                                                                               | The old file or link will be deleted for good.                                                                                                                                |
| Salary receipt note                                           | Чек для зарплати додається під час виплати.                                                                                                                       | The salary receipt is added at payout.                                                                                                                                        |
| Existing parts                                                | Уже внесено за {month}                                                                                                                                            | Already entered for {month}                                                                                                                                                   |
| Existing part row                                             | {date} · Внесено вручну / {date} · Внесено автоматично                                                                                                            | {date} · Entered manually / {date} · Entered automatically                                                                                                                    |
| Transfer group (SR)                                           | Напрямок переказу                                                                                                                                                 | Transfer direction                                                                                                                                                            |
| Transfer cards                                                | надсилає / отримує                                                                                                                                                | sends / receives                                                                                                                                                              |
| Transfer cards (SR)                                           | надсилає: {name} / отримує: {name}                                                                                                                                | sends: {name} / receives: {name}                                                                                                                                              |
| Transfer sender, ADMIN                                        | Ви · {name}                                                                                                                                                       | You · {name}                                                                                                                                                                  |
| Dividend balance                                              | Баланс рахунку компанії: {balance}. Сума не може його перевищувати.                                                                                               | Company account balance: {balance}. The amount can’t exceed it.                                                                                                               |
| Amount error, empty (no frame)                                | Вкажіть суму                                                                                                                                                      | Enter an amount                                                                                                                                                               |
| Amount error, zero or below                                   | Сума має бути більшою за нуль                                                                                                                                     | The amount must be greater than zero                                                                                                                                          |
| Amount error, DIVIDEND (today) (no frame)                     | Сума перевищує баланс рахунку компанії                                                                                                                            | The amount exceeds the company account balance                                                                                                                                |
| Picker errors (today) (no frame)                              | Виберіть проєкт / Виберіть отримувача / Виберіть співробітника / Виберіть отримувача-партнера                                                                     | Select a project / Select a recipient / Select an employee / Select a recipient partner                                                                                       |
| Field-error summary (SR only, today) (no frame)               | Заповніть виділені поля                                                                                                                                           | Fill in the highlighted fields                                                                                                                                                |
| Obligation preview (no frame)                                 | Після збереження · {name}: буде створено частку {amount} ({percent}%, джерело: проєкт)                                                                            | After saving · {name}: a share of {amount} will be created ({percent}%, source: project)                                                                                      |
| DROP hint                                                     | Дохід очікуватиме валідації                                                                                                                                       | The income will wait for validation                                                                                                                                           |
| Keyless check action                                          | Перевірити список                                                                                                                                                 | Check the list                                                                                                                                                                |

**Unchanged catalog strings the frames show** (kept as today; listed so the frames and the catalog can
be matched)

| Key idea                          | uk                                                                                                                                           | en                                                                                            |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Kind labels                       | Витрата / Дохід / Зарплата / Переказ / Дивіденди / Виплата                                                                                   | Expense / Income / Salary / Transfer / Dividends / Payout                                     |
| Role labels                       | Адміністратор / Сеньйор / Дроп                                                                                                               | Admin / Senior / Drop                                                                         |
| Lead / close                      | Скасувати / Закрити                                                                                                                          | Cancel / Close                                                                                |
| Fine-pointer hints                | Esc / ⌘↵                                                                                                                                     | Esc / ⌘↵                                                                                      |
| Category placeholder              | Категорія витрати                                                                                                                            | Expense category                                                                              |
| Fields                            | Категорія / Проєкт / Дата / Джерело коштів / Отримувач                                                                                       | Category / Project / Date / Funding source / Recipient                                        |
| Receiver                          | Рахунок отримувача                                                                                                                           | Receiving account                                                                             |
| NBU rate                          | Курс НБУ на {date}: 1 USD = {rate} UAH · ≈ {usd} USD                                                                                         | NBU rate on {date}: 1 USD = {rate} UAH · ≈ {usd} USD                                          |
| USDT link                         | Посилання на транзакцію, лише для USDT · Вставте посилання з tronscan.org                                                                    | Transaction link, USDT only · Paste a link from tronscan.org                                  |
| USDT receipt rule                 | Чек для USDT: лише посилання на транзакцію                                                                                                   | A USDT receipt is a transaction link only                                                     |
| Receipt link field                | Посилання на чек                                                                                                                             | Receipt link                                                                                  |
| SALARY fields                     | Співробітник / Місяць                                                                                                                        | Employee / Month                                                                              |
| DIVIDEND receiver                 | Отримувач (партнер)                                                                                                                          | Recipient (partner)                                                                           |
| Admin edit notes                  | Примітки / Додаткова інформація / Без приміток                                                                                               | Notes / Additional information / No notes                                                     |
| Non-editable banner, payout       | Суму виплати підтверджено виконаним переказом. Для виправлення створіть сторнувальну транзакцію.                                             | A completed transfer confirms the payout amount. Create a reversal transaction to correct it. |
| Attach / replace titles           | Прикріпити чек / Замінити чек                                                                                                                | Attach receipt / Replace receipt                                                              |
| Replace confirm                   | Замінити наявний чек? / Замінити                                                                                                             | Replace the current receipt? / Replace                                                        |
| Definite failure body             | Немає з’єднання. Нічого не збережено; сума й чек залишились у формі.                                                                         | No connection. Nothing was saved; the amount and receipt are still in the form.               |
| Create primary                    | Зберегти                                                                                                                                     | Save                                                                                          |
| Catalog 422 (date)                | Для виконаної операції дата не може бути в майбутньому                                                                                       | A completed operation can’t be dated in the future                                            |
| Defaults row, restored date (D-1) | {day}                                                                                                                                        | {day}                                                                                         |
| Rail «+» with drafts (SR), plural | Створити, {n} чернетка потребує уваги (one) / Створити, {n} чернетки потребують уваги (few) / Створити, {n} чернеток потребують уваги (many) | Create, {n} draft needs attention (one) / Create, {n} drafts need attention (other)           |

**Foundation strings the sheet uses** (owned by `primitives-v2.md`; the sheet passes the values)

Foundation v2 owns, and its §12 Strings table carries in uk and en, every string of the money pill
(`money-pill.*`, `plural-will-save.1`), the pinned row and its accessible name with the send time
(`money-save-and-drafts-r4.1`), the check sheet / dialog «Нові записи», the page-kill dialog
(`page-kill-*`) and the stacked success toast. The sheet draws them as the foundation does and does
not repeat them here (the earlier rows that only pointed at "§11" / "§5" are removed). Count strings
follow Lingui `plural`: uk one / few / many, en one / other (`plural-*` rows, and the rail row above).

| Key idea              | uk                                                                                                                    | Source |
| --------------------- | --------------------------------------------------------------------------------------------------------------------- | ------ |
| Optimistic row status | Зберігаємо                                                                                                            | §11    |
| Unknown title         | Невідомо, чи транзакцію збережено                                                                                     | §5     |
| Unknown, keyless body | Відповідь не надійшла. Форма й чек залишились. Перевірте список: якщо транзакції там немає, її можна створити ще раз. | §5     |

The en for the foundation rows is the foundation's own; the sheet adds none.
| Money confirm description (SR) | Змінити суму? | Change the amount? |
| Money confirm old and new | Було · Стане | Before · After |
| Money confirm actions | Зберегти зміну · Повернутися до форми | Save change · Return to form |
| Saved details action | Скасувати | Undo |
| Company share preview, first | Адміністратор 1: буде створено частку {amount} (10%, джерело: проєкт) | Administrator 1: a share of {amount} will be created (10%, source: project) |
| Company share preview, second | Адміністратор 2: буде створено частку {amount} (5%, джерело: проєкт) | Administrator 2: a share of {amount} will be created (5%, source: project) |

## For the coder

- Build from this file and the PNGs; the HTML under `assets/src/` is a rendering tool, not code to copy.
- Build the keyless path now; the keyed create path switches on when Task 1.1 merges (M17).
- Mount one layout: `ResponsiveSheet` decides the container by width; the form component is shared.
  Input hints and the kind-picker row style follow `(pointer: fine)` / `(pointer: coarse)`, not width.
- Submit in flight: `aria-disabled="true"` and exactly one request per tap (the plan's test asserts
  both).
- Never add an automatic retry, a retry timer or a retry-on-reconnect.
- What a write does after submit is specified once, in "Save behaviour" and "Edit lifecycle"; build
  from there. In short: edits and a keyless create wait locked; only a keyed create closes at once.
- The receipt upload must outlive the sheet (draft-scoped, not dialog-scoped).
- Invalidate the exact keys in "Data"; do not add `['pending']`.

## Rendering notes

- `design-gate: degraded`: no Claude Design export; HTML prototypes built only from the
  `_foundation/assets/src` helpers and rendered by Playwright (`assets/src/render.mjs [filter]`).
- PNGs are quantised to a 256-colour palette (ImageMagick, or sharp through `SHARP_MODULE` as the
  fallback). The web-font links are stripped so a render needs no network. The font is Inter: a
  locally installed copy, or the `@fontsource/inter` files named by `INTER_DIR` on a host without it
  (this round was rendered with `INTER_DIR`). `render.mjs` never deletes a PNG; remove a renamed
  frame by hand.
- `default-320` (1010 px), `long-content-320` (1180 px) and `error-definite-320` (800 px) are drawn on a
  taller canvas than the 568 px device, and `admin-edit-cascade-375` (1560 px) and
  `admin-edit-blocked-375` (1720 px) on a taller canvas than the 812 px device, so the whole scrolled
  sheet is in one image; every other frame is the device height.
- In the mockup tool the fine-pointer variant is chosen by width (1024 and up); the product chooses it
  by `(pointer: fine)` as specified above (M18). The 768 and 1000 frames show the coarse variant: input
  hints, row style and the 44 px dialog buttons; the 1024 and 1440 frames the fine one (36 px).
- The 900–1023 landscape layout is rendered at 1000 (`default-1000`, `edit-unknown-1000`).
- The rendered HTML is regenerated by `render.mjs` and not committed (the foundation precedent).
- The foundation `tablet()` / `desktop()` take `role`; the screen passes it (8.7). SENIOR / DROP identity
  uses the invented role fixtures in `identity()`, sourced from the foundation’s role-specific `whoOf`.
- The table behind the 1440 panel is the foundation sample list; for an edit the highlighted row is
  the edited transaction. The open table keeps each surviving column aligned, hides secondary columns
  in foundation order and wraps descriptions. The amount and currency stay together.
- The foundation sample list (its `financeBody` rows, e.g. «Оренда офісу», «Витрата», «Проєкт «Альфа»»)
  shows a project on some EXPENSE rows. It is foundation fixture data, out of this screen's zone; the
  sheet itself never puts a project on an EXPENSE (M23). Flagged for the foundation in the round-3 report.
- `permission-limited-*` shows an anonymised read-only card («Сеньйор 1 → CheekyCheeseIT»); fixture
  people are role + number, never a real name, and the two partners are «Адміністратор 1» and
  «Адміністратор 2» (M30).
- The keyless check dialog shows the empty result on the phone (`unknown-check-375`) and a found
  match on the wide classes (`unknown-check-768`, `-1440`), so both foundation outcomes are drawn once.
- `reload-while-saving-768` / `-1440` lift the foundation page-kill alert out of its phone render and
  place it above the list; the alert itself is unchanged.

## Self-score (`docs/design/rubric-calibration.md`)

Criterion 8 (data viz) does not apply and is dropped; the weights are renormalised over 93. Council
round 3 gave phone 9.3 / 9.4 / 9.4, tablet 9.1 / 9.3 / 9.4, desktop 9.3 / 9.4 / 9.3. My round-2
self-score (9.42 / 9.42 / 9.46) ran up to 0.3 above it, so the numbers below are scored against the round-3 findings that
remain, not against the fixes made.

**Criterion 6 below 1440.** The panel is modal at 640–1439 because the foundation sets it: "Below 1440
the panel is modal: focus trap, scrim, Esc closes" (`primitives-v2.md` §2, Side panel; council R12's
all-modal proposal was rejected there). The 9.5 anchor of criterion 6 reads "As 10; one detent height
or panel width is slightly off for its content", and 10 is "Right container for the job (foundation
§8) … D: side panel for preview, dialog for confirm, Esc closes". The check dialog is now the shell-v2
560 px dialog over the panel (M25; on a coarse pointer the foundation's 600 px `checkDialogTablet`).
The 400 / 420 px panel is slightly narrow for the cascade list (foundation R4-25 keeps it), so tablet
and desktop stay below 9.5 here; the list beside the 1440 panel now keeps the project (8.14 adopted).

| Criterion (weight)  | < 640     | 640–1023  | ≥ 1024    |
| ------------------- | --------- | --------- | --------- |
| 1 Time-to-task (15) | 9.5       | 9.5       | 9.5       |
| 2 Never blocks (15) | 9.5       | 9.5       | 9.5       |
| 3 Navigation (10)   | 9.5       | 9.5       | 9.5       |
| 4 Forms (10)        | 9.5       | 9.5       | 9.5       |
| 5 Lists (10)        | 9.5       | 9.5       | 9.4       |
| 6 Sheets (8)        | 9.5       | 9.3       | 9.3       |
| 7 States (10)       | 9.5       | 9.5       | 9.5       |
| 9 Platform (8)      | 9.5       | 9.5       | 9.5       |
| 10 A11y (7)         | 9.5       | 9.5       | 9.5       |
| **Weighted**        | **9.500** | **9.483** | **9.472** |

**Round 5 recalibration (r6 prep).** Council r5: opus 9.54 / 9.55 / 9.49, gpt 9.3 / 9.4 / 8.9. gpt's desktop
8.9 was earned: the closed-edit desktop cells drew the tablet shell (R5-01) and the pinned row broke the
1440 table (R5-02). Both are fixed and now guarded by the generator, but only the generator and seven
frames were looked at by eye, so desktop C5 Lists is held at 9.4 until a council confirms. Weighted:
phone 883.5 / 93 = 9.500; tablet 881.9 / 93 = 9.483; desktop 880.9 / 93 = 9.472. Not scored here: the
owner decisions OD-1 … OD-6 (no «·» / «—» in UI, grid, nothing jumps). The UI still shows the dotted row
meta and pill meta the foundation draws; against OD-1 those cells would drop until the foundation pattern
lands and this screen adopts it next round.

**Round 4 recalibration (r5 prep).** Council r4 scored 9.4 / 9.4 / 9.4 (fable, opus) and 9.6 / 9.5 / 9.3
(gpt); my r4-prep self-score ran about 0.1 above the two lower members. The cells r4 pulled down were C7
(missing phone check sheet, double sign, results queue), C10 («−−», confirm focus ring, destructive-label
contrast), C6 (confirm width, desktop identity) and C4 (field-error focus, date reason); every one of those
findings is fixed (see "Council round 4"). The table below is scored against what remains after the fixes;
the one cell still below 9.5 is C6 on tablet and desktop, held by the foundation's fixed 400 / 420 px panel.

Weighted exactly (foundation v2 refresh, r4 prep): phone 883.5 / 93 = 9.50000; tablet and desktop
881.9 / 93 = 9.48280. Scored against the round-3 council findings that remain, as in round 3b; the
mockup council r4 has not run.

**What moved since round 3b, and what still holds a cell.**

- **Phone — 9 Platform (9.3 → 9.5), 10 A11y (9.3 → 9.5).** The 320 lead is the foundation's text lead
  (change request 8.1 not adopted) and the title wraps to two lines instead of truncating, so the iOS
  header reads as the platform's. A11y: the send time is in the pill / row names (8.8 adopted) and edit
  drafts rank in the one slot (8.9 adopted).
- **Tablet and desktop — 10 A11y (9.3 → 9.5)** as on the phone; **desktop 5 Lists (9.3 → 9.5)**: the
  foundation table keeps «Проєкт» as muted text in «Опис» beside the panel (8.14 adopted).
- **Still below 9.5: 6 Sheets on tablet and desktop (9.3).** The foundation fixes the panel at 400 /
  420 px (R4-25); the money form's widest content (the blocked-row reason, a long receipt name) wraps
  there. Change request 8.13 was not adopted, so this cell is held by the foundation width, not by the
  sheet. Frames: `admin-edit-cascade-768`, `admin-edit-blocked-768`.

## Open points

1. **Task 1.1 (an idempotency key on every create) is a gate, not an assumption.** The spec holds
   either way: the keyed path is `unknown-resubmit-*`; the keyless path is `unknown-keyless-375`, `-768`,
   `-1440` and the check `unknown-check-320`, `-375`, `-768`, `-1440` ("Save behaviour"). Recommendation:
   ship 1.1 first; until then EXPENSE (company-funded included), non-USDT ADMIN_INCOME and ADMIN_TRANSFER
   use the keyless path.
2. **SALARY has no receipt at create.** Kept as today (the receipt is attached at payout).
   Recommendation: keep; the info line explains it.
3. **Quick add (Task 0.12).** Every create entry (the Фінанси dock button, a quick-add FAB on other
   tabs, the rail «+», the header «Нова транзакція» and `C`) should open this same sheet. Recommendation: point
   0.12 at this spec instead of a separate quick-add form.
4. **Pay / settle / payout dialogs** are out of scope (they are not create/edit). Recommendation: a
   separate screen task that reuses the receipt block.
5. **Other entry points** (DROP cabinet, the dashboard «В роботі» panel) open the same sheet with the
   same role rules. Recommendation: no separate mockups; verify them in User Testing.
6. **Prefill source.** Device-local storage loses the prefill across devices. Recommendation: keep it
   local (no new business data); revisit only if users ask.
7. **Closed (R4-19): the kind picker is the foundation Picker** (`primitives-v2.md`: picker sheet below
   640, the listbox / combobox popover from 640, F0-13, coarse / fine rows). Local compositions on top of
   it, not new primitives: the kind trigger pill, the collapsed defaults summary, the transfer cards and
   «Що зміниться».
8. **Foundation change requests**, settled against foundation v2 (`4b022c31f`). The foundation wins
   where it decided otherwise; each line names what the sheet now does.
   1. **Not adopted → closed by the foundation rule.** Sheet header at 320: foundation v2 keeps the
      text lead at every width (`quick-add-txn-armed-320`). The sheet draws the text lead and, per the
      r8 follow-up, lets the title wrap to two lines instead of truncating (`restored-320`,
      `default-320`). The title-truncation half is a foundation issue (its own frame truncates).
   2. **Adopted.** Signed amounts in rows, pills and accessible names (`primitives-v2.md` §12 «Drafts
      and money rows»). The screen's `signed()` patch is now a no-op.
   3. **Adopted.** «після завантаження чека» is the foundation's armed copy.
   4. Withdrawn (as before).
   5. **Adopted in substance.** The keyed create shows the optimistic list row and the pill; the
      in-flight pill is the foundation's («Зберігаємо −1 250,50 USD» · «Відкрити», no send time while in
      flight — `keyless-saving-*` follows it).
   6. **Kept screen-local** (the foundation has no defaults row): each item a no-wrap unit, «змінити» a
      44 × 44 px button.
   7. **Adopted.** `tablet()` / `desktop()` take `role`; the generator's `withRole` patch is deleted.
   8. **Adopted.** The `{time}` slot in the pinned row, the pill and their accessible names; the
      screen's send-time patches are deleted.
   9. **Adopted.** "An edit draft ranks the same as a create draft" (`primitives-v2.md` §12).
   10. **Adopted.** "The pill + the pinned row are the visible error … no error toast."
   11. **Adopted.** "An unknown record opened read-only keeps full contrast; only the inputs are
       read-only."
   12. **Superseded by OD-6.** Success uses the timed snackbar. Failed or unknown results stay
       in the results queue by write ID until acknowledged.
   13. **Not adopted → foundation rule applied.** The side panel stays 400 / 420 / 480 px (R4-25, "the one
       rule for every width"). At 400 / 420 the blocked-row reason wraps onto a second line and the
       receipt file name wraps before it middle-ellipsizes (R5-31); nothing clips. Held below 9.5 on C6
       (tablet, desktop) by the foundation's width, not by this screen.
   14. **Adopted.** Below 1032 px of main «Проєкт» rides in «Опис» as muted text, below 800 px «Тип» does
       too (`table(w)`, R7-05). The 1440 panel now sits in the shell's flex row (`panel` / `panelW`) and
       the foundation table reflows itself; the screen's `reflow()` patch is deleted. M26 follows.
9. **Closed (M26).** The list beside the 1440 panel reflows: «Проєкт» goes first, then the title
   truncates; «Сума», the amount and the code are never clipped. Drawn in every 1440 open-panel frame.
   Reconciling the list itself with Task 1.2 stays Task 1.2's job.
10. **The plan's Task 1.3 test names are replaced by the spec's** (M10; the plan file is Master's to
    amend). "rolled back with an error toast" → **"rolled back to a pill and a pinned row, no toast"**.
    "submit is disabled while in flight" → **"submit is `aria-disabled` and announces «Зберігаємо»
    while in flight (one request per tap)"**. Separately, the plan says "balance", "partner stats" and
    "dashboard" where "Data" lists the real query keys; recommendation: the plan text cites the keys.
11. **Closed.** 900–1023 is rendered (`default-1000`, `edit-unknown-1000`).
12. **Admin edit title shortened.** Today «Редагувати транзакцію»; the sheet says «Редагування»,
    because the longer title collides with the lead «Скасувати» on the phone header. The en stays «Edit
    transaction». Recommendation: accept; the subtitle names the kind and amount.
13. **"Some fields match" after an unknown edit** is treated as "check the row", not as saved or not
    saved (A1-2). Recommendation: accept; a partial match is the one case the client cannot settle.
14. **Closed (M15).** The pinned row and the pill carry «14:32» visibly and in their accessible
    names; the foundation half is request 8.8.
15. **The 422 sample uses the catalog text** `FINANCE_TX_DATE_IN_FUTURE` («Для виконаної операції дата
    не може бути в майбутньому»). The foundation's 422 sample text for a closed month is not a catalog
    string (A1-6). Recommendation: the foundation replaces it with a catalog string.
16. **Closed (owner, 2026-11-18): both next steps.** «Повернути {amount}» (first, filled; restores
    the old amount and reruns the preview, saves nothing) and «Відкрити заявку» (second, ghost; opens
    the blocking payout request over the sheet, keeps the draft). Specified in "Save behaviour",
    Cascade block, and drawn in `admin-edit-blocked-375`, `-768`, `-1440`. The data half is open point 22.
17. **Closed (owner, 2026-11-18): option A.** Title «Виправити дохід», primary «Зберегти й надіслати»
    (today «Виправити транзакцію» / «Надіслати повторно»).
18. **No `--muted` token.** The foundation has no `--muted`, so an unavailable primary uses
    `--secondary` with `--muted-fg` text (about 5:1, A1-9). Recommendation: the foundation names a
    token for an unavailable primary.
19. **An expense attributed to a project** (M23, the owner's). Today `createExpenseSchema` has no
    project, so the sheet shows none for EXPENSE. Whether an expense should name a project is a product
    question; nothing is drawn for it. Recommendation: none from design; it changes the schema first.
20. **The locked record** (M12). A sent draft reopens as a record, not a disabled form: the sent values
    at full contrast, «Надіслано 11 листопада о 14:32», «змінити не можна», no «змінити», no inputs.
    Recommendation: accept; the foundation half is request 8.11.

21. **MANAGER role (PR #1530) — variant after it merges.** The owner's PR is open; `ROLES` on main is
    ADMIN, SENIOR, JUNIOR, HR, DROP. Nothing is drawn for MANAGER. Recommendation: once #1530 merges,
    add its kinds to "Coverage matrix" and draw its variants from the same sheet.
22. **Data gap: the edit preview has no payout-request id.** «Відкрити заявку» (open point 16) needs the
    blocking payout request's id in `GET /transactions/:id/edit-preview`; the response does not carry it
    today. This is an API fact for the implementation task (Task 1.3 coder / API), not a design choice:
    the sheet does not design around a missing field. Design rule (R4-17): «Відкрити заявку» is hidden
    when the preview's request id is null. Implementation dependency, not a design question: Task 1.3 adds
    a nullable blocking payout-request id to the ADMIN `GET /transactions/:id/edit-preview` response.

## Council round 1

| Item | Verdict | What changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A    | done    | One closed-sheet lifecycle (saving → saved / failed / unknown) in "Save behaviour" and the States table; 12 frames `optimistic-row` / `saved` / `rollback` / `unknown-closed` at 375 / 768 / 1440. Failed: pill + pinned draft row + dot, no toast. Unknown: pinned warning row + warning pill.                                                                                                                                                                                                       |
| B    | done    | Lead «Згорнути» in flight; an in-flight row in "Closing"; mockup and spec share the muted lock line «Зберігаємо · змінити не можна». Keyless contingency without «Надіслати ще раз» in open point 1. Edit flows: attach receipt and senior edit optimistic, admin edit waits.                                                                                                                                                                                                                         |
| C    | done    | «Видалити чернетку» opens a confirm (`confirm-discard-375/1440`), is hidden in 422 and in flight; label, confirm copy and placement in "Save behaviour".                                                                                                                                                                                                                                                                                                                                              |
| D    | done    | Admin edit field set = `AdminEditTransactionDialog` (no project / receiver picker); subtitle «Дохід · було 1 200,00 USD»; «Що зміниться» starts with «Ця транзакція», every value `<amount> <CODE>`; new `admin-edit-blocked` and `admin-edit-saving` frames.                                                                                                                                                                                                                                         |
| E    | done    | Tablet: 400 px modal panel at 640–1023 (over the detail pane from 900), pointer-based kind picker, 44 px dirty-close dialog, pill / pinned-row slots; a 640–1023 column in States; 768 frames for kind-picker, error-422, dirty-close, optimistic-row, rollback, unknown-closed, admin-edit-cascade (plus default and saved).                                                                                                                                                                         |
| F    | done    | `default-320` full length; new `long-content-320`, `error-definite-320`, `armed-320`; the defaults row wraps by item and «змінити» keeps a 44 px target.                                                                                                                                                                                                                                                                                                                                              |
| G    | done    | Category free text with chip suggestions; «Зберегти після завантаження чека»; `unknown-resubmit` read-only defaults; transfer cards as stacked pickers with chevrons, a static arrow, a labelled 44 px «Поміняти напрямок», `transfer-admin-375/1440`; `permission-limited` as a `<dl>`; optimistic status in `--muted-fg`; saved-row title rule; «Рахунок компанії» in the defaults row; exact query keys; the copy fixes; open point 7 narrowed; foundation change requests listed in open point 8. |

One deviation inside G: the transfer arrow is ↓ between **stacked** cards, not → between side-by-side
cards, because side-by-side cards truncated the names at 375. Rejected items: none.

## Council round 2

Contract: Master decisions M1–M14 (each a line in "Assumptions") and findings R2-01..R2-18. Rejected:
none.

| Id    | Verdict | Where it shows                                                                                                                                                                                                                                                                                                                   |
| ----- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2-01 | fixed   | "Save behaviour" outcome classes (M1, foundation §5 word for word); reopen rules per class; `error-definite-*` captions; `confirm-discard-unknown-375`; Strings «Server refused (enveloped)».                                                                                                                                    |
| R2-02 | fixed   | "Edit lifecycle" (row marker + pill, no pinned row, edit wording, refetch resolution); `edit-failed-375`, `edit-unknown-375`, `-768`, `-1000`, `-1440`, `edit-unknown-resolved-375`.                                                                                                                                             |
| R2-03 | fixed   | "Admin edit, the other preview and date states"; `admin-edit-date-reason-375`, `-1440`, `admin-edit-reason-error-375`, `admin-edit-stale-375`, `-1440`, `admin-edit-preview-loading-375`, `admin-edit-preview-error-375`, `admin-edit-error-375`, `-1440`; the blocked next step in `admin-edit-blocked-*`.                      |
| R2-04 | fixed   | Field parity: the receipt for ADMIN_INCOME / SENIOR_INCOME / EXPENSE only, with the text «Замінити» and an ✕ icon button named «Видалити чек» (specified, not removed); `admin-edit-cascade-*`.                                                                                                                                  |
| R2-05 | fixed   | `senior-edit-rejected-375`, `-1440`: rejection reason, project as text, no date or defaults row (M5); Field parity, senior rows.                                                                                                                                                                                                 |
| R2-06 | fixed   | `attach-receipt-*` (no project field, armed «Прикріпити після завантаження чека»), `attach-replace-375`, `attach-replace-confirm-375`; `senior-income-*` uses the armed label; Field parity, attach rows.                                                                                                                        |
| R2-07 | fixed   | "Save behaviour" gate paragraph (which kinds are keyed after Task 1.1); `unknown-keyless-375`, `-1440`, `unknown-check-375`; open point 1.                                                                                                                                                                                       |
| R2-08 | fixed   | 768 frames `error-definite`, `inflight`, `unknown-resubmit`, `armed`, `confirm-discard`, `transfer`, `admin-edit-blocked`, `admin-edit-saving`; `default-1000`, `edit-unknown-1000`; a rule in every other 640–1023 cell; Self-score, criterion 6.                                                                               |
| R2-09 | fixed   | Signed amounts in `armed-*`, `dirty-close-*`, `permission-limited-*`, «Сума −1 250,50 USD і чек не збережуться», the admin subtitle «Дохід · було +1 200,00 USD»; Strings intro (M11) names where a value is unsigned.                                                                                                           |
| R2-10 | fixed   | Locked record under «Надіслано 11 листопада о 14:32 · змінити не можна» (absolute date, full contrast, no «змінити»): `inflight-*`, `unknown-resubmit-*`, `unknown-keyless-*`, `admin-edit-saving-*`.                                                                                                                            |
| R2-11 | fixed   | "Save behaviour", reload paragraph; `reload-while-saving-375`.                                                                                                                                                                                                                                                                   |
| R2-12 | fixed   | Open point 10 (the two replacement test names).                                                                                                                                                                                                                                                                                  |
| R2-13 | fixed   | `unknown-closed-long-375` (scrolled to the end; the last row clears the pill and «+»).                                                                                                                                                                                                                                           |
| R2-14 | fixed   | `error-definite-320` full length; amount and code as one no-wrap unit in `long-content-*`; `long-content-collapsed-375`.                                                                                                                                                                                                         |
| R2-15 | fixed   | Unavailable primary is a flat `--secondary` fill (A1-9); safe-area inset under action sheets (`confirm-discard-375`, `dirty-close-375`); `error-definite-keyboard-375`. Sub-point rejected: `safeBottom` stays 0 at 320, because the foundation's 320 device has a home button and no home indicator (`base.mjs`, `safeBottom`). |
| R2-16 | fixed   | Fixtures per M13: the viewer's role in the shell, the edited row highlighted, the 422 frame keeps the category, one date (11.11) for sheet and list, DROP sees only its rows, `expense-company-375` shows «Джерело коштів».                                                                                                      |
| R2-17 | fixed   | `loading` row and "Save behaviour" (one rule for a tap while loading); `kind-picker-768`, `-1440` anchored under the pill; the timeout clause deleted; send time in the pinned-row subtitle (open point 14).                                                                                                                     |
| R2-18 | fixed   | Strings complete (three tables, checked against every frame); «піде на валідацію» per `CONTEXT.md`; the non-editable banner names its reason (payout vs payout request).                                                                                                                                                         |

## Council round 3

Contract: Master decisions M15–M30 (each a line in "Assumptions"; M1–M14 stay in force) and findings
R3-01..R3-37. Rejected: none. Frames: 110 → 127.

| Id    | Verdict | Where it shows                                                                                                                                                                                                                                                                                            |
| ----- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R3-01 | fixed   | M15: send time on every pinned row and pill, visible and in the name; `rollback-375/-768/-1440`, `unknown-closed-375/-768/-1440`, `unknown-closed-long-375`; change request 8.8                                                                                                                           |
| R3-02 | fixed   | M16: «Зберігаємо» in `inflight-*`, `admin-edit-saving-*`; Strings «In-flight primary»                                                                                                                                                                                                                     |
| R3-03 | fixed   | «62%» is a no-wrap unit (`armed-375`, `senior-income-375`, `attach-receipt-375`); States «receipt uploading»: the percent is never truncated                                                                                                                                                              |
| R3-04 | fixed   | No-break space between number and unit in every size string (`default-320` and the panes); Strings intro                                                                                                                                                                                                  |
| R3-05 | fixed   | `error-definite-keyboard-375`: «Видалити чернетку» hidden while the keyboard is open; States row                                                                                                                                                                                                          |
| R3-06 | fixed   | M21: every 640–1023 rule cell names its proving frames; 400 / 420 / 480 panel widths; 768 frames added: `admin-edit-date-reason-768`, `admin-income-accountant-768`, `dividend-768`, `long-content-768`, `reload-while-saving-768`, `senior-edit-rejected-768`, `transfer-admin-768`, `unknown-check-768` |
| R3-07 | fixed   | `expense-company-375`: «· баланс …» kept on one line with its separator                                                                                                                                                                                                                                   |
| R3-08 | fixed   | One project, «Альфа», in the body, the cascade and the edited list row on every class (`admin-edit-cascade-375/-768/-1440`; the edited row in `admin-edit-blocked-768`, `admin-edit-date-reason-768`, `admin-edit-saving-768`)                                                                            |
| R3-09 | fixed   | `attach-replace-confirm-375`: «файл або посилання»; Strings «Replace confirm body»                                                                                                                                                                                                                        |
| R3-10 | fixed   | DIVIDEND subtitle «Дивіденд адміністратору з рахунку компанії» (glossary: Dividend goes to an admin); wraps in `kind-picker-768`, not truncated                                                                                                                                                           |
| R3-11 | fixed   | Field parity rewritten from `AttachReceiptSheet` (type badge + `fmtAmount`); coverage matrix attach row from `canAttachReceipt`                                                                                                                                                                           |
| R3-12 | fixed   | `admin-edit-cascade-375` (1560 px) and `admin-edit-blocked-375` (1720 px) drawn full length with «Дата транзакції» and «Примітки»; Rendering notes                                                                                                                                                        |
| R3-13 | fixed   | M17: coder note "build the keyless path now; the keyed create path switches on when Task 1.1 merges"                                                                                                                                                                                                      |
| R3-14 | fixed   | M17: coder note points to "Save behaviour" and "Edit lifecycle"; "edits and a keyless create wait locked; only a keyed create closes at once"                                                                                                                                                             |
| R3-15 | fixed   | M18: dialog buttons follow the pointer (Layout, A11y, Closing); frames stand in by width (Rendering notes)                                                                                                                                                                                                |
| R3-16 | fixed   | M19: Closing row for a service-worker reload (Task 0.6 guard), the plan's test names listed                                                                                                                                                                                                               |
| R3-17 | fixed   | M20: `permission-limited-*` is a senior paying the company («Сеньйор 1 → CheekyCheeseIT»)                                                                                                                                                                                                                 |
| R3-18 | fixed   | Open point 8: change requests 8.10 (no toast on a rolled-back write) and 8.11 (the locked record), each with a recommendation; the locked record is open point 20                                                                                                                                         |
| R3-19 | fixed   | The M12 pointer corrected; every "open point N" reference checked against the list                                                                                                                                                                                                                        |
| R3-20 | fixed   | M21 / M25: the check sheet is the shell-v2 560 px dialog at ≥ 640 (`unknown-check-768`, `-1440`); panel widths per class                                                                                                                                                                                  |
| R3-21 | fixed   | M22: «Опис» multi-line, 6-line cap (`long-content-768`, `long-content-1440`)                                                                                                                                                                                                                              |
| R3-22 | fixed   | Foundation wording «Невідомо, чи транзакцію збережено» in A11y and the frames                                                                                                                                                                                                                             |
| R3-23 | fixed   | M23: no «Проєкт» on EXPENSE in any sheet frame; Field parity, Data; open point 19. The foundation sample list still shows one (Rendering notes)                                                                                                                                                           |
| R3-24 | fixed   | M24: States rows and `edit-saving-closed-375`, `edit-failed-closed-375`, `edit-check-375`, `edit-refetch-failed-375`; edit-pill rank (change request 8.9)                                                                                                                                                 |
| R3-25 | fixed   | M24: `keyless-saving-375` and its States row; the `inflight` row says how it is reached                                                                                                                                                                                                                   |
| R3-26 | fixed   | M26: the 1440 list drops «Проєкт», then truncates the title; «Сума» never clipped (every `-1440` open-panel frame)                                                                                                                                                                                        |
| R3-27 | fixed   | M27: the reason field appears once the day differs; required past 31 days (`admin-edit-date-reason-*`)                                                                                                                                                                                                    |
| R3-28 | fixed   | M30: «Оплата послуги» in every armed / failed / confirm frame of the expense draft                                                                                                                                                                                                                        |
| R3-29 | fixed   | M30: existing parts dated 05.11 and 10.11 (`salary-part-375/-1440`)                                                                                                                                                                                                                                       |
| R3-30 | fixed   | M29: «буде створено частку» (`admin-income-usdt-375/-1440`); Strings; the glossary-avoided term has 0 hits in the spec and the frame sources                                                                                                                                                              |
| R3-31 | fixed   | M28: the page-kill marker covers edits; «Перевірте транзакцію» after boot ("Save behaviour")                                                                                                                                                                                                              |
| R3-32 | fixed   | Strings rows for «Без опису», «Оберіть», «Частка» / «Рахунок · клієнт …», the rail name; every non-fixture frame string has a row (checked by script). «Оберіть» is the empty-picker placeholder; no frame draws it now, the row stays for the coder                                                      |
| R3-33 | fixed   | A11y: one announcement per edit pill state                                                                                                                                                                                                                                                                |
| R3-34 | fixed   | "Save behaviour": no toast; the polite region says «Транзакцію збережено» once; change request 8.12                                                                                                                                                                                                       |
| R3-35 | nearest | `edit-unknown-resolved-375`, `-320`: two lines, «Зміни збережено» / «Дохід +1 250,50 USD · Відкрити» (below 360 «+1 250,50 USD»). One line overran the ✕ even at 375                                                                                                                                      |
| R3-36 | fixed   | `expense-company-top-375` (unscrolled, USDT pill locked) and `expense-company-375/-1440` locked                                                                                                                                                                                                           |
| R3-37 | fixed   | `long-content-320`: each segmented label wraps inside its own padding                                                                                                                                                                                                                                     |

## Council round 3b

Contract: my own targeted pass on the cells I scored below 9.5 after round 3, plus the owner's
decisions of 2026-11-18 on open points 16 and 17. A cell whose fix needs a `_foundation/` change is
held by that change request (open point 8) and not counted as fixed. Frames: 127 → 165.

| Cell                     | What held it (anchor in `rubric-calibration.md`)                                                                                               | Result                                                                                                                                                                                          |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C7 States, every class   | 9.5 "one state is plain": the closed-sheet edit states and keyless saving were drawn on the phone only                                         | fixed: the set is drawn at 768 and 1440 (34 frames); «Повторити» stays on its own row (the 320 px foundation pill leaves about 110 px, «Не вдалося перевірити» needs about 150; Edit lifecycle) |
| C9 Platform, tablet      | 9.5 "one minor fit issue": rule cells made a reviewer combine a `-1440` body with the 400 px panel                                             | fixed: every States row names its own 768 frame                                                                                                                                                 |
| C9 Platform, phone       | 9.5 "one minor fit issue": keyboard-up drawn for an error only; the 320 lead is an icon button                                                 | keyboard: fixed (`default-keyboard-375`); the 320 lead: held by change request 8.1                                                                                                              |
| C4 Forms, every class    | 9 "validation runs on submit rather than on blur"; 9.5 "one validation message is generic"                                                     | fixed: on-blur inline validation, specific messages, Enter / `enterkeyhint` / DOM order ("Form"); `field-error-375/-768/-1440`                                                                  |
| C6 Sheets, tablet, desk. | 9.5 "one detent height or panel width is slightly off for its content": the 400 / 420 px panel wraps the blocked-row reason and long filenames | held by change request 8.13                                                                                                                                                                     |
| C5 Lists, desktop        | 9.5 "one secondary affordance missing": «Проєкт» drops from the list beside the panel below 1280 (foundation `table(w)`)                       | held by change request 8.14                                                                                                                                                                     |
| C10 A11y, every class    | the send time in the accessible names and the edit pills in `RANK` are foundation-owned                                                        | held by change requests 8.8 and 8.9                                                                                                                                                             |
| Open point 16 (owner)    | the blocked admin edit offered one next step                                                                                                   | closed: «Повернути {amount}» first (filled) and «Відкрити заявку» second (ghost, ADMIN, `LINKED_TO_PAYOUT_REQUEST` only); `admin-edit-blocked-375/-768/-1440`; data gap in "Data"               |
| Open point 17 (owner)    | the title and primary of the rejected senior income edit                                                                                       | closed: option A, «Виправити дохід» / «Зберегти й надіслати»                                                                                                                                    |

## Foundation v2 refresh (r4 prep) — change log

Rebased onto `4b022c31f` (foundation v2, council-passed). Where this spec contradicted the new
foundation, the foundation won; each change is listed. Owner decisions (OP 16, OP 17, M-decisions)
stand.

| Change                                                                                                                                                           | Why                                                      | Frames                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------- |
| Generator imports `tablet()` / `desktop()` directly; `withRole` patch removed                                                                                    | 8.7 adopted                                              | all ≥ 640                                                     |
| Send-time and signed-amount patches on pills and pinned rows removed                                                                                             | 8.2, 8.8 adopted; foundation draws `{time}` and the sign | `rollback-*`, `unknown-closed-*`                              |
| Edit pills rebuilt on the foundation pill anatomy (bold title, muted meta, tinted «Відкрити»), each with its send time                                           | foundation `pillText`; 8.8                               | `edit-*-closed-*`, `edit-unknown*`                            |
| Keyless in-flight pill is the foundation's («Зберігаємо −1 250,50 USD» · «Відкрити», no time)                                                                    | foundation in-flight pill                                | `keyless-saving-*`                                            |
| ≥ 1440 panel sits in the shell flex row; the foundation table reflows itself («Проєкт» / «Тип» ride in «Опис»)                                                   | 8.14 adopted, R7-05                                      | every `-1440` open-panel frame                                |
| Desktop edit fixtures use the table's `rows`, the edited income leads and is selected                                                                            | foundation `desktop({ rows })`                           | `admin-edit-*-1440`, `edit-*-1440`                            |
| Check dialog: foundation `checkDialog` (fine) and `checkDialogTablet` (coarse, 600 px)                                                                           | foundation R1-08                                         | `unknown-check-768`, `-1440`                                  |
| Page kill at ≥ 640 is the foundation's centred 440 px alertdialog (phase `sent`), not an inline alert (supersedes M21's drawing)                                 | foundation R2-01                                         | `reload-while-saving-768`, `-1440`                            |
| Success toast stacked above an unresolved pill                                                                                                                   | 8.12 not adopted; foundation rule                        | new `saved-over-unresolved-375`                               |
| Panel width stays 400 / 420 / 480                                                                                                                                | 8.13 not adopted (R4-25)                                 | —                                                             |
| Phone header: text lead at every width; the title wraps to two lines, never truncates                                                                            | 8.1 not adopted; r8 follow-up                            | all `< 640` sheet frames                                      |
| Empty receipt tile: the hint wraps inside the 16 px gutters, two lines at most; the tile grows                                                                   | r8 follow-up                                             | `default-320`, `-375`                                         |
| D-1 restore: the foundation restore note; the defaults row shows the restored date («10 листопада»), never «Сьогодні» unless it is today                         | r8 follow-up                                             | new `restored-320/375/768/1024/1440`, `restored-expanded-375` |
| Count strings are Lingui plurals (uk one / few / many, en one / other); foundation-owned pill / check / page-kill strings are no longer repeated                 | r8 follow-up; foundation §12                             | Strings                                                       |
| ACCOUNTANT removed: column, `admin-income-accountant-*`, ACCOUNTANT `transfer-*`, the receiver toggle, the swap; company expense and salary part drawn for ADMIN | #1519, #1521, #1526, #1529                               | `expense-company*`, `salary-part-*`                           |
| The sheet body is a real scroller (`data-form-body`), a drawn scroll is `[data-scrolled]`                                                                        | foundation measure `reach`                               | scrolled frames                                               |
| Ported checks `measure.mjs` and `strings.mjs` into `assets/src/`                                                                                                 | task brief                                               | —                                                             |

Frames: 165 → 166 (−6 ACCOUNTANT, +6 restored, +1 stacked toast).

## Council round 4 (r5 prep)

Contract: the r4 consolidated findings R4-01 … R4-26 on `4493d00d8` (fable 9.4 / 9.4 / 9.4, gpt 9.6 / 9.5 / 9.3,
opus 9.4 / 9.4 / 9.4). Each claim was checked against the frames, foundation `4b022c31f` and main before a
change. Frames: 166 → 180. Foundation items (`whoOf`, the toast-stack cross-reference, the 400 / 420 px
panel) are not this screen's; R4-07 is worked around at screen level.

| ID    | Status    | What changed / evidence                                                                                                                                                                                                                                                                                                                     |
| ----- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R4-01 | fixed     | The armed bar passes no amount; the foundation signs it once (`armed-*`). Generator guard: a frame with two signs before a number throws.                                                                                                                                                                                                   |
| R4-02 | fixed     | The phone check sheet is the foundation's `failureUnknownList` and replaces the form sheet; the form returns on close, focus on «Перевірити список» (`unknown-check-320`, `-375`). New `dupes.mjs`: shared PNG hash, stale and missing counters (it reproduced `unknown-check-375 = unknown-keyless-375` before the fix).                   |
| R4-03 | fixed     | "Save behaviour" binds create, edit and receipt results to the foundation results queue (§11 R6-02); R3-34 superseded. `saved-over-unresolved-320/375/768/1440` redrawn: failed pill + this save's saved pill + «Ще 1»; States row added.                                                                                                   |
| R4-04 | fixed     | Page kill: D-5 marker `{t, phase, amount, currency}`, the alertdialog from 640, «Створити ще раз», foundation copy. The dock replaces the phone FAB in the text; frame count, M26 and the plan test name updated.                                                                                                                           |
| R4-05 | fixed     | Confirms are 440 px on `--scrim` with the initial-focus ring on the safe button (R3-02); dirty-close copy is the foundation's «Залишитися» / «Вийти» (`dirty-close-confirm.3`).                                                                                                                                                             |
| R4-06 | fixed     | Destructive confirm labels sit on `--destructive-solid` (white 6.12:1, foundation probe pair F0-01). Generator guard: white on `--destructive` (3.58:1) throws.                                                                                                                                                                             |
| R4-07 | fixed     | Screen fixture `identity()`: SENIOR / DROP shells show «Сеньйор 1» / «Дроп 1», uk role labels; the desktop count comes from the role's rows («4 транзакції», uk plural).                                                                                                                                                                    |
| R4-08 | fixed     | `field-error-*`: the amount (first invalid field) carries the error-focus ring; the project picker keeps only its error border.                                                                                                                                                                                                             |
| R4-09 | fixed     | `error-definite-320` is the 320 × 568 initial viewport (the 800 px inventory is `error-definite-inventory-320`); `saved-over-unresolved-320` shows the stack with the dock. Rejected half: the 320 ↻ already has the name «Замінити чек» (`_foundation/assets/src/money-form.mjs`, narrow `aria-label`; Strings «Attach / replace titles»). |
| R4-10 | fixed     | A receipt file name wraps to its second line before it ellipsizes (R5-31): `armed-*`, `attach-receipt-*`, `receipt-uploading-*`. The foundation's own `fileName()` is one nowrap line: foundation item.                                                                                                                                     |
| R4-11 | fixed     | «Поточний чек» (no ✕) and the after-pick state «Новий чек» with a ✕ that drops only the new pick (`attach-replace-picked-*`); the confirm draws the picked state.                                                                                                                                                                           |
| R4-12 | fixed     | Past the 31-day window the reason is required (label, `aria-required`, hint) and validated on blur and on submit client-side («Вкажіть причину зміни дати»); nearer moves mark it optional.                                                                                                                                                 |
| R4-13 | fixed     | `edit-refetch-failed-*`: the pill is one button; «Повторити» is a sibling 44 px control 8 px above it.                                                                                                                                                                                                                                      |
| R4-14 | fixed     | `edit-unknown-1000`: the edited income is the selected row and the detail pane shows it with the same marker. Rule: at 900–1023 the selected row is the detail record (R2-03) and carries the edit's marker in both panes.                                                                                                                  |
| R4-15 | fixed     | One pill format: the send time on a sent unknown / not-saved draft or edit, never while saving or on a saved result; the keyless in-flight pinned row has no time at any width; Strings and accessible names match.                                                                                                                         |
| R4-16 | fixed     | Attach: the armed-attach rule and string, the upload-in-progress rule, `attach-saved-closed-375/768/1440`.                                                                                                                                                                                                                                  |
| R4-17 | fixed     | `admin-edit-request-375/768/1440` and its Closing row (back, Esc, focus trap and return, reduced motion). Hidden when the id is null; OP 22 records the nullable id as Task 1.3's implementation dependency.                                                                                                                                |
| R4-18 | fixed     | Strings row «Звичайна витрата / Рахунок компанії».                                                                                                                                                                                                                                                                                          |
| R4-19 | rule-only | OP 7 closed: the kind picker maps to the foundation Picker; the trigger pill, defaults summary and finance content are local compositions.                                                                                                                                                                                                  |
| R4-20 | fixed     | `unknown-closed-long-375`: bottom padding = dock + floating stack + 16 (R7-13), the last row clears the pill.                                                                                                                                                                                                                               |
| R4-21 | fixed     | Desktop optimistic / saved rows are foundation table rows (`rows`) with the «…» slot; pinned rows span every column.                                                                                                                                                                                                                        |
| R4-22 | rejected  | The frame and Strings both read «Не перерахується автоматично» (`frames.mjs` cascade row; the rendered `admin-edit-request-1440.html` contains «перерахується», 1 hit). No second wording exists.                                                                                                                                           |
| R4-23 | fixed     | `admin-edit-stale-*`: the preview rows are muted until «Оновити перегляд».                                                                                                                                                                                                                                                                  |
| R4-24 | fixed     | A busy row marker carries the spinner on every class (`edit-saving-closed-375/768`).                                                                                                                                                                                                                                                        |
| R4-25 | fixed     | Phone lists are the foundation Фінанси body; pinned rows sit right before the first day header in every closed-sheet frame (`unknown-closed-375`, `saved-over-unresolved-375`). The insert now throws when the header is absent (it had silently missed the phone header's `sechead ` class).                                               |
| R4-26 | fixed     | `['accountant','summary']`, M21's `admin-income-accountant`, the `withRole` note and the frame count are gone; OP 1 names every keyless frame.                                                                                                                                                                                              |

Counts: 24 fixed (R4-09 with one rejected half), 1 rule-only, 1 rejected = 26.

**Checks this round.** The ported strings check passed on bare value slots («{kind}», «{label}»): as a
pattern a bare slot is `.+?` and covers any text. It now skips them and counts them; that exposed 27
uncovered strings: 17 became Strings rows and 10 are screen fixtures (names, initials, a record
title, a URL).

## Council round 5 (r6 prep)

Contract: the r5 consolidated findings R5-01 … R5-13 on `8d265fdb8` (opus 9.54 / 9.55 / 9.49, gpt 9.3 / 9.4 /
8.9; fable held for the owner decisions OD-1 … OD-6). Each claim was checked against the frames, the
foundation and main. OD adoption is the next round: no new «·» or «—» were added, and the strings this
round touched lost theirs; the dotted row meta and the detail hero wait for the foundation patterns.
Frames: 180 → 187.

| ID    | Status    | What changed / evidence                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R5-01 | fixed     | Confirmed: an R4-14 edit left the tablet `return` outside `if (w < 1024)`, so every 1440 closed edit drew the rail. Braces fixed; the seven desktop cells (`edit-unknown`, `-unknown-resolved`, `-saving-closed`, `-failed-closed`, `-check`, `-refetch-failed`, `attach-saved-closed`, all `-1440`) are the sidebar shell with the edited income selected. Generator guards: every ≥ 1024 frame is the desktop shell; the seven cells select «Оплата від клієнта». |
| R5-02 | fixed     | Confirmed: the pinned row's `colspan="99"` in a `table-layout:fixed` table added phantom columns. It now spans the header's own `<th>` count. Generator guards: every desktop body row spans exactly the header's columns; a closed-list 1440 header equals the foundation list header.                                                                                                                                                                             |
| R5-03 | fixed     | OP 8.12's toast instruction retired. `saved-over-unresolved-*`: two visible results, no «Ще», the −320 save is a row in today's group. New `queue-unresolved-320/375/768/1440`: only unresolved writes remain and the active pill carries «Ще 1» as a sibling control (the foundation two-control pill box), never inside the pill button.                                                                                                                          |
| R5-04 | fixed     | Confirmed (red): the new measure `sib` check reported «−320,00 USD» under «Ще 1». The 320 phone closed frames were laid out at 812 high in a 568 viewport; they now use the frame height, the saved pill takes the failed pill's slot geometry. `sib 0`.                                                                                                                                                                                                            |
| R5-05 | fixed     | Every phone closed frame uses the foundation Фінанси body; the pinned draft sits right before the first day header.                                                                                                                                                                                                                                                                                                                                                 |
| R5-06 | fixed     | States «check (keyless)» (replaces the form, -320), «reload while saving» (D-5 alertdialog), «admin edit, date changed» (client validation canonical, server fallback), «edit, refetch failed» (sibling retry), Closing «Dirty form» (440 px); the Strings «Page-kill alert, armed» row removed (foundation-owned); `retitle()` puts the time only on not-saved and check edits.                                                                                    |
| R5-07 | rule-only | "Round 5 rules": Task 1.3's `ReceiptInput` change (keep the picked file, explicit replace or remove, disarm a frozen payload).                                                                                                                                                                                                                                                                                                                                      |
| R5-08 | fixed     | Initial focus named per exception; phone picker triggers announce `dialog`, ≥ 640 `listbox` (generator); top-layer Back on every class, system back added to the wide payout-dialog row.                                                                                                                                                                                                                                                                            |
| R5-09 | rule-only | Both check variants apply on every class; the class changes only the container.                                                                                                                                                                                                                                                                                                                                                                                     |
| R5-10 | fixed     | `optimistic-row-768`, `saved-768`: the injected row has the «…» slot.                                                                                                                                                                                                                                                                                                                                                                                               |
| R5-11 | fixed     | `strings.mjs frames` now checks the screen rows both ways; `STRINGS_SELFTEST=1` plants a string and must report it (it does). The reverse pass found 30 rows: 6 stale rows removed, 15 marked «(no frame)», 1 rule, bare slots treated as values; `admin-edit-date-near-*` draws the optional label.                                                                                                                                                                |
| R5-12 | fixed     | «Суму в позначених рядках не можна перерахувати. Потрібне ручне рішення. …» (and en), no dash.                                                                                                                                                                                                                                                                                                                                                                      |
| R5-13 | rule-only | The ≥ 640 picker: anchored, flips, 8 px viewport margin, internal scroll past min(360 px, the space); coarse rows stay 56 px with the reason.                                                                                                                                                                                                                                                                                                                       |

Counts: 10 fixed, 3 rule-only, 0 rejected = 13. Foundation (excluded): `whoOf` / ROLE_LABEL, `fileName()`
nowrap, the toast-stack cross-reference, the panel width, the `sechead` trailing space.

## Foundation d8ec91b adoption

- OD-1, OD-2 and OD-7 use structured metadata, sentence punctuation and complete data values.
- OD-3 and OD-4 use the foundation table tracks, a shared amount/currency unit, 24 px group gaps and
  an anchored sheet, including receipt upload failure and all USDT link states.
- OD-5 keeps record summaries on their left grid line. Create centers only the amount group on phone.
- OD-6 adopts the timed success snackbar, persistent unresolved results and the owner review handoff.
- The date picker anchors to its field on wide screens, flips at the viewport edge and scrolls internally.
- Money edit confirmation and detail-edit undo are drawn at 320, 375, 768, 1024 and 1440 px.
- The current receipt and currency variants use those five widths. Existing state and role frames
  remain in the inventory above.

### Owner review verification

- Generated all 235 registered PNGs. The inventory check found 235 distinct files, zero duplicates,
  zero stale files and zero missing files.
- The screen measurement probe checked 3,277 coarse targets and reported zero violations.
  The foundation contrast check covered 28 token pairs and reported zero below the floor.
- The bilingual string inventory reconciled all screen-owned drawn copy. Its planted missing
  string was detected. The foundation UI-text probe reported zero violations.
- The foundation geometry probe compared receipt states at all five widths and the open/closed
  desktop panel. It reported zero violations across five receipt groups, one panel pair and
  150 form frames.
- Final mockup self-score: phone 9.500, tablet 9.483, desktop 9.472. C6 (tablet and desktop)
  remains 9.3 because the cascade preview has more vertical scrolling in the 400/420 px panels.
  C5 (desktop) remains 9.4 because the live row actions and keyboard navigation are still to be
  exercised on the integrated owner build.

## Foundation 6b6c6dc adoption (owner look 2026-11-30)

- `edit-confirm-money-320/375/768/1024/1440` draw the foundation's `moneyEditConfirm()`: the record
  (title, the date as a muted caption), the right-aligned tabular «Було» / «Стане» / «Різниця» grid,
  then the actions, groups 32 apart and rows 8 apart. Phone: a bottom card; ≥ 640: the 520 px dialog, equal footer halves
  (44 px buttons below 1024, 36 px at 1440). «Змінити суму?» is now the dialog's screen-reader
  description, so its strings row is marked (SR).
- List rows behind sheets come from the foundation `txnRow()`: the status pill ends on the amount's
  edge, a status row drops the time, the project is bare. The edit row (`EDIT_ROW`) sets
  `pending: false`, since the foundation sample row it copies became pending.
- The phone top bar comes from the foundation `topBar()`, so its title is centred on the bar.
- Receipts: the screen draws no multi-file upload list; the form slot is the foundation `receiptCard()`
  and the sent record's «Чек» row keeps its file name on one line (15 rows measured, 0 wrapped). No
  frame draws an oversize-file state.
- Checks: render 235 of 235; measure 3,277 targets, 0 on every counter; strings missing 0, undrawn
  0, unpaired 0; uitext dot 0, dash 0, OD-7 cut 0, control wrap 0, control clip 0; dupes 235
  distinct, duplicates 0, stale 0, missing 0; foundation geometry on this screen's 235 frames
  (155 forms, 292 status pills, 1 centred phone title): tracks 0, proximity 0, pill 0, lines 0,
  chips 0, title-centre 0.
