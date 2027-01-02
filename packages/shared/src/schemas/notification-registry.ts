/**
 * Registry of the thirteen notification types: item 6 of the plan
 * (`docs/superpowers/specs/2026-09-01-notifications-and-confirmations-design.md`
 * §7) + task-i18n-stage4-task6 (the registry as `MessageDescriptor`, the locale of the
 * viewer/recipient, three frozen types moved to the structured form).
 *
 * The rule everything follows from (§7.1): **a record holds the event type and the object
 * ids; the client derives buttons and labels from the type.** Ready-made buttons and texts
 * in the database were rejected: a label edit would need a data edit, old notifications
 * would keep last year's wording, and interface texts would spread over database rows,
 * where no text gate sees them.
 *
 * So ALL the text lives here, in one file, and is rendered in the LOCALE of the
 * reader/recipient through an already built `I18n` (`createI18n(locale)` on the server, the
 * activated singleton `apps/web/app/lib/i18n.ts` in the browser). It is not stored as a
 * ready string in any language.
 *
 * SR-H-1 (fix round 1, PR #714): `describeNotification`/`notificationActions`/
 * `renderNotification` take an `I18n` instance, NOT a `locale`, and do NOT call
 * `createI18n()` themselves. `createI18n()` needs `require()` (see `catalog.ts`), and a call
 * of THIS file from the browser (`notifications-bell.tsx`) pulled `require` into the web
 * bundle. The browser has no such symbol, so the popup crashed for every user with a
 * notification. Since this file no longer calls `createI18n` anywhere, tree-shaking drops
 * the symbol from the web build.
 *
 * Division of labour with `notifications.ts`:
 *   - `notifications.ts`: the DTO (what the row holds and what the API returns);
 *   - this file: what a person sees of that row.
 *
 * Disclosure (§10). `NOTIFICATION_TITLES` are NEUTRAL titles without amounts and
 * percentages: these are what a producer puts into the `title` column, and only these are
 * safe for an email (item 7), which goes to a personal mailbox outside our perimeter. The
 * figures live in `data` and `describeNotification` fills them in: the app may show them, an
 * email may not.
 *
 * task-i18n-stage4-task6: `NOTIFICATION_TITLES` (legacy, `Record<…, string>`) stays: six
 * producers + `NotificationSettingsTab.tsx` read it DIRECTLY and are outside that task (see
 * the doc comment on `NOTIFICATION_TITLE_MESSAGES` below). The canon for display/render is
 * the new export `NOTIFICATION_TITLE_MESSAGES: Record<NewNotificationType, MessageDescriptor>`.
 */

export {
  ACTION_REQUIRED_NOTIFICATION_TYPES,
  ADMIN_NOTIFICATION_TYPES,
  CONFIGURABLE_NOTIFICATION_TYPES,
  INFORMING_NOTIFICATION_TYPES,
  NEW_NOTIFICATION_TYPES,
  OPERATIONS_NOTIFICATION_TYPES,
  isActionRequiredNotificationType,
  notificationSubjectTypeSchema,
  type NewNotificationType,
  type NotificationSubjectType,
} from './notification-registry/types'
export {
  NOTIFICATION_TEXT_PREVIEW_MAX,
  isNewNotificationType,
  notificationDataSchemaFor,
  notificationTextPreview,
  type NotificationDataByType,
  type WeeklySourceRow,
} from './notification-registry/data'
export {
  NOTIFICATION_EXISTENCE_RULES,
  notificationExistenceRule,
  type NotificationExistenceRule,
  type NotificationExistenceRules,
} from './notification-registry/existence'
export {
  ACTION_LABELS,
  DETAIL_MESSAGES,
  MISC_MESSAGES,
  NOTIFICATION_DETAIL_LINES,
  NOTIFICATION_DETAIL_LINE_CHARS,
  NOTIFICATION_TITLES,
  NOTIFICATION_TITLE_MESSAGES,
  SUBJECT_ARCHIVED_LABELS,
  SUBJECT_MISSING_LABELS,
} from './notification-registry/messages'
export { formatDay, sourceAlertParams } from './notification-registry/source-health-params'
export {
  describeNotification,
  notificationActions,
  notificationHref,
  renderMessage,
  renderNotification,
  type NotificationAction,
  type RenderableNotification,
  type RenderedNotification,
} from './notification-registry/render'
