# Public invoice verification

| Field             | Value                                                                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------- |
| Task              | CRM redesign v2, Task 1.4                                                                                            |
| Route             | `/invoice/v/:transactionId` from the public link or the QR code on the signed PDF                                    |
| Audience          | Anyone with an available verification link, including unauthenticated recipients                                     |
| Reference         | `assets/public-invoice/valid-dark-uk-375.png` and the frame matrix below                                             |
| Design status     | Draft for owner acceptance. Local Foundation v2 generator. Claude Design export unavailable in this design workflow. |
| Foundation        | `6b6c6dcf4`, owner-accepted Foundation v2                                                                            |
| Current traced on | `origin/main` at `a7b6a907c`                                                                                         |

## Current

`PublicVerifyPage` in `apps/web/app/routes/invoice.v.$transactionId.tsx` sits outside `_authenticated`, under the root locale provider. The authenticated route access map has no entry for it. The same screen is rendered regardless of CRM role or login status. The route makes a credential-omitting GET via the `['invoice-verify', transactionId]` query, with no automatic retry and a 60 second stale time. It currently uses BrandMark, Card, Badge, Skeleton, a light/dark-token canvas, a scrollable signatures table and local detail rows. There are no dialogs, sheets, share or print buttons, or breakpoint dual-mount pairs.

| Visible block        | Exactly what is shown today                                                                                                                                                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header               | CheekyCheeseIT mark and name, public verification title                                                                                                                                                                                  |
| Verification summary | Status-derived heading and explanation. Signed copy claims all signatures are present and the PDF is unchanged since signing. The pending copy describes the company's automatic signature and the counterparty's missing confirmation.  |
| Invoice details      | Localized type (`SENIOR_INCOME` or `SALARY`), amount with currency, signature status badge, full transaction ID                                                                                                                          |
| Signatures           | Number of returned signatures out of two. For each, localized role (company or counterparty), signer display name, signing date and time with year, and the eight-character PDF hash prefix. The empty-array branch has its own message. |
| Verification footer  | System attribution and browser-generated current date and time with year. This renders even during loading and error. It is distinct from both signing times.                                                                            |
| Loading and failure  | Two rectangular skeletons. The common failure panel shows localized 404, network or HTTP-status text and shared link/QR guidance.                                                                                                        |

`InvoicesVerifyController.verify` is `@Public()` and applies `ParseUUIDPipe`. `InvoicesService.verifyInvoice` delegates to `InvoiceVerifyService.verifyInvoice`, which requires an anonymously visible transaction, a linked invoice document and a non-voided counterparty signature. It returns `SIGNED` only. The service accepts PAYOUT anchors and projects them as `SENIOR_INCOME`. An unsigned invoice, one whose required signature has been voided, a missing invoice, and an inaccessible transaction can all return 404. A malformed UUID fails validation, and a legacy payout for which no aggregate can be resolved returns 409. `InvoiceQueryService.getSignaturesWithSignerNames` filters out voided signatures. `toPublicVerifySignatures` substitutes the company brand for the internal company's signer and returns the counterparty display name. Preserve the returned array and its order. A company signature is not a separate API eligibility gate, so a one-row response must display its actual count.

The public response exposes `transactionId`, `status`, `type`, `amount`, `currency`, `signatures[].{role,signerName,signedAt,pdfHashShort}` and `mixedCurrency`. The page consumes every listed property except `mixedCurrency`. Amount and currency come from the counterparty's frozen snapshot when present, with legacy fallbacks in the service. The redesign reads the same values from the same endpoint. No private signature metadata, full hash, PDF link, payment details, or linked incomes appear.

Capture is a source trace of the route, components, public guard and response projection. Live legacy Simulator, emulator and desktop captures and a baseline network recording are pending.

## Design

A recipient arriving from a QR scan should see verification status and amount first, then be able to compare the transaction ID and short fingerprints with the record they received. Use a quiet, left-aligned document, with verification status and amount on the same summary grid as the details below. The browser header keeps the title centered on phones. The signed status uses one compact labeled pill. The rest of the page uses the standard surface, muted text and dividing rules.

| Width         | Layout                                                                                                                                                                                                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 320 and 375   | 16 px side gutters. Public header with a title centered on the entire bar and symmetric 28 px end slots. Share and Print use equal grid tracks above the read surface. Each signature uses four rows on the same 100 px label and flexible value tracks.                              |
| 768           | 32 px side gutters. Name appears with BrandMark in the header. Share and Print occupy fixed 156 px and 120 px tracks at the end. Signature data switch to four columns, shared by the header and all rows.                                                                            |
| 1024 and 1440 | Same layout as tablet, with a centered reading column capped at 800 px. The document contents and fields retain left alignment.                                                                                                                                                       |
| A4            | 210 × 297 mm, 16 mm page margins. Black text and light rules, four signature columns where they fit, no actions or transient feedback. Wrap full values and keep each signature row together across page breaks. Honor print scaling and allow further pages if real data needs them. |

One public document tree and one query across breakpoints. CSS changes the signature presentation. Use one semantic table with column headers at every width, visually hiding the header row at narrow widths while retaining it in the accessibility tree. Mobile cell labels duplicate the column names visually and should be hidden from assistive technology. Avoid alternating mounting strategies. At 200% text, allow controls and rows to grow. Wrap long names and the full UUID. Keep reasonable amounts tabular and unbroken, and give exceptionally wide numbers their own full-width row before allowing a break. Never truncate. Keep the header, action slot, and document's top edge stable while loading or transitioning. Skeletons match the two-signature reference by section and row, and may adjust when actual data wraps or only one signature exists.

## States and behavior

| Family                        | Behavior                                                                                                                                                                                                                                                                                                         |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `valid`, `valid-salary`       | Signed status, amount/currency, type, full ID, signature count and rows, system attribution and check time. Keep the time of the successful check stable across the interaction and in print. The status describes the API result. It makes no byte-level claim about a PDF the recipient has outside this page. |
| `pending`                     | Owner 2026-12-05: a company-signed invoice still awaiting the counterparty. Neutral clock + «Очікує підпису контрагента», «Підписи (1 з 2)» with the company row only, footer «Дані з CheekyCheeseIT CRM» + the check time (not «Перевірено системою»). Needs the API change in Open work.                       |
| `loading`                     | Matching geometry with neutral skeletons. Keep actions invisible and inert. Announce the loading message once and mark the result region busy.                                                                                                                                                                   |
| `unavailable`                 | Generic response for 400 malformed link or 404, including missing, unsigned and revoked. No amount, signature fields, check time or actions. Advise checking the link or asking its sender for a current link.                                                                                                   |
| `network`                     | Same surface for offline or a failed connection. Offer an in-place Retry with no automatic request loop.                                                                                                                                                                                                         |
| `service-error`               | For other unsuccessful statuses or unusable response data, show a localized generic failure and Retry. Insufficient legacy payout data may stay unavailable after retry. Keep backend messages and response data out of the notice.                                                                              |
| `share-copied`, `share-error` | Overlay feedback in the foundation toast slot and keep the document and action surface stable.                                                                                                                                                                                                                   |
| `print-a4`                    | Print the same successful document with print styles. Use `@page` A4 and 16 mm margins. Print from the existing successful view without a second API request.                                                                                                                                                    |

Share invokes the native share picker when supported, passing only the canonical public verification URL from the current origin and route. Strip query and fragment. Where the picker is unavailable, copy the same URL and show “Link copied.” Dismissing a native picker is silent. When sharing and copying fail, point to the address bar. No sign-in prompts, additional public identifier, or invoice fields in the shared payload.

Print invokes the browser print dialog. The A4 reference represents the page content. In the print dialog, browser-generated headers and footers are controlled by the recipient. Ship print CSS for either screen theme and suppress actions, toasts and loading or error notices in print. Treat the public route link and a printed recipient copy as intentional user actions.

Use the existing query key, `credentials: 'omit'` and explicit retry. Retry only the same GET, with a single request in flight and a reserved Retry footprint while busy. A failure clears the rendered invoice and suppresses share and print, including on a background refresh that returns unavailable. Keep the public 404 equivalent for revoked links. The route is keyed by transaction ID. If a replacement invoice becomes publicly verifiable under the same transaction ID, an older QR for that route can resolve to the replacement. Preserve the endpoint and authorization boundary. Public-route security review is required at implementation.

## Components and token map

| Block                     | Foundation mapping                                                                                                                                             |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public top bar            | Existing BrandMark, foundation heading and centered phone title geometry. Standalone public header without CRM navigation.                                     |
| Actions                   | Existing Button, primary Share and secondary Print, with decorative Lucide icons and visible labels.                                                           |
| Document                  | Grouped detail surface using Card and Separator. Detail values use a native definition list. One semantic signatures table styled to the foundation data grid. |
| Summary status            | Foundation compact status pill with an icon and text. Use the dark positive icon, neutral foreground on surface in light.                                      |
| Loading, errors, feedback | Skeleton in the same tracks, foundation left-aligned system state, Sonner status toast outside layout flow.                                                    |

Use `background`, `card`, `surface`, `foreground`, `muted-foreground`, `border`, `primary`, `primary-foreground` and the foundation positive semantic. Dark uses the accepted foundation palette. The requested light public frames and print reuse the existing root light palette in `globals.css`. Scope those aliases to the public route and print, with foreground for light focus and status icon to meet contrast. Use Inter, foundation 28/34 amount, 17/22 headings, 15/20 body and 13/18 supporting text. The document uses the foundation 10 px group radius. No new global tokens or theme selector.

## Accessibility and motion

Use one `h1`, section headings, semantic lists and table headers. The status pill has readable text. Buttons follow visual order, Share then Print. Retry keeps focus while busy and returns focus to the result heading if it disappears after success. Use a visible 2 px focus outline with a 3 px offset and a minimum 44 × 44 CSS px target on all widths. Announce asynchronous status once in a polite live region outside the busy subtree. Toasts do not take focus and neither loading nor fallback scrolls the user away. Keep reduced motion static. At default motion use the foundation's short opacity transition only, with the document geometry unchanged.

## Frame index

Every name resolves to a PNG in `assets/public-invoice/`.

| Names                                                                                                                | Themes      | Locales | Widths                                            |
| -------------------------------------------------------------------------------------------------------------------- | ----------- | ------- | ------------------------------------------------- |
| `{valid,valid-salary,pending,loading,unavailable,network,service-error,share-copied,share-error}-{theme}-uk-{width}` | dark, light | uk      | 320, 375, 768, 1024, 1440                         |
| `valid-{theme}-en-{width}`                                                                                           | dark, light | en      | 375, 1440                                         |
| `print-a4-light-{locale}-794`                                                                                        | Light paper | uk, en  | 794 × 1123 px, A4 at 96 dpi rounded to CSS pixels |

Run `node assets/src/render.mjs` from this directory with workspace dependencies installed. The same generator supports a frame-name substring argument. It runs geometry, contrast, visible-copy and fixture checks and renders each A4 reference to a one-page PDF in memory. The two signatures in the sample are company and counterparty, with invented counterparty details, hash, ID, dates and amount. The specimen times use a reader in Kyiv. The live route keeps the reader-local behavior of the existing date formatter.

## Owner decisions (2026-12-05)

- Type: «Акт виконаних робіт (дохід сеньйора)» stays as is.
- Footer by status: «Перевірено системою CheekyCheeseIT CRM» (`checked`) only when the invoice is fully signed;
  while a signature is still awaited the footer reads «Дані з CheekyCheeseIT CRM» (`checkedPending`) with the same
  time stamp (`pending-*` frames).
- Small strings accepted: «Хеш PDF» (no «(8)»), en «No connection», en «Signed on», and a clearer service error
  «Сервіс перевірки тимчасово недоступний». The copy-reviewer checks the final strings in code.

## Open work (not design)

- The `pending` frames need the public endpoint to return a company-signed invoice that still awaits the
  counterparty (today `InvoiceVerifyService.verifyInvoice` returns `SIGNED` only, so such a link shows
  `unavailable`). That is a change of what is public: API task + security review + legal check of the
  wording. Until it lands, an unsigned invoice stays `unavailable` as today.

## Open questions

- **Mixed currency and public amounts.** The API flag is already returned and unused in the current UI. Keep it out of the design until the existing product/legal decision (backlog item 83) settles how a legacy mixed-currency payout should be described.

## Strings

Translate via Lingui in implementation. Locale-format amounts and dates using the route's existing helpers. Translate the fixture name only as an example of names that could be returned as data.

| Key               | uk                                                                                              | en                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `title`           | Перевірка рахунку                                                                               | Invoice verification                                                     |
| `brand`           | CheekyCheeseIT                                                                                  | CheekyCheeseIT                                                           |
| `status`          | Підписано повністю                                                                              | Fully signed                                                             |
| `amount`          | Сума                                                                                            | Amount                                                                   |
| `details`         | Деталі рахунку                                                                                  | Invoice details                                                          |
| `type`            | Тип                                                                                             | Type                                                                     |
| `act`             | Акт виконаних робіт (дохід сеньйора)                                                            | Work completion act (senior income)                                      |
| `salary`          | Виплата зарплати                                                                                | Salary payout                                                            |
| `id`              | ID транзакції                                                                                   | Transaction ID                                                           |
| `signatures`      | Підписи ({count} з 2)                                                                           | Signatures ({count} of 2)                                                |
| `party`           | Сторона                                                                                         | Party                                                                    |
| `signer`          | Підписант                                                                                       | Signer                                                                   |
| `signed`          | Дата підпису                                                                                    | Signed on                                                                |
| `hash`            | Хеш PDF                                                                                         | PDF hash                                                                 |
| `company`         | Компанія                                                                                        | Company                                                                  |
| `counterparty`    | Контрагент                                                                                      | Counterparty                                                             |
| `statusPending`   | Очікує підпису контрагента                                                                      | Awaiting the counterparty’s signature                                    |
| `checked`         | Перевірено системою CheekyCheeseIT CRM                                                          | Verified by CheekyCheeseIT CRM                                           |
| `checkedPending`  | Дані з CheekyCheeseIT CRM                                                                       | Data from CheekyCheeseIT CRM                                             |
| `share`           | Поділитися                                                                                      | Share                                                                    |
| `print`           | Друк                                                                                            | Print                                                                    |
| `loading`         | Перевіряємо рахунок                                                                             | Verifying invoice                                                        |
| `unavailable`     | Рахунок недоступний                                                                             | Invoice unavailable                                                      |
| `unavailableHelp` | Перевірте посилання або QR-код. За потреби попросіть відправника надіслати актуальне посилання. | Check the link or QR code. If needed, ask the sender for a current link. |
| `network`         | Немає з’єднання                                                                                 | No connection                                                            |
| `networkHelp`     | Перевірте інтернет-з’єднання та спробуйте ще раз.                                               | Check your internet connection and try again.                            |
| `serviceError`    | Сервіс перевірки тимчасово недоступний                                                          | The verification service is temporarily unavailable                      |
| `serviceHelp`     | Спробуйте ще раз пізніше.                                                                       | Try again later.                                                         |
| `retry`           | Повторити                                                                                       | Try again                                                                |
| `copied`          | Посилання скопійовано                                                                           | Link copied                                                              |
| `shareError`      | Не вдалося поділитися. Скопіюйте посилання з адресного рядка.                                   | Could not share. Copy the link from the address bar.                     |

## Coder handoff

Build from the existing shadcn/UI primitives and token system. The generator is a visual reference. Use the paired width and theme frames for fidelity review and verify print in Chromium and WebKit. Exercise long names, a one-signature response, a malformed link, 404, 409, connection recovery, picker cancellation, clipboard rejection and the signed-to-revoked transition using synthetic responses.
