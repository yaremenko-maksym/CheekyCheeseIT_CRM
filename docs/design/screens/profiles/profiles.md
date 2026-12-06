# Profiles (my profile and someone else's)

| Field             | Value                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Task              | CRM redesign v2, Task 2.2                                                                                                                                |
| Routes            | `/profile` (`routes/_authenticated/profile/index.tsx`, own profile) and `/profile/$userId` (`routes/_authenticated/profile/$userId.tsx`, someone else's) |
| Audience          | Every role on main: `ADMIN`, `SENIOR`, `JUNIOR`, `HR` (DROP payment routing is unchanged and not drawn)                                                  |
| Reference         | `assets/profiles/view-admin-senior-375.png`, `view-admin-senior-1440.png` and the frame index below                                                      |
| Design status     | Draft for owner acceptance. Local Foundation v2 generator.                                                                                               |
| Foundation        | `6b6c6dcf4`, owner-accepted Foundation v2                                                                                                                |
| Current traced on | `origin/main` at `a7b6a907c`                                                                                                                             |

## Current

Both routes render one component, `UserProfileShell` (`components/user-profile/`), with `mode="self"` or `mode="view"`. The route access map lets every role open `/profile`. On `/profile/$userId` a `JUNIOR` (and `MANAGER`, not drawn) is sent to `/profile` with `replace` when the id is not their own, so a JUNIOR never sees another profile page. The `?tab=` search parameter picks the tab (`overview`, `finance`, `projects`, `team`, `interviews`, `requisites`, `documents`, `contract`, `resume`, `notifications`).

The API returns `{ user, permissions: { tabs, actions, fields }, data }`. `UsersAccessService.getViewPermissions(viewer, target)` builds `tabs`, `actions` and `fields`; the profile view masks the fields that are `false` (null in the response). The web then filters the tabs: self keeps only `overview`, `requisites`, `contract`, `resume` and adds `notifications`; view drops `notifications`.

| Visible block         | Exactly what is shown today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header                | Avatar (self: a button that opens `AvatarUploadDialog`), display name, role badge, work email, personal email with a «не підтверджено» badge when it cannot sign in, phone, Telegram, «Дата реєстрації» (hidden for an ADMIN's own profile and when `registrationDate` is false), «Дошка співбесід» link for any SENIOR target, the admin «Дії» menu                                                                                                                                                        |
| Tab strip             | `AnimatedTabs` over the visible tabs; JUNIOR target relabels «Проєкти» to «Проєкт»; a dirty-tab guard asks «Покинути вкладку?»                                                                                                                                                                                                                                                                                                                                                                              |
| Overview              | Requisites-missing banner (self); pending base-share banner with «Підтвердити» / «Відхилити» (self SENIOR); KPI cards Зарплата / Частка / Спосіб виплати (by `fields`); project passwords (`projectCredentials`); Технічні ролі, Технології; Нотатка адміністратора; «Особисті дані» edit fields (self: name, phone, technologies); interface language (self); senior availability (SENIOR target, self or ADMIN); Умови використання (when the API returns the date); teamless-senior banner (self SENIOR) |
| Finance               | Total paid, search, type and status filters, transactions table (date, member or project, type, amount, status, actions)                                                                                                                                                                                                                                                                                                                                                                                    |
| Projects / Team       | Active and archived project lists; team members                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Requisites            | Payout method and its fields; self edits through `RequisitesEditForm`                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Documents, Interviews | A documents placeholder with «Додати документ»; a link to the interview board                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Contract              | Status (Чернетка, Готовий до підписання, Підписаний, Скасований), the fill form, PDF preview, action bar; ADMIN edits                                                                                                                                                                                                                                                                                                                                                                                       |
| Resume                | Intake (upload, paste, manual), status and verification panels, PDF preview; ADMIN and HR write, SENIOR reads own                                                                                                                                                                                                                                                                                                                                                                                           |
| Notifications         | Per-channel settings (self only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Admin menu            | Редагувати (the users `UserDialog`: profile, role, salary, requisites), Надіслати запрошення знову, Змінити або додати особистий email, Нотатка адміністратора, Архівувати / Відновити з архіву                                                                                                                                                                                                                                                                                                             |

Dual-mount pairs: `NotificationSettingsTab.tsx` (`md:hidden` / `hidden md:block`), `ResumeCompletenessPanel.tsx` and `ResumeConfirmStep.tsx` (`lg:hidden`). Uploads today are blocking dialogs: the avatar dialog crops and saves in place; the resume intake uploads inside the tab.

Capture is a source trace of the routes, components, `users-access.service.ts` and `resume-access.ts`. Live Simulator, emulator and desktop captures and a baseline network recording are pending.

## Viewer to target matrix

From `getViewPermissions` plus the web filter. The matrix is the RBAC contract and must not change.

| Viewer → target                                    | Sections offered                                                         | Money (Зарплата / Частка / Спосіб виплати) | Other gated blocks                                       | Frame                |
| -------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------ | -------------------------------------------------------- | -------------------- |
| ADMIN → self                                       | Огляд, Реквізити, Сповіщення                                             | none (all `!isSelf`)                       | language; no registration date                           | `view-self-admin`    |
| SENIOR → self                                      | Огляд, Реквізити, Резюме (read only), Сповіщення                         | Частка, Спосіб виплати                     | pending-share banner, availability, board link, language | `view-self-senior`   |
| JUNIOR → self, HR → self                           | Огляд, Реквізити, Сповіщення                                             | Зарплата, Спосіб виплати                   | requisites-missing banner, language                      | `view-self-salaried` |
| ADMIN → SENIOR                                     | Огляд, Фінанси, Проєкти, Команда, Реквізити, Документи, Контракт, Резюме | Частка, Спосіб виплати                     | admin note, availability, board link, actions menu       | `view-admin-senior`  |
| ADMIN → JUNIOR                                     | Огляд, Фінанси, Проєкт, Команда, Реквізити, Документи, Контракт          | Зарплата, Спосіб виплати                   | admin note, project passwords (edit), actions menu       | `view-admin-junior`  |
| ADMIN → HR                                         | as ADMIN → JUNIOR with «Проєкти»                                         | Зарплата, Спосіб виплати                   | admin note, actions menu                                 | `view-admin-hr`      |
| ADMIN → ADMIN                                      | Огляд, Фінанси, Проєкти, Команда, Реквізити, Документи (no Контракт)     | Частка, Спосіб виплати                     | admin note, actions menu                                 | `view-admin-admin`   |
| HR → SENIOR in an HR team                          | Огляд, Проєкти, Команда, Співбесіди, Резюме (read and write)             | none                                       | board link                                               | `view-hr-senior`     |
| HR → JUNIOR on a project of the HR's scope         | Огляд, Проєкт, Команда                                                   | none                                       | project passwords (view and edit)                        | `view-hr-junior`     |
| HR → HR in a shared team                           | Огляд, Команда                                                           | none                                       | none                                                     | `view-hr-hr`         |
| HR → anyone else, HR → ADMIN, SENIOR → anyone else | none                                                                     | none                                       | zero tabs                                                | `view-no-access`     |
| JUNIOR → anyone else                               | none (the route redirects to `/profile`)                                 | none                                       | none                                                     | `view-self-salaried` |

Every viewer that reaches a page sees the contacts (`realContacts` is true on every reachable path) and the work fields. `fopPii`, requisites and legal name stay masked for HR. A JUNIOR viewing a legend subject has a backend path (overview, projects, team, real contacts hidden) that the web route never reaches; it stays unreachable. The generator asserts the matrix: each frame lists the strings keys it must not render (`forbidden()` in `profiles.mjs`) and `asserts.mjs` fails the run if one appears.

## Design

A profile is a record page: the identity on the left grid line, then the record's sections, never a centred card. The page header, the identity block and the section list keep one geometry in every variant, so switching people or roles never moves them.

| Width         | Layout                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 320 and 375   | Pushed page with the tab bar (self: «Ще» active; ADMIN view: «Користувачі»; HR view: «Команда»). Top bar: back, «Профіль» centred on the bar, «Інші дії» for an ADMIN viewing someone else. Identity: 56 px avatar and name with role. Overview sections in the foundation record-detail anatomy, key above value inside a grouped surface. Each section header carries its one action («Змінити») on the trailing edge when the viewer can edit it. The other sections close the page as «Розділи», a group of rows that push their own page (back plus the section's title). |
| 768           | One pane beside the rail, the pane header is the record header (title left, actions right, 56 px). Sections use the 144 px key track; «Розділи» as on the phone.                                                                                                                                                                                                                                                                                                                                                                                                               |
| 1024 and 1440 | Desktop shell; the page header shows the crumb (Профіль, Користувачі or Команда, then the name) and keeps its trailing slot for «Інші дії». Body: identity, then one grid of a 200 px section list («Огляд» first) and the active section, capped at 720 px, on the same 144 px key track.                                                                                                                                                                                                                                                                                     |

Values wrap at word gaps and never truncate; an email breaks only before «@». Status pills sit at the trailing edge of their own track. Lists inside sections keep one column track per row (finance, projects, team).

## Edits

| Field                                                                   | Class                      | Behaviour                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Зарплата, Частка (ADMIN on someone else)                                | money                      | Section «Змінити» opens the edit sheet for that group; «Зберегти» opens the foundation money-edit confirm: record title, the person, «Було» struck through, «Стане», signed «Різниця», then «Зберегти зміну» and «Повернутися до форми». (`confirm-salary`) |
| Реквізити, Спосіб виплати (self; ADMIN via the edit sheet)              | money (payout destination) | The same confirm with the old and the new destination, no «Різниця». (`confirm-requisites`)                                                                                                                                                                 |
| Контакти, Робота, availability, admin note, language, project passwords | not money                  | Saved at once on «Зберегти»; a snackbar names what was saved and offers «Скасувати» for 6 s (`edit-phone-saved`). Undo restores the previous value with one write.                                                                                          |
| Pending share (self SENIOR)                                             | money, already a confirm   | Unchanged flow; the banner shows «Зараз» and «Пропонують» on one label/value grid.                                                                                                                                                                          |
| Role, archive, invites, personal email                                  | admin actions              | Stay in «Інші дії» with today's dialogs.                                                                                                                                                                                                                    |

Avatar and resume uploads go through `enqueueUpload`: the dialog closes as soon as a file is chosen (after the crop for the avatar), the upload pill shows progress in the foundation float slot, the page stays usable and can be left. A failure stays as a pill with «Повторити» until acknowledged; the file stays queued (`avatar-sheet`, `avatar-uploading`, `resume-uploading`, `upload-failed`). The avatar keeps today's 5 MB limit and PNG, JPEG, GIF, WebP. The dialog keeps today's two sources (file and an https link) and the crop step; `avatar-sheet` draws its entry step only.

## States

| Family           | Behaviour                                                                                                                                                      |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state-loading`  | Skeleton in the identity and section geometry; the header and the section list do not move when data arrives. One polite «Завантажуємо профіль».               |
| `state-error`    | Left-aligned notice in the content slot with «Спробувати ще раз»; one retry of the same request.                                                               |
| `state-offline`  | Foundation offline banner under the bar; the cached profile stays readable; saves are refused with the banner's text.                                          |
| `view-no-access` | The API returns zero tabs: a left-aligned notice and «На головну». No identity is shown.                                                                       |
| Sections         | `section-finance`, `-projects`, `-team`, `-requisites`, `-documents` (empty), `-contract`, `-resume`, `-notifications`, each drawn for one viewer who sees it. |

## Components and token map

| Block    | Foundation mapping                                                                                                                         |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Shell    | `tabBar`, `topBar` (title centred on the bar), tablet rail, desktop sidebar and page header                                                |
| Sections | record-detail section (`detail.mjs`): `t-over` header with one trailing action, `<dl>` stacked on the phone, `KEY.pane` 144 px track wider |
| Rows     | `.group` / `.lrow` (sections list, team, projects, finance on the phone); a five-track table on desktop                                    |
| Confirm  | `moneyEditConfirm` (money-form)                                                                                                            |
| Feedback | snackbar in the float slot (6 s with «Скасувати»), upload pill (foundation §11 geometry), offline banner                                   |

Tokens: `background`, `card`, `surface`, `raised`, `popover`, `foreground`, `muted-foreground`, `border`, `separator`, `primary`, `yellow-subtle`, `positive`, `destructive`, `warning`. Dark only. Inter, foundation type scale.

## Accessibility

One `h1` per page (the person's name; on a pushed section page, the section title). Section headers are `h2`; values are `<dl>`. «Розділи» and the desktop section list are `nav` landmarks, the current one marked `aria-current="page"`. The self avatar is one 56 px button «Змінити аватар». Every target is at least 44 px below 1024 and 24 px at desktop. Snackbars and the upload pill are polite live regions and never take focus. Reduced motion: no transitions.

## Frame index

Every name resolves to `assets/profiles/<name>-<width>.png` at 320, 375, 768, 1024 and 1440 (dark, uk): 29 names, 145 frames.

| Group         | Names                                                                                                                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role variants | `view-self-admin`, `view-self-senior`, `view-self-salaried`, `view-admin-senior`, `view-admin-junior`, `view-admin-hr`, `view-admin-admin`, `view-hr-senior`, `view-hr-junior`, `view-hr-hr`, `view-no-access` |
| Sections      | `section-finance`, `section-projects`, `section-team`, `section-requisites`, `section-documents`, `section-contract`, `section-resume`, `section-notifications`                                                |
| Flows         | `edit-phone-saved`, `confirm-salary`, `confirm-requisites`, `avatar-sheet`, `avatar-uploading`, `resume-uploading`, `upload-failed`                                                                            |
| States        | `state-loading`, `state-error`, `state-offline`                                                                                                                                                                |

Overview frames on the phone and the tablet are drawn at full scroll height. Run `node assets/src/render.mjs [name-substring]` from this directory with workspace dependencies installed; it runs `measure` (overflow, off-grid rows, target sizes, centred title, wrapped controls), `contrast`, `strings` (this table, unmapped copy, banned glyphs) and `asserts` (masking matrix, one `h1`, stable identity, section list and bars).

## Drawn as summaries

The contract editor (fill form, PDF preview, action bar), the resume intake, verification and confirm steps, and the per-event notification settings keep their current content and flows (`docs/design/notification-settings.md`, `senior-resume.md`); here they are drawn as the section's summary and entry point only. Their own dual-mount pairs are converted to one layout when those sections are implemented.

## Open questions

> **Owner 2026-12-05: the three points below are CONFIRMED as drawn** (section-level edit, money through «Було /
> Стане»; the note and project passwords save at once with «Скасувати»). Security review at implementation. Undo
> only where an endpoint can undo for that role (design rule); the coder checks each endpoint before drawing «Скасувати».
> Snackbars follow the foundation snackbar (owner R1: one line, no icon, bottom centre, 16 px gutters).

- **Admin «Редагувати» sheet.** Today ADMIN edits name, role, salary and requisites in one `UserDialog`. Recommendation: section-level «Змінити» opening the matching group of that dialog, with money groups going through the confirm; role stays in «Інші дії». Needs the owner's OK because it changes where the role change lives.
- **Admin note class.** Treated as non-money (saves at once with undo). Recommendation: keep.
- **Project passwords edit (HR, ADMIN on a JUNIOR).** Treated as non-money with undo. A password is a credential, not money; recommendation: keep, and the undo restores the previous secret server-side only.

### Dialog footers (owner 2026-12-06)

Tablet and desktop: a dialog or confirm with two footer buttons splits the footer into two equal halves
(IBM Carbon): the secondary or dismiss action on the left, the primary on the right, labels centred, never
wrapped (both halves take the width of the longer label; a dialog too narrow for that is widened). One button keeps its natural width, right-aligned. The phone (bottom sheet) keeps the buttons stacked
full width, primary on top. The rule lives once in the foundation (`base.mjs`, split-footer rule); the render
also fails when any child of a dialog, sheet or popover sits outside the container's padding box
(`_foundation/assets/src/overlay-fit.mjs`).

Owner 2026-12-06: kept as drawn (exception). `avatar-sheet` (tablet dialog) keeps its three stacked full-width
actions («Вибрати зображення», «Повернути стандартний», «Скасувати»); the 50/50 footer rule does not apply to it.
`confirm-salary-768` / `confirm-requisites-768`: the two buttons fit as halves of the 520 px dialog.

## Strings

Translate via Lingui in implementation. Names, emails, dates and amounts are data.

| Key                | uk                                                         | en                                                        |
| ------------------ | ---------------------------------------------------------- | --------------------------------------------------------- |
| `title`            | Профіль                                                    | Profile                                                   |
| `sections`         | Розділи                                                    | Sections                                                  |
| `overview`         | Огляд                                                      | Overview                                                  |
| `finance`          | Фінанси                                                    | Finance                                                   |
| `projects`         | Проєкти                                                    | Projects                                                  |
| `project`          | Проєкт                                                     | Project                                                   |
| `team`             | Команда                                                    | Team                                                      |
| `interviews`       | Співбесіди                                                 | Interviews                                                |
| `requisites`       | Реквізити                                                  | Payout details                                            |
| `documents`        | Документи                                                  | Documents                                                 |
| `contract`         | Контракт                                                   | Contract                                                  |
| `resume`           | Резюме                                                     | Resume                                                    |
| `notifications`    | Сповіщення                                                 | Notifications                                             |
| `board`            | Дошка співбесід                                            | Interview board                                           |
| `contacts`         | Контакти                                                   | Contacts                                                  |
| `workEmail`        | Робоча пошта                                               | Work email                                                |
| `personalEmail`    | Особиста пошта                                             | Personal email                                            |
| `unverified`       | Не підтверджено                                            | Not confirmed                                             |
| `phone`            | Телефон                                                    | Phone                                                     |
| `telegram`         | Telegram                                                   | Telegram                                                  |
| `money`            | Гроші                                                      | Money                                                     |
| `salary`           | Зарплата                                                   | Salary                                                    |
| `share`            | Частка                                                     | Share                                                     |
| `payMethod`        | Спосіб виплати                                             | Payout method                                             |
| `fop`              | ФОП (UAH)                                                  | Sole proprietor (UAH)                                     |
| `usdt`             | Гаманець USDT                                              | USDT wallet                                               |
| `recipient`        | Отримувач                                                  | Recipient                                                 |
| `taxId`            | РНОКПП                                                     | Taxpayer number                                           |
| `bank`             | Банк                                                       | Bank                                                      |
| `work`             | Робота                                                     | Work                                                      |
| `techRoles`        | Технічні ролі                                              | Technical roles                                           |
| `tech`             | Технології                                                 | Technologies                                              |
| `availability`     | Доступність                                                | Availability                                              |
| `freeFrom`         | Вільно з                                                   | Free from                                                 |
| `account`          | Обліковий запис                                            | Account                                                   |
| `registered`       | Дата реєстрації                                            | Registered                                                |
| `tos`              | Умови використання                                         | Terms of use                                              |
| `tosAccepted`      | Прийнято                                                   | Accepted                                                  |
| `language`         | Мова інтерфейсу                                            | Interface language                                        |
| `langUk`           | Українська                                                 | Ukrainian                                                 |
| `adminNote`        | Нотатка адміністратора                                     | Admin note                                                |
| `credentials`      | Паролі проєкту                                             | Project passwords                                         |
| `change`           | Змінити                                                    | Change                                                    |
| `add`              | Додати                                                     | Add                                                       |
| `reqMissing`       | Реквізити не заповнено                                     | Payout details are missing                                |
| `reqFill`          | Заповнити реквізити                                        | Add payout details                                        |
| `sharePending`     | Діє попередня частка, поки нову не підтверджено            | The previous share applies until the new one is confirmed |
| `shareNow`         | Зараз                                                      | Current                                                   |
| `shareProposed`    | Пропонують                                                 | Proposed                                                  |
| `confirm`          | Підтвердити                                                | Confirm                                                   |
| `reject`           | Відхилити                                                  | Decline                                                   |
| `noAccess`         | Немає доступу до цього профілю                             | You have no access to this profile                        |
| `noAccessHelp`     | Попросіть адміністратора, якщо доступ потрібен для роботи. | Ask an admin if you need access for your work.            |
| `home`             | На головну                                                 | Go to home                                                |
| `loading`          | Завантажуємо профіль                                       | Loading profile                                           |
| `error`            | Не вдалося завантажити профіль                             | Could not load the profile                                |
| `errorHelp`        | Перевірте з’єднання і спробуйте ще раз.                    | Check your connection and try again.                      |
| `retry`            | Спробувати ще раз                                          | Try again                                                 |
| `savedPhone`       | Телефон збережено                                          | Phone saved                                               |
| `undo`             | Скасувати                                                  | Undo                                                      |
| `avatarTitle`      | Аватар профілю                                             | Profile avatar                                            |
| `avatarPick`       | Вибрати зображення                                         | Choose image                                              |
| `avatarReset`      | Повернути стандартний                                      | Restore default                                           |
| `avatarHint`       | PNG, JPEG, GIF або WebP, до 5 МБ                           | PNG, JPEG, GIF or WebP, up to 5 MB                        |
| `cancel`           | Скасувати                                                  | Cancel                                                    |
| `avatarUploading`  | Завантажуємо аватар                                        | Uploading avatar                                          |
| `resumeUploading`  | Завантажуємо резюме                                        | Uploading resume                                          |
| `uploadFailed`     | Резюме не завантажено                                      | Resume not uploaded                                       |
| `uploadFailedHelp` | Файл залишився в черзі                                     | The file is still queued                                  |
| `uploadRetry`      | Повторити                                                  | Retry                                                     |
| `paidTotal`        | Усього виплачено цій людині                                | Total paid to this person                                 |
| `search`           | Пошук                                                      | Search                                                    |
| `allTypes`         | Усі типи                                                   | All types                                                 |
| `allStatuses`      | Усі статуси                                                | All statuses                                              |
| `colProject`       | Учасник або проєкт                                         | Member or project                                         |
| `colDate`          | Дата                                                       | Date                                                      |
| `colType`          | Тип                                                        | Type                                                      |
| `colAmount`        | Сума                                                       | Amount                                                    |
| `colStatus`        | Статус                                                     | Status                                                    |
| `typePayout`       | Виплата                                                    | Payout                                                    |
| `statusPaid`       | Виплачено                                                  | Paid                                                      |
| `statusPending`    | Очікує                                                     | Pending                                                   |
| `active`           | Активні                                                    | Active                                                    |
| `history`          | Історія                                                    | History                                                   |
| `pillActive`       | Активний                                                   | Active                                                    |
| `pillArchived`     | В архіві                                                   | Archived                                                  |
| `roleSenior`       | Сеньйор                                                    | Senior                                                    |
| `roleJunior`       | Джуніор                                                    | Junior                                                    |
| `roleHr`           | HR                                                         | HR                                                        |
| `roleAdmin`        | Адміністратор                                              | Admin                                                     |
| `docsEmpty`        | Тут з’являться документи профілю                           | Profile documents will appear here                        |
| `docAdd`           | Додати документ                                            | Add document                                              |
| `contractStatus`   | Статус контракту                                           | Contract status                                           |
| `signed`           | Підписаний                                                 | Signed                                                    |
| `template`         | Шаблон                                                     | Template                                                  |
| `contractOpen`     | Відкрити контракт                                          | Open contract                                             |
| `resumeVersion`    | Версія                                                     | Version                                                   |
| `sourceFile`       | Вихідний файл                                              | Source file                                               |
| `replaceFile`      | Замінити файл                                              | Replace file                                              |
| `resumeOpen`       | Відкрити резюме                                            | Open resume                                               |
| `channelEmail`     | Пошта                                                      | Email                                                     |
| `channelTg`        | Telegram                                                   | Telegram                                                  |
| `notifyHelp`       | Канали сповіщень                                           | Notification channels                                     |
