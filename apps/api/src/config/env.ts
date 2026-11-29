import { z } from 'zod'

/**
 * The extraction worker's own keys (ADR §2.4): the API process never holds them, so its boot
 * refuses them. `ROUTER_LOCAL_MODEL_URL` left with the local route (5.4c-H1) and stays here, so a
 * stale value in the API's env still fails boot. A key left blank (`KEY=`) counts as unset and does
 * not fail boot.
 */
export const WORKER_ONLY_ENV_KEYS = [
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'ROUTER_LOCAL_MODEL_URL',
] as const

/**
 * Default stack-match threshold (task-vacancy-matching AC4). Deliberately
 * forgiving: collapsing a vacancy the senior would have wanted costs more than
 * showing one they skip past.
 */
export const DEFAULT_JOB_MATCH_THRESHOLD = 0.2
export const DEFAULT_JOB_COLLECTION_WINDOW_MS = 60 * 60_000
export const JOB_COLLECTION_WINDOW_CEILING_MS = 2 * 60 * 60_000
/** Resume verification runs one API process executes at once; the rest wait in FIFO order (436). */
export const DEFAULT_RESUME_VERIFICATION_MAX_CONCURRENT_RUNS = 3
export const DEFAULT_TAILORED_RESUME_MAX_CONCURRENT_RUNS = 2
export const DEFAULT_TAILORED_RESUME_DAILY_TEAM_CAP = 50
/**
 * Role AI model calls per UTC day when `JOB_ROLE_AI_DAILY_BUDGET` is unset (SR-M-1). The pass shares
 * the worker's hosted own caps with `/extract` and `/resume-write`: production's own caps (D5 amended
 * 2026-11-20: 100 % of each route's `freeLimit`, Cloudflare 50 %) are gemini 20 + groq 1000 +
 * cloudflare 8 + openrouter 1000 = 2028 requests a day (openrouter at 1000 `requestsPerDay` after the
 * 2026-11-20 credit purchase), one call may cost up to 7 model pairs x 2 (the correction retry) = 14
 * requests, so 2028 / 14 = 144 worst-case calls, and the pass takes half of that: 72.
 * The ceiling `JOB_ROLE_AI_DAILY_BUDGET_CEILING` is the whole worst-case day: 144 calls.
 */
export const DEFAULT_JOB_ROLE_AI_DAILY_BUDGET = 72
export const JOB_ROLE_AI_DAILY_BUDGET_CEILING = 144

/**
 * Shape of a real git commit SHA (short or full). Shared by GIT_COMMIT's
 * preprocess AND its regex below — one pattern, not two copies that could
 * drift apart. See the GIT_COMMIT field's own comment for why a value that
 * fails this test must fall through to "absent" rather than fail validation.
 *
 * Exported — HealthController re-checks a value read back off
 * `ConfigService` against this SAME pattern before it will show it as a
 * commit (see that file's doc for why: `ConfigService.get()` can hand back
 * the RAW, un-validated `process.env.GIT_COMMIT` string in a path this
 * schema's own `.optional()` does not reach).
 */
export const GIT_COMMIT_SHAPE = /^[0-9a-f]{7,40}$/i

/**
 * `GIT_COMMIT`'s own `.regex()` message, below — pulled out to its own
 * declaration (task-mutation-gate follow-up, PR #613, backlog 121) purely so
 * a `// Stryker disable next-line` comment can attach to a node whose own
 * `loc` starts on this exact line. Inline as `.regex(GIT_COMMIT_SHAPE,
 * 'text')`, the STRING LITERAL mutant's own line is the literal's line, but
 * the comment above a chained `.regex(...)` call attaches to the ENCLOSING
 * CallExpression, whose `loc.start` is the start of the WHOLE chain (`z`) —
 * several lines earlier — so the two never lined up and the suppression
 * silently did nothing (verified: it survived twice, in two different
 * positions, before this fix). See that field's own comment for why the
 * message is unreachable at all.
 */
// Stryker disable next-line StringLiteral: unreachable message text — see GIT_COMMIT's own field comment for why
const GIT_COMMIT_REGEX_MESSAGE = 'GIT_COMMIT must be a short or full hex commit SHA'

/**
 * Dev/CI default credentials for the local S3-compatible stand (RustFS,
 * PR #709). Not secrets: identical values are checked into
 * `docker-compose.yml` and every CI job that needs S3. The `.refine()`
 * guards below reject both these AND the pre-migration MinIO default
 * ('minioadmin') in production, so a stale `.env` carried over from
 * before PR #709 still fails closed (task-remove-minio-app).
 */
const DEV_S3_ACCESS_KEY_ID = 'crmdevaccesskey'
const DEV_S3_SECRET_ACCESS_KEY = 'crmdevsecretkey'

/**
 * Normalized equality for the prod S3-credential guards below (security-review,
 * task-remove-minio-app fix-round 1, SR-L-1). A plain `===` only catches an
 * EXACT copy of the known dev/CI default — a `.env` carried over with
 * incidental whitespace or a different case (`CRMDEVACCESSKEY`, `
 * crmdevaccesskey `, `MinioAdmin`) compares unequal and sails straight past
 * the guard into production. `value` (the actual env var) is trimmed and
 * lower-cased so any casing/whitespace variant of a known dev default is
 * still caught; `devValue` is not, because every caller passes one of a
 * fixed, hardcoded set of constants (DEV_S3_ACCESS_KEY_ID,
 * DEV_S3_SECRET_ACCESS_KEY, the literal 'minioadmin') that are already
 * lower-case with no whitespace — normalizing an operand that can only ever
 * be one of those three literals would be unobservable by any test
 * (confirmed: the mutation gate flags `.trim().toLowerCase()` on that side
 * as a surviving no-op mutant).
 */
const isDevCredentialMatch = (value: string, devValue: string): boolean =>
  value.trim().toLowerCase() === devValue

/**
 * An optional API credential where a blank value (`KEY=` left in a .env, or whitespace) means ABSENT -
 * the same hole `JOB_MATCH_THRESHOLD`'s preprocess closes - and with a FLOOR. A one-character key can
 * be configured and then cannot be redacted: the redactor drops every form of length <= 1 (a
 * one-character form would blank the whole string), so the key would be reported verbatim in a URL,
 * a message and a sample. "Redacted from every report" is only true above some length, so below the
 * floor the key is refused at boot instead of configured. 8 is a plausible minimum for a real
 * provider key, not a measured threshold.
 */
export const MIN_API_CREDENTIAL_CHARS = 8
const optionalCredential = () =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().min(MIN_API_CREDENTIAL_CHARS).optional(),
  )

/**
 * The vacancy-retention kill switch (SR-M-3, SR-M-6): exactly "true" or "false", any case; unset
 * means on. Any other value, the empty string included, fails boot, so a typo never reads as on.
 * The one parse: the env schema and `vacancyRetentionEnabled` (job-sourcing/retention.ts) both use it.
 */
export const VACANCY_RETENTION_ENABLED_SCHEMA = z
  .stringbool({ truthy: ['true'], falsy: ['false'] })
  .default(true)

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    API_PORT: z.coerce.number().default(3001),
    DATABASE_URL: z.string().min(1),
    GOOGLE_CLIENT_ID: z.string().min(1),
    GOOGLE_CLIENT_SECRET: z.string().min(1),
    GOOGLE_CALLBACK_URL: z.string().min(1),
    JWT_SECRET: z.string().min(32),
    SESSION_SECRET: z.string().min(32),
    // AES-256-GCM key for project credential passwords (at-rest encryption).
    // ≥32 chars of entropy; derived to exactly 32 bytes via SHA-256 in
    // CredentialsCryptoService. Generate: `openssl rand -hex 32`.
    // The dev default below is convenience-only — production safety is enforced
    // via refine() (NODE_ENV=production + dev default → throw).
    CREDENTIALS_ENC_KEY: z
      .string()
      .min(32)
      .default('dev-only-credentials-key-change-in-production-0000'),
    // Default — для локального dev (Vite на :3000). В production должен быть задан
    // явно через env (см. refine ниже — пустой default + NODE_ENV=production → ошибка).
    FRONTEND_URL: z.string().min(1).default('http://localhost:3000'),

    // CORS_ORIGINS: comma-separated list of exact allowed origins for CORS.
    // E.g. "https://app.cheekycheese.tech,https://cheekycheese.tech"
    // If unset, falls back to [FRONTEND_URL]. Dev-tunnel regexes (serveo.net)
    // are appended automatically in non-production when this is unset.
    // See parseCorsOrigins() in config/cors.ts for full allowlist build logic.
    CORS_ORIGINS: z.string().optional(),

    // TRUST_PROXY: when true, Fastify trusts X-Forwarded-* headers from the
    // reverse proxy (nginx). Required behind nginx TLS-termination so that
    // rate-limiters and logs see the real client IP (X-Forwarded-For) and
    // the correct protocol (X-Forwarded-Proto). Set to "true" in production.
    TRUST_PROXY: z
      .preprocess((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v), z.boolean())
      .default(false),

    // ── Rate-limiting (NestJS ThrottlerModule) ────────────────────────────────
    //
    // THROTTLER_TTL_MS: sliding window length in milliseconds for the global
    //   ThrottlerGuard. Default = 60 000 ms (1 minute) — production value.
    //   Increase in CI/test to widen the window (e.g. 3 600 000 = 1 hour).
    //
    // THROTTLER_LIMIT: maximum request count per IP within THROTTLER_TTL_MS.
    //   Default = 100 — production value.  Increase in CI/test (e.g. 2 000).
    //
    // THROTTLE_RELAXED: when "true" AND NODE_ENV !== "production", per-endpoint
    //   @Throttle() overrides on sensitive write routes (POST /contracts/sign,
    //   POST /tos/accept, POST /contracts/templates, POST /tos,
    //   POST /users/:id/contract/ready) are lifted to match the global limit,
    //   preventing 429 during E2E test suites that onboard many DROP users in
    //   a single 60-second window.
    //
    //   SECURITY GUARDRAIL: THROTTLE_RELAXED is silently ignored when
    //   NODE_ENV === "production" — ThrottlerConfigService enforces this.
    //   Prod operators cannot accidentally weaken rate limits via this flag.
    //   Default = false (strict per-endpoint limits active everywhere).
    // MEETING_RECORDER_AUTO_MATCH_ENABLED: master switch for linking an incoming
    //   recording to an interview automatically. **Default false — deliberately
    //   OFF in production today** (retro review of PR #865, SR-M-1 / SPEC-M-1).
    //
    //   Auto-match keys on `interviews.scheduled_at`, and no UI writes that field
    //   yet, so nothing legitimate can match: every recording goes to the ADMIN
    //   unmatched queue either way, i.e. flipping this off costs no behaviour.
    //   What it DOES close is the interim hole: `updateInterviewSchema` already
    //   accepts `scheduledAt`, so a SENIOR/HR calling `PATCH /interviews/:id`
    //   directly could set code + time, and because no real interview carries a
    //   time, the "exactly one candidate" (`LIMIT 2`) defence would never fire
    //   against them.
    //
    //   TO TURN IT ON: ship the interview date-time field so real interviews carry
    //   `scheduled_at` — only then does the ambiguity defence become effective —
    //   then set this to "true". Read once per ingest in
    //   `MeetingRecorderService.ingestSnapshot`.
    MEETING_RECORDER_AUTO_MATCH_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v), z.boolean())
      .default(false),

    // JOB_MATCH_RECONCILIATION_ENABLED: switch for the match reconciliation (r5 Task 4.6 S4b): drain
    //   the recompute worker right after every collection run ends (collected records ->
    //   opportunities -> matches, which feed the HR/ADMIN job queue), and every
    //   RECONCILE_PERIOD_HOURS sweep for stale opportunities as the safety net. **Default false**: unlike the collection crons (always on) it activates
    //   the recompute worker's writes to `job_opportunities` / `job_opportunity_matches`. May run
    //   alongside JOB_AVAILABILITY_RECONCILE_ENABLED: each consumes its own disjoint `reason`
    //   partition of `job_dirty_work`.
    JOB_MATCH_RECONCILIATION_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v), z.boolean())
      .default(false),

    // JOB_AVAILABILITY_RECONCILE_ENABLED: switch for the periodic availability reconciliation (r5
    //   Task 4.6 S8d): drain the dirty-work queue through the S8b/S8c machinery (SOURCE_RECORD ->
    //   inventory-counter updater; OPPORTUNITY -> re-derive availability + bump revision).
    //   **Default false**, DISTINCT from JOB_MATCH_RECONCILIATION_ENABLED: it ships dark. Not
    //   mutually exclusive with it: the two consume disjoint `reason` partitions of `job_dirty_work`
    //   (S-P1/S-P2), so both may be on.
    //   Flag-on preconditions (S8c review): SR-M-3 (reopen/S8f merged first) and SR-M-4
    //   ((source_type, namespace) unique + non-empty namespace for inventory-enabled sources).
    JOB_AVAILABILITY_RECONCILE_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v), z.boolean())
      .default(false),

    // VACANCY_RETENTION_ENABLED: kill switch for vacancy retention (owner 2026-11-25): the daily
    //   60-day sweep, the removal of a CLOSED/EXPIRED vacancy at detection, the intake skip of a
    //   posting published over 60 days ago, and the 60-day legacy `job_postings` purge. **Default
    //   true**; "false" (case-insensitive) turns it off, and then closers write CLOSED/EXPIRED as
    //   before, intake drops nothing for age and the legacy purge keeps its 90 days. Any value
    //   but "true"/"false" fails boot (SR-M-6). Read directly from the environment by
    //   `vacancyRetentionEnabled` (job-sourcing/retention.ts) through the same schema.
    VACANCY_RETENTION_ENABLED: VACANCY_RETENTION_ENABLED_SCHEMA,

    // JOB_ROLE_AI_ENABLED: switch for the bounded AI role-classification pass (senior roles PR 3):
    //   every 10 minutes it sends at most ROLE_AI_PASS_LIMIT PENDING vacancies to the extraction
    //   worker's `/classify-roles` and writes AI / UNCLEAR roles. **Default false**: it ships dark;
    //   with the worker env unset the pass stops at its first call (NOT_CONFIGURED) and writes nothing.
    JOB_ROLE_AI_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v), z.boolean())
      .default(false),
    // JOB_RELEVANCE_AI_ENABLED: switch for the bounded Jev vacancy-senior relevance pass (queue
    //   relevance PR1): every 10 minutes it sends at most RELEVANCE_PASS_LIMIT LEAD vacancies to Jev
    //   (the vacancy body and, per senior, an opaque key, roles and skills) and stores the fits.
    //   **Default false**: it ships dark; without JEV_API_KEY the pass stops at its first call
    //   (NOT_CONFIGURED) and writes nothing.
    JOB_RELEVANCE_AI_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v), z.boolean())
      .default(false),
    // JOB_ROLE_AI_DAILY_BUDGET: model calls the role pass makes per UTC day, counted in a
    //   `job_account_meters` row so a restart keeps the count; once spent the pass logs one
    //   ROLE_AI_SKIPPED DAILY_BUDGET line and only applies cached answers until 00:00 UTC.
    //   Range 1..144 (SR-L-5); blank = default.
    JOB_ROLE_AI_DAILY_BUDGET: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.coerce
        .number()
        .int()
        .min(1)
        .max(JOB_ROLE_AI_DAILY_BUDGET_CEILING)
        .default(DEFAULT_JOB_ROLE_AI_DAILY_BUDGET),
    ),

    // JOB_QUEUE_GENERATION_PURGE_ENABLED: switch for the daily purge of expired queue generations
    //   (r5 Task 6.2, MP-13 retention). **Default false**: r5 Task 1.4 keeps new-store cleanup
    //   disabled until the owner freezes the durations, so the owner flips it.
    JOB_QUEUE_GENERATION_PURGE_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v), z.boolean())
      .default(false),

    // JOB_DETAIL_GONE_CLOSURE_ENABLED: switch for the 404/410 detail-closure path (r5 Task 4.6
    //   S8g): a tested-contract board's (Greenhouse only) detail GONE closes the record with
    //   DETAIL_GONE evidence and enqueues its opportunities for the availability consumer; any other
    //   board's GONE never closes. **Default false**, owner flips. Inert until the ON_DEMAND flip
    //   (#10): do NOT enable before #10 lands (scope-aware `account()` + detail freshness anchor).
    JOB_DETAIL_GONE_CLOSURE_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v), z.boolean())
      .default(false),

    // JOB_QUEUE_BRIDGE_ENABLED: switch for the DOU queue bridge (r5 Task 4.6 S6a; ADR
    //   2026-10-31-dou-bridge-run-ownership, D-4). **Default false** in every environment. Read once
    //   at JobSourcingService construction; until S6c/S6d the flag-on path is the same code.
    JOB_QUEUE_BRIDGE_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v), z.boolean())
      .default(false),

    THROTTLER_TTL_MS: z.coerce.number().int().min(1_000).default(60_000),
    THROTTLER_LIMIT: z.coerce.number().int().min(1).default(100),
    THROTTLE_RELAXED: z
      .preprocess((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v), z.boolean())
      .default(false),

    // S3 / Cloudflare R2 (PHASE 6 — Documents).
    // Dev/CI defaults point to the local S3-compatible stand (RustFS, PR #709;
    // see docker-compose.yml).
    // AWS_* defaults to DEV_S3_ACCESS_KEY_ID/DEV_S3_SECRET_ACCESS_KEY for local
    // convenience; production safety enforced via refine() below
    // (NODE_ENV=production + a known dev default → throw).
    //
    // Provider matrix:
    //   RustFS (dev/CI)      — endpoint=http://localhost:9000, force-path-style=true,  SSE=false
    //   AWS S3 (prod)        — endpoint omit (AWS default),   force-path-style=false, SSE=true
    //   Cloudflare R2 (prod) — endpoint=https://<id>.r2.cloudflarestorage.com,
    //                          force-path-style=false, SSE=false
    //                          R2 encrypts all data at rest by default (AES-256 managed by
    //                          Cloudflare) without a client-side ServerSideEncryption header —
    //                          setting SSE=false with R2 is correct and does NOT reduce security.
    //
    // Prod: see docs/runbooks/s3-storage.md.
    S3_ENDPOINT: z.string().url().default('http://localhost:9000'),
    // S3_FORCE_PATH_STYLE: true for the local S3-compatible stand (path-style
    // URLs like http://localhost:9000/bucket/key). AWS S3 and Cloudflare R2
    // use virtual-hosted style (bucket.host/key) → set to false in prod.
    S3_FORCE_PATH_STYLE: z
      .preprocess((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v), z.boolean())
      .default(true),
    S3_REGION: z.string().default('us-east-1'),
    S3_BUCKET: z.string().default('crm-documents'),
    // S3_USE_SSE: controls whether PutObject carries the SSE-S3 (AES256) header.
    //   true  — AWS S3: enables server-side encryption via SDK header (free tier).
    //   false — local S3-compatible stand (dev/CI): no KMS backend configured,
    //           so requesting AES256 server-side encryption fails.
    //         — Cloudflare R2 (prod): R2 does not support the SSE-S3 protocol
    //           header and returns an error when it is present. R2 encrypts data
    //           at rest by default, so omitting this header is correct for R2.
    // Default false — safe for both dev/CI and R2 prod. Set true only for AWS S3.
    S3_USE_SSE: z
      .preprocess((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v), z.boolean())
      .default(false),
    AWS_ACCESS_KEY_ID: z.string().min(1).default(DEV_S3_ACCESS_KEY_ID),
    AWS_SECRET_ACCESS_KEY: z.string().min(1).default(DEV_S3_SECRET_ACCESS_KEY),

    // Meeting-recorder media can use an isolated S3/R2 bucket and credential set.
    // Every field is optional so existing deployments keep using the document
    // storage configuration until the dedicated media store is provisioned.
    MEETING_RECORDER_MEDIA_S3_ENDPOINT: z.string().url().optional(),
    MEETING_RECORDER_MEDIA_S3_FORCE_PATH_STYLE: z.preprocess(
      (v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v),
      z.boolean().optional(),
    ),
    MEETING_RECORDER_MEDIA_S3_REGION: z.string().min(1).optional(),
    MEETING_RECORDER_MEDIA_S3_BUCKET: z.string().min(1).optional(),
    MEETING_RECORDER_MEDIA_S3_USE_SSE: z.preprocess(
      (v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v),
      z.boolean().optional(),
    ),
    MEETING_RECORDER_MEDIA_AWS_ACCESS_KEY_ID: z.string().min(1).optional(),
    MEETING_RECORDER_MEDIA_AWS_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    MEETING_RECORDER_MEDIA_PART_URL_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .max(15 * 60)
      .optional(),
    MEETING_RECORDER_MEDIA_PLAYBACK_URL_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .max(30 * 60)
      .optional(),
    MEETING_RECORDER_MEDIA_UPLOAD_LIFETIME_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(6 * 24 * 60 * 60 * 1_000)
      .optional(),

    // task-vacancies-api: Cloudflare Turnstile secret used to verify the
    // public vacancy-apply endpoint. Default is Cloudflare's documented
    // "always passes" test secret — safe for dev/CI, never for production
    // (TurnstileService logs an error if it detects this default in prod;
    // see EtherscanService for the same pattern with ETHERSCAN_API_KEY).
    TURNSTILE_SECRET_KEY: z.string().min(1).default('1x0000000000000000000000000000000AA'),

    // task-google-indexing-api: Google Indexing API service-account credentials
    // used to push near-instant PUBLISHED/CLOSED notifications for vacancy
    // JobPosting pages (Google Jobs freshness). BOTH optional and left unset
    // in dev/CI on purpose — GoogleIndexingService detects the gap at
    // construction and runs in a no-op mode with a single boot warning
    // (never blocks vacancy publish/close). See apps/api/.env.example for the
    // provisioning runbook pointer.
    GOOGLE_INDEXING_SA_EMAIL: z.string().optional(),
    // Base64-encoded PEM private key for the same service account (RS256 JWT
    // signing, see GoogleIndexingService). Decoded once at construction time
    // — never logged.
    GOOGLE_INDEXING_SA_KEY_B64: z.string().optional(),

    // Origin used to build the public vacancy URL sent to the Google
    // Indexing API: `<origin>/careers/<slug>/` — trailing slash required,
    // matches how apps/landing canonicalizes the careers route. Defaults to
    // the production landing domain; override only for non-standard deploys.
    PUBLIC_LANDING_ORIGIN: z.string().url().default('https://cheekycheese.tech'),

    // task-telemetry-api: shared secret checked against the `X-Telemetry-Token`
    // header on GET /api/telemetry/digest (constant-time compare — see
    // TelemetryDigestTokenGuard). Consumed hourly/weekly by
    // .github/workflows/telemetry-digest.yml. Same refine()-guarded-default
    // pattern as TURNSTILE_SECRET_KEY: safe dev/CI default, hard-blocked in
    // production. Generate: `openssl rand -hex 32`.
    TELEMETRY_DIGEST_TOKEN: z
      .string()
      .min(32)
      .default('dev-only-telemetry-digest-token-change-in-production-0000'),
    // task-telemetry-api: secret input to the daily salt used to derive
    // `telemetry_events.session_hash` (sha256(userId + sha256(secret + UTC
    // date))) — see apps/api/src/telemetry/session-hash.ts. Never persisted,
    // never exposed to the client. Same dev-default + prod-refine pattern.
    // Generate: `openssl rand -hex 32`.
    TELEMETRY_SESSION_SALT: z
      .string()
      .min(32)
      .default('dev-only-telemetry-session-salt-change-in-production-0000'),

    // task-landing-contact-and-hiring-strip: Resend HTTP API key for the
    // public "Start a project" contact form (POST /api/public/contact).
    // Deliberately OPTIONAL with NO default (unlike TURNSTILE_SECRET_KEY /
    // TELEMETRY_*) — the owner does not have a real key yet. Left unset,
    // `ResendMailerService` boots fine (one warning log) and
    // `ContactController` responds 503 with the `CONTACT_PUBLIC_EMAIL`
    // fallback instead of ever attempting to send. See that service's module
    // doc for the full contract.
    RESEND_API_KEY: z.string().min(1).optional(),
    // "From" address Resend sends contact-form emails as. Must be a verified
    // sender/domain in the Resend account (provisioning is a devops task, see
    // apps/api/.env.example).
    CONTACT_FROM_EMAIL: z.email().default('site@cheekycheese.tech'),
    // Visible fallback address shown to visitors (landing UI + the 502/503
    // error copy below) when the form itself is unavailable or fails.
    CONTACT_PUBLIC_EMAIL: z.email().default('hr@cheekycheese.tech'),

    // task-resume-base: Cloudflare Workers AI credentials used ONCE per resume
    // upload to turn extracted text into structured content. Same
    // deliberately-OPTIONAL-with-no-default pattern as RESEND_API_KEY: left
    // unset (dev/CI, and any deploy where the secrets are absent) the API boots
    // fine, `ResumeAiService` logs one warning and reports
    // `AI_NOT_CONFIGURED`, and the resume form stays fully usable by hand —
    // never a boot failure, never a silent live call in tests.
    // Both secrets already exist in GitHub and are wired into
    // .github/workflows/deploy.yml (PR #494).
    CLOUDFLARE_ACCOUNT_ID: z.string().min(1).optional(),
    CLOUDFLARE_AI_TOKEN: z.string().min(1).optional(),

    // Shared inference layer (@crm/inference). All optional, no default: an absent key
    // degrades the feature to NOT_CONFIGURED, never fails boot. The hosts for JEV/OpenRouter are
    // package constants (no env base-URL); the LOCAL provider is operator-configured and must be
    // HTTPS or loopback. Distinct from CLOUDFLARE_* above.
    JEV_API_KEY: z.string().min(1).optional(),
    OPENROUTER_API_KEY: z.string().min(1).optional(),
    LOCAL_MODEL_URL: z
      .string()
      .url()
      .refine(
        (v) => {
          const u = new URL(v)
          return u.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
        },
        {
          message:
            'LOCAL_MODEL_URL must be https:// or a loopback host (localhost/127.0.0.1/[::1])',
        },
      )
      .optional(),
    LOCAL_MODEL_KEY: z.string().min(1).optional(),
    LOCAL_MODEL_NAME: z.string().min(1).optional(),
    // `router` is the extraction worker's selector, never the API's (ADR §2.4).
    INFERENCE_EXTRACTION_PROVIDER: z.enum(['local', 'openrouter']).optional(),

    // Vacancy-sourcing quota providers (r5 Task 3.5). All optional, no default: an absent OR
    // blank key leaves that provider unconfigured, never fails boot and never yields an empty
    // credential. Each is its OWN credential — never derived from
    // CLOUDFLARE_* (C-21). Read only by `job-sourcing/quota-credentials.ts`, which also hands
    // the value to `CollectionContext.secrets` for redaction.
    JOOBLE_API_KEY: optionalCredential(),
    /** RapidAPI key for JSearch. */
    RAPIDAPI_KEY: optionalCredential(),
    THEIRSTACK_API_KEY: optionalCredential(),
    REED_API_KEY: optionalCredential(),
    /** Web3.career API token; the API takes it as the `token` query parameter. */
    WEB3CAREER_API_TOKEN: optionalCredential(),
    /** Findwork API token; sent as `Authorization: Token <token>`. */
    FINDWORK_API_TOKEN: optionalCredential(),
    ADZUNA_APP_ID: optionalCredential(),
    ADZUNA_APP_KEY: optionalCredential(),
    CAREERJET_AFFID: optionalCredential(),
    /**
     * The server's own public egress IP, sent as Careerjet's required `user_ip`. An IPv4 or IPv6
     * address, blank = unset; not the credential floor (`1.1.1.1` is 7 characters and still redactable).
     */
    CAREERJET_USER_IP: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.union([z.ipv4(), z.ipv6()]).optional(),
    ),

    // r5 Task 2.5 T5 — how long one daily handler (02:30 HTML, 05:00 API) keeps claiming sources.
    // Ceiling 2 h so the 02:30 window is over before the 05:00 one starts; blank = default.
    JOB_COLLECTION_WINDOW_MS: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.coerce
        .number()
        .int()
        .min(1_000)
        .max(JOB_COLLECTION_WINDOW_CEILING_MS)
        .default(DEFAULT_JOB_COLLECTION_WINDOW_MS),
    ),

    // Backlog 436 — how many resume verification runs (model calls, renders) one API process
    // executes at once; further runs wait in FIFO order. Positive integer; blank = default.
    RESUME_VERIFICATION_MAX_CONCURRENT_RUNS: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.coerce.number().int().min(1).default(DEFAULT_RESUME_VERIFICATION_MAX_CONCURRENT_RUNS),
    ),

    // Tailored resumes (tailored-resume D11). TAILORED_RESUME_ENABLED: **default false**, owner
    //   flips it at go-live; while false every tailored endpoint answers 404 and nothing writes
    //   `tailored_resumes`. MAX_CONCURRENT_RUNS: runs one API process executes at once, the rest
    //   wait FIFO. DAILY_TEAM_CAP: generations a team may start per Kyiv day. Both a positive
    //   integer; blank = default.
    TAILORED_RESUME_ENABLED: z
      .preprocess((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v), z.boolean())
      .default(false),
    TAILORED_RESUME_MAX_CONCURRENT_RUNS: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.coerce.number().int().min(1).default(DEFAULT_TAILORED_RESUME_MAX_CONCURRENT_RUNS),
    ),
    TAILORED_RESUME_DAILY_TEAM_CAP: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.coerce.number().int().min(1).default(DEFAULT_TAILORED_RESUME_DAILY_TEAM_CAP),
    ),

    // task-vacancy-matching §3 — the stack-match score below which a suggestion
    // is COLLAPSED (still counted, still one click away; never discarded).
    //
    // A SETTING, not a constant, because the right value depends on data we do
    // not control: the score's denominator is how many skills the senior listed,
    // so a studio whose seniors write 40 skills needs a lower threshold than one
    // whose seniors write 8. 0.2 is a deliberately forgiving default — the cost
    // of collapsing a good vacancy is higher than of showing a mediocre one.
    //
    // `.min(0).max(1)` is the guardrail that matters: `z.coerce.number()` turns
    // "abc" into NaN and "1e21" into a finite monster, and BOTH would sail
    // through a bare `.number()` — NaN because every comparison against it is
    // false (so nothing is ever below the threshold: the filter silently turns
    // itself off), 1e21 because everything is below it (so the queue silently
    // empties). Zod rejects both here, at boot, loudly. This is the same defect
    // class the budget code guards against; see source-budget.ts.
    //
    // The `preprocess` closes the one hole the range check does NOT: an EMPTY
    // value. `JOB_MATCH_THRESHOLD=` in a .env file (a blank line left behind
    // when someone clears a setting) coerces to the number 0, which passes
    // `.min(0)` and means "collapse nothing" — the filter switched off by an
    // accident that looks like a no-op. Measured, not assumed: `z.coerce.number()
    // .min(0).max(1)` accepts `""` as 0. Blank now falls through to the default
    // instead, so a cleared setting restores the standard behaviour rather than
    // silently removing it.
    // `.default()` sits INSIDE the preprocess on purpose: it only fires for an
    // `undefined` INPUT to the schema it is attached to, so an outer default
    // would never see the `undefined` this preprocess produces for a blank
    // string — the coercion would turn it into NaN first.
    JOB_MATCH_THRESHOLD: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.coerce.number().min(0).max(1).default(DEFAULT_JOB_MATCH_THRESHOLD),
    ),

    // backlog 113 — GET /api/health's build fingerprint. Populated ONLY by
    // the Docker image build: deploy.yml resolves the git SHA it is about to
    // tag the image with and passes it (plus a build timestamp) as
    // `--build-arg`s to apps/api/Dockerfile, which bakes them in as plain
    // `ENV` in the runtime stage — there is no `.git` directory inside the
    // container to read this from at request time. Deliberately NO default:
    // a fabricated value here would be indistinguishable from a real build
    // identity to whoever is reading the health check to answer "did prod
    // actually redeploy" — HealthController falls back to the literal string
    // 'unknown' at the response layer instead (see that file), which is
    // never mistakable for a real commit hash. BUILD_TIME is intentionally a
    // loose string (an ISO-8601 UTC timestamp in practice) — it is shown,
    // never parsed, so there is nothing to gain from strict format
    // validation here.
    //
    // security-review round 2 (task-cascade-apply, SR-H-1) — GIT_COMMIT
    // is REFERENCE DATA ("did prod redeploy"), never something the running
    // process needs in order to work, so a value that fails the hex-SHA
    // shape check must collapse to "absent" (→ HealthController's 'unknown'
    // fallback) exactly like the blank-string case below, NOT throw and take
    // the whole API down. Two deploy.yml paths feed this build-arg: the
    // automatic ones compute the SHA with a command, but the manual
    // workflow_dispatch `image_tag` input is free text the operator types —
    // and the documented emergency-rollback flow (docs/runbooks/deployment.md
    // §Rollback) sends that operator to a GHCR tag list where a non-SHA tag
    // (e.g. the moving `main` tag deploy.yml itself pushes) sits right next
    // to the real SHAs. A typo there used to crash-loop the API during the
    // exact moment someone is already fixing a different incident. Regex
    // validation stays — it is what DECIDES "does this look real", it just
    // no longer gets to veto boot.
    // The `.regex()` message text below can never actually reach a caller:
    // the preprocess function directly above returns EITHER `trimmed` (only
    // once `GIT_COMMIT_SHAPE.test(trimmed)` has already passed) OR
    // `undefined` — and `.optional()` skips the regex entirely for
    // `undefined`. So by the time this `.regex()` step runs at all, the
    // value has already been proven, with the SAME regex, to match. No
    // input reaches `.regex()` and fails it, so no test can observe this
    // message's text changing — mutating it is silent by construction, not
    // a coverage gap. Kept as defense-in-depth documentation of the
    // invariant (a future edit that decouples the preprocess's shape check
    // from this one would need it), not as reachable validation.
    GIT_COMMIT: z.preprocess((v) => {
      if (typeof v !== 'string') return v
      const trimmed = v.trim()
      return GIT_COMMIT_SHAPE.test(trimmed) ? trimmed : undefined
    }, z.string().regex(GIT_COMMIT_SHAPE, GIT_COMMIT_REGEX_MESSAGE).optional()),
    BUILD_TIME: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.string().min(1).optional(),
    ),
  })
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' ||
      !isDevCredentialMatch(env.AWS_ACCESS_KEY_ID, DEV_S3_ACCESS_KEY_ID),
    {
      message: `AWS_ACCESS_KEY_ID must be overridden in production (the ${DEV_S3_ACCESS_KEY_ID} value is the dev/CI default)`,
      path: ['AWS_ACCESS_KEY_ID'],
    },
  )
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' || !isDevCredentialMatch(env.AWS_ACCESS_KEY_ID, 'minioadmin'),
    {
      message:
        'AWS_ACCESS_KEY_ID must be overridden in production (a legacy dev-only default was detected)',
      path: ['AWS_ACCESS_KEY_ID'],
    },
  )
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' ||
      !isDevCredentialMatch(env.AWS_SECRET_ACCESS_KEY, DEV_S3_SECRET_ACCESS_KEY),
    {
      message: `AWS_SECRET_ACCESS_KEY must be overridden in production (the ${DEV_S3_SECRET_ACCESS_KEY} value is the dev/CI default)`,
      path: ['AWS_SECRET_ACCESS_KEY'],
    },
  )
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' ||
      !isDevCredentialMatch(env.AWS_SECRET_ACCESS_KEY, 'minioadmin'),
    {
      message:
        'AWS_SECRET_ACCESS_KEY must be overridden in production (a legacy dev-only default was detected)',
      path: ['AWS_SECRET_ACCESS_KEY'],
    },
  )
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' ||
      env.CREDENTIALS_ENC_KEY !== 'dev-only-credentials-key-change-in-production-0000',
    {
      message:
        'CREDENTIALS_ENC_KEY must be overridden in production (the dev default leaks all credential passwords). Generate: openssl rand -hex 32',
      path: ['CREDENTIALS_ENC_KEY'],
    },
  )
  .refine(
    (env) => env.NODE_ENV !== 'production' || !env.CREDENTIALS_ENC_KEY.startsWith('change_me'),
    {
      message:
        'CREDENTIALS_ENC_KEY must not use the placeholder value in production (change_me_* prefix detected). Generate: openssl rand -hex 32',
      path: ['CREDENTIALS_ENC_KEY'],
    },
  )
  // sec MED-1 / F2: TurnstileService previously only LOGGED an error when the
  // dev "always passes" default reached production — the app still booted
  // and the public vacancy-apply endpoint accepted ANY token (fail-open).
  // Mirrors the AWS_ACCESS_KEY_ID refine() above — fail-fast boot instead.
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' ||
      env.TURNSTILE_SECRET_KEY !== '1x0000000000000000000000000000000AA',
    {
      message:
        'TURNSTILE_SECRET_KEY must be overridden in production (the default is Cloudflare\'s "always passes" test secret — leaving it set disables anti-bot protection on the public vacancy-apply endpoint)',
      path: ['TURNSTILE_SECRET_KEY'],
    },
  )
  // task-telemetry-api: the dev default is public (checked into this file) —
  // leaving it in production would let anyone read the digest endpoint
  // (error stacks + userId/role context) with no real auth.
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' ||
      env.TELEMETRY_DIGEST_TOKEN !== 'dev-only-telemetry-digest-token-change-in-production-0000',
    {
      message:
        'TELEMETRY_DIGEST_TOKEN must be overridden in production (the dev default is public — leaving it set lets anyone read GET /api/telemetry/digest). Generate: openssl rand -hex 32',
      path: ['TELEMETRY_DIGEST_TOKEN'],
    },
  )
  // task-telemetry-api: the dev default is public — leaving it in production
  // would let anyone reconstruct a real user's daily session_hash (defeats
  // the whole point of hashing instead of storing the raw userId).
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' ||
      env.TELEMETRY_SESSION_SALT !== 'dev-only-telemetry-session-salt-change-in-production-0000',
    {
      message:
        'TELEMETRY_SESSION_SALT must be overridden in production (the dev default is public — leaving it set defeats session_hash privacy). Generate: openssl rand -hex 32',
      path: ['TELEMETRY_SESSION_SALT'],
    },
  )

export type Env = z.infer<typeof envSchema>

// Note: FRONTEND_URL default 'http://localhost:3000' допустим только в dev/test.
// В production требуется явное значение env — иначе callback Google OAuth уйдёт на
// localhost вместо реального домена. Reach the refine via validateEnv (raw config).
export function validateEnv(config: Record<string, unknown>): Env {
  if (config.NODE_ENV === 'production' && !config.FRONTEND_URL) {
    throw new Error(
      'Invalid environment variables:\n  FRONTEND_URL: required in production (no default allowed)',
    )
  }
  // The key's name only, never its value.
  const workerOnly = WORKER_ONLY_ENV_KEYS.filter((k) => config[k] !== undefined && config[k] !== '')
  if (workerOnly.length > 0) {
    const issues = workerOnly.map((k) => `  ${k}: worker-only key, not allowed in the API env`)
    throw new Error(`Invalid environment variables:\n${issues.join('\n')}`)
  }
  const result = envSchema.safeParse(config)
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n')
    throw new Error(`Invalid environment variables:\n${issues}`)
  }
  return result.data
}
