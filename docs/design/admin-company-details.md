# Design spec: Company details page (admin)

**Status:** coder-ready. **Tier:** 1, degraded Mode A (no Claude Design in the delegated run).
**Rule of thumb:** no new visual language. Every element exists on another admin page.

## Place

A new tab in the admin tab bar, right after the contract templates tab: «Реквізити компанії» / "Company details".
Route `/admin/company`. ADMIN only, by the same gate as the other tabs.

## Content, top to bottom

1. Heading and one line under it: «Збережені значення діють для контрактів, які ще не надіслано на підпис.» /
   "Saved values apply to contracts not yet sent for signature."
2. One card with the form, in three groups with small group headings:
   - **Company:** name*, legal name*, address*, country*, contact email.
   - **Registration:** registration number, VAT number, authority basis.
   - **Bank:** bank details, a textarea of 4 rows that grows with the text.
     Hint under every empty optional field: «Не заповнено — контракт із цією змінною не можна буде позначити
     готовим». It replaces no placeholder; placeholders are not used as labels.
3. Footer of the card: last saved date on the left, **Save** on the right.

## States

| State        | Behaviour                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------- |
| Loading      | Skeleton in the shape of the form, no layout jump                                                                   |
| Load error   | The error block other admin pages use, with a retry button                                                          |
| Clean        | Save disabled                                                                                                       |
| Dirty        | Save enabled, text «Є незбережені зміни»; leaving the page asks for confirmation if the app has an existing pattern |
| Saving       | Save disabled with a spinner, fields stay readable                                                                  |
| Saved        | Toast, form becomes clean, date updates                                                                             |
| Field error  | Message under the field, `aria-invalid`, `aria-describedby`; focus moves to the first error                         |
| Conflict 409 | Inline alert: another admin saved newer values; button loads them. Typed text stays until then                      |

## Layout per class

| Class       | Layout                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------ |
| Mobile 320  | One column. Save is full width. Controls and tabs at least 44px high. No horizontal scroll |
| Tablet 768  | Two columns for short fields; address, authority basis and bank span both. Controls 44px   |
| Laptop 1024 | Same two columns, card width limited like the other admin forms                            |
| Large 1440  | Same as laptop; the card does not stretch across the screen                                |

## Variables panel (template editor)

Under each company variable: the current value in muted text, cut to two lines with the full value on hover and for
screen readers; when empty, a warning badge «Не заповнено» / "Not filled in". One link to the company page above the
company group. While loading, nothing is shown in place of values; on a load error the panel works as today.

## Contract fill form (employee profile)

An empty company variable is shown as empty with a hint: an ADMIN is told to fill it in on the company page (link), anyone else that an administrator does it there.
