import { z } from 'zod'
import {
  isActionRequiredNotificationType,
  CONFIGURABLE_NOTIFICATION_TYPES,
  type NewNotificationType,
} from './notification-registry'

/**
 * Channel settings: item 7a of the notification plan
 * (`docs/superpowers/specs/2026-09-01-notifications-and-confirmations-design.md`
 * §3 decision 6: "employees configure their own channels").
 *
 * There is exactly one channel, email. The bell has no setting: the database row
 * is always created, and switching it off would lose the record of the event
 * instead of muting it. That is why the DTO has no `inAppEnabled`, a field that
 * could never be `false`.
 *
 * **The ban is one-sided.** The email of the three types that require an action
 * cannot be switched off (§3, "Assumptions I made"): "otherwise the process stops
 * silently: a project stays a draft because someone cleared a checkbox a year ago".
 * Readers can still mute it (leave the email unopened, filter it away): that is
 * their mail client, not our setting.
 *
 * Why `locked` is computed and not stored: it is a property of the TYPE, not of
 * the user. If it were a database row, every new type that requires an action
 * would also need a migration, and the two sources of truth would diverge at the
 * first mismatch.
 */

/**
 * The types that have an email setting: exactly `CONFIGURABLE_NOTIFICATION_TYPES`.
 *
 * task-i18n-stage4-task6: the three formerly "frozen" types (invoices, vacancies)
 * are registered in `CONFIGURABLE_NOTIFICATION_TYPES` (see `notification-registry.ts`)
 * and are configured like the others. Before that task they had no email setting
 * at all.
 *
 * The message is our own and not Zod's default: the default lists the allowed
 * values ("Invalid option: expected one of …"), and that is the first thing a
 * person would see if 7b sent an outdated type from an old bundle.
 */
export const configurableNotificationTypeSchema = z.enum(CONFIGURABLE_NOTIFICATION_TYPES, {
  message: 'zod.NOTIFICATION_TYPE_UNKNOWN',
})
export type ConfigurableNotificationType = z.infer<typeof configurableNotificationTypeSchema>

/**
 * The email of this type cannot be switched off. Derived from
 * `isActionRequiredNotificationType`, the single source of truth for the whole
 * registry (see the file header). The lock follows from "waiting for an answer", not
 * the other way round: the route of the email button reads the same property and must
 * not move when the setting does.
 */
export function isEmailChannelLocked(type: NewNotificationType): boolean {
  return isActionRequiredNotificationType(type)
}

const preferenceItem = z.object({
  type: configurableNotificationTypeSchema,
  emailEnabled: z.boolean(),
})

/**
 * Body of `PUT /api/notifications/preferences`.
 *
 * Parsing is the last barrier before the database and the FIRST one the client
 * sees: both sides read the same ban, so 7b cannot draw a switch that the server
 * would then reject.
 */
export const updateNotificationPreferencesSchema = z.object({
  items: z
    .array(preferenceItem)
    // An empty batch, or one with more items than there are types, means a broken or
    // outdated client. The person who sent the request through 7b still sees the
    // answer, not a developer reading a log (COPY-L-6, copy-review PR #673 round 2),
    // hence codes and not diagnostic English.
    .min(1, 'zod.AT_LEAST_ONE_PREFERENCE')
    .max(CONFIGURABLE_NOTIFICATION_TYPES.length, 'zod.TOO_MANY_PREFERENCES')
    // task-i18n-stage4-task5: coded keys, resolved through `ZOD_ERROR_MESSAGES`
    // like every other migrated schema (`ZodExceptionFilter` sends the English
    // fallback over HTTP, the client renders by locale — same mechanism as the
    // rest of this registry, not a Russian-literal special case anymore).
    .refine((items) => new Set(items.map((i) => i.type)).size === items.length, {
      message: 'zod.PREFERENCE_TYPE_DUPLICATE',
    })
    .refine((items) => items.every((i) => i.emailEnabled || !isEmailChannelLocked(i.type)), {
      message: 'zod.PREFERENCE_EMAIL_LOCKED',
    }),
})
export type UpdateNotificationPreferencesInput = z.infer<typeof updateNotificationPreferencesSchema>

const preferenceView = preferenceItem.extend({
  /** Computed by the server (`isEmailChannelLocked`): the client draws the switch disabled. */
  locked: z.boolean(),
})

/**
 * Response of `GET /api/notifications/preferences`: ALL configurable types, not only
 * those with a row in the database. A missing row means "default", and making the
 * client know the default would create a second place where it is written down.
 */
export const notificationPreferencesResponseSchema = z.object({
  items: z
    .array(preferenceView)
    .refine((items) => items.every((i) => i.locked === isEmailChannelLocked(i.type)), {
      message: '`locked` must be derived from the type, not sent independently',
    })
    .refine((items) => items.every((i) => i.emailEnabled || !i.locked), {
      message: 'A locked type can never report email as disabled',
    }),
})
export type NotificationPreferencesResponse = z.infer<typeof notificationPreferencesResponseSchema>

// ---------------------------------------------------------------------------
// Client-side leniency — SR-M-1/CR-M-2 (fix-round 2, PR #675), same pattern
// as `pendingResponseClientSchema` (`pending.ts`, COPY-L-6 / PR #667 round 4):
// the schema above stays STRICT server-side (the API only ever emits types
// it built itself from `CONFIGURABLE_NOTIFICATION_TYPES` — a stray one there is a
// server bug, not version skew). 7b's own AC2 requires an unrecognised
// `type` to degrade to ONE generic row, not crash the whole tab — but
// `.parse()`-ing the STRICT schema on the client would throw on exactly that
// row (`configurableNotificationTypeSchema` is a closed enum), turning a
// deployed-API-ahead-of-cached-bundle skew into a full error state instead
// of the one-row degradation §7 of the design spec describes. This client
// variant accepts that one extra shape.
// ---------------------------------------------------------------------------

const KNOWN_PREFERENCE_TYPES: readonly string[] = CONFIGURABLE_NOTIFICATION_TYPES

/**
 * An item whose `type` is NOT one of the ten known types. `locked`/
 * `emailEnabled` are accepted as-is and carry no invariant — the UI already
 * renders an unknown-type row as non-interactive (`isRowInteractive`
 * requires `KNOWN_TYPES.has(type)`), so nothing reads these two fields as a
 * real permission signal for a type this bundle cannot interpret.
 */
const preferenceViewUnknown = z.object({
  type: z.string().refine((t) => !KNOWN_PREFERENCE_TYPES.includes(t), {
    message: 'a known type must go through the strict branch, not this one',
  }),
  emailEnabled: z.boolean(),
  locked: z.boolean(),
})

export const preferenceViewClientSchema = z.union([preferenceView, preferenceViewUnknown])
export type PreferenceViewClient = z.infer<typeof preferenceViewClientSchema>

export const notificationPreferencesResponseClientSchema = z.object({
  items: z.array(preferenceViewClientSchema).superRefine((items, ctx) => {
    // Same two invariants as the strict schema above, but only ENFORCED on
    // items whose type this bundle actually recognises — an unknown type's
    // `locked` cannot be derived from anything, by definition.
    items.forEach((item, index) => {
      if (!KNOWN_PREFERENCE_TYPES.includes(item.type)) return
      const known = item as z.infer<typeof preferenceView>
      if (known.locked !== isEmailChannelLocked(known.type)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, 'locked'],
          message: '`locked` must be derived from the type, not sent independently',
        })
      }
      if (known.locked && !known.emailEnabled) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, 'emailEnabled'],
          message: 'A locked type can never report email as disabled',
        })
      }
    })
  }),
})
export type NotificationPreferencesResponseClient = z.infer<
  typeof notificationPreferencesResponseClientSchema
>
