import { z } from 'zod'

export const MEETING_RECORDER_EVENT_NAMESPACE = 'io.github.kstroevsky.meeting-recorder' as const
export const MEETING_RECORDER_TEST_EVENT_TYPE =
  `${MEETING_RECORDER_EVENT_NAMESPACE}.integration.test.v1` as const
export const MEETING_RECORDER_READY_EVENT_TYPE =
  `${MEETING_RECORDER_EVENT_NAMESPACE}.recording.ready.v1` as const
export const MEETING_RECORDER_UPDATED_EVENT_TYPE =
  `${MEETING_RECORDER_EVENT_NAMESPACE}.recording.updated.v1` as const
export const MEETING_RECORDER_INDEXED_IDENTIFIER_MAX_CHARS = 512
/**
 * CR-865-M-7: limits on provider text the CRM displays (title, note, transcript, labels).
 *
 * These are TRUNCATION points, not rejection points (CR-M-1, fix round 1): the provider owns
 * this text, so a cap that refuses would recreate the permanent-422 retry loop this task
 * exists to remove. Identifiers and the matching URL keep rejecting — see `storable` below.
 */
export const MEETING_RECORDER_TITLE_MAX_CHARS = 1_000
export const MEETING_RECORDER_NOTE_MAX_CHARS = 100_000
export const MEETING_RECORDER_SEGMENT_TEXT_MAX_CHARS = 20_000
export const MEETING_RECORDER_LABEL_MAX_CHARS = 256
const MEETING_RECORDER_URL_MAX_CHARS = 2_048

/*
 * Provider payloads (everything the extension sends) use Zod's default unknown-key
 * handling — strip — rather than `.strict()` (CR-865-M-7): the extension and the CRM ship
 * independently, and one new optional field must not turn every event into a permanent
 * 422. Unknown keys are dropped here, so they are never stored. The CRM's own DTOs further
 * down stay `.strict()`.
 */

/*
 * SR-865-M-1: Postgres cannot store a NUL character (text: 22021, jsonb: 22P05) or an
 * unpaired UTF-16 surrogate (jsonb). Such a value used to pass this schema and then fail in
 * the database on every provider retry. Every provider string is refused here instead.
 */
const UNSTORABLE_TEXT =
  /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

function storable<T extends z.ZodString>(schema: T): T {
  return schema.refine(
    (value) => !UNSTORABLE_TEXT.test(value),
    'Text contains a character that cannot be stored',
  ) as T
}

/**
 * A provider-owned free-text field: refuse what Postgres cannot store at all, then TRUNCATE to
 * the limit rather than refuse (CR-M-1). The mark keeps the result self-describing and the
 * output is never longer than `maxChars`, so re-parsing an already-truncated value is a no-op
 * — which matters because the stored-snapshot schema re-parses on read.
 */
const TRUNCATION_MARK = '…'

export function truncateProviderText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  let cut = maxChars - TRUNCATION_MARK.length
  // Slicing at a code-unit index can split a surrogate PAIR and emit a lone surrogate — which
  // is exactly what `storable` refuses, and would fail in Postgres after validation had already
  // passed (the permanent-retry defect, reintroduced by its own fix). Step back one unit when
  // the boundary lands on a high surrogate, so the pair is dropped whole.
  const boundary = value.charCodeAt(cut - 1)
  if (boundary >= 0xd800 && boundary <= 0xdbff) cut -= 1
  return `${value.slice(0, cut)}${TRUNCATION_MARK}`
}

function providerText(maxChars: number) {
  return (
    storable(z.string())
      .transform((value) => truncateProviderText(value, maxChars))
      // Re-validate what the transform BUILT: the value is constructed here, so the
      // storable/length guarantee has to hold on the output, not only on the input.
      .pipe(storable(z.string().max(maxChars)))
  )
}

const isoDateTimeSchema = z.string().datetime({ offset: true })
const httpsUrlSchema = z
  .string()
  .url()
  .refine((value) => /^https:\/\//i.test(value), 'URL must use HTTPS')
const providerHttpsUrlSchema = storable(httpsUrlSchema.max(MEETING_RECORDER_URL_MAX_CHARS))

const meetingRecorderSourceSchema = z.string().startsWith('urn:meeting-recorder:destination:')
const providerSourceSchema = storable(
  meetingRecorderSourceSchema.max(MEETING_RECORDER_INDEXED_IDENTIFIER_MAX_CHARS),
)

const recordingSourceSchema = z.object({
  kind: z.enum(['meeting', 'tab']),
  provider: providerText(MEETING_RECORDER_LABEL_MAX_CHARS).optional(),
  // An identifier the matcher compares, not display text: truncating it would silently match
  // the wrong interview, so this one REJECTS above the bound (CR-M-1).
  meetingId: storable(z.string().max(MEETING_RECORDER_INDEXED_IDENTIFIER_MAX_CHARS)).optional(),
  meetingUrl: providerHttpsUrlSchema.optional(),
})

const notationSchema = z.object({
  tStartMs: z.number().min(0),
  tEndMs: z.number().min(0).optional(),
  text: providerText(MEETING_RECORDER_SEGMENT_TEXT_MAX_CHARS),
})

const transcriptSegmentSchema = z.object({
  tStartMs: z.number().min(0),
  tEndMs: z.number().min(0),
  speaker: providerText(MEETING_RECORDER_LABEL_MAX_CHARS).optional(),
  text: providerText(MEETING_RECORDER_SEGMENT_TEXT_MAX_CHARS),
})

const transcriptSchema = z.object({
  source: z.enum(['meet-captions', 'stt']),
  segments: z.array(transcriptSegmentSchema),
})

const analysisSpanSchema = z.object({
  tStartMs: z.number().min(0),
  tEndMs: z.number().min(0),
})

const analysisTopicSchema = z.object({
  keywords: z.array(providerText(MEETING_RECORDER_LABEL_MAX_CHARS)),
  importance: z.number(),
  spans: z.array(analysisSpanSchema),
})

const analysisSchema = z.object({
  status: z.enum(['analyzing', 'completed', 'failed', 'canceled', 'unsupported']),
  error: providerText(MEETING_RECORDER_TITLE_MAX_CHARS).optional(),
  topics: z.array(analysisTopicSchema).optional(),
})

export const meetingRecorderArtifactInputSchema = z
  // Stryker disable next-line ObjectLiteral: this Zod shape is constructed once at module import, so the Vitest per-test mutator reports this construction-time mutant with coveredBy=[] and cannot activate it inside a test. The schema-boundary tests directly require valid artifact fields/vocabulary and reject malformed artifacts; replacing the shape with {} would therefore be a module-load/static-mutant tool blind spot, not equivalent behavior.
  .object({
    type: z.enum(['tab-recording', 'microphone-recording', 'self-video', 'notes', 'transcript']),
    mimeType: providerText(MEETING_RECORDER_LABEL_MAX_CHARS),
    bytes: z.number().min(0).optional(),
    delivery: z.enum(['pending', 'downloaded', 'uploaded', 'local-fallback', 'failed']),
    viewUrl: z.string().url().optional(),
  })

/** What the CRM stores and returns: strict, so a `viewUrl` can never be persisted or served. */
export const meetingRecorderArtifactStoredSchema = meetingRecorderArtifactInputSchema
  .omit({
    viewUrl: true,
  })
  .strict()

export const meetingRecorderRecordingInputSchema = z.object({
  id: storable(z.string().min(1).max(MEETING_RECORDER_INDEXED_IDENTIFIER_MAX_CHARS)),
  title: providerText(MEETING_RECORDER_TITLE_MAX_CHARS),
  startedAt: isoDateTimeSchema,
  endedAt: isoDateTimeSchema.optional(),
  durationMs: z.number().min(0).optional(),
  source: recordingSourceSchema,
  note: providerText(MEETING_RECORDER_NOTE_MAX_CHARS).optional(),
  notations: z.array(notationSchema).optional(),
  transcript: transcriptSchema.optional(),
  analysis: analysisSchema.optional(),
  artifacts: z.array(meetingRecorderArtifactInputSchema).optional(),
})

/**
 * What the CRM stores and serves. Differs from the inbound schema in exactly two ways:
 *
 * - `artifacts` lose `viewUrl` (it must never be persisted or served), and the shape is
 *   `.strict()`, so an unknown key can reach neither the database nor a client; and
 * - `meetingUrl` carries NO length refusal (SPEC-L-3). Inbound it is capped and REFUSED above
 *   the cap — it is a matching key, so truncating it would match the wrong interview — but a row
 *   written before that cap existed must still read back. A rejecting cap on already-persisted
 *   data is the defect SPEC-L-2 is about, and this is the one field that cannot truncate its way
 *   out of it, so the read side stays lenient instead.
 */
export const meetingRecorderRecordingStoredSchema = meetingRecorderRecordingInputSchema
  .extend({
    artifacts: z.array(meetingRecorderArtifactStoredSchema).optional(),
    source: recordingSourceSchema.extend({
      meetingUrl: storable(httpsUrlSchema).optional(),
    }),
  })
  .strict()

export type MeetingRecorderRecordingInput = z.infer<typeof meetingRecorderRecordingInputSchema>
export type MeetingRecorderRecordingStored = z.infer<typeof meetingRecorderRecordingStoredSchema>

export function sanitizeMeetingRecorderRecording(
  recording: MeetingRecorderRecordingInput,
): MeetingRecorderRecordingStored {
  const sanitized = {
    ...recording,
    artifacts: recording.artifacts?.map(({ viewUrl: _viewUrl, ...artifact }) => artifact),
  }
  return meetingRecorderRecordingStoredSchema.parse(sanitized)
}

const readinessShape = {
  complete: z.boolean(),
  release: z.enum(['complete', 'timeout', 'manual']),
  pending: z.array(z.enum(['transcript', 'analysis', 'artifact-delivery'])),
}

/**
 * SPEC-L-1 (fix round 1): readiness travels in BOTH directions, and the two directions want
 * opposite things. Inbound it is provider-controlled, so an unknown key is stripped rather than
 * refused; served it is a CRM DTO, so it stays `.strict()` like every other one.
 */
export const meetingRecorderInboundReadinessSchema = z.object(readinessShape)

export const meetingRecorderReadinessSchema = z.object(readinessShape).strict()

export const meetingRecorderSnapshotDataSchema = z.object({
  revision: z.number().int().positive(),
  readiness: meetingRecorderInboundReadinessSchema,
  recording: meetingRecorderRecordingInputSchema,
})

const commonCloudEventShape = {
  specversion: z.literal('1.0'),
  id: storable(z.string().min(1).max(MEETING_RECORDER_INDEXED_IDENTIFIER_MAX_CHARS)),
  source: providerSourceSchema,
  time: isoDateTimeSchema,
  datacontenttype: z.literal('application/json'),
}

export const meetingRecorderReadyEventSchema = z
  .object({
    ...commonCloudEventShape,
    type: z.literal(MEETING_RECORDER_READY_EVENT_TYPE),
    subject: z.string(),
    data: meetingRecorderSnapshotDataSchema,
  })
  .superRefine((event, ctx) => {
    if (event.subject !== `recording/${event.data.recording.id}`) {
      ctx.addIssue({
        code: 'custom',
        path: ['subject'],
        message: 'subject must match data.recording.id',
      })
    }
  })

export const meetingRecorderUpdatedEventSchema = z
  .object({
    ...commonCloudEventShape,
    type: z.literal(MEETING_RECORDER_UPDATED_EVENT_TYPE),
    subject: z.string(),
    data: meetingRecorderSnapshotDataSchema,
  })
  .superRefine((event, ctx) => {
    if (event.subject !== `recording/${event.data.recording.id}`) {
      ctx.addIssue({
        code: 'custom',
        path: ['subject'],
        message: 'subject must match data.recording.id',
      })
    }
  })

export const meetingRecorderIntegrationTestEventSchema = z.object({
  ...commonCloudEventShape,
  type: z.literal(MEETING_RECORDER_TEST_EVENT_TYPE),
  subject: z.literal('integration/test'),
  data: z.object({ test: z.literal(true) }),
})

export const meetingRecorderWebhookEventSchema = z.union([
  meetingRecorderReadyEventSchema,
  meetingRecorderUpdatedEventSchema,
  meetingRecorderIntegrationTestEventSchema,
])

export type MeetingRecorderWebhookEvent = z.infer<typeof meetingRecorderWebhookEventSchema>
export type MeetingRecorderSnapshotEvent = Extract<
  MeetingRecorderWebhookEvent,
  { type: typeof MEETING_RECORDER_READY_EVENT_TYPE | typeof MEETING_RECORDER_UPDATED_EVENT_TYPE }
>

export const createMeetingRecorderConnectionSchema = z
  .object({
    name: z.string().trim().min(1),
  })
  .strict()
export type CreateMeetingRecorderConnectionDto = z.infer<
  typeof createMeetingRecorderConnectionSchema
>

export const updateMeetingRecorderConnectionSchema = z
  .object({
    name: z.string().trim().min(1).optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.name !== undefined || value.enabled !== undefined, {
    message: 'At least one field is required',
  })
export type UpdateMeetingRecorderConnectionDto = z.infer<
  typeof updateMeetingRecorderConnectionSchema
>

function base64DecodedLength(value: string): number | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null

  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  const dataLength = value.length - padding
  const remainder = dataLength % 4
  if (remainder === 1) return null

  // With at most two trailing `=` characters, valid padded base64 is exactly
  // the spelling whose total encoded length is divisible by four. Unpadded
  // base64 remains valid for remainders 0, 2 and 3.
  if (padding > 0 && value.length % 4 !== 0) return null

  // The anchored `+` regex above guarantees at least one data character and
  // restricts every data character to this alphabet.
  const lastDataChar = value[dataLength - 1]!
  const sextet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.indexOf(
    lastDataChar,
  )

  // Canonical base64 requires all unused low bits in the final sextet to be 0.
  // This applies equally to padded and unpadded spellings.
  if (remainder === 2 && (sextet & 0x0f) !== 0) return null
  if (remainder === 3 && (sextet & 0x03) !== 0) return null

  return Math.floor((dataLength * 3) / 4)
}

export const meetingRecorderSigningSecretSchema = z
  .string()
  .startsWith('whsec_')
  .refine((value) => {
    // `Number(null) === 0`, which is outside the accepted byte range. This
    // keeps parse failure and out-of-range failure on one observable path.
    const decodedLength = Number(base64DecodedLength(value.slice('whsec_'.length)))
    return decodedLength >= 24 && decodedLength <= 64
  }, 'Signing secret must contain 24-64 base64-decoded bytes')

export const setMeetingRecorderSecretSchema = z
  .object({
    secret: meetingRecorderSigningSecretSchema,
  })
  .strict()
export type SetMeetingRecorderSecretDto = z.infer<typeof setMeetingRecorderSecretSchema>

export const meetingRecorderConnectionSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    enabled: z.boolean(),
    secretSet: z.boolean(),
    mediaProvisioned: z.boolean(),
    mediaTokenUpdatedAt: isoDateTimeSchema.nullable(),
    expectedSource: meetingRecorderSourceSchema.nullable(),
    signingSecretUpdatedAt: isoDateTimeSchema.nullable(),
    lastVerifiedAt: isoDateTimeSchema.nullable(),
    lastEventAt: isoDateTimeSchema.nullable(),
    createdAt: isoDateTimeSchema,
    updatedAt: isoDateTimeSchema,
    webhookPath: z.string(),
  })
  .strict()
export type MeetingRecorderConnectionDto = z.infer<typeof meetingRecorderConnectionSchema>

export const meetingRecorderMediaTokenResponseSchema = z
  .object({
    token: z.string().regex(/^mrmt_[A-Za-z0-9_-]{43}$/),
  })
  .strict()
export type MeetingRecorderMediaTokenResponseDto = z.infer<
  typeof meetingRecorderMediaTokenResponseSchema
>

export const meetingRecorderMediaArtifactSchema = z
  .object({
    artifactId: z.string().regex(/^media_[0-9a-f-]{36}$/i),
    role: z.enum(['tab-recording', 'microphone-recording', 'self-video']),
    filename: z.string(),
    mimeType: z.enum(['video/webm', 'video/mp4', 'audio/webm', 'audio/mp4']),
    bytes: z.number().int().positive().safe(),
  })
  .strict()
export type MeetingRecorderMediaArtifactDto = z.infer<typeof meetingRecorderMediaArtifactSchema>

export const meetingRecorderMediaPlaybackSchema = z
  .object({
    url: httpsUrlSchema,
    expiresAt: isoDateTimeSchema,
  })
  .strict()
export type MeetingRecorderMediaPlaybackDto = z.infer<typeof meetingRecorderMediaPlaybackSchema>

export const meetingRecorderRecordingSummarySchema = z
  .object({
    id: z.string().uuid(),
    interviewId: z.string().uuid().nullable(),
    connectionId: z.string().uuid(),
    externalRecordingId: z.string(),
    revision: z.number().int().positive(),
    title: z.string(),
    startedAt: isoDateTimeSchema,
    endedAt: isoDateTimeSchema.nullable(),
    durationMs: z.number().min(0).nullable(),
    provider: z.string().nullable(),
    meetingId: z.string().nullable(),
    meetingUrl: httpsUrlSchema.nullable(),
    stageAtLink: z.string().nullable(),
    matchedBy: z.enum(['meeting-id', 'meeting-url', 'manual', 'unmatched']),
    readiness: meetingRecorderReadinessSchema,
    linkedByUserId: z.string().uuid().nullable(),
    linkedAt: isoDateTimeSchema.nullable(),
    lastEventAt: isoDateTimeSchema,
    createdAt: isoDateTimeSchema,
    updatedAt: isoDateTimeSchema,
  })
  .strict()
export type MeetingRecorderRecordingSummaryDto = z.infer<
  typeof meetingRecorderRecordingSummarySchema
>

export const meetingRecorderRecordingDetailSchema = meetingRecorderRecordingSummarySchema
  .extend({
    snapshot: meetingRecorderRecordingStoredSchema,
  })
  .strict()
export type MeetingRecorderRecordingDetailDto = z.infer<typeof meetingRecorderRecordingDetailSchema>

/**
 * The unmatched list shows at most this many recordings, newest first. The API sends one more
 * when older ones exist, so the screen can say so.
 */
export const MEETING_RECORDER_UNMATCHED_LIMIT = 500

export const meetingRecorderUnmatchedRecordingSchema = meetingRecorderRecordingSummarySchema
  .extend({
    interviewId: z.null(),
  })
  .strict()
export type MeetingRecorderUnmatchedRecordingDto = z.infer<
  typeof meetingRecorderUnmatchedRecordingSchema
>

export const linkMeetingRecorderRecordingSchema = z
  .object({
    interviewId: z.string().uuid().nullable(),
  })
  .strict()
export type LinkMeetingRecorderRecordingDto = z.infer<typeof linkMeetingRecorderRecordingSchema>
