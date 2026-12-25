# Screen: Login (CRM redesign v2, Task 8.1)

> Per-screen artifact (CRM redesign v2). Coder-ready spec on foundation v2 (`docs/design/foundation.md`,
> `docs/design/screens/_foundation/shell-v2.md`). Headless agents rely only on this file and `assets/`.
> Frames: `assets/login/*.png`, rendered by `assets/src/render.mjs`. Security-reviewer is mandatory on the
> implementation PR (auth).

| Field           | Value                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------- |
| Screen          | `login`                                                                                           |
| Route / trigger | `/login` (`apps/web/app/routes/login.tsx`); public, no shell                                      |
| Roles           | everyone signed out; a signed-in user is sent to `/` with `replace` (unchanged)                   |
| Plan task       | Task 8.1: Google SSO only; applies the standalone-SSO outcome of Task 0.7                         |
| Flow            | one link to `${API_URL}/auth/google`; the server returns to `/login?error=<code>` or `?invited=1` |

## Assumptions

- A1: the sign-in flow is unchanged: same link, same server redirect, same `?error=` codes and `?invited`
  flag, same redirect of a signed-in user. Only layout and copy change.
- A1: the redirecting state is UI only: after the tap the link shows a spinner and «Відкриваємо Google»
  and ignores a second tap, until the browser leaves the page. Same width and height (nothing jumps).
- A1: the dev-login block (`SHOW_DEV_LOGIN`, non-production builds only) is not drawn; it keeps its place under
  the Google link in development.
- A1: the entrance animation stays (fade and 6 px rise, `ease`, 500 ms); `prefers-reduced-motion` turns it off.

## 1. Current (from the code)

| Block          | Today                                                                     |
| -------------- | ------------------------------------------------------------------------- |
| Logo           | `BrandMark` 56 px, «CheekyCheeseIT CRM», subtitle «Увійдіть через Google» |
| Badge          | «Тільки для співробітників»                                               |
| Error banner   | `?error=` → `ERROR_MESSAGES[code]`, destructive tone, `data-error-code`   |
| Invited banner | `?invited=1` and no error → primary tone                                  |
| Google button  | `<a href="${API_URL}/auth/google">` (outline button)                      |
| Dev login      | non-production only                                                       |
| Help line      | «Немає доступу? Зверніться до адміністратора.»                            |

Everything is centred in a 384 px column. No dialogs, no dual mounts.

## 2. Design direction

A quiet, left-aligned form column (owner rule: no all-centred screens): brand row, large title «Вхід», one
lead line that carries both the method and the audience (the badge folds into it), the note slot, the Google
link as the only action, the help line. The column is 400 px wide at most; on tablet and desktop it sits in the
middle of the width at a fixed top offset, never vertically centred, so a note never moves the brand.

## 3. Layout per class

| Class         | Frames             | Layout                                                                                   |
| ------------- | ------------------ | ---------------------------------------------------------------------------------------- |
| Phone (< 640) | `*-320`, `*-375`   | 24 px side gutters, form starts 40 px under the browser bar; link 52 px high, full width |
| Tablet        | `*-768`            | 400 px column, centred horizontally, 120 px top offset                                   |
| Desktop       | `*-1024`, `*-1440` | 400 px column, centred horizontally, 96 px top offset                                    |

Browser chrome (status bar, URL bar) is drawn as context only (`data-foundation`); the app never builds it.

## 4. Installed PWA (standalone, Task 0.7)

Frame `standalone-*`: no URL bar; on the phone the page starts under the status bar (`--safe-top`) and the
home indicator band stays empty (`--safe-bottom`). Layout and the flow are the same as in a tab. The iOS
outcome of Google SSO inside the installed app is still open (issue #1398; no research note on main), so the
design adds no hint or fallback copy: see §9.

## 5. States (matrix)

| State                   | Frame base                    | Note slot                         |
| ----------------------- | ----------------------------- | --------------------------------- |
| Default                 | `default`                     | empty                             |
| Redirecting             | `redirecting`                 | empty; link busy                  |
| Invited                 | `invited`                     | `invited` (status, yellow subtle) |
| Installed PWA           | `standalone`                  | empty                             |
| `unauthorized`          | `error-unauthorized`          | `eNoAccess` (alert)               |
| `account_disabled`      | `error-account-disabled`      | `eNoAccess` (alert, same text)    |
| `google_error`          | `error-google-error`          | `eGoogle`                         |
| `invalid_state`         | `error-invalid-state`         | `eState`                          |
| `invite_email_mismatch` | `error-invite-email-mismatch` | `eInviteMismatch`                 |
| `invite_expired`        | `error-invite-expired`        | `eInviteExpired`                  |
| `invite_used`           | `error-invite-used`           | `eInviteUsed`                     |
| `invite_invalid`        | `error-invite-invalid`        | `eInviteInvalid`                  |
| `invite_account_taken`  | `error-invite-account-taken`  | `eInviteTaken`                    |
| `account_mismatch`      | `error-account-mismatch`      | `eMismatch`                       |

## 6. Copy changes (codes unchanged)

- `unauthorized` and `account_disabled` now share one text, so the page never says whether an account exists
  or was closed.
- `account_mismatch` and `invite_account_taken` no longer say that the address or the Google account is
  already linked elsewhere; they say this Google account cannot be used and offer another one.
- `invite_used`, `invite_invalid` and the invited note lose their «—» (owner rule) and are split into
  sentences.
- The badge text folds into the lead line.

## 7. Accessibility

- One `h1` («Вхід»). The note is `role="alert"` for errors and `role="status"` for invited; it is read once on
  load, it is not focused.
- The Google link is a real link (keyboard, middle click); while busy it has `aria-disabled="true"`.
- Targets: the link is 52 px high on every class. Contrast checked ≥ 4.5:1 (§10).

## 8. Strings (`uk` / `en`)

| Key               | uk                                                                                                                                   | en                                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `product`         | Cheeky Cheese CRM                                                                                                                    | Cheeky Cheese CRM                                                                                                                 |
| `title`           | Вхід                                                                                                                                 | Sign in                                                                                                                           |
| `lead`            | Увійдіть через Google. Тільки для співробітників.                                                                                    | Sign in with Google. Employees only.                                                                                              |
| `google`          | Увійти через Google                                                                                                                  | Sign in with Google                                                                                                               |
| `redirecting`     | Відкриваємо Google                                                                                                                   | Opening Google                                                                                                                    |
| `help`            | Немає доступу? Зверніться до адміністратора.                                                                                         | No access? Contact an administrator.                                                                                              |
| `invited`         | Особисту адресу підтверджено. Увійдіть через Google і виберіть цю адресу.                                                            | Personal address confirmed. Sign in with Google and choose this address.                                                          |
| `eNoAccess`       | Ця адреса не має доступу до CRM. Якщо це помилка, напишіть адміністратору.                                                           | This address has no access to the CRM. If this is a mistake, write to an administrator.                                           |
| `eGoogle`         | Не вдалося підтвердити вхід через Google. Спробуйте ще раз.                                                                          | Could not confirm the Google sign-in. Try again.                                                                                  |
| `eState`          | Вхід не завершився. Натисніть «Увійти через Google» ще раз.                                                                          | Sign-in did not finish. Press «Sign in with Google» again.                                                                        |
| `eInviteMismatch` | Ви увійшли в інший обліковий запис Google. Відкрийте посилання з листа ще раз і виберіть адресу, на яку прийшов лист.                | You signed in to a different Google account. Open the link from the email again and choose the address the email came to.         |
| `eInviteExpired`  | Термін дії запрошення закінчився. Попросіть адміністратора надіслати його ще раз.                                                    | The invitation has expired. Ask an administrator to send it again.                                                                |
| `eInviteUsed`     | Запрошення вже використано, і особисту адресу підтверджено. Увійдіть через Google кнопкою нижче.                                     | The invitation is already used and the personal address is confirmed. Sign in with Google below.                                  |
| `eInviteInvalid`  | Посилання не працює. Відкрийте посилання з останнього листа. Якщо листа немає, попросіть адміністратора надіслати запрошення ще раз. | The link does not work. Open the link from the latest email. If there is none, ask an administrator to send the invitation again. |
| `eInviteTaken`    | Цей обліковий запис Google не підходить для запрошення. Виберіть інший або напишіть адміністратору.                                  | This Google account cannot be used for the invitation. Choose another one or write to an administrator.                           |
| `eMismatch`       | Цей обліковий запис Google не підходить для входу. Виберіть інший або напишіть адміністратору.                                       | This Google account cannot be used to sign in. Choose another one or write to an administrator.                                   |

## 9. Open points (owner: auth)

1. iOS installed PWA and Google SSO (issue #1398): if the device test shows that sign-in leaves the app,
   the page needs one line under the link (for example «Якщо вхід не завершився, відкрийте CRM у Safari»).
   Recommendation: run the device test first and draw the line only if it fails; it is not drawn now.
2. The merged `unauthorized` / `account_disabled` text loses the hint «access closed» for a former employee.
   Recommendation: accept; the administrator knows the reason, and the page should not confirm an account. **Owner
   2026-12-05: accepted**, one text; security-reviewer and copy-reviewer at implementation.

## 10. Frame index and checks

`assets/login/<base>-<width>.png`, bases from §5, widths 320, 375, 768, 1024, 1440: 70 frames. Checks run by
`node assets/src/render.mjs` (`measure`, `contrast`, `strings`, `asserts`).

## 11. For the coder

- Keep `ERROR_MESSAGES` keyed by today's codes; point both `unauthorized` and `account_disabled` at one
  message. Keep `data-testid` values and `data-error-code`.
- The busy state sets a local flag on click and does not call `preventDefault`.
- Tokens only: `--card`, `--border`, `--destructive` family for the error note, `--yellow-subtle` for invited.
