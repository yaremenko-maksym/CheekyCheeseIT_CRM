# Screen: Admin home, integrations, wallet (CRM redesign v2, Task 7.1)

> **Amendment 2026-12-19:** the company wallet view is gone (#1677, #1689: `admin/wallet.index.tsx` and
> `ChangeWalletAddressDialog.tsx` are deleted). Do not build it; its sections and frames are history.

Three views in one spec: the admin home `admin/index.tsx`, integrations `admin/integrations.index.tsx`
and the company wallet `admin/wallet.index.tsx` (with `ChangeWalletAddressDialog.tsx`). All three draw
inside the admin layout of Task 3.1 (`docs/design/screens/admin-layout/`, branch
`docs/design-w3-contracts`): on the phone a pushed stack screen inside the «Адмін» tab, on tablet and
desktop the page h1 «Адмін» with the section strip under it. The strip and the stack bar are copied
from that generator with the geometry unchanged (`assets/src/layout.mjs`).

Design tier 1. Foundation: `docs/design/foundation.md`, `_foundation/shell-v2.md`, `primitives-v2.md`.
Wallet is money: security-reviewer at implementation.

## Assumptions

- A1: the admin layout of Task 3.1 is not merged yet; this screen copies its strip and stack bar as they
  are on `docs/design-w3-contracts`. If that layout changes, `layout.mjs` follows it.
- A1: `/admin` on tablet and desktop keeps today's redirect to `/admin/contracts`; the `home` frames at
  768 / 1024 / 1440 show where it lands (the contracts section, legacy in this wave, as skeleton rows).
  On the phone `/admin` is the hub of the layout (a grouped list of the six sections).
- A1: the integrations and wallet bodies sit in one 760 px content column on desktop; the section head
  row (h2 + primary action) is capped to the same column, so the action sits over the cards it acts on.
- Owner R12: the webhook URL, the media token and the wallet address are read-only fields with the copy icon
  button inside the field at the trailing edge (input group, `aria-label` «Копіювати» / «Копіювати адресу»).
  After a copy the icon turns to a check and the line under the field says «Скопійовано» (`role="status"`);
  the line keeps its height before and after, so nothing moves. No separate «Копіювати» button under a field.
- Owner R11: the header «Додати підключення» shows only when the list has items (not while loading, empty or
  in error); the empty state keeps its own «Додати підключення» (`integrations-empty`).
- The copied state is drawn for each field: webhook (`integrations-copied`), media token
  (`integrations-token-copied`), wallet address (`wallet-copied`).
- A2 (owner, see §12): the wallet address change gains a «Було / Стане» confirm step after «Зберегти
  адресу». The owner rule asks for it on every money destination change; today the dialog saves at once.

## 1. Current (from the code)

### 1.1 Blocks

- `admin/index.tsx`: no UI. `beforeLoad` throws `redirect({ to: '/admin/contracts' })`.
- `admin/integrations.index.tsx` (Meeting Recorder connections):
  - intro line and «Додати підключення» (full width on the phone, auto from `sm`);
  - loading: skeleton cards; error: alert «Не вдалося завантажити підключення Meeting Recorder.» with
    «Повторити»; empty: «Підключень Meeting Recorder поки немає» with «Додати підключення»;
  - one card per connection: name, status badge (`Вимкнено`, `Потрібен секрет`, `Очікує перевірки`,
    `Підключено`), a «…» menu «Дії з підключенням» (Перейменувати, Вимкнути / Увімкнути, Налаштувати /
    Замінити секрет, Створити / Замінити media token, Скинути прив'язку);
  - card fields: Webhook URL with a copy button, Секрет (set / not set, «Оновлено: date»), Остання
    перевірка, Остання подія, Media token (set / not set, «Оновлено: date»);
  - dialogs: create (name + signing secret `whsec_…`), rename, secret, the one-time media token (shown
    once, copy, «Готово»), confirm «Замінити media token?», confirm «Скинути прив'язку?».
- `admin/wallet.index.tsx`:
  - card «Гаманець компанії (USDT ERC-20)»: «Поточна адреса» shown in full (`<code>`, `break-all`) with a
    copy icon button, or «Адресу не налаштовано»; «Мережа: Ethereum ERC-20»; «Змінити адресу» opens
    `ChangeWalletAddressDialog`;
  - card «Реквізити компанії»: the Markdown hint, a textarea, a counter `n / 10000`
    (`COMPANY_REQUISITES_MAX`), «Зберегти» disabled while pristine, too long or saving (while saving it keeps «Зберегти» with a spinner, `aria-busy`; «Збереження» is the screen-reader status: a pending button never changes its label); toast
    «Реквізити збережено».
  - `ChangeWalletAddressDialog`: «Поточна адреса» (read only), «Нова адреса (ERC-20)» with the hint
    «Ethereum ERC-20, починається з 0x, 42 символи», «Скасувати», «Зберегти адресу»; toast «Адресу
    гаманця оновлено».
- Dual-mount pairs: none in these three files.

### 1.2 RBAC

`lib/route-access.ts`: prefix `/admin` is `ADMIN` only; the API controllers of both views are
`@Roles('ADMIN')`. No role variant exists inside these views; other roles never reach them. MANAGER
(default deny, #1530) will need a decision here when its scope lands; no MANAGER frame is drawn.

## 2. Design direction

Admin is a quiet settings surface. Each connection and each wallet block is one card with a key track
(`dl[data-keytrack]`, 112 px label column) so every value starts on one x. Status is a foundation pill
under the name, never floating after it. Secrets never render: the webhook URL and the media token are
drawn as placeholders with a masked tail (`https://api.example.test/hooks/mr/••••••••`,
`mrt_••••`); the product keeps today's rule (the URL in full for the admin, the token once).

## 3. Layout per class

### 3.1 Phone (< 640): `*-320`, `*-375`

- `home`: the layout hub, large title «Адмін», two groups «Документи» / «Налаштування», ListRow with
  icon, title, subtitle and chevron.
- `integrations`: stack bar title «Інтеграції» centred, back on the left, «+» (Додати підключення) on
  the right; intro, then the cards full width. The «…» opens an action sheet with the connection name as
  its caption and the destructive «Скинути прив'язку» last.
- `wallet`: stack bar «Компанія»; the two cards stacked. Dialogs become bottom sheets with full-width
  stacked actions (primary first).

### 3.2 Tablet (640 to 1023): `*-768`

Rail + one pane; h1 «Адмін», the 48 px strip, the section head row (h2 + action), the cards. Dialogs are
centred 440 px; the wallet «Було / Стане» confirm is 520 px so its two equal footer halves fit
(owner 2026-12-06).

### 3.3 Desktop (≥ 1024): `*-1024`, `*-1440`

Sidebar + header crumb «Система > Адмін»; the 40 px strip; the 760 px content column. The «…» menu is a
248 px popover under its button.

## 7. States (matrix)

| View         | Frames                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------- |
| Home         | `home` (phone hub; wide = the redirect target)                                                          |
| Integrations | `integrations`, `-loading`, `-empty`, `-error`, `-copied`, `-menu`, `-token`, `-token-copied`, `-reset` |
| Wallet       | `wallet`, `-copied`, `-loading`, `-empty`, `-change`, `-confirm`, `-saved`                              |

Loading skeletons have the size of the loaded card (5 key rows; address line; 220 px textarea). Offline
uses the foundation shell banner; not drawn per view. The snackbar floats (never pushes content).

## 8. Role variants

`ADMIN` only (all frames). No other role reaches `/admin`.

## 9. Accessibility

- One h1 per frame (bar title on the phone, «Адмін» on wide); sections are h2, cards h3.
- Icon buttons carry `aria-label` («Дії з підключенням», «Додати підключення»); targets ≥ 44 px under
  1024, ≥ 24 px on desktop (checked by `measure`).
- Confirms are `alertdialog` with `aria-labelledby`; the reset confirm puts the destructive action first
  on the phone action sheet (foundation) and keeps «Скасувати» apart.
- The address is a full monospace value that breaks anywhere; never middle-truncated.

### Dialog footers (owner 2026-12-06)

Tablet and desktop: a dialog or confirm with two footer buttons splits the footer into two equal halves
(IBM Carbon): the secondary or dismiss action on the left, the primary on the right, labels centred, never
wrapped (both halves take the width of the longer label; a dialog too narrow for that is widened). One button keeps its natural width, right-aligned. The phone (bottom sheet) keeps the buttons stacked
full width, primary on top. The rule lives once in the foundation (`base.mjs`, split-footer rule); the render
also fails when any child of a dialog, sheet or popover sits outside the container's padding box
(`_foundation/assets/src/overlay-fit.mjs`).

## 10. Strings (`uk` / `en`)

| Key                | uk                                                                                                                                                                                                                              | en                                                                                                                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `adminTitle`       | Адмін                                                                                                                                                                                                                           | Admin                                                                                                                                                                                                                 |
| `navLabel`         | Розділи адміністратора                                                                                                                                                                                                          | Admin sections                                                                                                                                                                                                        |
| `tabContracts`     | Контракти                                                                                                                                                                                                                       | Contracts                                                                                                                                                                                                             |
| `tabTos`           | Умови використання                                                                                                                                                                                                              | Terms of use                                                                                                                                                                                                          |
| `tabCompany`       | Компанія                                                                                                                                                                                                                        | Company                                                                                                                                                                                                               |
| `tabLoginAs`       | Увійти як                                                                                                                                                                                                                       | Log in as                                                                                                                                                                                                             |
| `tabIntegrations`  | Інтеграції                                                                                                                                                                                                                      | Integrations                                                                                                                                                                                                          |
| `tabSources`       | Джерела                                                                                                                                                                                                                         | Sources                                                                                                                                                                                                               |
| `grpDocs`          | Документи                                                                                                                                                                                                                       | Documents                                                                                                                                                                                                             |
| `grpSettings`      | Налаштування                                                                                                                                                                                                                    | Settings                                                                                                                                                                                                              |
| `subContracts`     | Шаблони договорів за ролями                                                                                                                                                                                                     | Contract templates by role                                                                                                                                                                                            |
| `subTos`           | Версії та публікація                                                                                                                                                                                                            | Versions and publishing                                                                                                                                                                                               |
| `subCompany`       | Гаманець і реквізити                                                                                                                                                                                                            | Wallet and company details                                                                                                                                                                                            |
| `subLoginAs`       | Перегляд CRM очима користувача                                                                                                                                                                                                  | See the CRM as another user                                                                                                                                                                                           |
| `subIntegrations`  | Підключені сервіси                                                                                                                                                                                                              | Connected services                                                                                                                                                                                                    |
| `subSources`       | Джерела вакансій                                                                                                                                                                                                                | Job sources                                                                                                                                                                                                           |
| `intIntro`         | Підключення приймають події Meeting Recorder та створюють записи для співбесід.                                                                                                                                                 | Connections receive Meeting Recorder events and create interview records.                                                                                                                                             |
| `addConnection`    | Додати підключення                                                                                                                                                                                                              | Add connection                                                                                                                                                                                                        |
| `stOff`            | Вимкнено                                                                                                                                                                                                                        | Off                                                                                                                                                                                                                   |
| `stNeedSecret`     | Потрібен секрет                                                                                                                                                                                                                 | Secret needed                                                                                                                                                                                                         |
| `stPending`        | Очікує перевірки                                                                                                                                                                                                                | Awaiting check                                                                                                                                                                                                        |
| `stOn`             | Підключено                                                                                                                                                                                                                      | Connected                                                                                                                                                                                                             |
| `kWebhook`         | Webhook URL                                                                                                                                                                                                                     | Webhook URL                                                                                                                                                                                                           |
| `kSecret`          | Секрет                                                                                                                                                                                                                          | Secret                                                                                                                                                                                                                |
| `kLastCheck`       | Остання перевірка                                                                                                                                                                                                               | Last check                                                                                                                                                                                                            |
| `kLastEvent`       | Остання подія                                                                                                                                                                                                                   | Last event                                                                                                                                                                                                            |
| `kMediaToken`      | Media token                                                                                                                                                                                                                     | Media token                                                                                                                                                                                                           |
| `secretSet`        | Секрет налаштовано                                                                                                                                                                                                              | Secret set                                                                                                                                                                                                            |
| `secretUnset`      | Секрет не налаштовано                                                                                                                                                                                                           | Secret not set                                                                                                                                                                                                        |
| `tokenSet`         | Налаштовано                                                                                                                                                                                                                     | Set                                                                                                                                                                                                                   |
| `tokenUnset`       | Не налаштовано                                                                                                                                                                                                                  | Not set                                                                                                                                                                                                               |
| `updated`          | Оновлено:                                                                                                                                                                                                                       | Updated:                                                                                                                                                                                                              |
| `never`            | Ще не було                                                                                                                                                                                                                      | Not yet                                                                                                                                                                                                               |
| `copyWebhook`      | Копіювати                                                                                                                                                                                                                       | Copy                                                                                                                                                                                                                  |
| `copied`           | Скопійовано                                                                                                                                                                                                                     | Copied                                                                                                                                                                                                                |
| `actRename`        | Перейменувати                                                                                                                                                                                                                   | Rename                                                                                                                                                                                                                |
| `actDisable`       | Вимкнути                                                                                                                                                                                                                        | Turn off                                                                                                                                                                                                              |
| `actSecretReplace` | Замінити секрет                                                                                                                                                                                                                 | Replace secret                                                                                                                                                                                                        |
| `actTokenCreate`   | Створити media token                                                                                                                                                                                                            | Create media token                                                                                                                                                                                                    |
| `actReset`         | Скинути прив'язку                                                                                                                                                                                                               | Reset binding                                                                                                                                                                                                         |
| `intEmpty`         | Підключень Meeting Recorder поки немає                                                                                                                                                                                          | No Meeting Recorder connections yet                                                                                                                                                                                   |
| `intError`         | Не вдалося завантажити підключення Meeting Recorder.                                                                                                                                                                            | Could not load Meeting Recorder connections.                                                                                                                                                                          |
| `retry`            | Повторити                                                                                                                                                                                                                       | Retry                                                                                                                                                                                                                 |
| `tokenTitle`       | Media token для Meeting Recorder                                                                                                                                                                                                | Media token for Meeting Recorder                                                                                                                                                                                      |
| `tokenDesc`        | Цей token показується лише один раз. Скопіюйте його в налаштування CRM destination у розширенні. Після заміни попередній token одразу перестає працювати.                                                                       | This token is shown only once. Copy it into the CRM destination settings of the extension. After a replacement the previous token stops working at once.                                                              |
| `done`             | Готово                                                                                                                                                                                                                          | Done                                                                                                                                                                                                                  |
| `resetTitle`       | Скинути прив'язку?                                                                                                                                                                                                              | Reset the binding?                                                                                                                                                                                                    |
| `resetDesc`        | Закріплену ідентичність рекордера буде очищено. Перед підключенням нового джерела потрібно буде налаштувати новий signing secret.                                                                                               | The pinned recorder identity will be cleared. Before a new source connects, a new signing secret must be set.                                                                                                         |
| `cancel`           | Скасувати                                                                                                                                                                                                                       | Cancel                                                                                                                                                                                                                |
| `walletTitle`      | Гаманець компанії (USDT ERC-20)                                                                                                                                                                                                 | Company wallet (USDT ERC-20)                                                                                                                                                                                          |
| `currentAddr`      | Поточна адреса                                                                                                                                                                                                                  | Current address                                                                                                                                                                                                       |
| `network`          | Мережа: Ethereum ERC-20                                                                                                                                                                                                         | Network: Ethereum ERC-20                                                                                                                                                                                              |
| `noAddr`           | Адресу не налаштовано                                                                                                                                                                                                           | No address set                                                                                                                                                                                                        |
| `changeAddr`       | Змінити адресу                                                                                                                                                                                                                  | Change address                                                                                                                                                                                                        |
| `copyAddr`         | Копіювати адресу                                                                                                                                                                                                                | Copy address                                                                                                                                                                                                          |
| `reqTitle`         | Реквізити компанії                                                                                                                                                                                                              | Company details                                                                                                                                                                                                       |
| `reqHint`          | Markdown. Цей блок додається в кінець кожного нового контракту під заголовком «Реквізити компанії». Шаблони контрактів змінювати не потрібно. Зміни стосуються лише майбутніх підписань, уже підписані контракти не змінюються. | Markdown. This block is added at the end of every new contract under the heading «Company details». Contract templates need no change. Changes apply only to future signings; contracts already signed do not change. |
| `save`             | Зберегти                                                                                                                                                                                                                        | Save                                                                                                                                                                                                                  |
| `saving`           | Збереження                                                                                                                                                                                                                      | Saving                                                                                                                                                                                                                |
| `saved`            | Реквізити збережено                                                                                                                                                                                                             | Company details saved                                                                                                                                                                                                 |
| `changeTitle`      | Змінити адресу гаманця компанії                                                                                                                                                                                                 | Change the company wallet address                                                                                                                                                                                     |
| `changeDesc`       | Зміна ERC-20 адреси для отримання USDT-депозитів                                                                                                                                                                                | Change of the ERC-20 address that receives USDT deposits                                                                                                                                                              |
| `newAddr`          | Нова адреса (ERC-20)                                                                                                                                                                                                            | New address (ERC-20)                                                                                                                                                                                                  |
| `newAddrHint`      | Ethereum ERC-20, починається з 0x, 42 символи                                                                                                                                                                                   | Ethereum ERC-20, starts with 0x, 42 characters                                                                                                                                                                        |
| `saveAddr`         | Зберегти адресу                                                                                                                                                                                                                 | Save address                                                                                                                                                                                                          |
| `confirmTitle`     | Змінити адресу гаманця?                                                                                                                                                                                                         | Change the wallet address?                                                                                                                                                                                            |
| `was`              | Було                                                                                                                                                                                                                            | Was                                                                                                                                                                                                                   |
| `next`             | Стане                                                                                                                                                                                                                           | Will be                                                                                                                                                                                                               |
| `confirmSave`      | Зберегти зміну                                                                                                                                                                                                                  | Save the change                                                                                                                                                                                                       |
| `backToForm`       | Повернутися до форми                                                                                                                                                                                                            | Back to the form                                                                                                                                                                                                      |

## 11. Frame index

`assets/admin-home/<frame>-<width>.png`, widths 320 / 375 / 768 / 1024 / 1440, 15 frames each (75).
Regenerate: `PLAYWRIGHT_MODULE=… LUCIDE_ICONS_DIR=… node assets/src/render.mjs`.

## 12. Open points (owner: money / RBAC / data)

1. Wallet address change confirm. Recommendation: add the «Було / Стане» step (`wallet-confirm`) after
   «Зберегти адресу»; the address on both lines in full. This adds one step and changes no rule about
   who may change or see the address. **Owner 2026-12-05: yes, add it** (drawn as `wallet-confirm`; who
   can see or change the address stays the same).
2. Requisites save. Today an explicit «Зберегти» (not save-on-edit with «Скасувати»); kept, because the
   block is appended to every new contract. Recommendation: keep.

## 13. For the coder

- Build from foundation primitives: card surface, `dl` key track, pill, `btn`, iconbtn, sheet,
  dialog, snackbar. No new component.
- Keep every API call, guard and mutation as today; this is layout only.
- Never log or render the media token after the one-time dialog closes; never render a signing secret.
