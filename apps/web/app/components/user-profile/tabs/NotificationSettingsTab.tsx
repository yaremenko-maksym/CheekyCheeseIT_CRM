/**
 * NotificationSettingsTab — «Сповіщення» on the SELF profile
 * (`docs/design/notification-settings.md`, `docs/design/screens/profiles/profiles.md`).
 *
 * One list for every width: the notification types in groups, each with a `Switch` for the letter,
 * wired to `GET/PUT /notifications/preferences`. In the app a notification always comes, which the
 * line above the list says once. `locked` rows (the three action-required types) show the switch
 * fixed ON and non-interactive.
 */
import { AlertTriangle } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import type { I18n } from '@lingui/core'
import {
  ACTION_REQUIRED_NOTIFICATION_TYPES,
  ADMIN_NOTIFICATION_TYPES,
  API_ERROR_MESSAGES,
  INFORMING_NOTIFICATION_TYPES,
  CONFIGURABLE_NOTIFICATION_TYPES,
  NOTIFICATION_TITLE_MESSAGES,
  renderMessage,
  type NewNotificationType,
  type Notification,
} from '@crm/shared'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/context/auth'
import { RecordList, RecordSection } from '../RecordSection'
import { cn } from '@/lib/utils'
import { i18n } from '@/lib/i18n'
import { TypeIcon } from '@/lib/notification-type-icon'
import {
  useNotificationPreferences,
  useUpdateNotificationPreference,
} from '@/hooks/use-notification-preferences'

// ---------------------------------------------------------------------------
// Grouping (design spec §2) — computed on the client; the backend sends all
// ten types for any role, the client decides which groups are visible.
// ---------------------------------------------------------------------------

export interface PreferenceRow {
  type: string
  emailEnabled: boolean
  locked: boolean
}

export interface PreferenceGroup {
  key: string
  /** null for the trailing "unknown type" bucket — no group header rendered. */
  title: string | null
  rows: PreferenceRow[]
}

const KNOWN_TYPES = new Set<string>(CONFIGURABLE_NOTIFICATION_TYPES as readonly string[])
const ACTION_REQUIRED_SET = new Set<string>(ACTION_REQUIRED_NOTIFICATION_TYPES as readonly string[])
const ADMIN_SET = new Set<string>(ADMIN_NOTIFICATION_TYPES as readonly string[])
const INFORMING_SET = new Set<string>(INFORMING_NOTIFICATION_TYPES as readonly string[])

// task-i18n-stage3b (Task 1), Step 3 — group titles/row copy resolved via
// the shared `i18n` singleton directly (`@/lib/i18n`), not `useLingui()`:
// `groupPreferences`/`rowTitle`/`rowExplanation` are plain functions with a
// pure-function test seam (`NotificationSettingsTab.grouping.test.ts`,
// `codebase-design`), not components — a hook cannot be called there.
const ACTION_REQUIRED_TITLE = msg`Потребують відповіді`
const MONEY_TITLE = msg`Гроші`
const TEAM_TITLE = msg`Команда та проєкти`
const ADMIN_GROUP_TITLE = msg`Ваші пропозиції`

/**
 * Predicate by TYPE NAME, not array index (design spec §2 rationale) — stays
 * correct if the registry ever reorders or inserts an eleventh informing
 * type between the two transaction types.
 *
 * Exported (with the rest of this section) so the grouping contract has a
 * pure-function seam to test directly — `NotificationSettingsTab.grouping.
 * test.ts` — instead of re-deriving every combination through full DOM
 * renders (`codebase-design`: the interface IS the test surface).
 */
export function isMoneyType(type: string): boolean {
  return type.startsWith('TRANSACTION_')
}

export function groupPreferences(
  items: readonly PreferenceRow[],
  canSeeAdminGroup: boolean,
): PreferenceGroup[] {
  const actionRequired = items.filter((i) => ACTION_REQUIRED_SET.has(i.type))
  const money = items.filter((i) => INFORMING_SET.has(i.type) && isMoneyType(i.type))
  const team = items.filter((i) => INFORMING_SET.has(i.type) && !isMoneyType(i.type))
  const admin = items.filter((i) => ADMIN_SET.has(i.type))
  const unknown = items.filter((i) => !KNOWN_TYPES.has(i.type))

  const groups: PreferenceGroup[] = [
    { key: 'action-required', title: i18n._(ACTION_REQUIRED_TITLE), rows: actionRequired },
    { key: 'money', title: i18n._(MONEY_TITLE), rows: money },
    { key: 'team', title: i18n._(TEAM_TITLE), rows: team },
  ]
  // SR-M-3 (security-review, fix-round 2, PR #675): the actual RECIPIENT of
  // APPROVAL_CONFIRMED/APPROVAL_REJECTED is not "the admin" — it's whoever
  // PROPOSED the project (`proposedByUserId`, `approvals.service.ts`), and
  // creating a project is allowed for BOTH ADMIN and HR (`projects.service.
  // ts`). Gating this group on `role === 'ADMIN'` alone (circle 1) hid the
  // one row an HR proposer would need to turn these emails off. Composition
  // still comes from the backend (it may send the admin-only types to any
  // role by mistake) — the UI is the second, independent line of defense
  // and never renders the group for a role outside {ADMIN, HR}
  // regardless (SR-L-6, fix-round 4: the set widened again after SR-M-4
  // below — this comment now matches `CAN_SEE_ADMIN_GROUP_ROLES`, the
  // single source of truth for who sees this group).
  // COPY-L-5 (copy-review, fix-round 3, PR #675): "Решения по вашим
  // предложениям" (29 characters, uppercase + tracking-wide) measured on the
  // live 320px stand under ADMIN — wraps to two lines (boundingBox height
  // 48px / lineHeight 16px = 2 lines, screenshot `admin320-r3-group.png`).
  // Renamed to "Ваши предложения" (16 characters — fits one line, matching
  // the neighboring "Деньги"/"Команда и проекты" headers); the missing half
  // of the meaning ("decisions ON them") is already carried by the row
  // titles themselves ("Предложение принято"/"Предложение отклонено").
  if (canSeeAdminGroup) {
    groups.push({ key: 'admin', title: i18n._(ADMIN_GROUP_TITLE), rows: admin })
  }
  // Pushed unconditionally (no `unknown.length > 0` guard) — the trailing
  // filter below already drops any empty group, admin included when
  // `canSeeAdminGroup` is true but the backend sent no admin-only types. A
  // separate length check here would just be the same predicate spelled
  // twice.
  groups.push({ key: 'unknown', title: null, rows: unknown })
  return groups.filter((g) => g.rows.length > 0)
}

// COPY-L-1 (copy-review, fix-round 2, PR #675): the old wording ("ожидайте
// обновления интерфейса") asked the reader to WAIT for something, though
// there is nothing to wait for and nothing to do — it is a fact about the
// system, not an instruction. Restated as a fact.
// COPY-L-4 (copy-review, fix-round 3, PR #675): "Новый тип уведомления" here
// repeated the same two words the ROW LABEL just switched to below
// (`rowTitle` → "Новый тип") — two adjacent lines both opening with
// "новый тип уведомления" said the same thing twice before the sentence
// got to what actually differs (that the setting isn't here yet). Trimmed
// to the one new fact.
// COPY-L-6 (copy-review, fix-round 4, PR #675): after COPY-L-4 dropped
// "уведомления", the only noun left in the sentence was "обновление" with
// no stated agent — and "после обновления" alone reads, in this product,
// as "reload the page" (the label "Новый тип" carries the type context
// now, not this sentence). One word back ("приложения") names what is
// actually being waited on without reintroducing the "уведомления" repeat
// COPY-L-4 removed.
const UNKNOWN_TYPE_EXPLANATION = msg`Налаштування з’явиться після оновлення застосунку`
const LOCKED_EXPLANATION = msg`Листи про запити на підтвердження та підпис вимкнути не можна, інакше процес зупиниться`

/**
 * Бэклог 205. Тот же текст, что отдаёт сервер в 403 на `PUT
 * /notifications/preferences` (`API_ERROR_MESSAGES.NOTIFICATION_PREFERENCES_IMPERSONATION`,
 * шаблон G task-i18n-stage3b) — не переизложение своими словами: расхождение
 * формулировок между кнопкой, которая ничего не делает, и причиной, которую
 * видит только сеть, читалось бы как два разных объяснения одного отказа.
 * Резолвится через `i18n._()` внутри компонента.
 */
/** Один баннер на весь таб — id, на который ссылаются все десять `aria-describedby`. */
const IMPERSONATION_EXPLANATION_ID = 'notification-pref-explain-impersonating'

// COPY-H-1 (copy-review, fix-round 2, PR #675): an unrecognised `type` used
// to fall back to the RAW enum value (`PAYOUT_SOMETHING_NEW`) rendered as
// visible text — an English, underscored machine identifier shown to a
// Russian-speaking employee (`russian-language.md`), and a SECOND name for
// whatever this type eventually becomes (the popup's own unknown-type
// fallback already prints a human title from the notification's own
// `title` field, not the raw type — see `renderNotification` in
// `notifications-bell.tsx`). The raw value is still available where it
// belongs — `data-testid` (below) and the row's `title` attribute
// (`PreferenceItem`) — just not as the visible label.
// task-i18n-stage3b (Task 1) — merged with #714 (Task 6, canon
// `NOTIFICATION_TITLE_MESSAGES`), now in `origin/main`: known-type titles
// render from the canon registry via `renderMessage()` below. Only the
// unknown-type fallback — not part of that registry — stays this
// component's own translation (UX-L-1, design-review #714: #714 left that
// fallback as a raw `'Новый тип'` literal; localized here via `NEW_TYPE_LABEL`).
const NEW_TYPE_LABEL = msg`Новий тип сповіщень`
const EMAIL_ARIA_PREFIX = msg`Листи:`
const ERROR_STATE_TEXT = msg`Не вдалося завантажити налаштування`
const RETRY_LABEL = msg`Повторити`
const SUBTITLE_IMPERSONATING = msg`Листи, які отримує співробітник. У застосунку сповіщення приходять завжди`
const SUBTITLE_NORMAL = msg`Оберіть, які листи отримувати. У застосунку сповіщення приходять завжди`

//
// COPY-H-1 (copy-review круг 1, PR #714): this tab used to read the LEGACY
// `NOTIFICATION_TITLES` record — ten Russian strings, unmigrated — and the
// three frozen types this PR registers write Ukrainian directly into that
// same record (see its doc comment), so an `en` viewer saw Russian AND
// Ukrainian mixed in one list with no English row at all. Reading the CANON
// `NOTIFICATION_TITLE_MESSAGES` on the VIEWER's locale (same source the bell
// popup renders from) makes all thirteen rows agree with the popup on both
// languages instead. `i18n` is the caller's own activated instance
// (`useLingui()`) — never `createI18n()` here (SR-H-1: that call requires
// `require()`, unavailable in the browser).
//
// SPEC-H-2 (fix-round 2, PR #714): this used to inline the same
// `message === undefined ? undefined : { message }` narrowing as the
// registry's own `renderMessage()` helper — a duplicate of a branch no real
// descriptor can ever take (every `NOTIFICATION_TITLE_MESSAGES` entry is a
// literal `{ id, message }`), so `Mutation Gate (@crm/web)` had nothing to
// kill it with and 4 mutants survived. `renderMessage()` is now exported
// from the registry and reused here instead of re-suppressing the same
// dead branch a second time in this package.
export function rowTitle(row: PreferenceRow, i18n: I18n): string {
  if (!KNOWN_TYPES.has(row.type)) return i18n._(NEW_TYPE_LABEL)
  const descriptor = NOTIFICATION_TITLE_MESSAGES[row.type as NewNotificationType]
  return renderMessage(i18n, descriptor)
}

export function rowExplanation(row: PreferenceRow): string | null {
  if (row.locked) return i18n._(LOCKED_EXPLANATION)
  if (!KNOWN_TYPES.has(row.type)) return i18n._(UNKNOWN_TYPE_EXPLANATION)
  return null
}

const LOCKED_EXPLANATION_ID = 'notification-pref-explain-locked'

/**
 * COPY-M-2: the three `locked` rows share one sentence, said once under their group's heading, and
 * every one of their switches is described by it. An unknown type explains itself in its own row.
 */
export function rowExplanationId(row: PreferenceRow): string | undefined {
  if (row.locked) return LOCKED_EXPLANATION_ID
  if (!KNOWN_TYPES.has(row.type)) return `notification-pref-explain-${row.type}`
  return undefined
}

/** Locked rows AND unknown-type rows never accept a click — see §7/§9. */
export function isRowInteractive(row: PreferenceRow): boolean {
  return !row.locked && KNOWN_TYPES.has(row.type)
}

/** Locked rows are forced ON regardless of what the server sent (§6.3). */
export function rowChecked(row: PreferenceRow): boolean {
  return row.locked ? true : row.emailEnabled
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

function PreferenceSwitch({
  row,
  onToggle,
  impersonating,
}: {
  row: PreferenceRow
  onToggle: (type: string, next: boolean) => void
  /** Бэклог 205 — под «войти как» ни одна строка не принимает клик. */
  impersonating: boolean
}) {
  const { i18n } = useLingui()
  const interactive = isRowInteractive(row) && !impersonating
  // Имперсонация перебивает свою собственную причину (locked/unknown-type):
  // пока сотрудник просматривается через «войти как», объяснение ОДНО на
  // все десять строк — то, почему клик не работает СЕЙЧАС, а не то, почему
  // он не работал бы в обычной сессии.
  const explanationId = impersonating ? IMPERSONATION_EXPLANATION_ID : rowExplanationId(row)
  // `exactOptionalPropertyTypes` rejects `onCheckedChange={undefined}` (Radix's
  // prop is typed as a plain function, not `fn | undefined`) — so the locked/
  // unknown-type case omits the prop entirely via conditional spread instead
  // of assigning `undefined` to it (§9: no handler at all keeps `checked`
  // pinned by the `checked` prop above without ever calling the mutation).
  const interactiveProps = interactive
    ? { onCheckedChange: (next: boolean) => onToggle(row.type, next) }
    : {}
  return (
    <Switch
      data-testid={`notification-switch-${row.type}`}
      checked={rowChecked(row)}
      // COPY-L-2: the channel first, then the row it belongs to.
      aria-label={`${i18n._(EMAIL_ARIA_PREFIX)} ${rowTitle(row, i18n)}`}
      aria-disabled={!interactive}
      aria-describedby={explanationId}
      className={cn(
        // The target is at least 44x44 below 1024 px while the visible track keeps its size: the
        // padding grows the button's own box, and the paint stays in the content box.
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        'max-lg:box-content max-lg:bg-clip-content max-lg:bg-origin-content max-lg:px-1 max-lg:py-3',
        !interactive && 'cursor-not-allowed opacity-60',
      )}
      {...interactiveProps}
    />
  )
}

function PreferenceItem({
  row,
  onToggle,
  impersonating,
}: {
  row: PreferenceRow
  onToggle: (type: string, next: boolean) => void
  impersonating: boolean
}) {
  const { i18n } = useLingui()
  const known = KNOWN_TYPES.has(row.type)
  // The locked rows are explained once, under the heading of their group.
  const explanation = row.locked ? null : rowExplanation(row)
  return (
    <li
      className="flex min-h-[58px] items-center gap-3 px-4 py-2"
      data-testid={`notification-row-${row.type}`}
    >
      <span className="shrink-0">
        <TypeIcon type={row.type as Notification['type']} />
      </span>
      <div className="min-w-0 flex-1 text-[15px] leading-5 [overflow-wrap:anywhere]">
        {/* COPY-H-1: the raw type of an unknown row is a tooltip for debugging, never the label. */}
        <p title={known ? undefined : row.type}>{rowTitle(row, i18n)}</p>
        {explanation && (
          <p id={rowExplanationId(row)} className="text-[13px] text-muted-foreground">
            {explanation}
          </p>
        )}
      </div>
      <PreferenceSwitch row={row} onToggle={onToggle} impersonating={impersonating} />
    </li>
  )
}

function PreferenceGroupSection({
  group,
  onToggle,
  impersonating,
}: {
  group: PreferenceGroup
  onToggle: (type: string, next: boolean) => void
  impersonating: boolean
}) {
  const { i18n } = useLingui()
  const list = (
    <RecordList>
      {group.rows.map((row) => (
        <PreferenceItem
          key={row.type}
          row={row}
          onToggle={onToggle}
          impersonating={impersonating}
        />
      ))}
    </RecordList>
  )
  if (group.title === null) return list
  return (
    <RecordSection title={group.title} testId={`notification-group-${group.key}`}>
      {group.key === 'action-required' && !impersonating && (
        <p id={LOCKED_EXPLANATION_ID} className="mb-3 text-[13px] text-muted-foreground">
          {i18n._(LOCKED_EXPLANATION)}
        </p>
      )}
      {list}
    </RecordSection>
  )
}

// ---------------------------------------------------------------------------
// Loading / error states (design spec §6.1/§7)
// ---------------------------------------------------------------------------

const SKELETON_ROW_COUNT = CONFIGURABLE_NOTIFICATION_TYPES.length

function LoadingState() {
  return (
    <div data-testid="notification-settings-loading">
      <RecordList>
        {Array.from({ length: SKELETON_ROW_COUNT }, (_, at) => (
          <li key={at} className="flex min-h-[58px] items-center px-4">
            <Skeleton className="h-5 w-full" />
          </li>
        ))}
      </RecordList>
    </div>
  )
}

function ErrorState({ onRetry }: { onRetry: () => void }) {
  return (
    <div
      className="flex flex-col items-center gap-3 px-6 py-10 text-center"
      data-testid="notification-settings-error"
    >
      <AlertTriangle className="h-8 w-8 text-destructive/60" />
      {/* COPY-L-3: "уведомлений" repeated the name of the tab this text sits
          under — dropped, not a meaning change. */}
      <p className="text-sm text-muted-foreground">{i18n._(ERROR_STATE_TEXT)}</p>
      <Button size="sm" variant="outline" className="pointer-coarse:min-h-11" onClick={onRetry}>
        {i18n._(RETRY_LABEL)}
      </Button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Root
// ---------------------------------------------------------------------------

// SR-M-4 (security-review, fix-round 3, PR #675): the admin group is shown to
// every role `projects.service.ts` lets propose a row this group covers — the
// actual `proposedByUserId` recipient of APPROVAL_CONFIRMED / APPROVAL_REJECTED.
// After the accountant role was retired (manager-role plan PR 1b) only ADMIN and
// HR can propose (`create()` and the share-override patch of `update()`).
const CAN_SEE_ADMIN_GROUP_ROLES = new Set(['ADMIN', 'HR'])

export function NotificationSettingsTab() {
  const { user: viewer } = useAuth()
  const canSeeAdminGroup = viewer !== null && CAN_SEE_ADMIN_GROUP_ROLES.has(viewer.role)
  // Бэклог 205: под «войти как» настройки читаются, но не пишутся (§3,
  // решение 6 — «каналы настраивает сам сотрудник»). `viewer.impersonating`
  // уже доезжает сюда без расширения `useMe`/`useAuth` — `sessionUserSchema`
  // несёт его с самого начала (`/auth/me`), просто до сих пор им никто не
  // пользовался на этом экране.
  const impersonating = Boolean(viewer?.impersonating)
  const { data, isLoading, isError, refetch } = useNotificationPreferences()
  const updateMutation = useUpdateNotificationPreference()

  // `data` is only read below inside the `!isLoading && !isError` render
  // branch, so this fallback is a defensive guard against a TanStack Query
  // edge state (`isPending && !isFetching`, e.g. the instant before the
  // first fetch begins) rather than a path any current test can reach —
  // `data` is otherwise always populated by that point.
  // Stryker disable next-line ArrayDeclaration: unobservable by rendering — see comment above.
  const groups = data ? groupPreferences(data.items, canSeeAdminGroup) : []

  // No `KNOWN_TYPES` guard here: `onToggle` is only ever wired to a `Switch`
  // via `interactiveProps` in `PreferenceSwitch`, which itself is only
  // populated when `isRowInteractive(row)` is true — and that predicate
  // already requires `KNOWN_TYPES.has(row.type)`. A second check here would
  // guard a call path that cannot occur, restated instead of removed.
  function handleToggle(type: string, next: boolean) {
    updateMutation.mutate({ type: type as NewNotificationType, emailEnabled: next })
  }

  return (
    <div className="space-y-4">
      {/* COPY-M-1: the first sentence says that this is a settings screen, not a feed. Under «увійти
          як» it only describes: the banner below takes the choice back. */}
      <p className="text-[13px] leading-5 text-muted-foreground">
        {i18n._(impersonating ? SUBTITLE_IMPERSONATING : SUBTITLE_NORMAL)}
      </p>
      {/* Backlog 205: one banner explains every switch at once, in the words of the server's 403. */}
      {impersonating && (
        <p
          id={IMPERSONATION_EXPLANATION_ID}
          data-testid="notification-settings-impersonating-banner"
          className="text-sm text-amber-300"
        >
          {i18n._(API_ERROR_MESSAGES.NOTIFICATION_PREFERENCES_IMPERSONATION)}
        </p>
      )}
      {isLoading ? (
        <LoadingState />
      ) : isError ? (
        <ErrorState onRetry={() => void refetch()} />
      ) : (
        <div className="space-y-4" data-testid="notification-settings">
          {groups.map((group) => (
            <PreferenceGroupSection
              key={group.key}
              group={group}
              onToggle={handleToggle}
              impersonating={impersonating}
            />
          ))}
        </div>
      )}
    </div>
  )
}
