# Screen: System states (CRM redesign v2, Task 8.2)

> Per-screen artifact (CRM redesign v2). Coder-ready spec on foundation v2 (`docs/design/foundation.md`,
> `docs/design/screens/_foundation/shell-v2.md`, `primitives-v2.md`). Headless agents rely only on this file
> and `assets/`. Frames: `assets/system/*.png`, rendered by `assets/src/render.mjs`.

| Field     | Value                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------- |
| Screen    | `system`                                                                                                |
| Files     | `components/not-found.tsx`, `lib/telemetry/ErrorBoundary.tsx`, route error components (new, see §1)     |
| Roles     | everyone; inside the shell for a signed-in user, outside it on public routes and for the crash boundary |
| Plan task | Task 8.2: 404, error boundaries, empty states                                                           |

## Assumptions

- A1: no screen shows an error message, a stack trace, an event id or a code beyond «404». Legacy shows none
  in `NotFound` and `TelemetryErrorBoundary`; the TanStack default error component (used today for route
  errors, because no route sets `errorComponent`) can reveal the message behind «Show Error», and the new
  route error component drops that.
- A1: the route error component reports through the same funnel as the boundary
  (`sanitizeErrorForReport` + `reportClientError`), so the copy «Ми вже знаємо про неї» stays true.
- A1: one state block for every page-level state (icon, optional eyebrow, title, text, actions), left-aligned
  in the content column. No centred hero, no giant «404» numeral (owner rule: no template look).
- A1: the example list for the shared states is «Користувачі» with invented people; each screen spec owns its
  own copy for these states (Documents, Stats already do). This file fixes the pattern.

## 1. Current (from the code)

| Surface                | Today                                                                                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 404                    | `NotFound` via `defaultNotFoundComponent` (`router.tsx`): centred compass tile, big «404», title, text, «На головну» (`data-testid="not-found-home-link"`), `min-h-screen` |
| Crash                  | `TelemetryErrorBoundary` wraps the app (`TelemetryProvider`): title, text, «Оновити сторінку» (`window.location.reload()`)                                                 |
| Route errors           | no `errorComponent` / `defaultErrorComponent`: TanStack's default                                                                                                          |
| Empty / error in lists | per screen, no shared block                                                                                                                                                |

## 2. Where each one renders

| State          | In the shell (signed in)                                                                                                    | Outside the shell                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 404            | `not-found-shell`: an unknown path under the authenticated layout; shell title = «Сторінку не знайдено», no nav item active | `not-found-public`: an unknown path outside it (signed out, or above the layout) |
| Route error    | `route-error-shell`: a loader or render error in a page; the shell stays usable                                             | `route-error-public`: an error in a public route                                 |
| Crash          | not possible: the boundary sits above the shell                                                                             | `crash`: the whole app failed; brand column, «Оновити сторінку»                  |
| Empty          | `empty`                                                                                                                     | n/a                                                                              |
| Filtered empty | `filtered-empty`: «Скинути фільтри»                                                                                         | n/a                                                                              |
| Load error     | `load-error`: «Повторити» re-runs the read query only                                                                       | n/a                                                                              |
| Offline        | `offline`: a status banner over the cached list                                                                             | n/a                                                                              |

Outside the shell the layout is the login page's column (brand row, then the block), so public pages look like
one family.

## 3. Layout per class

- Phone (`*-320`, `*-375`): in the shell, the large title is the state title (404, route error) or the page title
  (list states); the block sits 8 px under it with 16 px gutters. Tab bar stays; no FAB on error pages.
- Tablet (`*-768`): rail + pane; pane title as on the phone; 640 px content column.
- Desktop (`*-1024`, `*-1440`): sidebar + header; the crumb carries the page title, or the state title for
  404 and route errors; the block starts 64 px under the header (list states 20 px, under the toolbar).
- Buttons: 44 px on touch classes, 36 px on desktop. Primary for the one way out (home, try again, reload),
  secondary for the second.

## 4. Actions (no new behaviour)

| Action              | Does                                                             |
| ------------------- | ---------------------------------------------------------------- |
| «На головну»        | link to `/` (as today); a signed-out user then lands on `/login` |
| «Спробувати ще раз» | `router.invalidate()` / the route's `reset`, same page           |
| «Оновити сторінку»  | `window.location.reload()` (as today)                            |
| «Повторити»         | `refetch()` of the failed query                                  |
| «Скинути фільтри»   | clears the screen's search and filters                           |

## 5. Accessibility

- One `h1` per frame: the shell title, or the block title outside the shell. Errors use `role="alert"`, the
  offline banner `role="status"`.
- Focus moves to the `h1` on a route error and on 404, so a screen reader hears the state.
- Contrast ≥ 4.5:1 (checked, §8). Icons are decorative.

## 6. MANAGER

No variant: the shell for MANAGER is not drawn until its scope PRs land. These blocks need no change for it.

## 7. Strings (`uk` / `en`)

| Key            | uk                                                                                | en                                                                              |
| -------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `product`      | Cheeky Cheese CRM                                                                 | Cheeky Cheese CRM                                                               |
| `nfEyebrow`    | Помилка 404                                                                       | Error 404                                                                       |
| `nfTitle`      | Сторінку не знайдено                                                              | Page not found                                                                  |
| `nfText`       | Можливо, посилання застаріло або сторінку перемістили.                            | The link may be out of date, or the page has moved.                             |
| `home`         | На головну                                                                        | Go to home                                                                      |
| `reTitle`      | Не вдалося відкрити сторінку                                                      | Could not open the page                                                         |
| `reText`       | Сталася непередбачена помилка. Ми вже знаємо про неї. Спробуйте ще раз.           | An unexpected error happened. We already know about it. Try again.              |
| `tryAgain`     | Спробувати ще раз                                                                 | Try again                                                                       |
| `crashTitle`   | Щось пішло не так                                                                 | Something went wrong                                                            |
| `crashText`    | Сталася непередбачена помилка. Ми вже знаємо про неї. Спробуйте оновити сторінку. | An unexpected error happened. We already know about it. Try reloading the page. |
| `reload`       | Оновити сторінку                                                                  | Reload page                                                                     |
| `exTitle`      | Користувачі                                                                       | Users                                                                           |
| `exSearch`     | Пошук за ім’ям                                                                    | Search by name                                                                  |
| `emptyTitle`   | Ще нікого немає                                                                   | Nobody here yet                                                                 |
| `emptyText`    | Тут з’являться люди, щойно адміністратор їх додасть.                              | People appear here once an administrator adds them.                             |
| `noMatchTitle` | Нічого не знайдено                                                                | Nothing found                                                                   |
| `noMatchText`  | Змініть пошук або скиньте фільтри.                                                | Change the search or reset the filters.                                         |
| `reset`        | Скинути фільтри                                                                   | Reset filters                                                                   |
| `loadTitle`    | Не вдалося завантажити дані                                                       | Could not load the data                                                         |
| `loadText`     | Сервер не відповів. Нічого не змінено. Спробуйте ще раз.                          | The server did not respond. Nothing changed. Try again.                         |
| `retry`        | Повторити                                                                         | Retry                                                                           |
| `offline`      | Немає з’єднання. Показано останні завантажені дані.                               | No connection. Showing the data loaded last.                                    |
| `notif`        | Сповіщення, 2 нові                                                                | Notifications, 2 new                                                            |

## 8. Frame index and checks

`assets/system/<base>-<width>.png`, bases from §2, widths 320, 375, 768, 1024, 1440: 45 frames. Checks run by
`node assets/src/render.mjs` (`measure`, `contrast`, `strings`, `asserts`).

## 9. Open points (owner)

None: no money, RBAC or data decision is involved.

## 10. For the coder

- Set `defaultErrorComponent` in `router.tsx` to the new route error component; keep
  `defaultNotFoundComponent: NotFound`. Drop `min-h-screen` from `NotFound` inside the shell; the public
  variant gets the login column.
- Keep `data-testid="not-found-home-link"`.
- Build the block once (`StateBlock`: icon, eyebrow, title, text, actions) and reuse it in screen specs.
