# Home («Дашборд») — role dashboards

> Per-screen artifact (CRM redesign v2, Task 4.2). Coder-ready spec on design foundation v2. Headless agents rely
> ONLY on this file + `assets/`. Template: `docs/design/screens/_TEMPLATE.md`.

| Field              | Value                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| Screen             | `home`                                                                                         |
| Route / trigger    | `/` (`_authenticated/index.tsx`); `/routing` stays a permanent redirect to `/` (`routing.tsx`) |
| Roles              | ADMIN, SENIOR, HR, DROP have a dashboard; JUNIOR and MANAGER leave for their role home         |
| Claude Design URL  | none (design-gate: degraded, HTML prototypes rendered by `assets/src/render.mjs`)              |
| Status             | `captured`                                                                                     |
| Last synced commit | `d8aafcb7e`                                                                                    |

## Assumptions

A1 decisions taken by the designer (reversible within this PR):

1. **Title.** The screen keeps the nav label «Дашборд» (`DEST['/']` in the foundation nav model) as its large
   title on the phone, its tablet pane title and its desktop crumb «Огляд › Дашборд». No greeting, no hero card.
2. **One block order per role on every class.** The class changes only the columns (phone: key / value rows;
   tablet: 3 tiles in one row, 4 tiles as 2 × 2; desktop: one row of tiles; SENIOR at ≥ 1280: list and earnings side by side).
3. **KPIs on the phone are key / value rows, not tiles.** A money value («2 740,00 USD») does not fit a half-width
   tile at 320 without wrapping or shrinking; a row gives the label the free width and the value a fixed trailing
   track (OD-7).
4. **Row actions are secondary buttons.** Legacy draws a primary «Оплатити» per row; a list of yellow buttons
   gives the screen no single primary. The only primary in the content is the SENIOR share strip «Оплатити»;
   the shell keeps its «+» / «Нова транзакція».
5. **The project stays in a row with an action.** The foundation `txnRow` hides the project when it draws an
   action; the admin list needs the project (legacy column «Учасник / Проєкт»), so the action is placed in the same
   grid slot after the row is built (`withAction` in `blocks.mjs`).
6. **The SENIOR earnings sparkline becomes 6 labelled bars** (same `monthlyHistory` data), the current month in
   `--chart-1`, earlier months muted; the role="img" name carries the range.
7. **ADMIN «Виплатити» confirm** is drawn as the hand-off from this screen (`admin-confirm-375`,
   `admin-confirm-1440`). The dialog bodies stay owned by the finance screens (`PaySalaryDialog`,
   `SettleSeniorPayoutDialog`, `ConfirmPayoutDialog`); home only opens them.

## 1. Current (from the code on `d8aafcb7e`)

### 1.1 Dispatch (`index.tsx`)

| Role               | What `/` renders                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| ADMIN              | `AdminDashboard`: 4 KPI cards + card «Активні транзакції» (`ActiveTransactionsTable`)                 |
| SENIOR             | `SeniorDashboard`: share strip, 3 KPI cards, approvals panel, `EarningsStatsBlock`, `InProgressPanel` |
| HR                 | `HRDashboard`: 3 KPI cards                                                                            |
| DROP               | `DropDashboard`: 4 KPI cards, approvals panel, `InProgressPanel`                                      |
| JUNIOR             | skeleton `junior-hub-pending` until onboarding status is in, then `navigate('/project')`              |
| MANAGER, any other | skeleton `role-home-pending`, then `resolveRoleHome(role)` (default-deny, #1530)                      |

Also on `/`: a stashed bookmarklet prefill sends ADMIN / HR to `/job-queue`; other roles drop it. Unchanged.

RBAC: `/` is open to every authenticated role in `lib/route-access.ts`; the nav item is shown only to
`DASHBOARD_NAV_ROLES = ADMIN, SENIOR, HR, DROP`. Each data call is guarded on the API (admin summary ADMIN only,
senior summary SENIOR + ADMIN self-scoped, hr-summary HR + ADMIN, drop summary DROP).

### 1.2 Blocks, actions and dialogs

| Block (component)                                        | Roles        | Actions → dialog                                                                                                                                                          |
| -------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| KPI grid (`KpiCard`)                                     | all four     | none                                                                                                                                                                      |
| «Активні транзакції» (`ActiveTransactionsTable`)         | ADMIN        | «Виплатити» (senior payout) → `SettleSeniorPayoutDialog`; «Підтвердити оплату» → `ConfirmPayoutDialog`; «Виплатити» (salary) → `PaySalaryDialog`                          |
| Share strip (`CompanySharePayoutStrip`)                  | SENIOR       | «Оплатити» → `CompanySharePayoutModal`                                                                                                                                    |
| «Очікує вашого рішення» (`PendingProjectApprovalsPanel`) | SENIOR, DROP | «Підтвердити» (immediate), «Відхилити» → reject dialog with a required reason (`ProjectApprovalActions`); self-hides when empty                                           |
| Earnings (`EarningsStatsBlock`)                          | SENIOR       | none                                                                                                                                                                      |
| «Транзакції в роботі» (`InProgressPanel`)                | SENIOR, DROP | «Додати дохід» → `CreateTransactionDialog`; «Створити виплату» (VALIDATED income) → `CompanySharePayoutModal`; «Оплатити» (PAYOUT PENDING_PAYMENT) → `PayoutDetailDialog` |

`DropBalanceCard` is not on home (it lives on the DROP finance page). Dual mounts: none on this screen (the one
`hidden sm:flex` in `CompanySharePayoutStrip` hides an icon, not data).

### 1.3 Known defects the redesign fixes

- Legacy copy carries «·» («Всього зароблено · за весь час», «Ваша частка: 18% · сеньйор: …») and «—» for an empty
  project; titles use `truncate` (OD-7).
- KPI cards differ per role in colour (blue / green / yellow / red) for the same kind of figure; the admin set is
  neutral. One neutral treatment now.
- Each row's primary «Оплатити» competes with the page action.
- Error state is a centred card with no retry.

## 2. Design (v2)

**Direction.** Purpose: the first screen after login answers "what waits for me" before "how am I doing". Order per
role: the money that waits for the viewer's action, then the decisions, then the numbers, then the lists. Tone:
dense, numeric, quiet; one accent. Memorable detail: the SENIOR share strip, the one yellow edge on the screen, says
the amount owed before anything else.

### 2.1 Block order (every class)

| Role   | Blocks, top to bottom                                                                                       |
| ------ | ----------------------------------------------------------------------------------------------------------- |
| ADMIN  | «Зведення» (4 counts) → «Активні транзакції» (rows with the money action)                                   |
| SENIOR | Share strip → «Очікують вашого рішення» (if any) → «Зведення» (3) → «Транзакції в роботі» → «Мій заробіток» |
| HR     | «Зведення» (3 counts with their captions)                                                                   |
| DROP   | «Зведення» (4) → «Очікують вашого рішення» (if any) → «Транзакції в роботі»                                 |

HR has three figures and nothing else today; the page stays that short (no invented blocks). Whether HR gets an
interviews list here is a product question for a later task, not this redesign.

SENIOR keeps today's order except the approvals move above the KPIs (a decision outranks a figure). MANAGER:
no variant drawn (scope PRs not merged); when it gets a home, it is a new row in this table and a new `KPI` entry.

### 2.2 Layout per device class

- **Phone (< 640)** — `*-320`, `*-375`, `*-full-375`. Foundation tab screen: large title «Дашборд», bell, tab bar,
  FAB (role quick-add). Margins 16 (12 under 360). Sections 20 apart, each with a 24 px header row (over-line title
  - optional trailing action). «Зведення» is a grouped list of key / value rows: label wraps, value on a fixed
    trailing track, tabular. Lists are foundation `txnRow`s (type track 128 from 552 px, because «Виплата сеньйору» is longer than the foundation's 72): title + amount on line 1, type (+ project) and the status
    pill on line 2, the action on line 3 in the text column. ADMIN reaches home through «Ще» (its tab bar has no
    «Дашборд», foundation TABS).
- **Tablet (640–1023)** — `*-768`. Rail + one pane, pane title row with the bell; KPI tiles: 3 in one row (SENIOR, HR), 4 as 2 × 2 (ADMIN, DROP), so no row has a hole; the same
  lists full width.
- **Desktop (≥ 1024)** — `*-1024`, `*-1440`, `*-full-1440`, `senior-1280`. Sidebar, header crumb «Огляд › Дашборд»,
  header primary = the role's first quick-add («Нова транзакція»; HR «Нова співбесіда»). KPI tiles in one row
  (3 or 4), equal height (label slot 2 lines, value, caption slot). Content capped at 1280 and centred beyond 1440.
  SENIOR ≥ 1280: «Транзакції в роботі» left (fluid) and «Мій заробіток» right (400) start on one line.

### 2.3 Data mapping (no new data)

| Block                      | Query (hook → endpoint)                                                                                | Fields used                                                                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ADMIN «Зведення»           | `useAdminSummary` → `GET /api/admin/summary`                                                           | `kpis.activeProjects, employees, projectsUnpaidThisMonth, activeInterviews`                                                                                              |
| ADMIN «Активні транзакції» | same                                                                                                   | `activeTransactions[]` (type, counterparty, project, amount, status, payoutRequestId)                                                                                    |
| SENIOR strip               | `['transactions']` → `GET /api/transactions` (self-scoped)                                             | VALIDATED SENIOR_INCOME without `payoutRequestId`, `user.seniorSharePercent`                                                                                             |
| SENIOR «Зведення»          | `useSeniorSummary` → `GET /api/finance/senior-summary`                                                 | `activeProjects.count`, `seniorShareIncome.thisMonth / total`, `pendingPayouts.count / amount`                                                                           |
| SENIOR «Мій заробіток»     | same                                                                                                   | `seniorShareIncome.total / thisMonth`, `earningsStats.monthlyHistory`, `earningsStats.companyIncomeProgress`, `activeProjects.items[] (name, companyName, sharePercent)` |
| SENIOR / DROP lists        | `['transactions']`                                                                                     | `*_INCOME` PENDING / VALIDATED, `PAYOUT` PENDING_PAYMENT                                                                                                                 |
| SENIOR / DROP approvals    | `usePendingItems` → `GET /api/pending`                                                                 | project items: title params, `proposedBy`, `viewerSharePercent`, `seniorName`                                                                                            |
| HR «Зведення»              | `useHrSummary` → `GET /api/interviews/hr-summary`                                                      | `openInterviews, hiredThisMonth, activeProjects`                                                                                                                         |
| DROP «Зведення»            | `useDropSummary` → `GET /api/finance/drop/me/summary`; `useDropProjects` → `GET /api/projects/drop/me` | `balance, dropSharePercent, pendingObligationAmount / Count, pendingIncomesCount`; projects `.length`                                                                    |

`mySalaryStatus` / `mySalaryState` come with the senior summary and are not drawn today; still not drawn.

### 2.4 Money rules (foundation)

- Amounts: `formatMoney` («1 200,00 USD»), tabular, right-aligned on a fixed trailing track, never wrapped or cut;
  no sign except «+» on the «цього місяця» earnings delta; U+2212 for any negative.
- Every money move from home opens a confirm with a label / value grid (`admin-confirm-*`): the record
  (title + muted date), the grid («Кому», «Проєкт», «Сума»; labels left, values right, amount larger and bold), then
  the actions; groups 32 apart. The primary repeats the amount («Виплатити 1 200,00 USD»). Submit stays enabled with
  `aria-disabled` in flight (foundation finance writes). Success closes the dialog, refreshes `['admin','summary']`
  and the row leaves the list; no undo snackbar for a payout.
- «Підтвердити» on a project share: immediate today (no confirm); see Open questions.

### 2.5 States

| State          | Frames                                    | Rule                                                                                                                                                          |
| -------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| default        | `<role>-320/375/768/1024/1440`, `-full-*` | per role, above                                                                                                                                               |
| loading        | `<role>-loading-375`, `-1440`             | the real blocks with text painted as bars (same geometry), one `role="status"` «Завантаження дашборда»                                                        |
| error          | `<role>-error-375`, `-1440`               | one card in place of the blocks: icon, «Не вдалося завантажити зведення», sentence, «Повторити»; `role="alert"`                                               |
| empty          | `<role>-empty-375`, `-1440` (not HR)      | KPIs stay (zeros are data); a list with no rows keeps its header and says so in a sentence; DROP / SENIOR offer «Додати дохід»; strip and approvals self-hide |
| offline        | `<role>-offline-375`                      | a status strip «Немає з’єднання. Показано дані на 14:32.» above the cached blocks; actions stay visible                                                       |
| confirm        | `admin-confirm-375`, `admin-confirm-1440` | sheet (phone) / dialog (desktop)                                                                                                                              |
| JUNIOR pending | `junior-pending-375`                      | today's placeholder before the redirect to `/project`, drawn in the JUNIOR shell                                                                              |

Filtered-empty does not apply (home has no filters).

### 2.6 A11y

- One `h1` per class (phone large title, tablet pane title, desktop visually hidden). Section titles are `h2`.
- Lists: rows are list items; the action has its own name («Виплатити», «Оплатити»); the row's accessible name is
  title, type, project, amount, status joined by commas.
- Targets: 44 on a coarse pointer, ≥ 24 on a fine one (render check). Sparkline: `role="img"` with the range; progress
  bar: `role="progressbar"` with now / max and a name.
- Contrast measured on every frame (see checks).

### 2.7 Strings (`uk` / `en`)

| Key                           | uk                                                                        | en                                                                |
| ----------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| title                         | Дашборд                                                                   | Dashboard                                                         |
| crumb.group                   | Огляд                                                                     | Overview                                                          |
| section.summary               | Зведення                                                                  | Summary                                                           |
| admin.kpi.activeProjects      | Активних проєктів                                                         | Active projects                                                   |
| admin.kpi.employees           | Співробітників                                                            | Employees                                                         |
| admin.kpi.unpaid              | Проєктів не оплачено цього місяця                                         | Projects unpaid this month                                        |
| admin.kpi.interviews          | Співбесід                                                                 | Interviews                                                        |
| admin.list.title              | Активні транзакції                                                        | Active transactions                                               |
| admin.list.empty              | Активних транзакцій немає. Усі виплати проведено.                         | No active transactions. All payouts are done.                     |
| type.seniorPayout             | Виплата сеньйору                                                          | Senior payout                                                     |
| type.payout                   | Виплата                                                                   | Payout                                                            |
| type.salary                   | Зарплата                                                                  | Salary                                                            |
| type.seniorIncome             | Дохід сеньйора                                                            | Senior income                                                     |
| type.dropIncome               | Дохід дропа                                                               | Drop income                                                       |
| row.payoutTitle               | Виплата (USDT)                                                            | Payout (USDT)                                                     |
| status.pendingSettlement      | Очікує розрахунку                                                         | Awaiting settlement                                               |
| status.pendingPayment         | Очікує оплати                                                             | Awaiting payment                                                  |
| status.pendingValidation      | Очікує валідації                                                          | Awaiting validation                                               |
| status.validated              | Валідовано                                                                | Validated                                                         |
| action.pay                    | Виплатити                                                                 | Pay out                                                           |
| action.confirmPayment         | Підтвердити оплату                                                        | Confirm payment                                                   |
| action.payShare               | Оплатити                                                                  | Pay                                                               |
| action.createPayout           | Створити виплату                                                          | Create payout                                                     |
| action.addIncome              | Додати дохід                                                              | Add income                                                        |
| senior.strip.title            | Частка CheekyCheeseIT до сплати                                           | CheekyCheeseIT share to pay                                       |
| senior.strip.text             | За перевіреними доходами, які ще не включено в заявку на виплату          | For validated income not yet in a payout request                  |
| senior.kpi.projects           | Активні проєкти                                                           | Active projects                                                   |
| senior.kpi.projects.sub       | Проєкти, де ви сеньйор                                                    | Projects where you are the senior                                 |
| senior.kpi.income             | Дохід за місяць                                                           | Income this month                                                 |
| senior.kpi.income.sub         | Усього {total}                                                            | Total {total}                                                     |
| senior.kpi.pending            | Очікують виплати                                                          | Awaiting payout                                                   |
| inProgress.title              | Транзакції в роботі                                                       | Transactions in progress                                          |
| inProgress.empty              | Немає транзакцій у роботі. Додайте дохід, щоб почати.                     | No transactions in progress. Add income to start.                 |
| earnings.title                | Мій заробіток                                                             | My earnings                                                       |
| earnings.total                | Усього зароблено за весь час                                              | Total earned, all time                                            |
| earnings.month                | {amount} цього місяця                                                     | {amount} this month                                               |
| earnings.chart.name           | Заробіток за останні 6 місяців, від {from} до {to}                        | Earnings over the last 6 months, from {from} to {to}              |
| earnings.progress             | Надходження від компаній за цей місяць                                    | Company payments this month                                       |
| earnings.progress.value       | {received} з {total}                                                      | {received} of {total}                                             |
| earnings.projects             | Мої проєкти                                                               | My projects                                                       |
| earnings.share                | Ваша частка                                                               | Your share                                                        |
| approvals.title               | Очікують вашого рішення                                                   | Awaiting your decision                                            |
| approvals.was                 | Було                                                                      | Was                                                               |
| approvals.next                | Стане                                                                     | Becomes                                                           |
| approvals.confirmed           | Частку підтверджено                                                       | Share confirmed                                                   |
| approvals.project             | Проєкт «{name}»                                                           | Project «{name}»                                                  |
| approvals.proposer            | Пропонує                                                                  | Proposed by                                                       |
| approvals.share               | Ваша частка                                                               | Your share                                                        |
| approvals.senior              | Сеньйор                                                                   | Senior                                                            |
| approvals.confirm / reject    | Підтвердити / Відхилити                                                   | Confirm / Reject                                                  |
| hr.kpi.open / sub             | Відкриті співбесіди / В активних стадіях                                  | Open interviews / In active stages                                |
| hr.kpi.hired / sub            | Найнято за місяць / Перейшли в «Найнято»                                  | Hired this month / Moved to «Hired»                               |
| hr.kpi.projects / sub         | Активні проєкти / Проєкти сеньйорів команд                                | Active projects / Team seniors’ projects                          |
| drop.kpi.projects.sub         | Проєкти, де ви дроп                                                       | Projects where you are the drop                                   |
| drop.kpi.balance / sub        | Мій баланс (частка) / Частка {n} %                                        | My balance (share) / Share {n} %                                  |
| drop.kpi.obligation / sub     | Очікує виплати / {n} зобов’язання (plural)                                | Awaiting payout / {n} obligation(s)                               |
| drop.kpi.incomes / sub        | Доходи в роботі / Очікують валідації                                      | Income in progress / Awaiting validation                          |
| error.title / text            | Не вдалося завантажити зведення / Оновіть сторінку або спробуйте пізніше. | Could not load the summary / Refresh the page or try again later. |
| error.retry                   | Повторити                                                                 | Retry                                                             |
| offline.strip                 | Немає з’єднання. Показано дані на {time}.                                 | No connection. Showing data from {time}.                          |
| loading.name                  | Завантаження дашборда                                                     | Loading the dashboard                                             |
| confirm.title                 | Виплатити зарплату                                                        | Pay out salary                                                    |
| confirm.accrued               | Нараховано {date}                                                         | Accrued {date}                                                    |
| confirm.to / project / amount | Кому / Проєкт / Сума                                                      | To / Project / Amount                                             |
| confirm.submit                | Виплатити {amount}                                                        | Pay out {amount}                                                  |
| confirm.cancel                | Скасувати                                                                 | Cancel                                                            |

Legacy strings replaced: «Всього зароблено · за весь час» → earnings.total; «Ваша частка: 18% · сеньйор: X» → the
approvals key / value grid; «Частка: 10%» → «Частка 10 %».

### 2.x Owner review 2026-12-05 (R4, R5, R7, R8)

- R4, row actions: «Виплатити», «Підтвердити оплату», «Створити виплату», «Оплатити» sit in one fixed trailing
  column of the money row (after the amount and status), the same column on every row; rows without an action
  keep the empty column, so amounts and pills end on one edge. From a 552 px list width the column is 188 px
  and holds the button; below it the column is 44 px and holds «…» (the menu with the same action, the row
  stays tappable). Never a button stacked under the name.
- R5, «Очікують вашого рішення»: the section heading sits 12 px clear of the card. Card: line 1 project +
  client; the key fact large: «Ваша частка» as a «Було / Стане» pair (8 % struck, 10 %), because the card
  itself is the confirm (owner 2026-12-05, one click); then a label/value grid (Пропонує, Сеньйор); actions
  right-aligned at the bottom, «Відхилити» left of «Підтвердити» (primary). After «Підтвердити» the card leaves
  and a success toast «Частку підтверджено» shows in today's toast style (owner 2026-12-06: only undo uses the shared snackbar; no undo; `drop-confirmed-375`, `drop-confirmed-1440`).
- R5 grid (owner 2026-12-06, «where is the grid»): from 1024 the card sits on the «Зведення» tracks (3 for
  SENIOR, 4 for DROP, same width and 12 px gap; the card border is drawn inside its box): column 1 project +
  client + «Пропонує» / «Сеньйор», column 2 «Ваша частка» «Було / Стане», the last column(s) the two actions,
  right-aligned, vertically centred; the card is as tall as its content. Tablet: the same tracks as its
  «Зведення» (2 or 3): the info takes all but the last track, «Було / Стане» the last one, then the actions as
  two equal halves («Відхилити» left, «Підтвердити» right). Phone: stacked, actions full width. `render.mjs`
  fails the render when a card cell does not start on its tile's left edge or the actions do not end on the last
  tile's right edge (from 640).
- R7, empty states: a centred block (one line of text, one button) inside the card. On the phone the FAB is
  hidden while the list is empty, so only the empty state's «Додати дохід» offers the action and nothing
  overlaps the card.
- R8, skeletons: the decision card's labels carry the skeleton classes, so the loading state paints labels
  and values as bars in the same grid; no real text over bars.

## 3. Components (our stack)

| Visual block          | Component                                                     | New?                        |
| --------------------- | ------------------------------------------------------------- | --------------------------- |
| Shell, title, tab bar | v2 shell (`ByDevice`)                                         | no                          |
| KPI rows / tiles      | ListRow (key / value) on the phone; tile from foundation card | tile: small composite       |
| Money lists           | ListRow transaction anatomy (finance-list)                    | no                          |
| Approvals             | ListRow + key / value grid + `ProjectApprovalActions`         | no                          |
| Share strip           | Card with the inset accent edge                               | no                          |
| Sparkline             | `CHART_THEME` bars                                            | restyle `EarningsSparkline` |
| Confirm               | ResponsiveSheet / Dialog with the confirm grid                | no                          |

Token-map: `--card`, `--border`, `--separator`, `--surface`, `--fg`, `--muted-fg`, `--primary` (strip edge, current
bar via `--chart-1`), `--positive` (earnings delta, progress), `--warning` (approvals heading, pending pills),
`--destructive` (error icon), `--r-xl`. No raw hex in product code.

## 4. Mockups and checks

Generator: `assets/src/` (`data.mjs` fixtures, `blocks.mjs`, `home.mjs` frames, `render.mjs` render + checks).
`node docs/design/screens/home/assets/src/render.mjs [filter]` writes `assets/home/<frame>.png` and
`assets/home/checks.json`. Checks: **asserts** (fixture arithmetic + per-frame state markers), **strings**
(Russian letters, «·», «—», «…», «$», retired ACCOUNTANT copy, placeholders, hyphen-minus amounts), **measure**
(horizontal overflow, ellipsis, clipped nowrap text, target sizes coarse 44 / fine 24, one grid: amount, status
pill and action right edges per list, equal tile heights per row), **contrast** (every text colour against its
first opaque background, WCAG AA).

## 5. Open questions (owner)

1. **Project share «Підтвердити» without a confirm (RBAC / money).** Accepting a share sets where money goes.
   Recommendation: keep it immediate (as today) with a snackbar, because the admin can still change the share;
   reject already asks for a reason. **Owner 2026-12-05: one click, as today**, snackbar after.
2. **MANAGER home (RBAC).** Not drawn; MANAGER leaves for `/profile` today. Recommendation: decide after the MANAGER
   scope PRs merge; this spec reserves a row in §2.1. **Owner 2026-12-05: after the MANAGER scope PRs merge.**

## 6. Frame index (`assets/home/`)

Per role (`admin`, `senior`, `hr`, `drop`):

| Frame                         | Width × height | What                                         |
| ----------------------------- | -------------- | -------------------------------------------- |
| `<role>-320`, `<role>-375`    | 320, 375       | phone, first viewport                        |
| `<role>-full-375`             | 375            | phone, the whole scroll (cropped at its end) |
| `<role>-768`                  | 768 × 1024     | tablet, rail + one pane                      |
| `<role>-1024`, `<role>-1440`  | 1024, 1440     | desktop, first viewport                      |
| `<role>-full-1440`            | 1440           | desktop, the whole page                      |
| `<role>-loading-375`, `-1440` |                | skeleton                                     |
| `<role>-error-375`, `-1440`   |                | error card with «Повторити»                  |
| `<role>-offline-375`          |                | cached blocks under the offline strip        |
| `<role>-empty-375`, `-1440`   |                | no rows (not HR: HR has no list)             |
| `drop-confirmed-375`, `-1440` |                | share confirmed: card gone, success snackbar |

Extra: `senior-1280` (two-column split), `admin-confirm-375` (sheet), `admin-confirm-1440` (dialog),
`junior-pending-375`. Check counters: `assets/home/checks.json`.
