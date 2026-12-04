# Screen: Job sources (CRM redesign v2, Task 7.3)

`admin/sources.index.tsx` (the health list of job sources) and `admin/sources.$sourceId.tsx` (one source:
its health, the event history with notes, the collection runs). Both draw inside the admin layout of
Task 3.1 (`docs/design/screens/admin-layout/`, branch `docs/design-w3-contracts`; strip and stack bar
copied unchanged into `assets/src/layout.mjs`). The detail opens inside the same strip with
«Усі джерела» back to the list, as the layout's `detail` frame draws it.

## Assumptions

- A1: the event note line «Нотатка — {actor}» becomes «Нотатка: {actor}» (owner rule: no «—» in UI).
  Copy only.
- A1: on the phone the detail's bar title is the source type and its back chevron returns to the list;
  the text link «Усі джерела» is drawn on tablet and desktop only (one way back per class).
- A1: the list and the detail sit in one 880 px content column on desktop.
- A1: the source type (adapter code) and the short id stay monospace and wrap at `_`; never truncated.

## 1. Current (from the code)

### 1.1 Blocks

- List (`sources.index.tsx`): loading skeletons, error «Не вдалося завантажити стан джерел.» with
  «Повторити», empty «Джерел ще не налаштовано.». One link row per source: type (mono), short id (mono),
  state badge (`useSourceHealthLabels().stateLabel`: Справний, Погіршення, Порожні відповіді, Мовчить,
  Збої, Ліміт збоїв, Призупинено, Заблоковано, Немає даних), the reason (`reasonLabel`), the schedule
  (`profileSummaryText`: «кожні N год», «кожні N хв», days, «Без розкладу»), «Остання спроба: …» or «Ще не
  запускалося», «Остання успішна спроба: …», «Остання вакансія: …». A freshness test covers the times.
- Detail (`sources.$sourceId.tsx`): «Усі джерела», loading, error «Не вдалося завантажити джерело.»;
  head with type and state badge; «Періодичність», «Остання спроба», «Остання успішна спроба», «Остання
  вакансія»; «Історія подій» (transition rows: from state, arrow, to-state badge, reason, correlation
  hint, error sample; note rows: «Нотатка — {actor}» and the text), «Подій ще немає.»; the note form
  (label «Додати нотатку», placeholder, hint «Введіть нотатку (до 500 символів).», «Зберегти нотатку»,
  toasts «Нотатку додано» / «Не вдалося додати нотатку»); «Запуски» (time, outcome badge, «отримано N,
  нових N, відхилено N», HTTP status, «адаптер vN»), «Запусків ще не було.».
- Dual-mount pairs: the run row stacks on the phone and goes in one line from `sm`; kept as two layouts
  of one row.

### 1.2 RBAC

`/admin` prefix: `ADMIN` only; the job-sourcing API is admin-guarded. MANAGER (default deny, #1530)
will need a decision when its scope lands; no frame.

## 2. Design direction

A health board, not a dashboard. Each source row sits on one track set at ≥ 640: type + id 220 |
status (pill, reason under it) 176 | schedule and times | chevron. On the phone the row is one column in
a fixed order: type, id, pill, reason, schedule, times; the pill is always on its own line, never after a
wrapping name. Status colour follows the house badge variants (healthy = ok, degraded = warn, failing =
err, paused = neutral). The detail is a key track card, then two list cards with section headings.

## 3. Layout per class

- Phone (< 640), `*-320`, `*-375`: stack bar title «Джерела» (list) or the source type (detail), centred;
  cards full width; the note form at the end of the history card.
- Tablet (640 to 1023), `*-768`: rail + pane; h1 «Адмін», strip, h2, the content.
- Desktop (≥ 1024), `*-1024`, `*-1440`: sidebar, crumb, 40 px strip, h2, the 880 px column.

## 7. States (matrix)

| Frame            | What                                                                               |
| ---------------- | ---------------------------------------------------------------------------------- |
| `list`           | four sources: healthy, degraded with reason, failing with reason, paused never run |
| `list-loading`   | four skeleton rows on the same tracks                                              |
| `list-empty`     | «Джерел ще не налаштовано.»                                                        |
| `list-error`     | the alert with «Повторити»                                                         |
| `detail`         | key track, three events (two transitions, one note), four runs                     |
| `detail-loading` | skeletons of the key card and two event rows                                       |
| `detail-error`   | «Не вдалося завантажити джерело.» with «Повторити»                                 |
| `detail-empty`   | no events, no runs; the note form stays                                            |
| `detail-note`    | the note form with text typed, «Зберегти нотатку» enabled                          |
| `detail-saved`   | the floating snackbar «Нотатку додано» (never pushes content)                      |

## 8. Role variants

`ADMIN` only.

## 9. Accessibility

- One h1 per frame; h2 for the section or the source; h3 for «Історія подій» and «Запуски».
- Each list row is one link (the whole row) with a chevron; targets ≥ 44 px under 1024.
- The note field has a visible label and `aria-describedby` on the 500-character hint.
- Status is never colour alone: the pill carries the word.

## 10. Strings (`uk` / `en`)

| Key               | uk                                                  | en                                                   |
| ----------------- | --------------------------------------------------- | ---------------------------------------------------- |
| `adminTitle`      | Адмін                                               | Admin                                                |
| `navLabel`        | Розділи адміністратора                              | Admin sections                                       |
| `tabContracts`    | Контракти                                           | Contracts                                            |
| `tabTos`          | Умови використання                                  | Terms of use                                         |
| `tabCompany`      | Компанія                                            | Company                                              |
| `tabLoginAs`      | Увійти як                                           | Log in as                                            |
| `tabIntegrations` | Інтеграції                                          | Integrations                                         |
| `tabSources`      | Джерела                                             | Sources                                              |
| `stHealthy`       | Справний                                            | Healthy                                              |
| `stDegraded`      | Погіршення                                          | Degraded                                             |
| `stFailing`       | Збої                                                | Failing                                              |
| `stCapped`        | Ліміт збоїв                                         | Failure cap                                          |
| `stPaused`        | Призупинено                                         | Paused                                               |
| `rsNoNew`         | Немає нових вакансій                                | No new jobs                                          |
| `rsThrottled`     | Обмеження швидкості                                 | Rate limited                                         |
| `rsSchema`        | Змінився формат                                     | Format changed                                       |
| `lastAttempt`     | Остання спроба:                                     | Last attempt:                                        |
| `lastSuccess`     | Остання успішна спроба:                             | Last successful attempt:                             |
| `newest`          | Остання вакансія:                                   | Newest job:                                          |
| `neverRun`        | Ще не запускалося                                   | Never run yet                                        |
| `every2h`         | кожні 2 год                                         | every 2 h                                            |
| `every30m`        | кожні 30 хв                                         | every 30 min                                         |
| `noSchedule`      | Без розкладу                                        | No schedule                                          |
| `listError`       | Не вдалося завантажити стан джерел.                 | Could not load the source health.                    |
| `listEmpty`       | Джерел ще не налаштовано.                           | No sources set up yet.                               |
| `retry`           | Повторити                                           | Retry                                                |
| `allSources`      | Усі джерела                                         | All sources                                          |
| `kSchedule`       | Періодичність                                       | Schedule                                             |
| `kAttempt`        | Остання спроба                                      | Last attempt                                         |
| `kSuccess`        | Остання успішна спроба                              | Last successful attempt                              |
| `kNewest`         | Остання вакансія                                    | Newest job                                           |
| `kReason`         | Причина                                             | Reason                                               |
| `history`         | Історія подій                                       | Event history                                        |
| `noEvents`        | Подій ще немає.                                     | No events yet.                                       |
| `runs`            | Запуски                                             | Runs                                                 |
| `noRuns`          | Запусків ще не було.                                | No runs yet.                                         |
| `noteBy`          | Нотатка:                                            | Note:                                                |
| `corrAdapter`     | Почалося зі зміни адаптера на                       | Started with the adapter change to                   |
| `corrNone`        | Без змін адаптера чи конфігурації з нашого боку     | No adapter or configuration change on our side       |
| `addNote`         | Додати нотатку                                      | Add a note                                           |
| `noteHint`        | Введіть нотатку (до 500 символів).                  | Enter a note (up to 500 characters).                 |
| `notePh`          | Напр.: провайдер повідомив про зміну автентифікації | E.g. the provider announced an authentication change |
| `saveNote`        | Зберегти нотатку                                    | Save the note                                        |
| `noteSaved`       | Нотатку додано                                      | Note added                                           |
| `detailError`     | Не вдалося завантажити джерело.                     | Could not load the source.                           |
| `outOk`           | Успішно                                             | Succeeded                                            |
| `outFail`         | Помилка                                             | Failed                                               |
| `outPartial`      | Частково                                            | Partial                                              |
| `received`        | отримано                                            | received                                             |
| `created`         | нових                                               | new                                                  |
| `invalid`         | відхилено                                           | rejected                                             |
| `adapter`         | адаптер                                             | adapter                                              |

## 11. Frame index

`assets/sources/<frame>-<width>.png`, ten frames at 320 / 375 / 768 / 1024 / 1440 (50).

## 12. Open points (owner: money / RBAC / data)

None.

## 13. For the coder

- Keep every query, the freshness logic and the label hook (`useSourceHealthLabels`) as they are; only
  the layout changes.
- The note text is user-written: show it in full (no clamp needed at 500 characters).
