# Are the owner's design rules (OD-1 … OD-5) right, and what is best practice?

**Date:** 2026-11-29 · **Why:** decides how the foundation (#1520) and the screens adopt OD-1 … OD-5
**Shelf life:** re-check by 2027-05-29, or earlier if any of these change: the Microsoft Writing Style Guide dashes topic (last reorganised April 2025), NVDA `symbols.dic` / `configSpec.py` (read at `master`, NVDA 2026.3.1 user guide), MDN browser-compat-data for `scrollbar-gutter` / `size-adjust` / `font-size-adjust`, web.dev CLS thresholds.

All facts below were accessed on **2026-11-29**. Pages marked _(SPA, not readable)_ render only with JavaScript and could not be read as text in this run; their claims are not used as findings.

## Verdict per rule (the table the owner reads)

| Rule                                | Owner right? (yes / partly / no)                                                                                                                                                                                                                                                               | What the best teams do                                                                                                                                                                                                                                                                                        | Recommendation for this CRM (the concrete pattern)                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OD-1** no «·» separators          | **Partly.** The reason is weak: no design system read here bans «·», and YouTube and GitHub's Primer use it in meta lines. NVDA does not speak it at its default verbosity. The rule itself is still a good house rule, because the dotted line is what hides the missing grid.                | YouTube result meta «… · 5:12»; Primer PageHeader docs «created this branch 5 days ago · 14 commits · updated today». Data-heavy systems (Carbon, Polaris, GOV.UK) put facts in **columns or key/value rows**, not in dotted strings.                                                                         | Keep OD-1. Replace the dotted meta line with **row anatomy on fixed tracks**: line 1 = primary text track + fixed trailing track (amount / status); line 2 = secondary text, with time in its own fixed-width, tabular-nums track. Drop a meta item when the screen already says it. Accessible names join parts with a comma, never «·».                                                                                                                 |
| **OD-2** no «—» / «–» as a dash     | **Partly.** Style guides allow the em dash but say "sparingly" and "rewrite if possible" (Apple, Atlassian, Google). "Em dash = AI text" is a popular perception with thin evidence. The owner is **fully right** on «—» as an empty value: Microsoft explicitly forbids it.                   | Microsoft: no em/en dash for an empty table cell; "to" for time ranges in text. GOV.UK: "to" in date ranges, not hyphens, en rules or em dashes. Google: colons or periods instead of dashes between an item and its description. Atlassian: dashes sparingly in UI; rewrite if possible.                     | Keep OD-2 for sentences: full stop, colon, comma, or two sentences. Empty value in words («Не вказано»). **Ranges**: words in sentences («з 1 до 15 листопада», "1 to 15 November"); in dense table cells, an unspaced en dash «1–15» is standard (Microsoft, Polaris). The owner decides whether to allow that (A2).                                                                                                                                     |
| **OD-3** one grid                   | **Yes.** It matches every system read here. One refinement: Polaris says **wrap, not truncate** row titles that share a prefix.                                                                                                                                                                | Carbon: toolbar, batch bar and pagination heights equal the row height; one row size per layout. Polaris and GOV.UK: numbers right-aligned, text left-aligned, headers aligned with their data, never centred. Atlassian: lozenges truncate at 200 px max width.                                              | Each list has one shared `grid-template-columns` per device class, applied to the header and every row (CSS subgrid or one shared template). Badge = its own fixed `auto` track, never inline after the name. Name track `minmax(0,1fr)` with a **2-line clamp** (not 1-line truncation) and the full name in the accessible name. Payer → receiver = **two lines in one cell** on tablet, **two columns** on desktop. Amounts right-aligned, tabular.    |
| **OD-4** nothing jumps              | **Yes.** It is standard, and part of it can be measured. Refinement: the standard metric (CLS) **ignores shifts within 500 ms of a tap**, which is exactly when a label changes or a tab switches. Those need our own test. `scrollbar-gutter` does nothing on macOS / iOS overlay scrollbars. | web.dev: CLS ≤ 0.1 at p75; reserve space for images (width/height or `aspect-ratio`); `size-adjust` for font fallbacks. CSSWG / MDN: `scrollbar-gutter: stable`.                                                                                                                                              | Adopt OD-4 as written, plus: (1) a Playwright check that compares header, toolbar and first-column `boundingBox()` across tab, filter and loading states; (2) a button keeps its width by stacking all its labels in one grid cell, with the inactive ones `visibility:hidden`; (3) toasts are `position:fixed`; (4) `svh` for full-height layouts on iOS; (5) `tabular-nums` only works if the font has a `tnum` feature, so verify the shipped font.    |
| **OD-5** no template / centred hero | **Partly.** Left alignment and one detail pattern are supported (GOV.UK summary list, Linear, Stripe, Android list-detail). "Centred = AI look" and "pill button = AI look" have no primary evidence. Consumer phone banking often centres the amount (not verified here).                     | Key / value rows as a `<dl>` with row actions on the right (GOV.UK). Properties in a sidebar beside the main content (Linear). The detail page has a time-stamped event timeline (Stripe). On wide screens list and detail sit side by side; on narrow screens one at a time (Android canonical list-detail). | Left-aligned detail: header row (type + title left, primary action right on desktop) → summary line (amount, large, tabular, left; status lozenge in its own slot on the same line) → grouped key/value sections (Parties, Money, Context, Audit) on a fixed key track → history. Phone: label above value, actions in a sticky bottom bar. Tablet / desktop: detail as a side pane next to the list, or a full page with a right-hand properties column. |

## Q1 — Middle dot «·» as an inline separator

### Short answer

It is not a recognised bad practice. Large products use it today. NVDA stays silent on it at default settings. The "AI-made" claim has no source. The owner's rule is still worth keeping, for a different reason: a dotted meta line lets items of different widths drift per row. A grid with fixed tracks fixes the drift, and the dotted line no longer has a job.

### Facts

- **YouTube** search results (live HTML, 2026-11-29) build meta with «·», in Ukrainian titles too: `"Уроки CSS3 з нуля / #1 - Що таке CSS? … · 5:12"`. https://www.youtube.com/results?search_query=css
- **GitHub Primer** (GitHub's design system) docs show a PageHeader example: `created this branch 5 days ago · 14 commits · updated today`. https://primer.style/product/getting-started/foundations/content (the page served the Primer docs bundle that contains this example). GitHub page titles also use «·» (`… · GitHub`): https://github.com/nvaccess/nvda
- **NVDA, English** `symbols.dic`: `·	middle dot	most`. **Ukrainian** `symbols.dic`: `·	інтерпункт	most`. https://raw.githubusercontent.com/nvaccess/nvda/master/source/locale/en/symbols.dic , https://raw.githubusercontent.com/nvaccess/nvda/master/source/locale/uk/symbols.dic
- **NVDA default level is "some"**: `symbolLevel = integer(default=100)` in `configSpec.py`, and `SOME = 100`, `MOST = 200` in `characterProcessing.py`. So «·» is **not spoken** by default. A user at "most" or "all" hears "middle dot" / "інтерпункт" between every item. https://raw.githubusercontent.com/nvaccess/nvda/master/source/config/configSpec.py , https://raw.githubusercontent.com/nvaccess/nvda/master/source/characterProcessing.py
- NVDA 2026.3.1 user guide, Punctuation/Symbol Level (NVDA+p): "the amount of punctuation and other symbols that should be spoken as words". https://download.nvaccess.org/documentation/userGuide.html
- **Data systems use structure instead.** Polaris DataTable: "Numerical = Right aligned, Textual data = Left aligned, Align headers with their related data, Don't center align". https://raw.githubusercontent.com/Shopify/polaris/main/polaris.shopify.com/content/components/tables/data-table.mdx . GOV.UK summary list: "show information as a list of key facts", for example metadata like 'Last updated' with a date. https://design-system.service.gov.uk/components/summary-list/

### Applicability to this CRM

- Our meta lines carry 3 facts of variable width (time, type, project). On tablet they become the misaligned columns OD-3 describes. Put time in a fixed track, show type as text or a lozenge in its own slot, and put the project on line 2 or drop it when the screen is already filtered to that project.
- More-sheet «Профіль · Адміністратор»: two lines (name, then role in secondary text).
- Accessible names: join parts with a comma («14:20, Витрата, Проєкт Альфа»), so verbose NVDA users do not hear "інтерпункт".

### What could not be established

- **VoiceOver** (iOS / macOS): Apple publishes no symbol table. A secondary guide (Macmillan, tested with NVDA 2022 and iOS VoiceOver) lists "dot" / "middle dot" but its table is ambiguous. Confidence low. https://go.macmillanlearning.com/rs/122-CFG-317/images/Screen%20Reader%20Character%20Reading%20Reference%20Guide.pdf
- Apple HIG, Material 3, Carbon, Fluent and Atlassian guidance on «·» specifically: no rule found for or against. M3 and HIG pages are _(SPA, not readable)_. Linear, Stripe and Google Search usage was not verified from primary HTML in this run.
- No source shows users perceive «·» as "AI-made".

## Q2 — Em-dash «—» (and en-dash as a dash) in UI microcopy

### Short answer

No guide bans the em dash. Several push it out of short UI strings: "sparingly", "rewrite", "use a colon or a full stop". For empty values the owner is right, and Microsoft says so explicitly. The "AI tell" evidence is anecdotal. Even so, rewriting short UI strings without dashes is the better copy, so keep OD-2 and refine the range case.

### Facts

- **Microsoft**: the em dash sets off a parenthetical with more emphasis than parentheses; "Don't use an em dash … To indicate an empty cell in a table." En dash: "Don't use an en dash to indicate an empty cell in a table"; "In text, don't use an en dash in a range of times. Use _to_ instead … In a schedule or listing, use an en dash with no spaces". https://learn.microsoft.com/style-guide/punctuation/dashes-hyphens/emes , https://learn.microsoft.com/style-guide/punctuation/dashes-hyphens/enes (source md: https://github.com/MicrosoftDocs/microsoft-style-guide)
- **GOV.UK** A to Z, dates: "use 'to' in date ranges and not hyphens, en rules or em dashes, for example, tax year 2011 to 2012". https://www.gov.uk/guidance/style-guide/a-to-z
- **Apple Style Guide**, "dash (em)": "Use the em dash (—) to set off a word or phrase that interrupts or changes the direction of a sentence … Don't overuse em dashes." https://support.apple.com/guide/applestyleguide/d-apsg7af4f5d0/web
- **Google developer style guide**: "Use colons or periods (or HTML description lists for multiple items) to separate items and their descriptions instead of dashes." https://developers.google.com/style/dashes
- **Mailchimp**: em dash allowed for an aside, no spaces; "Use a colon (rather than an ellipsis, em dash, or comma) to offset a list." https://styleguide.mailchimp.com/grammar-and-mechanics/
- **Atlassian**: "Use dashes in UI content sparingly. If using, use a spaced em dash … If possible, rewrite the sentence". https://atlassian.design/foundations/content/language-and-grammar
- **Polaris**: number ranges use an unspaced en dash («5–10 products»); time ranges «3:00 pm–4:00 pm». https://raw.githubusercontent.com/Shopify/polaris/main/polaris.shopify.com/content/content/grammar-and-mechanics.mdx
- **NVDA** (en / uk): `—	em dash	most	always` / `довге тире`. Not spoken at default "some", but always passed to the synthesizer (a pause). Same sources as Q1.
- **"AI tell" evidence**: a Plagiarism Today test counted 8 em dashes in 573 words from ChatGPT and 0 in 499 from Gemini, and calls the dash "a clue … but not proof". https://www.plagiarismtoday.com/2025/06/26/em-dashes-hyphens-and-spotting-ai-writing/ . Rolling Stone and Bloomberg report the perception but give no controlled study. https://www.rollingstone.com/culture/culture-features/chatgpt-hypen-em-dash-ai-writing-1235314945/ , https://www.bloomberg.com/opinion/articles/2025-03-26/is-this-a-chatgpt-hyphen-or-just-good-writing

### Applicability to this CRM

- **Banners and confirms**: two short sentences. «Олег Ткач і команда «Альфа» пов’язані. Зміни застосуються до обох.» Not «… — пов’язана пара…».
- **Empty states**: heading + one sentence; no dash.
- **Empty values**: «Не вказано» / «Немає» / "Not set", in the secondary text colour, so they do not read as data.
- **Ranges**: in sentences, words («з 1 до 15 листопада»); in table cells and period chips, «1–15 лист.» is standard and compact. Owner decision (A2): allow the unspaced en dash for numeric and date ranges in data cells only.
- **Ukrainian**: a dash is grammatically required in some constructions, for example between subject and predicate without a linking verb. Rephrase so the construction is not needed («Статус: оплачено», not «Статус — оплачено»).
- Add a lint guard on the `uk` / `en` catalogs for U+2014 and U+2013 (with the range exception if the owner allows it), and for U+00B7 for OD-1.

### What could not be established

- The Ukrainian orthography 2019 text: the MON PDF is behind a bot check, so the exact paragraph on «тире» was not read. Confidence medium, from secondary summaries only. https://mon.gov.ua/static-objects/mon/sites/1/zagalna%20serednya/Pravopys.2019/ukr.pravopys-2019.pdf
- Material 3 writing guidance _(SPA, not readable)_. Carbon's punctuation page _(not reached)_.
- No peer-reviewed study shows readers judge UI copy with dashes as AI-written.

## Q3 — Grid and alignment in lists and tables

### Short answer

The owner is right. Every system read here aligns by column type, keeps one row size per layout, and never centres. Lists look "on the grid" when **every row shares one column template**, badges have their own track, and long text is clamped inside its track. Refinement: Polaris prefers **wrapping** over truncating row titles; a 2-line clamp is the compromise.

### Facts

- **Carbon data table**: five row sizes, extra small to extra large (read in this run: xs 24 px, sm 32 px; the other three were not captured); "Use consistent component sizes throughout a layout to maintain alignment". Toolbar, batch action bar and pagination heights "should always match the row height". Column title too long: "wrap the text to two lines and then truncate the rest … full text … in a tooltip on hover". Avoid placing tables in small containers "where the information … needs truncation". https://carbondesignsystem.com/components/data-table/usage/
- **Polaris DataTable**: "Wrap instead of truncate content. This is because if row titles start with the same word, they'll all appear the same when truncated." Numbers right-aligned, text left-aligned, "Don't center align". https://raw.githubusercontent.com/Shopify/polaris/main/polaris.shopify.com/content/components/tables/data-table.mdx
- **Polaris IndexTable**: "Numeric cells and titles should be right aligned … Numeric cells should use the numeric style". https://raw.githubusercontent.com/Shopify/polaris/main/polaris.shopify.com/content/components/tables/index-table.mdx
- **GOV.UK table**: "When comparing columns of numbers, align the numbers to the right". https://design-system.service.gov.uk/components/table/
- **Atlassian lozenge**: "Don't use long labels in lozenge. They have a max width of 200 pixels … causing labels to truncate. Lozenges can't be focused, so truncated text will not be visible." https://atlassian.design/components/lozenge/usage

### Applicability to this CRM

- **Column tracks**: define one template per list and device class, used by the header and every row. Example for the users list on tablet: `[avatar 40px] [name minmax(0,1fr)] [role badge auto] [last seen 96px]`. The Telegram / skills cell moves to line 2 or to desktop only.
- **Badges**: «Ви», role and status go in their own `auto` track, aligned to the row's first line. They never follow a name that can wrap.
- **Long names**: `-webkit-line-clamp: 2` (`line-clamp`) inside the name track. The full name stays in the DOM text, so the accessible name is not cut. A single-line ellipsis only where 2 lines would break the row height. Never a tooltip-only full value on touch.
- **Two-line cells**: line 1 primary text (body), line 2 secondary (small, muted). Both lines start on the same x. The row height is fixed for the whole list (Carbon), so mixed 1-line and 2-line rows do not happen: reserve line 2 in every row.
- **Payer → receiver**: tablet: one cell, payer on line 1, receiver on line 2 with a leading direction icon in a fixed 16 px slot, so both names start on the same x. Desktop: two columns «Платник» and «Отримувач». The project moves to its own column or to the detail.
- **Tablet list vs desktop table**: the tablet list is a 2-line row with a fixed trailing track for the amount; the desktop is a `<table>` with one fact per column. Same data order in both.
- **Spacing scale**: OD-3's 4 / 8 / 12 / 16 / 24 / 32 / 48 is consistent with the Carbon row sizes read (24, 32). The spacing tokens were not read from a primary spacing page in this run.

### What could not be established

- Material 3 lists and Fluent DataGrid _(SPA, not readable)_. Carbon's spacing-scale page was not fetched.

## Q4 — Layout stability ("nothing jumps")

### Short answer

Standard and partly measurable. CLS catches load-time shifts. Shifts right after a tap are excluded from CLS, so tab, filter and button-label stability needs our own geometric test. All the CSS tools are shipped in current Safari, Chrome and Firefox.

### Facts

- **CLS**: "Good CLS values are 0.1 or less. Poor values are greater than 0.2", measured at the 75th percentile. "Layout shifts that occur within 500 milliseconds of user input will have the hadRecentInput flag set, so they can be excluded". https://web.dev/articles/cls
- **Reserve space**: "Always include width and height size attributes on your images and video elements. Alternatively, reserve the required space with CSS aspect-ratio". Late content without reserved space is a main CLS cause. https://web.dev/articles/optimize-cls
- **Fonts**: "To reduce the CLS impact, you can use the size-adjust attributes" to match the fallback font to the web font. https://web.dev/articles/font-best-practices
- **`scrollbar-gutter`** (`auto | stable && both-edges?`), CSS Overflow 3: https://drafts.csswg.org/css-overflow-3/ . MDN: "Classic scrollbars are always placed in a gutter … Overlay scrollbars are placed over the content, not in a gutter". https://developer.mozilla.org/en-US/docs/Web/CSS/scrollbar-gutter
- **Support** (MDN browser-compat-data, `main`): `scrollbar-gutter` Chrome 94, Firefox 97, Safari 18.2; `@font-face size-adjust` Chrome 92, Firefox 92, Safari 17; `font-size-adjust` Chrome 127, Firefox 3, Safari 16.4; `font-variant-numeric: tabular-nums` Chrome 52, Firefox 34, Safari 9.1. iOS Safari mirrors desktop Safari. https://github.com/mdn/browser-compat-data/tree/main/css
- **iOS viewport**: CSS Values 4 defines small viewport units (`sv*`) "assuming any UA interfaces that are dynamically expanded and retracted to be expanded", so content sized in `svh` does not jump when the Safari toolbar shows or hides. https://drafts.csswg.org/css-values-4/
- **Skeletons**: NN/g describes skeleton screens as a wireframe-like visual "that mimics the layout of the page". https://www.nngroup.com/articles/skeleton-screens/

### Applicability to this CRM

- **Skeleton geometry**: the skeleton is the same row component with placeholder content, not a separate drawing. Same tracks, same row height, same line count.
- **Button labels** («Зберегти» → «Зберігаємо…»): put all labels in one `display:grid` cell (`grid-area: 1/1`), with the inactive ones `visibility:hidden`. Width = the longest label in the current locale, with no hard-coded width to break in `en`. A fixed `min-width` is the fallback.
- **Toasts**: `position:fixed` in a reserved layer above the bottom bar and the safe area. A fixed element does not move others. Banners only in a declared slot under the header, with a reserved height or a stated push.
- **Stable header and primary action**: one `ScreenHeader` component; the primary action slot exists even when empty, so the title does not move between screens.
- **Desktop scrollbar**: `scrollbar-gutter: stable` on the scroll container. No effect with macOS / iOS overlay scrollbars, and it does no harm there.
- **Numbers**: `font-variant-numeric: tabular-nums` for amounts, times and counts. Verify the shipped font has the `tnum` OpenType feature, otherwise the property does nothing.
- **iOS PWA**: `min-height: 100svh` instead of `100vh`; `env(safe-area-inset-*)` padding on fixed bars.
- **How to measure**: (1) CLS from `PerformanceObserver('layout-shift')` in E2E on load, target 0, gate 0.1; (2) a Playwright test that records `boundingBox()` of the header, toolbar, first column and primary action in each state (loading, empty, error, loaded, each tab) and asserts equal x / y / width. CLS cannot see these post-input shifts.

### What could not be established

- `env(safe-area-inset-*)` spec text (CSS Environment Variables) was not fetched in this run; it is listed from known practice. Confidence medium.
- iOS on-screen keyboard behaviour in a standalone PWA (viewport resize vs overlay) was not researched from Apple docs.

## Q5 — The record detail screen

### Short answer

The systems and products whose text could be read all use **left-aligned key / value rows**, **actions attached to a fixed place** (header or row), and **side-by-side list and detail** on wide screens. Nothing read here supports a centred hero for an operator tool. The owner's "not on a grid" is right. One caveat: consumer phone banking apps often do centre the amount, so centring is not "wrong" in general. It is wrong for an ops CRM, where the operator compares fields.

### Facts

- **GOV.UK summary list**: "show information as a list of key facts"; uses `<dl>` ("only use it to present information that has a key and at least one value"; "do not use it for tabular data"); each row has a key, a value and optional row actions ("Change"), with visually hidden text so the action makes sense out of context. Missing information: show a link to enter it in the value column. https://design-system.service.gov.uk/components/summary-list/
- **Android canonical layouts (Material)**: list-detail shows both panes on expanded widths; on medium and compact widths, only the list or the detail; back from the detail returns to the list. Supporting pane takes 30% at expanded width. https://developer.android.com/design/ui/mobile/guides/layout-and-content/canonical-layouts (summary via search; the page body is mostly script-rendered)
- **Linear**: the assignee is set "in the properties sidebar" of the open issue; properties capture state, urgency, category, dependencies, size and due date. https://linear.app/docs/assigning-issues , https://linear.app/docs/issue-property
- **Stripe**: clicking a payment opens its payment details page; a Stripe resource page describes a time-stamped timeline (created, authorised, captured, refunded, disputed, paid out). https://docs.stripe.com/dashboard/basics , https://stripe.com/en-gi/resources/more/how-to-track-payments-in-real-time-and-resolve-issues-faster
- **Ramp**: the user "click[s] into the transaction" to upload a receipt or add a memo; actions live on the transaction itself. https://support.ramp.com/hc/en-us/articles/360042588454-Submitting-Receipts-Memos . **Rho** (a comparable business bank): the Transaction Details window opens on the right side, with notes, receipts and split. https://www.rho.co/hc/understanding-transaction-details

### Applicability to this CRM (the detail pattern)

1. **Header row** (shared `ScreenHeader`): back, type label («Витрата»), title. Primary action («Розрахувати») at the right on tablet and desktop.
2. **Summary line**, left-aligned: amount in a large tabular figure with the currency, and the status lozenge in its own slot on the same line. Period and date as one secondary line below.
3. **Grouped key / value sections** as `<dl>`, with a fixed key track (for example 160 px on tablet and desktop) so every value starts on one x:
   - Сторони: платник, отримувач (links to their records);
   - Гроші: сума, валюта, частини виплати;
   - Контекст: проєкт, період, тип;
   - Аудит: створив, дата створення.
4. **History / timeline** last (Stripe), when the record has events (parts of salary paid, settle).
5. **Actions**:
   - Phone: a sticky bottom action bar (safe-area padded) with the primary action and an overflow for secondary actions. Not two large equal buttons in the flow.
   - Row-specific edits (for example "add part of salary") sit with their section, as a GOV.UK row action.
6. **Phone**: label above value (stacked), same left line.
7. **Tablet / desktop**: list-detail. On desktop the detail is a right pane next to the list (Android canonical, Rho), or a full page with a right properties column (Linear). Tablet: a full page or a pane by width.
8. **Empty values**: «Не вказано» in muted text, or a link that adds the value when the user may add it (GOV.UK missing information).

### What could not be established

- The actual visual layout of Stripe, Mercury, Ramp, Brex, Wise and Revolut Business detail screens: their apps need a login, and their help pages describe behaviour, not layout. Mercury and Brex had no layout page. Confidence medium for the "left-aligned key / value" pattern in finance products.
- Apple HIG (layout, split views) and Material 3 list-detail pages _(SPA, not readable)_.
- That centred amounts are common in consumer phone banking (Apple Wallet, Revolut, Monzo) is a hypothesis, not checked from a primary source here.
- "Pill buttons look AI-made" has no source. Material 3's common buttons are, to our knowledge, fully rounded by default (not verified from the SPA page in this run), so this part of OD-5 is taste, not evidence. The owner may keep it as house style.
