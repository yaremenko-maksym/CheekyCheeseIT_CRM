# Screen: Statistics (CRM redesign v2, Task 4.1)

> **Amendment 2026-12-19:** the company account is gone (#1677, #1689). The company balance and wallet
> (`companyAccountApi`, «Рахунок компанії в USDT») and dividends leave this screen; partner balances
> stay. Refresh the spec and its frames before the screen is built.

> Per-screen artifact (CRM redesign v2). Coder-ready spec on foundation v2 (`docs/design/foundation.md`,
> `docs/design/screens/_foundation/shell-v2.md`, `primitives-v2.md`). Headless agents rely only on this
> file and `assets/`. Frames: `assets/stats/*.png`, rendered by `assets/src/render.mjs`. This replaces the
> October design of this directory (made before foundation v2).

| Field           | Value                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Screen          | `stats`                                                                                                                       |
| Route / trigger | `/stats` (`apps/web/app/routes/_authenticated/stats.tsx`)                                                                     |
| Roles           | `ADMIN` only (`route-access.ts` prefix `/stats`; `GET /finance/summary` is `@Roles('ADMIN')`)                                 |
| Plan task       | Task 4.1: partner balance and a monthly net-profit chart on `CHART_THEME`; tap a bar to drill down                            |
| Data            | `GET /finance/summary`, company account (`companyAccountApi.getAccount`), `GET /finance/income-compliance`                    |
| Model screens   | Home (`docs/design/screens/home/`, header and KPI anatomy), foundation chart (`prims-viz.mjs` `chartMobile` / `chartDesktop`) |

## Assumptions

- A1: the period control (6 months, 12 months, all) slices `summary.monthly` on the client. It drives the
  chart and its headline only. No request changes and no new aggregate: the server already returns every month.
- A1: the all-time KPI group keeps today's meaning (all time, server totals); it does not follow the period.
  The second KPI group «Місяці» (owner 2026-12-05, Q2: yes) follows the chart period: the average and the best
  month are computed client-side over the same months the chart shows (caption «за 12 місяців» / «за 14
  місяців»); last month stays the last month. No API change.
- A1: the chart mode switch (income / profit / expenses / salaries) stays, as in the legacy `FinanceChart`:
  a segmented control «Показник графіка» (Дохід, Прибуток, Витрати, Зарплати) above the headline. The
  headline, the bars and the legend follow the metric; the drill-down still shows all four figures of the
  selected month. Default metric is «Прибуток» (net profit, with the loss hatch); legacy opens on «Дохід».
- A1: the dashed placeholder section «Інші розділи» (HR, team, projects) is removed: it promises screens that
  do not exist.
- A1: the wallet address is shown in full and wraps (owner rule: no «…» truncation of data); legacy shortens it.

## 1. Current (from the code)

### 1.1 Blocks

| Block                        | Component                        | Data                                                                                      |
| ---------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------- |
| Primary KPIs (4 cards)       | `StatCard`                       | `totalIncome`, `totalExpenses`, `totalSalaries`, `netBalance`; income trend vs last month |
| Secondary KPIs (4 cards)     | `StatCard` + `computeExtraStats` | last month income, last month profit + margin, average income per month, best month       |
| Chart «Динаміка за місяцями» | `FinanceChart` (Recharts)        | `monthly[]`; a mode select; drag-scroll; tooltip with $ values                            |
| Company account + partners   | `CompanyAndPartnersCard`         | USDT balance and short wallet; `adminBalances` with share bar; settlement line            |
| Income control               | `IncomeComplianceSection`        | own query; 4 tiles; receiver rows that expand to the projects without counted income      |
| Placeholders                 | inline                           | three dashed cards, no data                                                               |

No dialogs or sheets. No dual-mount pairs on this route (`hidden sm:` / `sm:hidden` grep: none).

### 1.2 RBAC

`/stats` is ADMIN only in `route-access.ts`; the page also redirects any other role to `/`. `GET /finance/summary`
is `@Roles('ADMIN')`; the company account controller is `RolesGuard` gated. MANAGER: default-deny, no variant
drawn. When MANAGER scope PRs land, a MANAGER variant needs its own row in §8 and a masking decision for partner
balances (spec §4.6: masking before aggregation).

## 2. Design direction

One page that answers «how is the company doing» top-down: totals, the trend, who holds the money, then this
month's discipline. The header is the shell header (as Home): phone large title, tablet pane title, desktop crumb
«Гроші › Статистика». The chart is the foundation net-profit chart on `CHART_THEME` (`--chart-1` profit,
hatched `--chart-1` loss, `--chart-2` the second partner), with this screen's months.

## 3. Layout per class

One block order on every class: «За весь час» KPIs, chart card, company account and partners card, «Місяці»
KPIs, «Контроль доходів».

### 3.1 Phone (< 640): `*-320`, `*-375`

- KPIs are key / value rows in a grouped box (Home rule 3): label wraps, the value is a fixed 150 px trailing track.
- Chart card: the metric control (2 × 2 grid of 44 px options under 560 px, one row of four above), then the
  period segmented control on its own row, then the headline (period total), then the reserved
  value slot (92 px), then the plot, then the legend. The slot shows a hint at rest; a tap on a bar fills it
  with the month grid (Чистий, Дохід, Витрати, Зарплати) and two 44 px steppers. Bars are not touch targets
  where a band is under 44 px; the steppers are.
- Partner rows: initials, name and share on the left, the balance on a trailing track, a share bar below.
- Receiver rows: one grid `36px | 1fr | 112px | 44px` in every row: name and role on the left, the status
  pill and «N з M» on the third track, the expand toggle last.

### 3.2 Tablet (640–1023): `*-768`

Rail + one pane, pane title row with the bell. KPI tiles 2 × 2 (no row with a hole). Chart and partners stack.
Receiver list as on the phone.

### 3.3 Desktop (≥ 1024): `*-1024`, `*-1440`

Sidebar + crumb header. KPI tiles in one row of four. At 1440 the chart takes two thirds and the partners card
one third, top-aligned; at 1024 they stack. The metric control is a compact segmented control on the first row
of the chart card; the period control is a compact segmented control in the chart card header. A click (or arrow-key focus) on a bar selects it; the slot under the headline shows the month
grid with 32 px steppers. Receivers are a table: Отримувач, Роль, Проєкти, Статус, toggle. The expanded row
puts each missing project on the Status track.

## 4. Drill-down

Tap, click or arrow keys select a month: the bar keeps full ink with a 2 px `--fg` ring, the others dim to 45 %,
the value slot announces the month (`role="status"`). A second tap on the same bar or a tap outside the plot
clears it. The steppers move the selection by one month and stop at the period edges. No navigation away: the
transactions list has no month filter today (§12).

## 5. Partner balances

Exactly what `adminBalances` returns (two partners), sorted by balance, share = balance over the sum of
absolute balances (`partnerShare`). The settlement block keeps today's rule: the richer partner sends half the
difference to the poorer one. Equal balances show «Баланси вирівняно». A missing wallet shows
«Гаманець не налаштовано».

## 6. Income control

Same query and figures as today: «Зараховано доходів» (submitted of expected, coverage %), «Закриті
повністю», «Відстають», «На валідації», then the receivers. Status per receiver: Усі отримано (ok), Нараховано
(neutral), На валідації (warn), Бракує N / Немає доходів (err). The month shows on the section header row.
Its error is local to the section, with «Повторити».

## 7. States (matrix)

| State                | Frame base           | What changes                                                                                           |
| -------------------- | -------------------- | ------------------------------------------------------------------------------------------------------ |
| Default              | `overview`           | 12 months, no month selected, hint in the slot                                                         |
| Month selected       | `month-selected`     | Жовтень 2026 selected; month grid and steppers in the slot; plot does not move                         |
| Period: all          | `period-all`         | 14 bars; headline and its caption follow; KPIs unchanged                                               |
| Metric: income       | `mode-income`        | «Дохід» selected; headline «Дохід» with the period total, income bars, one legend item; KPIs unchanged |
| Loading              | `loading`            | every block at its final size as a skeleton; one `role="status"`                                       |
| Empty                | `empty`              | zero totals; a state card in the chart's place; company account only; no receivers                     |
| Error                | `error`              | summary failed: one alert card with «Повторити»; nothing else drawn                                    |
| Offline              | `offline`            | a status banner on top; cached data stays                                                              |
| Income control error | `compliance-error`   | the section alone shows its error and «Повторити»                                                      |
| Receiver open        | `receiver-open`      | the first receiver lists its projects without counted income                                           |
| Balanced, no wallet  | `balanced-no-wallet` | equal balances; «Баланси вирівняно»; «Гаманець не налаштовано»                                         |

## 8. Role variants

| Role                     | Variant                                      |
| ------------------------ | -------------------------------------------- |
| ADMIN                    | every frame                                  |
| SENIOR, JUNIOR, HR, DROP | none: the route redirects to `/` (unchanged) |
| MANAGER                  | not drawn (scope PRs not merged); see §1.2   |

## 9. Accessibility

- The chart SVG has `role="img"` and an `aria-label` naming the best and the worst month; values are also
  readable through the month grid. Arrow keys move the selection on desktop.
- Period control: `role="radiogroup"` with `aria-label` «Період графіка».
- Toggles: `aria-expanded` and a label naming the receiver. Targets ≥ 44 px below 1024, ≥ 24 px above.
- Contrast: every text sample ≥ 4.5:1 (checked, see §11).

## 10. Strings (`uk` / `en`)

Money values, months, names and the wallet are data. Amounts use a thin no-break space for thousands and a
no-break space before the currency.

| Key            | uk                                                             | en                                                       |
| -------------- | -------------------------------------------------------------- | -------------------------------------------------------- |
| `title`        | Статистика                                                     | Statistics                                               |
| `crumb`        | Гроші                                                          | Money                                                    |
| `allTime`      | За весь час                                                    | All time                                                 |
| `months`       | Місяці                                                         | Months                                                   |
| `kIncome`      | Загальний дохід                                                | Total income                                             |
| `kExpenses`    | Витрати                                                        | Expenses                                                 |
| `kSalaries`    | Зарплати                                                       | Salaries                                                 |
| `kNet`         | Чистий баланс                                                  | Net balance                                              |
| `kLastIncome`  | Дохід за останній місяць                                       | Income last month                                        |
| `kLastProfit`  | Прибуток за останній місяць                                    | Profit last month                                        |
| `kAvg`         | Середній дохід на місяць                                       | Average income per month                                 |
| `kBest`        | Найкращий місяць                                               | Best month                                               |
| `avgSub`       | за 14 місяців                                                  | over 14 months                                           |
| `marginSub`    | Маржа 33,2 %                                                   | Margin 33.2 %                                            |
| `chartTitle`   | Чистий прибуток                                                | Net profit                                               |
| `periodLabel`  | Період графіка                                                 | Chart period                                             |
| `modeLabel`    | Показник графіка                                               | Chart metric                                             |
| `p6`           | 6 міс.                                                         | 6 mo                                                     |
| `p12`          | 12 міс.                                                        | 12 mo                                                    |
| `pAll`         | Усі                                                            | All                                                      |
| `forPeriod12`  | за 12 місяців                                                  | over 12 months                                           |
| `forPeriodAll` | за 14 місяців                                                  | over 14 months                                           |
| `hint`         | Торкніться стовпця, щоб побачити місяць                        | Tap a bar to see the month                               |
| `hintDesk`     | Клацніть стовпець, щоб побачити місяць                         | Click a bar to see the month                             |
| `unit`         | тис. USD                                                       | k USD                                                    |
| `lgProfit`     | Прибуток                                                       | Profit                                                   |
| `lgLoss`       | Збиток                                                         | Loss                                                     |
| `mNet`         | Чистий                                                         | Net                                                      |
| `mIncome`      | Дохід                                                          | Income                                                   |
| `mExpenses`    | Витрати                                                        | Expenses                                                 |
| `mSalaries`    | Зарплати                                                       | Salaries                                                 |
| `prevMonth`    | Попередній місяць                                              | Previous month                                           |
| `nextMonth`    | Наступний місяць                                               | Next month                                               |
| `company`      | Рахунок компанії в USDT                                        | Company account in USDT                                  |
| `noWallet`     | Гаманець не налаштовано                                        | No wallet set up                                         |
| `partners`     | Баланси партнерів                                              | Partner balances                                         |
| `total`        | Разом                                                          | Total                                                    |
| `settleTitle`  | Для вирівнювання                                               | To even out                                              |
| `sends`        | надсилає                                                       | sends                                                    |
| `receives`     | отримує                                                        | receives                                                 |
| `balanced`     | Баланси вирівняно                                              | Balances are even                                        |
| `balancedSub`  | Ніхто нікому не винен                                          | Nobody owes anybody                                      |
| `compliance`   | Контроль доходів                                               | Income control                                           |
| `cTotal`       | Зараховано доходів                                             | Income counted                                           |
| `cTotalSub`    | покриття 62 %                                                  | coverage 62 %                                            |
| `cMonth`       | Листопад 2026                                                  | November 2026                                            |
| `cDone`        | Закриті повністю                                               | Fully closed                                             |
| `cLag`         | Відстають                                                      | Behind                                                   |
| `cPending`     | На валідації                                                   | In validation                                            |
| `colReceiver`  | Отримувач                                                      | Receiver                                                 |
| `colRole`      | Роль                                                           | Role                                                     |
| `colProjects`  | Проєкти                                                        | Projects                                                 |
| `colStatus`    | Статус                                                         | Status                                                   |
| `roleSenior`   | Сеньйор                                                        | Senior                                                   |
| `roleAdmin`    | Адмін                                                          | Admin                                                    |
| `roleDrop`     | Дроп                                                           | Drop                                                     |
| `stDone`       | Усі отримано                                                   | All received                                             |
| `stAccrued`    | Нараховано                                                     | Accrued                                                  |
| `stPending`    | На валідації                                                   | In validation                                            |
| `stNone`       | Немає доходів                                                  | No income                                                |
| `stLag1`       | Бракує 1                                                       | 1 missing                                                |
| `missingTitle` | Проєкти без зарахованого доходу                                | Projects with no counted income                          |
| `pAccrued`     | Нараховано, очікує розрахунку                                  | Accrued, awaiting settlement                             |
| `pPending`     | На валідації                                                   | In validation                                            |
| `pNone`        | Немає доходу                                                   | No income                                                |
| `expand`       | Показати проєкти                                               | Show projects                                            |
| `collapse`     | Сховати проєкти                                                | Hide projects                                            |
| `loading`      | Завантаження статистики                                        | Loading statistics                                       |
| `emptyTitle`   | Ще немає даних                                                 | No data yet                                              |
| `emptyText`    | Графік і підсумки з’являться після першого оплаченого доходу.  | The chart and totals appear after the first paid income. |
| `cEmpty`       | Немає активних проєктів, що отримують дохід, за листопад 2026. | No active income-receiving projects for November 2026.   |
| `errorTitle`   | Не вдалося завантажити статистику                              | Could not load statistics                                |
| `errorText`    | Сервер не відповів. Нічого не змінено. Спробуйте ще раз.       | The server did not respond. Nothing changed. Try again.  |
| `cError`       | Не вдалося завантажити контроль доходів.                       | Could not load income control.                           |
| `retry`        | Повторити                                                      | Retry                                                    |
| `offline`      | Немає з’єднання. Показано останні завантажені дані.            | No connection. Showing the data loaded last.             |
| `notif`        | Сповіщення, 2 нові                                             | Notifications, 2 new                                     |

## 11. Frame index

`assets/stats/<base>-<width>.png`, bases from §7, widths 320, 375, 768, 1024, 1440: 55 frames. Checks run by
`node assets/src/render.mjs` (`measure`, `contrast`, `strings`, `asserts`).

## 12. Open points (owner: money / RBAC / data)

1. Drill-down to transactions: a bar could open the finance list for that month, but `/finance` has no month
   filter in its search params today. Recommendation: add a month (`from` / `to`) filter to the finance list in
   its own task, then link the month grid to it.
2. Period-scoped KPIs: should «Місяці» (average, best month) follow the period? Recommendation: yes for the
   average and the best month (client-side over the returned months, no new endpoint), keep «За весь час» as is.
   **Owner 2026-12-05: yes**, drawn (`overview` 12 months, `period-all` 14 months). Q1 and Q3: not now
   (separate tasks after the redesign).
3. Project or partner filter on the chart (foundation sample draws «Проєкт: Альфа»): `GET /finance/summary`
   takes no filter. Recommendation: not now; it needs a new aggregate endpoint under spec §4.6 and a
   security review.

## 13. For the coder

- Build from foundation primitives: shell header, grouped list box, KPI tiles as on Home, `segmented`, pill,
  the chart on `CHART_THEME` (`components/stats/chart-theme.ts`), no raw hex.
- Keep one block order per class; keep the value slot height fixed so the plot never moves.
- The skeleton is the same tree with placeholders, not a different layout.
