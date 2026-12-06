# Screen: Admin layout (CRM redesign v2, Task 3.1)

> Per-screen artifact (CRM redesign v2). Coder-ready spec on foundation v2 (`docs/design/foundation.md`,
> `docs/design/screens/_foundation/shell-v2.md`, `primitives-v2.md`). Headless agents rely only on this
> file and `assets/`. Frames: `assets/admin-layout/*.png`, rendered by `assets/src/render.mjs`.

| Field              | Value                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------- |
| Screen             | `admin-layout`                                                                              |
| Route / trigger    | `/admin/*` (`apps/web/app/routes/_authenticated/admin/route.tsx`, `admin/index.tsx`)        |
| Roles              | `ADMIN` only (`route.tsx` redirects every other role to `/` with a toast); `MANAGER` deny   |
| Plan task          | Task 3.1: phone list or segmented scroller; desktop tabs; every admin child route reachable |
| Status             | `captured`                                                                                  |
| Last synced commit | `d8aafcb7e` (`origin/main`)                                                                 |

## Assumptions

A1 decisions taken by the designer (reversible within one PR), recorded for the PR body:

- A1-1. Phone: `/admin` is a **hub list** (the «Адмін» tab root), not a redirect. Each row pushes the child
  route as a stack screen with a back button. A segmented scroller was rejected: six sections, two of them
  long («Умови використання», «Інтеграції»), do not fit one 320 px strip without hiding the active one.
- A1-2. Tablet and desktop keep today's redirect `/admin` → `/admin/contracts` and draw the sections as a
  **text-only underline strip** under the page header. Icons are dropped from the strip: with icons the six
  labels overflow 688 px (tablet pane) and 776 px (1024 desktop main), and the active section scrolls out of
  view. Text only, the strip fits from 640 px up with no horizontal scroll.
- A1-3. The page header title is «Адмін» on every admin route (the h1); the child page names itself with an
  h2 under the strip. The strip and the header never move between sections (asserted, §9).
- A1-4. Section order and route keys stay exactly as `ADMIN_TABS` today (`contracts`, `tos`, `wallet`,
  `login-as`, `integrations`, `sources`). The phone hub groups them under two section headers,
  «Документи» and «Налаштування»; the strip shows them flat in the same order.
- A1-5. The hidden `data-testid="admin-templates-tab-*"` links stay: the strip's `<a>` elements carry those
  test ids directly, so the duplicate `sr-only` block can go (the E2E selectors keep working).

## 1. Current (from the code)

### 1.1 Blocks

- `admin/route.tsx`: `PageHeader` wrapping a horizontally scrolling `AnimatedTabs` pill strip
  (`role="navigation"`, `aria-label` «Розділи адміністратора»), then a scrolling `Outlet` (`px-6 pt-4 pb-6`).
  One layout on every class: no phone variant, the pill strip scrolls sideways on a phone.
- Six tabs: «Контракти», «Умови використання», «Компанія» (route `wallet`), «Увійти як», «Інтеграції»,
  «Джерела» (`aria-label` «Джерела вакансій»). Active tab = first whose `/admin/<value>` prefixes the path.
- `admin/index.tsx`: `beforeLoad` redirects `/admin` → `/admin/contracts`.
- An `sr-only` block repeats the six tabs as plain links for E2E (`admin-templates-tab-*`).
- No dual-mount pairs in `route.tsx` (`grep -nE "hidden (sm|md|lg):…"` finds none).

### 1.2 Child routes (all must stay reachable)

| Route                      | File                     | Owner task (redesign)  |
| -------------------------- | ------------------------ | ---------------------- |
| `/admin/contracts`         | `contracts.index.tsx`    | Task 3.2               |
| `/admin/contracts/$role`   | `contracts.$role.tsx`    | Task 3.2               |
| `/admin/tos`               | `tos.index.tsx`          | Task 3.5               |
| `/admin/tos/new`           | `tos.new.tsx`            | Task 3.5               |
| `/admin/wallet`            | `wallet.index.tsx`       | Task 7.1 (legacy here) |
| `/admin/login-as`          | `login-as.tsx`           | Task 7.2 (legacy here) |
| `/admin/integrations`      | `integrations.index.tsx` | Task 7.1 (legacy here) |
| `/admin/sources`           | `sources.index.tsx`      | Task 7.3 (legacy here) |
| `/admin/sources/$sourceId` | `sources.$sourceId.tsx`  | Task 7.3 (legacy here) |

### 1.3 RBAC

`route.tsx` renders nothing and navigates to `/` with the toast «Розділ доступний лише для ролі «Адмін»»
for any role but `ADMIN`; unauthenticated users go to `/login`. The shell (`nav.mjs`) shows «Адмін» only to
`ADMIN` (tab slot 4 on the phone, «Система» group on desktop). This screen changes none of it. A future
`MANAGER` scope (#1530) would need a per-section filter on the hub and the strip; none is drawn.

## 2. Design direction

A quiet settings surface. The phone uses the foundation grouped list (ListRow, two lines, chevron), the
wide classes a flat underline strip: the admin's attention is on the child page, not on the navigation.

## 3. Layout per class

### 3.1 Phone (< 640): `hub-320`, `hub-375`, `section-*`, `detail-*`

- `/admin` = tab root: foundation top bar (bell), large title «Адмін» (h1), two grouped lists. Row: 36 px
  lead icon tile, title 16/22 medium, subtitle 13/18 muted, chevron; min height 64 px; whole row is the link.
- A section is a pushed stack screen: top bar with back (44 px) and the centred title = the section name
  (h1). The tab bar stays with «Адмін» active. The child page renders below the bar at full width.
- A nested detail (`/admin/sources/$sourceId`) pushes one more level; the bar title is the source name.

### 3.2 Tablet (640–1023): `*-768`

Rail + one pane. Pane header «Адмін» (h1, 56 px), then the strip: six text links, 48 px tall (touch),
active = `aria-current="page"`, fg colour, 600 weight, 2 px primary underline. Then the child page (h2 + body).

### 3.3 Desktop (≥ 1024): `*-1024`, `*-1440`

Sidebar («Адмін» active) + header breadcrumb «Система › Адмін» (h1) + the strip (40 px links, 16 px side
padding) + the child page in the content column (`max-width: 1320px` at ≥ 1440). A nested detail adds a
back link above its h2 («‹ Джерела», 32 px tall desktop, 44 px touch).

## 4. Behaviour

- Strip links are real `<a href>` (middle-click, open in new tab); the active one has `aria-current="page"`.
- Strip active rule unchanged: prefix match, so `/admin/contracts/senior` keeps «Контракти» active.
- Phone back returns to the hub (or to the list for a detail); the hub keeps its scroll position.
- The legacy child pages draw inside the outlet unchanged; their own horizontal scroll stays inside them,
  never on the page (no page overflow at 320, asserted).

## 5. States (matrix)

The layout has no data of its own. Loading, empty and error belong to each child page (drawn in their own
specs, Tasks 3.2 and 3.5; Wave 7 for the rest). While a child route chunk loads, the outlet shows the child's
skeleton; the header and the strip are already in place and do not move.

## 6. Role variants

`ADMIN` only. Other roles never see this layout (redirect + toast, unchanged). No `MANAGER` variant drawn.

## 7. Accessibility

- Strip: `<nav aria-label="Розділи адміністратора">` with links (not `role="tablist"`: each item is a route).
- Hub: `<nav>` with the same label; each group has an h2 section header.
- Targets: strip links 48 px (touch) and 40 px (desktop); hub rows 64 px; back 44 px.
- Focus: on route change, focus moves to the child h2 (wide) or the bar h1 (phone).

## 8. Strings (`uk` / `en`)

| Key               | uk                             | en                          |
| ----------------- | ------------------------------ | --------------------------- |
| `title`           | Адмін                          | Admin                       |
| `navLabel`        | Розділи адміністратора         | Admin sections              |
| `grpDocs`         | Документи                      | Documents                   |
| `grpSettings`     | Налаштування                   | Settings                    |
| `tabContracts`    | Контракти                      | Contracts                   |
| `tabTos`          | Умови використання             | Terms of use                |
| `tabCompany`      | Компанія                       | Company                     |
| `tabLoginAs`      | Увійти як                      | Log in as                   |
| `tabIntegrations` | Інтеграції                     | Integrations                |
| `tabSources`      | Джерела                        | Sources                     |
| `subContracts`    | Шаблони договорів за ролями    | Contract templates by role  |
| `subTos`          | Версії та публікація           | Versions and publishing     |
| `subCompany`      | Гаманець і реквізити           | Wallet and company details  |
| `subLoginAs`      | Перегляд CRM очима користувача | See the CRM as another user |
| `subIntegrations` | Підключені сервіси             | Connected services          |
| `subSources`      | Джерела вакансій               | Job sources                 |

## 9. Frame index and checks

20 frames: `hub`, `section` (Увійти як), `integrations`, `detail` (`/admin/sources/$sourceId`), each at
320 / 375 / 768 / 1024 / 1440. Run from `assets/src/`:
`PLAYWRIGHT_MODULE=<playwright index.mjs> LUCIDE_ICONS_DIR=<lucide icons dir> node render.mjs`.
Checks: `measure` (no page overflow, off-grid rows, target sizes, centred phone title, no wrapped control),
`contrast` (WCAG AA over every mapped string and fixture), `strings` (every key has its row above; no «·»,
«—», «…» anywhere on the page), `asserts` (one h1; the title bar and the strip `[data-atabs]` keep one box
per width across all frames).

## 10. Open points (owner: money / RBAC / data)

None. The layout changes navigation only; RBAC and the child pages are unchanged.

## 11. For the coder

- Phone: `/admin` index renders the hub below `sm`; at `sm` and up it keeps the redirect to contracts.
  One route file, one component per class (no dual mount of the strip and the hub on one class).
- Replace `AnimatedTabs` with a plain link strip (foundation tokens; no pill animation); keep the test ids.
- E2E (plan AC): visit each route in §1.2 at 375 and 1440 and assert the strip or the stack bar.
