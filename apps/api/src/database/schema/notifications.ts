/**
 * In-app notifications, approvals, legends and email delivery / preferences.
 */
import { relations, sql } from 'drizzle-orm'
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'
import { projects } from './projects'
import { users } from './users'

// ---------------------------------------------------------------------------
// Notifications (Invoice Signing Epic — also reusable for future events)
// ---------------------------------------------------------------------------
//
// Server-side persistence of in-app notifications. Drives the header
// bell badge + dropdown. `type` is left as VARCHAR (not enum) so new
// event types can be added without a DB migration — validation lives in the
// shared Zod enum instead. INVOICE_SIGN_REQUIRED + INVOICE_SIGNED are the
// two types emitted by InvoicesService today; future epics can append more.

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: varchar('type', { length: 50 }).notNull(),
    title: varchar('title', { length: 255 }).notNull(),
    body: text('body'),
    link: varchar('link', { length: 500 }),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    // ── Position 6 of the notifications plan (§7.1) ─────────────────────────
    // "The record holds the event type and the identifiers of the objects. The
    // client derives the buttons and the labels from the type."
    // `link` stays for a producer that stores a link and no object, for
    // `INVOICE_SIGN_REQUIRED`, whose link names the invoice of its transaction, and as
    // the way out for a type that the client does not know yet.
    //
    // `subjectType` is a plain varchar and not a pgEnum for the same reason as
    // `approvals.subject_type`: the set of kinds belongs to the calling modules, and
    // closing it in the DB would mean a migration for every new notification
    // type. The closed set lives in Zod (`notificationSubjectType`), where the
    // client sees it too.
    subjectType: varchar('subject_type', { length: 50 }),
    // Not an FK, for the same reason as `approvals.subject_id` and
    // `consumedTxHashes.referenceId`: one column addresses rows of several
    // tables. And §7.4: a notification lives LONGER than its object. A cascading FK
    // would simply delete the history, and there would be nothing left to show the
    // honest "the object no longer exists" on.
    subjectId: uuid('subject_id'),
    // The second participant of the event: the new team member, the employee who
    // confirmed. A column of its own and not a part of `data`, because the
    // addressing is built from it, not the text.
    secondaryId: uuid('secondary_id'),
    // The facts of the event (amounts, percents, the name as it was at the moment of
    // the event) are DATA, not text. The client builds the detailed line from them, and
    // the email (position 7) does NOT take them: only the neutral `title` goes into the
    // email (§10 — "Money notifications are a disclosure").
    //
    // The column name here equals the property name, and for an EMPTY name drizzle
    // takes the property name. Checked by running it on our version: `jsonb('')` gives
    // the column `data`, while `varchar('')` in the neighbouring `dedupeKey` would
    // give `dedupeKey` instead of `dedupe_key`. That is why the mutant there is killed
    // by the name check, and here no assertion can kill it: the mutation changes
    // nothing observable.
    // Stryker disable next-line StringLiteral: drizzle uses the property name in place of an empty one — the column stays `data`
    data: jsonb('data'),
    // Idempotency where the event can repeat: the producer builds a key of the form
    // `<TYPE>:<subjectId>` and relies on `ON CONFLICT DO NOTHING` over the index
    // below. NULL = duplicates are not a concern here
    // (a repeated share proposal MUST ask again — see
    // `approvals.supersededAt`).
    dedupeKey: varchar('dedupe_key', { length: 200 }),
  },
  (t) => [
    // Drives unread-count query + "unread only" filter in /api/notifications.
    index('idx_notifications_user_unread')
      .on(t.userId)
      .where(sql`${t.readAt} IS NULL`),
    // Drives the chronological dropdown listing (10 most recent for the user).
    index('idx_notifications_user_created').on(t.userId, t.createdAt.desc()),
    // Idempotency by (type, subjectId, userId): the key carries the type and the object,
    // the index adds the recipient. Partial: rows without a key (the three old types and
    // everything for which duplicates are not a concern) are not limited by anything.
    uniqueIndex('uq_notifications_user_dedupe')
      .on(t.userId, t.dedupeKey)
      .where(sql`${t.dedupeKey} IS NOT NULL`),
  ],
)

// ---------------------------------------------------------------------------
// Approvals — task 3 of the notifications-and-confirmations plan
// (docs/superpowers/specs/2026-09-01-notifications-and-confirmations-design.md
// §3/§4.1)
// ---------------------------------------------------------------------------
//
// FOUNDATION ONLY. Nothing in this file wires PROJECT or SHARE subjects — that
// is positions 4/5 of the plan's order-of-work. What this table guarantees is
// the mechanics: "actions touching an employee's money or responsibility do
// not take effect until they agree", built so that partial agreement, "one
// rejection voids the whole proposal", and "re-proposal never rewrites
// history" all fall out of ONE shape (one proposal = one row per approver)
// instead of needing separate machinery each.
//
// `subjectType` + `subjectId`: what is being confirmed. `subjectId` is
// deliberately NOT an FK — same reasoning as `consumedTxHashes.referenceId`:
// this registry is shared across future subject tables and must be able to
// outlive (and predate) any one of them. `subjectType` is a plain varchar,
// not a closed enum, for the same reason `consumedTxHashes.purpose` is a
// varchar — the set of kinds is owned by the calling module, not by this file.
//
// "One proposal — several rows, a row per confirmer" is what
// makes partial agreement free (one row APPROVED, another still PENDING —
// no extra field) and turns "which rows belong to the same proposal" into a
// query: (subjectType, subjectId, supersededAt IS NULL).
//
// `supersededAt` is the ONE mechanism behind both:
//   (a) re-proposal (ApprovalsService.propose) — the entire previous live
//       generation is superseded before the new rows are inserted, so old
//       rows are never rewritten, only extinguished (history stays queryable
//       by `subjectType`+`subjectId` with no filter);
//   (b) a sibling rejecting (ApprovalsService.reject) — decision #5 "a rejection
//       by one kills the proposal entirely": every other still-live row for
//       the same subject (PENDING or already APPROVED) is superseded in the
//       SAME transaction as the reject. The rejected row itself is NOT
//       superseded — it IS the terminal state of that generation.
// Same "void, never delete" discipline as `invoiceSignatures.voidedAt`.
//
// Prod DDL ships in THIS SAME PR, not deferred to whichever position adds
// the first real subject (CR-H-2, code-review PR #624 — an earlier revision
// of this comment said the opposite and was left behind when the plan
// changed). See `drizzle/manual/2026-09-01_approvals.sql`'s own header for
// the reasoning: the table is additive and empty on ship, so shipping the
// migration now costs nothing and removes a hand-off nobody would be forced
// to remember later. `scripts/devops/check-prod-ddl-wiring.py` verifies the
// file is wired into `.github/workflows/deploy.yml`.
// `CANCELLED` — task-648-fix-round-1 (SR-H-1): added via
// `drizzle/manual/2026-09-04_approval_status_cancelled.sql` (`ALTER TYPE …
// ADD VALUE`, a Postgres enum extension — never `DROP`-able, see that
// file's own header). Distinct from `REJECTED` — see the shared Zod schema
// (`packages/shared/src/schemas/approvals.ts`) for the reasoning.
// The array of VALUES is exercised directly —
// `approvals-schema.spec.ts` reads `approvalStatusEnum.enumValues` and
// compares it against the migration files' own CREATE TYPE + ALTER TYPE
// literals — but the enum's SQL TYPE NAME ('approval_status', this first
// argument) is Drizzle-internal plumbing no unit test ever reads back out.
// VERIFIED against real Postgres: `approvals.integration.spec.ts` inserts,
// updates, and reads rows through this exact column via Drizzle — every one
// of those queries would fail with a real Postgres type-mismatch error if
// this name diverged from the migration's `CREATE TYPE approval_status`.
// Stryker disable next-line StringLiteral: DB-level type name, see above.
export const approvalStatusEnum = pgEnum('approval_status', [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
])

export const approvals = pgTable(
  'approvals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    subjectType: varchar('subject_type', { length: 50 }).notNull(),
    subjectId: uuid('subject_id').notNull(),
    approverUserId: uuid('approver_user_id')
      .notNull()
      .references(() => users.id),
    status: approvalStatusEnum('status').notNull().default('PENDING'),
    rejectionReason: text('rejection_reason'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    proposedByUserId: uuid('proposed_by_user_id')
      .notNull()
      .references(() => users.id),
    // NULL = still the live decision point for this subject. See the header
    // comment above for the two things that set it.
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // Drives "history for this subject" reads (admin re-propose screen, audit).
    index('idx_approvals_subject').on(t.subjectType, t.subjectId),
    // Drives "what's waiting on me" (the "what is expected of me" screen, position 7).
    index('idx_approvals_approver_pending')
      .on(t.approverUserId)
      .where(sql`${t.status} = 'PENDING' AND ${t.supersededAt} IS NULL`),
    // Race guard: at most one LIVE row per (subject, approver) at a time — a
    // concurrent propose() for the same subject cannot leave a duplicate live
    // ask for the same approver. Partial so history (supersededAt IS NOT NULL)
    // is never constrained.
    uniqueIndex('uq_approvals_live_subject_approver')
      .on(t.subjectType, t.subjectId, t.approverUserId)
      .where(sql`${t.supersededAt} IS NULL`),
    // "Rejection is possible and requires a reason" (§3.3) — enforced at the DB, not just
    // in the Zod DTO, because this table is a shared registry future callers
    // reach directly.
    check(
      'ck_approvals_rejection_reason_required',
      sql`${t.status} <> 'REJECTED' OR (${t.rejectionReason} IS NOT NULL AND btrim(${t.rejectionReason}) <> '')`,
    ),
    // decidedAt is set exactly when a row leaves PENDING — never before, never
    // left null after.
    check(
      'ck_approvals_decided_at_matches_status',
      sql`(${t.status} = 'PENDING') = (${t.decidedAt} IS NULL)`,
    ),
  ],
)

// ---------------------------------------------------------------------------
// Legends — client-facing persona profiles, one per project
//
// 1:1 with a PROJECT (not a user). The legend is the persona the senior
// presents to the client company on that specific project.
// Intentionally separate from users.legalFullName (passport name for contracts).
// ---------------------------------------------------------------------------

export const legends = pgTable('legends', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id')
    .notNull()
    .unique()
    .references(() => projects.id, { onDelete: 'cascade' }),
  /** Client-facing persona full name (Cyrillic). NOT the same as legalFullName. */
  fullName: text('full_name').notNull(),
  dateOfBirth: text('date_of_birth'),
  address: text('address'),
  presentedRole: text('presented_role'),
  presentedStack: text('presented_stack'),
  backstory: text('backstory'),
  hobbies: text('hobbies'),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

// ---------------------------------------------------------------------------
// Legend Entries — journal entries that complement the legend persona
// ---------------------------------------------------------------------------

export const legendEntries = pgTable('legend_entries', {
  id: uuid('id').defaultRandom().primaryKey(),
  legendId: uuid('legend_id')
    .notNull()
    .references(() => legends.id, { onDelete: 'cascade' }),
  // ON DELETE NO ACTION (Drizzle default) is intentional: we preserve
  // journal history even when a user is later deleted. If hard-delete of
  // users is ever introduced, a manual cleanup of orphaned authorId rows
  // will be required before the FK constraint allows the delete.
  authorId: uuid('author_id')
    .notNull()
    .references(() => users.id),
  text: text('text').notNull(),
  /**
   * Optional event date (YYYY-MM-DD text). When set, represents the real-world
   * date of the event described in the entry, allowing backdating. Entries are
   * sorted by COALESCE(event_date, created_at::date) so the journal timeline
   * reflects event order, not insertion order. NULL = use createdAt for display.
   */
  eventDate: text('event_date'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

export const notificationsRelations = relations(notifications, ({ one }) => ({
  user: one(users, { fields: [notifications.userId], references: [users.id] }),
}))

export const legendsRelations = relations(legends, ({ one, many }) => ({
  project: one(projects, { fields: [legends.projectId], references: [projects.id] }),
  entries: many(legendEntries),
}))

export const legendEntriesRelations = relations(legendEntries, ({ one }) => ({
  legend: one(legends, { fields: [legendEntries.legendId], references: [legends.id] }),
  author: one(users, { fields: [legendEntries.authorId], references: [users.id] }),
}))

export type Notification = typeof notifications.$inferSelect

export type NewNotification = typeof notifications.$inferInsert

// ---------------------------------------------------------------------------
// Position 7a: delivery of notifications by email
// ---------------------------------------------------------------------------

/**
 * State of the delivery. There is deliberately NO intermediate `SENDING`: the sender
 * claims a row not with a status but with a LEASE — `next_attempt_at` moves forward,
 * and the row drops out of the selection. A process that crashed in the middle of the
 * HTTP request to Resend leaves no rows stuck in `SENDING` forever: the lease expires,
 * and the row goes back to work by itself. The price is that one email may be sent
 * twice when the crash falls exactly between `send()` and the `SENT` mark. The choice
 * is deliberate: a second "a decision is waiting for you" email is harmless, a lost
 * one is not.
 *
 * `SKIPPED` is not a failure but "it was not supposed to be sent": a dismissed
 * recipient, a channel they switched off, a type without an email. §1 of the task
 * requires telling it apart from `FAILED`, and the reason is not bookkeeping: without
 * this difference the question "why did the employee get no email about X" has no
 * answer in the data, and `FAILED` with a text in `last_error` would call people to
 * fix something that works as intended (SPEC-H-1 / CR-H-1 / SR-L-2, round 1).
 */
export const notificationEmailStatusEnum = pgEnum('notification_email_status', [
  'QUEUED',
  'SENT',
  'FAILED',
  'SKIPPED',
])

/**
 * Why there will be no email. Filled exactly on the rows with the status `SKIPPED`.
 *
 * A type of its own and not free text: the reason is something people query ("how many
 * emails were not sent because of a switched-off channel"), and a typo in it would mean
 * a silently lost report row. The same list lives as a union in
 * `notification-email-outbox.ts` (`SKIP_REASONS`), and a difference between the two
 * descriptions is caught by `notification-email-outbox.spec.ts`, not by production.
 */
export const notificationEmailSkipReasonEnum = pgEnum('notification_email_skip_reason', [
  'NO_ADDRESS',
  'USER_ARCHIVED',
  'CHANNEL_OFF',
  'LEGACY_TYPE',
  // Backlog 208: the approval or contract the email is about went stale between
  // queueing and sending. The migration is
  // 2026-09-19_notification_email_skip_stale.sql (a top-level ALTER TYPE, not inside
  // DO $$: Postgres does not run ADD VALUE from a procedural block).
  'STALE',
])

/**
 * The email queue (outbox) — spec §7, position 7a.
 *
 * **The row is created IN THE SAME transaction as the notification itself**
 * (`NotificationsService.createInTx`). This is not style but the same property for
 * which the producers call `createInTx` from inside the transaction of the event: if
 * the event rolls back, so do the notification and the email. An email about an event
 * that did not happen is as unacceptable as a notification about it.
 *
 * **The text of the email is NOT here.** Neither the subject nor the body: they are
 * built at send time from the notification type and its `data`
 * (`notification-email-copy.ts`). The reason is the one for which §7.1 rejected
 * storing ready-made buttons in the notification row: a wording change would need a
 * change of DATA, old rows would preserve last year's text, and the interface texts
 * would spread through the database, where no text gate sees them (`copy-reviewer`
 * reads all the emails in one file).
 */
export const notificationEmails = pgTable(
  'notification_emails',
  {
    // For an empty column name drizzle substitutes the PROPERTY NAME, and the property
    // here is itself called `id`, so the column stays `id` and no query shows a
    // difference. The same case and the same reason as `data` in `notifications`
    // above. For `next_attempt_at` / `sent_to_email` and the other snake_case columns
    // the mutant does NOT survive: there the property name differs from the column
    // name, and `notification-email-schema.spec.ts` catches it.
    // Stryker disable next-line StringLiteral: drizzle uses the property name in place of an empty one — the column stays `id`
    id: uuid('id').defaultRandom().primaryKey(),
    // The only source of the email's content. CASCADE: once the recipient has deleted
    // the notification, there is nothing left to send an email about, and nothing left
    // to build the text from.
    notificationId: uuid('notification_id')
      .notNull()
      .references(() => notifications.id, { onDelete: 'cascade' }),
    // A deliberate duplicate of `notifications.user_id`. The address choice and the
    // settings check go by it, and a join to the notification for the sake of one column
    // that never changes would cost more than the copy.
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // Stryker disable next-line StringLiteral: the property name equals the column name (`status`) — drizzle uses it in place of an empty one, no observable difference
    status: notificationEmailStatusEnum('status')
      // The default is deliberately NOT suppressed: `'QUEUED'` is checked by
      // `notification-email-schema.spec.ts`, and writing it on a line of its own is the
      // only way to keep it under mutation: `disable next-line` silences ALL the literals
      // of its line, not just the one the author was looking at.
      .notNull()
      .default('QUEUED'),
    /** How many times the sender TOOK the row into work. Five is the ceiling. */
    // Stryker disable next-line StringLiteral: same — both the property and the column are called `attempts`
    attempts: integer('attempts').notNull().default(0),
    /** The row is not taken before this moment. It is also the lease term on a claim. */
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).defaultNow().notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    /**
     * The address the email really went to. It is chosen at send time
     * (PERSONAL → WORK), not when the row is queued: the personal address could have
     * been added after the event. It is stored for the trace "where did it go". This is
     * the only column with personal data in this table, and it does NOT get into the
     * log.
     */
    sentToEmail: varchar('sent_to_email', { length: 255 }),
    /**
     * Why it was not sent. ONLY a sanitised reason is stored (`safeErrorReason`:
     * `Resend API HTTP 429` / the name of the error class; plus the `decideDelivery:`
     * message from the branch "the gateway did not pass `subjectState`", which has no
     * address or subject either). The body of a Resend response quotes the rejected
     * address, which is exactly the data this project does not write to logs.
     */
    lastError: varchar('last_error', { length: 200 }),
    /**
     * Why there will be no email: filled on `SKIPPED` and only there. `NULL` on the other
     * statuses: "skipped without a reason" is a state that must not exist, and a separate
     * code `NONE` would only give it a name.
     */
    skipReason: notificationEmailSkipReasonEnum('skip_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // The sender's whole selection: "QUEUED, due, oldest first". Partial: sent rows and
    // rows it gave up on pile up forever, and keeping them in the index would mean paying
    // for them on every cron pass.
    index('idx_notification_emails_due')
      .on(t.nextAttemptAt)
      .where(sql`${t.status} = 'QUEUED'`),
    // One email per notification. Queueing the same row again gives not a second
    // email but nothing.
    uniqueIndex('uq_notification_emails_notification').on(t.notificationId),
  ],
)

/**
 * Channel settings — §3 decision 6 ("The employee configures the channels themselves").
 *
 * NO row here = the default, and the default is "emails are sent". Only a difference
 * from the default is stored, so the table stays almost empty, and a new notification
 * type needs neither a migration nor a backfill.
 *
 * `type` is a plain varchar for the same reason as `notifications.type`: the closed set
 * lives in Zod (`configurableNotificationTypeSchema`), where the client sees it too, and
 * not in the DB, where every new type would cost a migration. An "off" entry for a type
 * that requires an action is rejected by the parse BEFORE the database
 * (`updateNotificationPreferencesSchema`) — see §3, "emails about confirmations and
 * signatures cannot be switched off".
 */
export const notificationPreferences = pgTable(
  'notification_preferences',
  {
    // Stryker disable next-line StringLiteral: both the property and the column are called `id` — drizzle uses the property name, no difference
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // Stryker disable next-line StringLiteral: both the property and the column are called `type` — see above
    type: varchar('type', { length: 50 }).notNull(),
    emailEnabled: boolean('email_enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_notification_preferences_user_type').on(t.userId, t.type)],
)

export type NotificationEmail = typeof notificationEmails.$inferSelect

export type NewNotificationEmail = typeof notificationEmails.$inferInsert

export type NotificationPreference = typeof notificationPreferences.$inferSelect

export type NewNotificationPreference = typeof notificationPreferences.$inferInsert

export type Legend = typeof legends.$inferSelect

export type NewLegend = typeof legends.$inferInsert
