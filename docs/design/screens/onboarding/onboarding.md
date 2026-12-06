# Screen: Onboarding contract flow (CRM redesign v2, Task 3.4)

> Per-screen artifact (CRM redesign v2). Coder-ready spec on foundation v2 (`docs/design/foundation.md`,
> `docs/design/screens/_foundation/shell-v2.md`, `primitives-v2.md`). Headless agents rely only on this
> file and `assets/`. Frames: `assets/onboarding/*.png`, rendered by `assets/src/render.mjs`.

| Field              | Value                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Screen             | `onboarding`                                                                                                                    |
| Route / trigger    | `/onboarding` (`onboarding/route.tsx`, `onboarding/index.tsx`); the `_authenticated` guard sends a user with pending steps here |
| Roles              | Any signed-in user with `requiresContract` or `requiresTos` (`OnboardingStatusDto`)                                             |
| Plan task          | Task 3.4: full-screen step flow on the phone (no shell chrome); ToS acceptance and signing                                      |
| Status             | `captured`                                                                                                                      |
| Last synced commit | `d8aafcb7e` (`origin/main`)                                                                                                     |

## Hard limit (this wave)

Contract and ToS wording is legal text. Every body line in the frames is a neutral placeholder. This spec
changes **no** step, no order, nothing that is accepted, signed or stored: contract first, then ToS, then
the dashboard, exactly as `index.tsx` does today. Wording changes to the two checkbox labels are listed under
§10 for the owner; the frames use the proposed wording only to satisfy the no-dash rule.

## Assumptions

A1 decisions taken by the designer (reversible within one PR), recorded for the PR body:

- A1-1. Phone: no shell chrome. Own top bar: centred «Крок 1 з 2», «Вийти» on the trailing side, a two-segment
  progress bar under it. The one primary action sits in a fixed bottom slot (full width, 48 px) on every
  step, so it never moves between states.
- A1-2. Tablet: brand and «Вийти» in a 64 px header, a horizontal stepper, content left-aligned in a 576 px
  column, the action in a fixed bottom bar aligned to the content column.
- A1-3. Desktop: a left panel (300 px, 360 px at ≥ 1440) with brand, «Ласкаво просимо до CRM», the vertical
  stepper, «Вийти» and the copyright; content left-aligned (640 / 760 px column); the action in a fixed bottom
  bar under the content. No centred card (owner rule: no all-centred screens).
- A1-4. The signature block becomes a label/value grid: «Підписант» = legal name, «Підпис» = «Юридичне ПІБ з
  профілю» (today one line with a dash).
- A1-5. Busy states drop the «…»: «Підписання» with a spinner icon; the done text reads «Відкриваємо дашборд».
- A1-6. «Умови використання не знайдено» and «Зверніться до адміністратора.» are split into a title and a
  text (today one line with a dash). ToS version shows as a pill «Версія 3».
- A1-7. The contract preview opens today's `PdfPreview` (sheet on the phone, dialog on wider classes); its
  layout is the documents screen preview, not redrawn here.

## 1. Current (from the code)

### 1.1 Blocks

- `onboarding/route.tsx`: a minimal frame without the app shell: logo header, «Вийти» (logout, then
  `/login`), the outlet, a footer «© {year} Cheeky Cheese IT. Усі права захищено.». The viewport layout was
  patched in Task 0.13; this spec replaces it.
- `onboarding/index.tsx`: title «Ласкаво просимо до CRM», subtitle «Щоб почати роботу, виконайте кілька
  кроків», a progress row (contract, ToS) and «Крок {n} з {total}», then one animated step (`AnimatePresence`):
  - `contract`: `SignContractStep` (342 lines): «Ваш контракт», PDF preview («Попередній перегляд»,
    «Завантажити для перегляду»), signer line («Підписант», «Підпис — юридичне ПІБ з профілю»), checkbox
    «Умови персонального контракту прочитано — підтверджую», button «Підписати контракт» («Підписання…»);
    `POST /contracts/sign`; toasts «Контракт підписано, номер {n}», «Не вдалося підписати контракт».
  - `ContractWaitScreen`: «Контракт готується», «Сторінка оновиться сама, щойно контракт буде готовий».
  - `tos`: `AcceptTosStep` (147 lines): `GET /tos/current`, «Умови використання — версія {n}», the text,
    checkbox «Приймаю Умови використання», button «Прийняти Умови використання» («Приймаємо…»);
    `POST /tos/accept`; missing: «Умови використання не знайдено — зверніться до адміністратора».
  - `done`: «Онбординг завершено!», «Перенаправляємо на дашборд…», then `navigate('/')`.
- Step choice: `?step=tos` forces ToS; otherwise `requiresContract` → contract, else `requiresTos` → ToS.

### 1.2 RBAC

Every role passes through it when the status demands. No role-specific content on this screen. `MANAGER`
would pass through it the same way; nothing role-specific is needed.

## 2. Design direction

A calm, single-purpose flow: one question per screen, the document in front, one action in a fixed place.
The legal text gets a readable column, never a modal.

## 3. Layout per class

### 3.1 Phone (< 640)

Status bar, own top bar (44 px), progress (4 px segments), content (16 px gutters, 16 px gaps): h1, lead,
contract card (72×92 thumbnail, file name wraps, «Попередній перегляд» 44 px), signer grid, checkbox row
(whole row is the 44 px+ target). Bottom slot: 10 px padding plus the safe area, border on top.

### 3.2 Tablet (640–1023)

See A1-2. Targets 44–48 px.

### 3.3 Desktop (≥ 1024)

See A1-3. Button 40 px, min width 260 px so «Підписати контракт» and «Прийняти Умови використання» share
one geometry.

## 4. Behaviour (unchanged logic, restyled)

- The action is disabled (`aria-disabled`, 45 % opacity) until the checkbox is ticked; ticking enables it.
- Signing: the button keeps its width and shows the spinner; a failure shows the inline alert above the
  document card and keeps the checkbox ticked; the button returns to «Підписати контракт».
- ToS: the text region scrolls on its own (`tabindex="0"`); the checkbox and button stay visible.
- Done: success mark, h1 and «Відкриваємо дашборд», then the existing redirect.
- «Вийти» logs out and goes to `/login` (unchanged).

## 5. States (matrix)

| State              | Frames             |
| ------------------ | ------------------ |
| loading status     | `loading-*`        |
| contract, unticked | `contract-*`       |
| contract, ticked   | `contract-ready-*` |
| signing            | `signing-*`        |
| sign error         | `sign-error-*`     |
| contract pending   | `contract-wait-*`  |
| ToS                | `tos-*`            |
| ToS missing        | `tos-missing-*`    |
| done               | `done-*`           |

Offline: the actions stay enabled; a failed request lands in the sign-error alert (ToS uses the same alert
with its own text, today's toast).

## 6. Role variants

None: the flow is the same for every role.

## 7. Accessibility

- One h1 per step (the step title). Stepper: `ol` with `aria-current="step"`; finished steps carry a
  visually hidden «виконано».
- Checkbox rows are real checkboxes with the label text; the disabled button uses `aria-disabled` so it stays
  focusable and can explain why.
- The ToS region is focusable for keyboard scrolling. Focus moves to the new h1 on each step change.

## 8. Strings (`uk` / `en`)

| Key               | uk                                                             | en                                                             |
| ----------------- | -------------------------------------------------------------- | -------------------------------------------------------------- |
| `signOut`         | Вийти                                                          | Sign out                                                       |
| `step1`           | Крок 1 з 2                                                     | Step 1 of 2                                                    |
| `step2`           | Крок 2 з 2                                                     | Step 2 of 2                                                    |
| `stepContract`    | Контракт                                                       | Contract                                                       |
| `stepTos`         | Умови використання                                             | Terms of use                                                   |
| `stepDone`        | виконано                                                       | done                                                           |
| `stepsLabel`      | Кроки онбордингу                                               | Onboarding steps                                               |
| `welcome`         | Ласкаво просимо до CRM                                         | Welcome to the CRM                                             |
| `welcomeSub`      | Щоб почати роботу, виконайте кілька кроків                     | Complete a few steps to get started                            |
| `contractTitle`   | Підписання контракту                                           | Sign your contract                                             |
| `contractLead`    | Прочитайте контракт перед підписанням.                         | Read the contract before signing.                              |
| `yourContract`    | Ваш контракт                                                   | Your contract                                                  |
| `preview`         | Попередній перегляд                                            | Preview                                                        |
| `kSigner`         | Підписант                                                      | Signer                                                         |
| `kSignature`      | Підпис                                                         | Signature                                                      |
| `signatureVal`    | Юридичне ПІБ з профілю                                         | Legal full name from the profile                               |
| `ackContract`     | Умови персонального контракту прочитано, підтверджую           | I have read the terms of my personal contract and confirm them |
| `sign`            | Підписати контракт                                             | Sign the contract                                              |
| `signing`         | Підписання                                                     | Signing                                                        |
| `signError`       | Не вдалося підписати контракт                                  | Could not sign the contract                                    |
| `signErrorText`   | Спробуйте ще раз. Якщо не вийде, зверніться до адміністратора. | Try again. If it fails again, contact the administrator.       |
| `waitTitle`       | Контракт готується                                             | Your contract is being prepared                                |
| `waitText`        | Сторінка оновиться сама, щойно контракт буде готовий           | This page updates by itself as soon as the contract is ready   |
| `tosTitle`        | Умови використання                                             | Terms of use                                                   |
| `tosLead`         | Прочитайте умови до кінця, щоб продовжити.                     | Read the terms to the end to continue.                         |
| `version`         | Версія                                                         | Version                                                        |
| `ackTos`          | Приймаю Умови використання                                     | I accept the Terms of use                                      |
| `accept`          | Прийняти Умови використання                                    | Accept the Terms of use                                        |
| `tosMissingTitle` | Умови використання не знайдено                                 | Terms of use not found                                         |
| `tosMissingText`  | Зверніться до адміністратора.                                  | Contact the administrator.                                     |
| `loading`         | Завантаження                                                   | Loading                                                        |
| `doneTitle`       | Онбординг завершено                                            | Onboarding complete                                            |
| `doneText`        | Відкриваємо дашборд                                            | Opening the dashboard                                          |
| `rights`          | Усі права захищено.                                            | All rights reserved.                                           |

## 9. Frame index and checks

45 frames: 9 states × 320 / 375 / 768 / 1024 / 1440. Checks as in `admin-layout.md` §9 (`measure`,
`contrast`, `strings`, `asserts`; the phone top bar keeps one box per width across all states).

## 10. Open questions for the owner (legal wording)

- Q1. The contract checkbox label today is «Умови персонального контракту прочитано — підтверджую». The
  no-dash rule needs a rewrite; the frames show «Умови персонального контракту прочитано, підтверджую».
  This is the acknowledgement the signer gives, so the wording is the owner's (and legal's) call.
  Recommendation: the comma version, meaning unchanged. **Owner 2026-12-05: yes**, the comma version (only
  «—» becomes a comma); `en` keeps the same meaning. Today's label lives in `SignContractStep.tsx`.
- Q2. `en` versions of both checkbox labels («I have read the terms of my personal contract and confirm
  them», «I accept the Terms of use») are new acceptance text in English. Recommendation: legal review before
  they ship.

## 11. For the coder

- `onboarding/route.tsx`: drop the shared header/footer frame below `sm`; the phone bar replaces them.
- Keep the test ids `onboarding-title` (now the step h1), `onboarding-progress`, `onboarding-step-indicator`,
  `onboarding-step-contract`, `onboarding-step-tos`, `onboarding-step-done`.
- Keep `AnimatePresence` for step changes, opacity only; respect reduced motion.
