# Screen: Log in as (CRM redesign v2, Task 7.2)

`admin/login-as.tsx`, drawn inside the admin layout of Task 3.1 (`docs/design/screens/admin-layout/`,
branch `docs/design-w3-contracts`; strip and stack bar copied unchanged into `assets/src/layout.mjs`).

This is impersonation. The design changes layout only: the guard, the confirm step, the hard reload
after success and the «Ви увійшли як» banner stay exactly as today. security-reviewer at implementation.

## Assumptions

- A1: the «Ви увійшли як «name» (role)» state is owned by the shell and already drawn in the foundation
  (`_foundation` `state-impersonation-375`, `primitives-v2/banner-stack-768`, `banner-stack-1440`). After a
  successful login the app reloads to `/` as the impersonated user, who cannot open this page; so this
  spec draws no «after» frame and points to those foundation frames.
- A1: the search placeholder «Пошук за іменем, email, telegram…» becomes «Ім'я, email або telegram»,
  and the pending label «Входимо…» becomes «Входимо» (owner rule: no «…» in UI). The confirm text keeps
  its meaning with a full stop in place of the dash (owner rule: no «—»). Copy only; no behaviour change.
- Owner R13 (the confirm, #874 #875 #906): the confirm's primary button reads «Увійти» on every class (a
  specific verb; the dialog title already names the person); while the request runs the button keeps «Увійти», shows a spinner inside and is disabled, «Скасувати» is
  disabled too, and the width does not change; «Входимо» is only the screen-reader status text (Master A1, 2026-12-06). The list row keeps today's labels: «Увійти» on the phone, «Увійти як»
  from 640; the accessible name of a row button is «Увійти як {name}».
- Owner R14: on the phone the email stays on one line, cut with an ellipsis (the full email stays in the
  DOM for screen readers); this is the owner's explicit exception to the no-truncation rule for this row.
  The role pill sits under the email, on the same left edge, in every row (a pill after a wrapping name
  would float); «Увійти» is vertically centred in the row.

## 1. Current (from the code)

### 1.1 Blocks

- Guard: the component returns `null` unless `me.role === 'ADMIN'`; route prefix `/admin` is `ADMIN`
  only (`lib/route-access.ts`); the API `POST /auth/impersonate` is admin-guarded.
- Search card: input «Пошук за іменем, email, telegram…», counter «{n} із {total}». Client-side filter
  over `displayName`, `email`, `telegram`.
- List: `fetchNonAdminUsers` (ADMIN users never listed). Row: avatar, name, email, role badge
  (`ROLE_LABEL_MESSAGES`: Сеньйор, Джуніор, HR, Дроп), button «Увійти як» / «Увійти»; disabled for the
  viewer's own id.
- Loading: five skeleton rows (avatar, two lines, badge, button). Empty: «Користувачів не знайдено».
- Confirm dialog (`login-as-confirm-dialog`): «Увійти як «{name}»?», the description pointing to the
  banner's «Повернутися до свого профілю»; «Скасувати», «Увійти як» («Входимо…» while pending); outside
  clicks are ignored while pending.
- Success: `queryClient.clear()`, purge of the persisted cache, `window.location.href = '/'`.
- Error: toast «Не вдалося увійти: {message}», the dialog closes.
- Dual-mount pairs: the button label (`hidden sm:inline` / `sm:hidden`), kept as the phone / wide label.

### 1.2 RBAC

`ADMIN` only. MANAGER (default deny, #1530) will need a decision here when its scope lands; no frame.

## 2. Design direction

One list card in the 760 px content column. Every row sits on one track set: avatar 36 | name + email |
role pill 96 | button 104 (desktop). On the phone the pill sits under the email (owner R14) and the button keeps an
88 px track, so names and pills align in every row and the button never moves. From 640 up emails wrap at
safe points (after `.`, `_`, `@`), never truncated; on the phone they stay on one line (owner R14).

## 3. Layout per class

- Phone (< 640), `*-320`, `*-375`: stack bar «Увійти як», the search field (48 px), the counter, the
  list card. The confirm is a bottom sheet with full-width stacked actions, primary first.
- Tablet (640 to 1023), `*-768`: rail + pane; h1 «Адмін», strip, h2, search, list. Confirm: 440 px
  centred dialog.
- Desktop (≥ 1024), `*-1024`, `*-1440`: sidebar, header crumb, 40 px strip, h2, 40 px search, list.

## 7. States (matrix)

| Frame      | What                                                                                                                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list`     | six users, counter «14 із 14»                                                                                                                                                                                         |
| `loading`  | five skeleton rows with the exact row tracks; counter skeleton                                                                                                                                                        |
| `filtered` | query «ткачук», one row, «1 із 14»                                                                                                                                                                                    |
| `empty`    | query without match, «Користувачів не знайдено»                                                                                                                                                                       |
| `confirm`  | the confirm (sheet on the phone, dialog on wide)                                                                                                                                                                      |
| `pending`  | Master A1 (R13, #906): the button keeps «Увійти», shows a spinner inside and is disabled; «Скасувати» is disabled too; the button width does not change. «Входимо» is only the screen-reader status (`role="status"`) |
| `error`    | the floating error snackbar «Не вдалося увійти: {message}»                                                                                                                                                            |

Offline: the shell banner; the row buttons stay as today.

## 8. Role variants

`ADMIN` only. Listed users carry `SENIOR`, `JUNIOR`, `HR` and `DROP` role pills.

## 9. Accessibility

- One h1 per frame; h2 for the section. The search field has the accessible name «Пошук користувача».
- Row buttons: «Увійти як {name}» as the accessible name. Targets ≥ 44 px under 1024 and ≥ 24 px above.
- The confirm is a modal dialog with `aria-labelledby` / `aria-describedby`; focus order as today; the
  pending state keeps focus inside and ignores outside clicks.

### Dialog footers (owner 2026-12-06)

Tablet and desktop: a dialog or confirm with two footer buttons splits the footer into two equal halves
(IBM Carbon): the secondary or dismiss action on the left, the primary on the right, labels centred, never
wrapped (both halves take the width of the longer label; a dialog too narrow for that is widened). One button keeps its natural width, right-aligned. The phone (bottom sheet) keeps the buttons stacked
full width, primary on top. The rule lives once in the foundation (`base.mjs`, split-footer rule); the render
also fails when any child of a dialog, sheet or popover sits outside the container's padding box
(`_foundation/assets/src/overlay-fit.mjs`).

## 10. Strings (`uk` / `en`)

| Key               | uk                                                                                                                                   | en                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `adminTitle`      | Адмін                                                                                                                                | Admin                                                                                                       |
| `navLabel`        | Розділи адміністратора                                                                                                               | Admin sections                                                                                              |
| `tabContracts`    | Контракти                                                                                                                            | Contracts                                                                                                   |
| `tabTos`          | Умови використання                                                                                                                   | Terms of use                                                                                                |
| `tabCompany`      | Компанія                                                                                                                             | Company                                                                                                     |
| `tabLoginAs`      | Увійти як                                                                                                                            | Log in as                                                                                                   |
| `tabIntegrations` | Інтеграції                                                                                                                           | Integrations                                                                                                |
| `tabSources`      | Джерела                                                                                                                              | Sources                                                                                                     |
| `searchLabel`     | Пошук користувача                                                                                                                    | Find a user                                                                                                 |
| `searchPh`        | Ім'я, email або telegram                                                                                                             | Name, email or telegram                                                                                     |
| `of`              | із                                                                                                                                   | of                                                                                                          |
| `roleSenior`      | Сеньйор                                                                                                                              | Senior                                                                                                      |
| `roleJunior`      | Джуніор                                                                                                                              | Junior                                                                                                      |
| `roleHr`          | HR                                                                                                                                   | HR                                                                                                          |
| `roleDrop`        | Дроп                                                                                                                                 | Drop                                                                                                        |
| `enterAs`         | Увійти як                                                                                                                            | Log in as                                                                                                   |
| `enter`           | Увійти                                                                                                                               | Log in                                                                                                      |
| `notFound`        | Користувачів не знайдено                                                                                                             | No users found                                                                                              |
| `confirmTitle`    | Увійти як                                                                                                                            | Log in as                                                                                                   |
| `confirmDesc`     | Ви працюватимете від імені цього користувача. Банер нагадає про активний сеанс. Натисніть «Повернутися до свого профілю», щоб вийти. | You will act as this user. A banner reminds you of the active session. Press «Back to my profile» to leave. |
| `entering`        | Входимо                                                                                                                              | Logging in                                                                                                  |
| `cancel`          | Скасувати                                                                                                                            | Cancel                                                                                                      |
| `failed`          | Не вдалося увійти:                                                                                                                   | Could not log in:                                                                                           |

## 11. Frame index

`assets/login-as/<frame>-<width>.png`, seven frames at 320 / 375 / 768 / 1024 / 1440 (35).

## 12. Open points (owner: money / RBAC / data)

None. The guard, the confirm and the banner are unchanged.

## 13. For the coder

- Keep `fetchNonAdminUsers`, the self-disable, the pending guard on the dialog, `queryClient.clear()`,
  `purgePersistedBeforeReload()` and the hard reload exactly as they are.
- The banner is the shell's `ImpersonationBanner` in the banner stack slot (shell-v2 §2); do not move it
  into this page.
