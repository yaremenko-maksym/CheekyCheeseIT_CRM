import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseEnv } from 'node:util'
import { ConfigModule, ConfigService } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'
import { validateEnv, MIN_API_CREDENTIAL_CHARS } from './env'

/**
 * Unit tests for validateEnv:
 *
 * Section A — CREDENTIALS_ENC_KEY fail-closed (MED-1 security, PR #178):
 *   1. placeholder prefix ("change_me…") in production → throw
 *   2. placeholder prefix in development → ok
 *   3. valid hex key in production → ok
 *
 * Section B — CORS_ORIGINS env schema (PR3b):
 *   4. CORS_ORIGINS optional — omitted → ok, field undefined
 *   5. CORS_ORIGINS provided as string → ok, stored as-is (parsing is in cors.ts)
 *
 * Section C — TRUST_PROXY boolean preprocess (PR3b):
 *   6. 'true' string → parsed as boolean true
 *   7. 'false' string → parsed as boolean false
 *   8. omitted → defaults to false
 *   9. boolean true (direct) → kept as true
 *
 * Section D — Throttler env-config (env-config PR):
 *   10. THROTTLER_TTL_MS — omitted → default 60_000
 *   11. THROTTLER_TTL_MS — provided as numeric string → coerced to number
 *   12. THROTTLER_TTL_MS — below min 1_000 → throw
 *   13. THROTTLER_LIMIT — omitted → default 100
 *   14. THROTTLER_LIMIT — provided as numeric string → coerced to number
 *   15. THROTTLE_RELAXED — omitted → default false
 *   16. THROTTLE_RELAXED — 'true' string → boolean true
 *   17. THROTTLE_RELAXED — 'false' string → boolean false
 */

const BASE_DEV = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgres://user:pass@localhost:5432/crm',
  GOOGLE_CLIENT_ID: 'google-client-id',
  GOOGLE_CLIENT_SECRET: 'google-client-secret',
  GOOGLE_CALLBACK_URL: 'http://localhost:3001/api/auth/google/callback',
  JWT_SECRET: 'jwt-secret-at-least-32-chars-000000',
  SESSION_SECRET: 'session-secret-at-least-32-chars-0',
  FRONTEND_URL: 'http://localhost:3000',
  AWS_ACCESS_KEY_ID: 'crmdevaccesskey',
  AWS_SECRET_ACCESS_KEY: 'crmdevsecretkey',
}

// Valid 64-char hex (32 bytes) — passes the min(32) check and has no placeholder prefix.
const VALID_HEX_KEY = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'

// The placeholder that ships in .env.example for production onboarding.
const EXAMPLE_PLACEHOLDER = 'change_me_run_openssl_rand_hex_32'

describe('validateEnv — CREDENTIALS_ENC_KEY fail-closed', () => {
  it('throws in production when CREDENTIALS_ENC_KEY starts with change_me (placeholder)', () => {
    expect(() =>
      validateEnv({
        ...BASE_DEV,
        NODE_ENV: 'production',
        AWS_ACCESS_KEY_ID: 'real-access-key-id',
        AWS_SECRET_ACCESS_KEY: 'real-secret-access-key',
        CREDENTIALS_ENC_KEY: EXAMPLE_PLACEHOLDER,
      }),
    ).toThrow(/change_me/)
  })

  it('allows CREDENTIALS_ENC_KEY starting with change_me in development (convenience default)', () => {
    expect(() =>
      validateEnv({
        ...BASE_DEV,
        NODE_ENV: 'development',
        CREDENTIALS_ENC_KEY: EXAMPLE_PLACEHOLDER,
      }),
    ).not.toThrow()
  })

  it('allows a valid hex CREDENTIALS_ENC_KEY in production', () => {
    expect(() =>
      validateEnv({
        ...BASE_DEV,
        NODE_ENV: 'production',
        AWS_ACCESS_KEY_ID: 'real-access-key-id',
        AWS_SECRET_ACCESS_KEY: 'real-secret-access-key',
        CREDENTIALS_ENC_KEY: VALID_HEX_KEY,
        TURNSTILE_SECRET_KEY: 'real-cloudflare-turnstile-secret',
        // task-telemetry-api: real prod values — this test predates
        // TELEMETRY_DIGEST_TOKEN/TELEMETRY_SESSION_SALT's own prod-refine
        // (Section H) and would otherwise now throw on THEIR dev defaults.
        TELEMETRY_DIGEST_TOKEN: 'real-telemetry-digest-token-not-the-dev-default-000',
        TELEMETRY_SESSION_SALT: 'real-telemetry-session-salt-not-the-dev-default-000',
      }),
    ).not.toThrow()
  })
})

describe('validateEnv — CORS_ORIGINS (optional string)', () => {
  it('accepts config without CORS_ORIGINS (field becomes undefined)', () => {
    const env = validateEnv({ ...BASE_DEV })
    expect(env.CORS_ORIGINS).toBeUndefined()
  })

  it('accepts CORS_ORIGINS as a comma-separated string and stores it as-is', () => {
    const env = validateEnv({
      ...BASE_DEV,
      CORS_ORIGINS: 'https://app.cheekycheese.tech,https://cheekycheese.tech',
    })
    expect(env.CORS_ORIGINS).toBe('https://app.cheekycheese.tech,https://cheekycheese.tech')
  })
})

describe('validateEnv — TRUST_PROXY boolean preprocess', () => {
  it("parses string 'true' as boolean true", () => {
    const env = validateEnv({ ...BASE_DEV, TRUST_PROXY: 'true' })
    expect(env.TRUST_PROXY).toBe(true)
  })

  it("parses string 'false' as boolean false", () => {
    const env = validateEnv({ ...BASE_DEV, TRUST_PROXY: 'false' })
    expect(env.TRUST_PROXY).toBe(false)
  })

  it("parses string 'TRUE' (uppercase) as boolean true", () => {
    const env = validateEnv({ ...BASE_DEV, TRUST_PROXY: 'TRUE' })
    expect(env.TRUST_PROXY).toBe(true)
  })

  it('defaults TRUST_PROXY to false when omitted', () => {
    const env = validateEnv({ ...BASE_DEV })
    expect(env.TRUST_PROXY).toBe(false)
  })

  it('accepts boolean true directly (non-string env scenario)', () => {
    const env = validateEnv({ ...BASE_DEV, TRUST_PROXY: true })
    expect(env.TRUST_PROXY).toBe(true)
  })
})

describe('validateEnv — Throttler env-config (Section D)', () => {
  it('THROTTLER_TTL_MS defaults to 60_000 when omitted', () => {
    const env = validateEnv({ ...BASE_DEV })
    expect(env.THROTTLER_TTL_MS).toBe(60_000)
  })

  it('THROTTLER_TTL_MS coerces numeric string to number', () => {
    const env = validateEnv({ ...BASE_DEV, THROTTLER_TTL_MS: '3600000' })
    expect(env.THROTTLER_TTL_MS).toBe(3_600_000)
  })

  it('THROTTLER_TTL_MS below minimum (1_000) throws', () => {
    expect(() => validateEnv({ ...BASE_DEV, THROTTLER_TTL_MS: '500' })).toThrow()
  })

  it('THROTTLER_LIMIT defaults to 100 when omitted', () => {
    const env = validateEnv({ ...BASE_DEV })
    expect(env.THROTTLER_LIMIT).toBe(100)
  })

  it('THROTTLER_LIMIT coerces numeric string to number', () => {
    const env = validateEnv({ ...BASE_DEV, THROTTLER_LIMIT: '2000' })
    expect(env.THROTTLER_LIMIT).toBe(2000)
  })

  it('THROTTLE_RELAXED defaults to false when omitted', () => {
    const env = validateEnv({ ...BASE_DEV })
    expect(env.THROTTLE_RELAXED).toBe(false)
  })

  it("THROTTLE_RELAXED parses string 'true' as boolean true", () => {
    const env = validateEnv({ ...BASE_DEV, THROTTLE_RELAXED: 'true' })
    expect(env.THROTTLE_RELAXED).toBe(true)
  })

  it("THROTTLE_RELAXED parses string 'false' as boolean false", () => {
    const env = validateEnv({ ...BASE_DEV, THROTTLE_RELAXED: 'false' })
    expect(env.THROTTLE_RELAXED).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// MEETING_RECORDER_AUTO_MATCH_ENABLED — the auto-match master switch.
//
// The default is the security property, not a convenience: auto-match keys on
// `interviews.scheduled_at`, which `PATCH /interviews/:id` lets a SENIOR/HR set
// directly, and until the UI writes real times the "exactly one candidate"
// defence cannot fire. Shipping with this ON would be the interim hole
// (retro review of PR #865 — SR-M-1 / SPEC-M-1).
describe('validateEnv — MEETING_RECORDER_AUTO_MATCH_ENABLED', () => {
  it('defaults to false when omitted — auto-match ships OFF', () => {
    const env = validateEnv({ ...BASE_DEV })
    expect(env.MEETING_RECORDER_AUTO_MATCH_ENABLED).toBe(false)
  })

  it("parses string 'true' as boolean true (the deliberate opt-in)", () => {
    const env = validateEnv({ ...BASE_DEV, MEETING_RECORDER_AUTO_MATCH_ENABLED: 'true' })
    expect(env.MEETING_RECORDER_AUTO_MATCH_ENABLED).toBe(true)
  })

  // `validateEnv` takes Record<string, unknown>, and the preprocess deliberately
  // passes a non-string through untouched. Without that branch a real boolean
  // would reach `.toLowerCase()` and throw, so this pins it rather than the shape
  // of the ternary.
  it('accepts an actual boolean unchanged (the non-string preprocess branch)', () => {
    expect(
      validateEnv({ ...BASE_DEV, MEETING_RECORDER_AUTO_MATCH_ENABLED: true })
        .MEETING_RECORDER_AUTO_MATCH_ENABLED,
    ).toBe(true)
    expect(
      validateEnv({ ...BASE_DEV, MEETING_RECORDER_AUTO_MATCH_ENABLED: false })
        .MEETING_RECORDER_AUTO_MATCH_ENABLED,
    ).toBe(false)
  })

  it("parses string 'false' and mixed case", () => {
    expect(
      validateEnv({ ...BASE_DEV, MEETING_RECORDER_AUTO_MATCH_ENABLED: 'false' })
        .MEETING_RECORDER_AUTO_MATCH_ENABLED,
    ).toBe(false)
    expect(
      validateEnv({ ...BASE_DEV, MEETING_RECORDER_AUTO_MATCH_ENABLED: 'TRUE' })
        .MEETING_RECORDER_AUTO_MATCH_ENABLED,
    ).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Section E — S3_USE_SSE + Cloudflare R2 compatibility
//   18. S3_USE_SSE omitted → defaults to false (R2-safe)
//   19. S3_USE_SSE='false' string → boolean false (R2 prod path)
//   20. S3_USE_SSE='true' string → boolean true (AWS S3 path)
//   21. R2 prod config (SSE=false, real creds, R2 endpoint) → valid
//   22. S3_FORCE_PATH_STYLE='false' string → boolean false (R2/AWS prod)
// ---------------------------------------------------------------------------

const BASE_PROD_CREDS = {
  ...BASE_DEV,
  NODE_ENV: 'production',
  AWS_ACCESS_KEY_ID: 'real-r2-access-key-id',
  AWS_SECRET_ACCESS_KEY: 'real-r2-secret-access-key',
  CREDENTIALS_ENC_KEY: VALID_HEX_KEY,
  FRONTEND_URL: 'https://app.cheekycheese.tech',
  TURNSTILE_SECRET_KEY: 'real-cloudflare-turnstile-secret',
  // task-telemetry-api (Section H below) — real prod values so pre-existing
  // "allows ... in production" tests elsewhere in this file (which spread
  // BASE_PROD_CREDS without overriding these two) don't newly throw.
  TELEMETRY_DIGEST_TOKEN: 'real-telemetry-digest-token-not-the-dev-default-000',
  TELEMETRY_SESSION_SALT: 'real-telemetry-session-salt-not-the-dev-default-000',
}

describe('validateEnv — S3_USE_SSE and Cloudflare R2 compatibility (Section E)', () => {
  it('S3_USE_SSE defaults to false when omitted (R2-safe default)', () => {
    const env = validateEnv({ ...BASE_DEV })
    expect(env.S3_USE_SSE).toBe(false)
  })

  it("S3_USE_SSE='false' string is parsed as boolean false", () => {
    const env = validateEnv({ ...BASE_DEV, S3_USE_SSE: 'false' })
    expect(env.S3_USE_SSE).toBe(false)
  })

  it("S3_USE_SSE='true' string is parsed as boolean true (AWS S3 path)", () => {
    const env = validateEnv({ ...BASE_DEV, S3_USE_SSE: 'true' })
    expect(env.S3_USE_SSE).toBe(true)
  })

  it('R2 prod config (SSE=false, real creds, R2 endpoint) passes validation', () => {
    // Cloudflare R2 does not support the SSE-S3 protocol header and encrypts
    // data at rest by default — S3_USE_SSE=false is correct and secure for R2.
    expect(() =>
      validateEnv({
        ...BASE_PROD_CREDS,
        S3_ENDPOINT: 'https://abc123.r2.cloudflarestorage.com',
        S3_FORCE_PATH_STYLE: 'false',
        S3_USE_SSE: 'false',
      }),
    ).not.toThrow()
  })

  it('parses an isolated meeting-recorder R2 configuration without changing document storage', () => {
    const env = validateEnv({
      ...BASE_DEV,
      MEETING_RECORDER_MEDIA_S3_ENDPOINT: 'https://abc123.r2.cloudflarestorage.com',
      MEETING_RECORDER_MEDIA_S3_FORCE_PATH_STYLE: 'false',
      MEETING_RECORDER_MEDIA_S3_REGION: 'auto',
      MEETING_RECORDER_MEDIA_S3_BUCKET: 'crm-meeting-recorder-media-r0',
      MEETING_RECORDER_MEDIA_S3_USE_SSE: 'false',
      MEETING_RECORDER_MEDIA_AWS_ACCESS_KEY_ID: 'media-access-key',
      MEETING_RECORDER_MEDIA_AWS_SECRET_ACCESS_KEY: 'media-secret-key',
      MEETING_RECORDER_MEDIA_PART_URL_TTL_SECONDS: '2',
      MEETING_RECORDER_MEDIA_PLAYBACK_URL_TTL_SECONDS: '3',
      MEETING_RECORDER_MEDIA_UPLOAD_LIFETIME_MS: '4000',
    })

    expect(env.S3_BUCKET).toBe('crm-documents')
    expect(env.MEETING_RECORDER_MEDIA_S3_BUCKET).toBe('crm-meeting-recorder-media-r0')
    expect(env.MEETING_RECORDER_MEDIA_S3_FORCE_PATH_STYLE).toBe(false)
    expect(env.MEETING_RECORDER_MEDIA_S3_USE_SSE).toBe(false)
    expect(env.MEETING_RECORDER_MEDIA_PART_URL_TTL_SECONDS).toBe(2)
    expect(env.MEETING_RECORDER_MEDIA_PLAYBACK_URL_TTL_SECONDS).toBe(3)
    expect(env.MEETING_RECORDER_MEDIA_UPLOAD_LIFETIME_MS).toBe(4000)
  })

  it('parses meeting-recorder media boolean strings case-insensitively', () => {
    const enabled = validateEnv({
      ...BASE_DEV,
      MEETING_RECORDER_MEDIA_S3_FORCE_PATH_STYLE: 'TRUE',
      MEETING_RECORDER_MEDIA_S3_USE_SSE: 'TRUE',
    })
    expect(enabled.MEETING_RECORDER_MEDIA_S3_FORCE_PATH_STYLE).toBe(true)
    expect(enabled.MEETING_RECORDER_MEDIA_S3_USE_SSE).toBe(true)

    const disabled = validateEnv({
      ...BASE_DEV,
      MEETING_RECORDER_MEDIA_S3_FORCE_PATH_STYLE: 'false',
      MEETING_RECORDER_MEDIA_S3_USE_SSE: 'false',
    })
    expect(disabled.MEETING_RECORDER_MEDIA_S3_FORCE_PATH_STYLE).toBe(false)
    expect(disabled.MEETING_RECORDER_MEDIA_S3_USE_SSE).toBe(false)
  })

  it('enforces the exact meeting-recorder media expiry ceilings', () => {
    const max = validateEnv({
      ...BASE_DEV,
      MEETING_RECORDER_MEDIA_PART_URL_TTL_SECONDS: '900',
      MEETING_RECORDER_MEDIA_PLAYBACK_URL_TTL_SECONDS: '1800',
      MEETING_RECORDER_MEDIA_UPLOAD_LIFETIME_MS: String(6 * 24 * 60 * 60 * 1_000),
    })
    expect(max.MEETING_RECORDER_MEDIA_PART_URL_TTL_SECONDS).toBe(900)
    expect(max.MEETING_RECORDER_MEDIA_PLAYBACK_URL_TTL_SECONDS).toBe(1800)
    expect(max.MEETING_RECORDER_MEDIA_UPLOAD_LIFETIME_MS).toBe(518_400_000)

    expect(() =>
      validateEnv({ ...BASE_DEV, MEETING_RECORDER_MEDIA_PART_URL_TTL_SECONDS: '901' }),
    ).toThrow()
    expect(() =>
      validateEnv({ ...BASE_DEV, MEETING_RECORDER_MEDIA_PLAYBACK_URL_TTL_SECONDS: '1801' }),
    ).toThrow()
    expect(() =>
      validateEnv({ ...BASE_DEV, MEETING_RECORDER_MEDIA_UPLOAD_LIFETIME_MS: '518400001' }),
    ).toThrow()
  })

  it('AWS S3 prod config (SSE=true, no custom endpoint) passes validation', () => {
    expect(() =>
      validateEnv({
        ...BASE_PROD_CREDS,
        S3_ENDPOINT: 'https://s3.amazonaws.com',
        S3_FORCE_PATH_STYLE: 'false',
        S3_USE_SSE: 'true',
      }),
    ).not.toThrow()
  })

  it("S3_FORCE_PATH_STYLE='false' string is parsed as boolean false (R2/AWS prod)", () => {
    const env = validateEnv({ ...BASE_DEV, S3_FORCE_PATH_STYLE: 'false' })
    expect(env.S3_FORCE_PATH_STYLE).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Section I — AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY fail-closed
// (task-remove-minio-app): the dev/CI default points at the local S3-compatible
// stand (RustFS — PR #709); production must override both. The pre-migration
// MinIO-era default ('minioadmin') is guarded too, so a stale .env carried
// over from before PR #709 still fails closed.
//   39. throws in production when AWS_ACCESS_KEY_ID is the current dev/CI default
//   40. throws in production when AWS_SECRET_ACCESS_KEY is the current dev/CI default
//   41. throws in production when AWS_ACCESS_KEY_ID is the legacy 'minioadmin' value
//   42. throws in production when AWS_SECRET_ACCESS_KEY is the legacy 'minioadmin' value
//   43. allows real AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY values in production
//   44. defaults to the current dev/CI credentials when omitted in development
//
// security-review fix-round 1 (SR-L-1/SR-L-2, task-remove-minio-app): the
// four refine()s above used to compare with a plain `===`, so a dev default
// carried over with different case/whitespace slipped past the guard.
//   45. throws when AWS_ACCESS_KEY_ID matches the dev default with different case/whitespace
//   46. throws when AWS_SECRET_ACCESS_KEY matches the dev default with different case/whitespace
//   47. throws when AWS_ACCESS_KEY_ID matches the legacy minioadmin value with different case
//   48. throws when AWS_SECRET_ACCESS_KEY matches the legacy minioadmin value with different case
//   49. throws when AWS_ACCESS_KEY_ID is omitted in production (falls back to the dev default)
//   50. throws when AWS_SECRET_ACCESS_KEY is omitted in production (falls back to the dev default)
//   51. allows AWS_ACCESS_KEY_ID='minioadmin' in development (the legacy guard is production-only)
//   52. allows AWS_SECRET_ACCESS_KEY='minioadmin' in development (the legacy guard is production-only)
// ---------------------------------------------------------------------------

describe('validateEnv — AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY fail-closed (Section I)', () => {
  it('throws in production when AWS_ACCESS_KEY_ID is the current dev/CI default', () => {
    // Exact substring (path prefix + full message), not a loose field-name
    // regex — a bare /AWS_ACCESS_KEY_ID/ still matches if either the `path`
    // array or the `message` text is mutated away (mutation-gate: 4
    // surviving mutants on this refine before this assertion was tightened).
    expect(() =>
      validateEnv({
        ...BASE_PROD_CREDS,
        AWS_ACCESS_KEY_ID: 'crmdevaccesskey',
      }),
    ).toThrow(
      'AWS_ACCESS_KEY_ID: AWS_ACCESS_KEY_ID must be overridden in production (the crmdevaccesskey value is the dev/CI default)',
    )
  })

  it('throws in production when AWS_SECRET_ACCESS_KEY is the current dev/CI default', () => {
    expect(() =>
      validateEnv({
        ...BASE_PROD_CREDS,
        AWS_SECRET_ACCESS_KEY: 'crmdevsecretkey',
      }),
    ).toThrow(
      'AWS_SECRET_ACCESS_KEY: AWS_SECRET_ACCESS_KEY must be overridden in production (the crmdevsecretkey value is the dev/CI default)',
    )
  })

  it('throws in production when AWS_ACCESS_KEY_ID is the legacy minioadmin value', () => {
    expect(() =>
      validateEnv({
        ...BASE_PROD_CREDS,
        AWS_ACCESS_KEY_ID: 'minioadmin',
      }),
    ).toThrow(
      'AWS_ACCESS_KEY_ID: AWS_ACCESS_KEY_ID must be overridden in production (a legacy dev-only default was detected)',
    )
  })

  it('throws in production when AWS_SECRET_ACCESS_KEY is the legacy minioadmin value', () => {
    expect(() =>
      validateEnv({
        ...BASE_PROD_CREDS,
        AWS_SECRET_ACCESS_KEY: 'minioadmin',
      }),
    ).toThrow(
      'AWS_SECRET_ACCESS_KEY: AWS_SECRET_ACCESS_KEY must be overridden in production (a legacy dev-only default was detected)',
    )
  })

  it('allows real AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY values in production', () => {
    expect(() => validateEnv({ ...BASE_PROD_CREDS })).not.toThrow()
  })

  it('throws in production when AWS_ACCESS_KEY_ID matches the dev default with different case/whitespace', () => {
    expect(() =>
      validateEnv({
        ...BASE_PROD_CREDS,
        AWS_ACCESS_KEY_ID: '  CRMDEVACCESSKEY ',
      }),
    ).toThrow(
      'AWS_ACCESS_KEY_ID: AWS_ACCESS_KEY_ID must be overridden in production (the crmdevaccesskey value is the dev/CI default)',
    )
  })

  it('throws in production when AWS_SECRET_ACCESS_KEY matches the dev default with different case/whitespace', () => {
    expect(() =>
      validateEnv({
        ...BASE_PROD_CREDS,
        AWS_SECRET_ACCESS_KEY: '  CRMDEVSECRETKEY ',
      }),
    ).toThrow(
      'AWS_SECRET_ACCESS_KEY: AWS_SECRET_ACCESS_KEY must be overridden in production (the crmdevsecretkey value is the dev/CI default)',
    )
  })

  it('throws in production when AWS_ACCESS_KEY_ID matches the legacy minioadmin value with different case', () => {
    expect(() =>
      validateEnv({
        ...BASE_PROD_CREDS,
        AWS_ACCESS_KEY_ID: 'MinioAdmin',
      }),
    ).toThrow(
      'AWS_ACCESS_KEY_ID: AWS_ACCESS_KEY_ID must be overridden in production (a legacy dev-only default was detected)',
    )
  })

  it('throws in production when AWS_SECRET_ACCESS_KEY matches the legacy minioadmin value with different case', () => {
    expect(() =>
      validateEnv({
        ...BASE_PROD_CREDS,
        AWS_SECRET_ACCESS_KEY: 'MinioAdmin',
      }),
    ).toThrow(
      'AWS_SECRET_ACCESS_KEY: AWS_SECRET_ACCESS_KEY must be overridden in production (a legacy dev-only default was detected)',
    )
  })

  it('throws in production when AWS_ACCESS_KEY_ID is omitted (falls back to the dev default)', () => {
    const { AWS_ACCESS_KEY_ID: _omit, ...rest } = BASE_PROD_CREDS as Record<string, unknown>
    expect(() => validateEnv(rest)).toThrow(/AWS_ACCESS_KEY_ID/)
  })

  it('throws in production when AWS_SECRET_ACCESS_KEY is omitted (falls back to the dev default)', () => {
    const { AWS_SECRET_ACCESS_KEY: _omit, ...rest } = BASE_PROD_CREDS as Record<string, unknown>
    expect(() => validateEnv(rest)).toThrow(/AWS_SECRET_ACCESS_KEY/)
  })

  it("allows AWS_ACCESS_KEY_ID='minioadmin' in development (the legacy guard is production-only)", () => {
    // Pins that the 'minioadmin' refine's NODE_ENV check is load-bearing, not
    // redundant with the isDevCredentialMatch() call it short-circuits: every
    // other dev-mode test in this file uses the CURRENT dev default
    // ('crmdevaccesskey'), never the legacy 'minioadmin' value, so without
    // this test a mutant that drops the short-circuit (`env.NODE_ENV !==
    // 'production' || …` → `false || …`) went unnoticed — it only throws once
    // AWS_ACCESS_KEY_ID is EXACTLY 'minioadmin', a value no other test uses.
    expect(() => validateEnv({ ...BASE_DEV, AWS_ACCESS_KEY_ID: 'minioadmin' })).not.toThrow()
  })

  it("allows AWS_SECRET_ACCESS_KEY='minioadmin' in development (the legacy guard is production-only)", () => {
    expect(() => validateEnv({ ...BASE_DEV, AWS_SECRET_ACCESS_KEY: 'minioadmin' })).not.toThrow()
  })

  it('defaults to the current dev/CI credentials when omitted in development', () => {
    const {
      AWS_ACCESS_KEY_ID: _a,
      AWS_SECRET_ACCESS_KEY: _s,
      ...rest
    } = BASE_DEV as Record<string, unknown>
    const env = validateEnv(rest)
    expect(env.AWS_ACCESS_KEY_ID).toBe('crmdevaccesskey')
    expect(env.AWS_SECRET_ACCESS_KEY).toBe('crmdevsecretkey')
  })
})

// ---------------------------------------------------------------------------
// Section F — TURNSTILE_SECRET_KEY fail-closed (sec MED-1 / F2, task-fix-pr-390)
//   23. dev dummy "always passes" secret in production → throw
//   24. omitted in production (falls back to the dummy default) → throw
//   25. dev dummy secret in development → ok (convenience default)
//   26. a real secret in production → ok
// ---------------------------------------------------------------------------

const TURNSTILE_DEV_DUMMY = '1x0000000000000000000000000000000AA'

describe('validateEnv — TURNSTILE_SECRET_KEY fail-closed (Section F)', () => {
  it('throws in production when TURNSTILE_SECRET_KEY is the dev dummy "always passes" secret', () => {
    expect(() =>
      validateEnv({
        ...BASE_PROD_CREDS,
        TURNSTILE_SECRET_KEY: TURNSTILE_DEV_DUMMY,
      }),
    ).toThrow(/TURNSTILE_SECRET_KEY/)
  })

  it('throws in production when TURNSTILE_SECRET_KEY is omitted (falls back to the dummy default)', () => {
    const { TURNSTILE_SECRET_KEY: _omit, ...withoutTurnstile } = BASE_PROD_CREDS as Record<
      string,
      unknown
    >
    expect(() => validateEnv(withoutTurnstile)).toThrow(/TURNSTILE_SECRET_KEY/)
  })

  it('allows the dev dummy secret in development (convenience default)', () => {
    expect(() =>
      validateEnv({
        ...BASE_DEV,
        TURNSTILE_SECRET_KEY: TURNSTILE_DEV_DUMMY,
      }),
    ).not.toThrow()
  })

  it('allows a real TURNSTILE_SECRET_KEY in production', () => {
    expect(() => validateEnv({ ...BASE_PROD_CREDS })).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// Section H — task-telemetry-api: TELEMETRY_DIGEST_TOKEN / TELEMETRY_SESSION_SALT
// fail-closed (same refine()-guarded-default pattern as TURNSTILE_SECRET_KEY,
// Section F above)
//   32. dev default TELEMETRY_DIGEST_TOKEN in production → throw
//   33. TELEMETRY_DIGEST_TOKEN omitted in production (falls back to the dev
//       default) → throw
//   34. dev default TELEMETRY_DIGEST_TOKEN in development → ok
//   35. dev default TELEMETRY_SESSION_SALT in production → throw
//   36. TELEMETRY_SESSION_SALT omitted in production (falls back to the dev
//       default) → throw
//   37. dev default TELEMETRY_SESSION_SALT in development → ok
//   38. both real values in production → ok
// ---------------------------------------------------------------------------

const TELEMETRY_DIGEST_TOKEN_DEV_DEFAULT =
  'dev-only-telemetry-digest-token-change-in-production-0000'
const TELEMETRY_SESSION_SALT_DEV_DEFAULT =
  'dev-only-telemetry-session-salt-change-in-production-0000'

describe('validateEnv — TELEMETRY_DIGEST_TOKEN / TELEMETRY_SESSION_SALT fail-closed (Section H)', () => {
  it('throws in production when TELEMETRY_DIGEST_TOKEN is the dev default', () => {
    expect(() =>
      validateEnv({
        ...BASE_PROD_CREDS,
        TELEMETRY_DIGEST_TOKEN: TELEMETRY_DIGEST_TOKEN_DEV_DEFAULT,
      }),
    ).toThrow(/TELEMETRY_DIGEST_TOKEN/)
  })

  it('throws in production when TELEMETRY_DIGEST_TOKEN is omitted (falls back to the dev default)', () => {
    const { TELEMETRY_DIGEST_TOKEN: _omit, ...rest } = BASE_PROD_CREDS as Record<string, unknown>
    expect(() => validateEnv(rest)).toThrow(/TELEMETRY_DIGEST_TOKEN/)
  })

  it('allows the dev default TELEMETRY_DIGEST_TOKEN in development', () => {
    expect(() =>
      validateEnv({ ...BASE_DEV, TELEMETRY_DIGEST_TOKEN: TELEMETRY_DIGEST_TOKEN_DEV_DEFAULT }),
    ).not.toThrow()
  })

  it('throws in production when TELEMETRY_SESSION_SALT is the dev default', () => {
    expect(() =>
      validateEnv({
        ...BASE_PROD_CREDS,
        TELEMETRY_SESSION_SALT: TELEMETRY_SESSION_SALT_DEV_DEFAULT,
      }),
    ).toThrow(/TELEMETRY_SESSION_SALT/)
  })

  it('throws in production when TELEMETRY_SESSION_SALT is omitted (falls back to the dev default)', () => {
    const { TELEMETRY_SESSION_SALT: _omit, ...rest } = BASE_PROD_CREDS as Record<string, unknown>
    expect(() => validateEnv(rest)).toThrow(/TELEMETRY_SESSION_SALT/)
  })

  it('allows the dev default TELEMETRY_SESSION_SALT in development', () => {
    expect(() =>
      validateEnv({ ...BASE_DEV, TELEMETRY_SESSION_SALT: TELEMETRY_SESSION_SALT_DEV_DEFAULT }),
    ).not.toThrow()
  })

  it('allows real TELEMETRY_DIGEST_TOKEN + TELEMETRY_SESSION_SALT values in production', () => {
    expect(() => validateEnv({ ...BASE_PROD_CREDS })).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// Section G — task-google-indexing-api: GOOGLE_INDEXING_SA_* (optional,
// AC2 no-op) + PUBLIC_LANDING_ORIGIN (defaulted)
//   27. both GOOGLE_INDEXING_SA_* omitted → ok, both undefined
//   28. both provided → stored as-is
//   29. PUBLIC_LANDING_ORIGIN omitted → defaults to the prod landing domain
//   30. PUBLIC_LANDING_ORIGIN provided → overrides the default
//   31. PUBLIC_LANDING_ORIGIN — not a valid URL → throw
// ---------------------------------------------------------------------------

describe('validateEnv — Google Indexing API env (Section G)', () => {
  it('GOOGLE_INDEXING_SA_EMAIL / GOOGLE_INDEXING_SA_KEY_B64 default to undefined when omitted', () => {
    const env = validateEnv({ ...BASE_DEV })
    expect(env.GOOGLE_INDEXING_SA_EMAIL).toBeUndefined()
    expect(env.GOOGLE_INDEXING_SA_KEY_B64).toBeUndefined()
  })

  it('accepts both GOOGLE_INDEXING_SA_* when provided', () => {
    const env = validateEnv({
      ...BASE_DEV,
      GOOGLE_INDEXING_SA_EMAIL: 'sa@my-project.iam.gserviceaccount.com',
      GOOGLE_INDEXING_SA_KEY_B64: 'ZmFrZS1wZW0tYmFzZTY0',
    })
    expect(env.GOOGLE_INDEXING_SA_EMAIL).toBe('sa@my-project.iam.gserviceaccount.com')
    expect(env.GOOGLE_INDEXING_SA_KEY_B64).toBe('ZmFrZS1wZW0tYmFzZTY0')
  })

  it('PUBLIC_LANDING_ORIGIN defaults to https://cheekycheese.tech when omitted', () => {
    const env = validateEnv({ ...BASE_DEV })
    expect(env.PUBLIC_LANDING_ORIGIN).toBe('https://cheekycheese.tech')
  })

  it('PUBLIC_LANDING_ORIGIN can be overridden (e.g. a staging deploy)', () => {
    const env = validateEnv({
      ...BASE_DEV,
      PUBLIC_LANDING_ORIGIN: 'https://staging.cheekycheese.tech',
    })
    expect(env.PUBLIC_LANDING_ORIGIN).toBe('https://staging.cheekycheese.tech')
  })

  it('PUBLIC_LANDING_ORIGIN — an invalid URL throws', () => {
    expect(() => validateEnv({ ...BASE_DEV, PUBLIC_LANDING_ORIGIN: 'not-a-url' })).toThrow()
  })

  /**
   * task-vacancy-matching AC4 — the threshold is a SETTING, and a setting that
   * accepts junk is worse than a constant: the failure is silent and points the
   * wrong way (the filter switches itself off rather than refusing to boot).
   *
   * Every rejection below was verified against the real schema, not assumed —
   * `""` in particular ACCEPTED as 0 before the preprocess was added, which is
   * "collapse nothing" installed by a blank line in a .env file.
   */
  describe('JOB_MATCH_THRESHOLD (task-vacancy-matching AC4)', () => {
    it('defaults to 0.2 when omitted', () => {
      expect(validateEnv({ ...BASE_DEV }).JOB_MATCH_THRESHOLD).toBe(0.2)
    })

    it('accepts a value inside 0..1', () => {
      expect(validateEnv({ ...BASE_DEV, JOB_MATCH_THRESHOLD: '0.5' }).JOB_MATCH_THRESHOLD).toBe(0.5)
      expect(validateEnv({ ...BASE_DEV, JOB_MATCH_THRESHOLD: '0' }).JOB_MATCH_THRESHOLD).toBe(0)
      expect(validateEnv({ ...BASE_DEV, JOB_MATCH_THRESHOLD: '1' }).JOB_MATCH_THRESHOLD).toBe(1)
    })

    it('an EMPTY value falls back to the default instead of meaning 0', () => {
      // `JOB_MATCH_THRESHOLD=` (setting cleared, line left behind) coerces to
      // the number 0 — which passes a bare `.min(0)` and quietly means "collapse
      // nothing". The stricter reading is "no value given", i.e. the default.
      expect(validateEnv({ ...BASE_DEV, JOB_MATCH_THRESHOLD: '' }).JOB_MATCH_THRESHOLD).toBe(0.2)
      expect(validateEnv({ ...BASE_DEV, JOB_MATCH_THRESHOLD: '   ' }).JOB_MATCH_THRESHOLD).toBe(0.2)
    })

    it('refuses to boot on a non-numeric value rather than reading it as NaN', () => {
      // NaN would make every `score < threshold` comparison false — nothing ever
      // collapses, and nothing anywhere says so.
      expect(() => validateEnv({ ...BASE_DEV, JOB_MATCH_THRESHOLD: 'abc' })).toThrow()
      expect(() => validateEnv({ ...BASE_DEV, JOB_MATCH_THRESHOLD: 'NaN' })).toThrow()
    })

    it('refuses a value outside 0..1 in EITHER direction', () => {
      // 1e21 is the mirror defect: everything is below it, so the queue empties.
      expect(() => validateEnv({ ...BASE_DEV, JOB_MATCH_THRESHOLD: '1e21' })).toThrow()
      expect(() => validateEnv({ ...BASE_DEV, JOB_MATCH_THRESHOLD: '2' })).toThrow()
      expect(() => validateEnv({ ...BASE_DEV, JOB_MATCH_THRESHOLD: '-1' })).toThrow()
      expect(() => validateEnv({ ...BASE_DEV, JOB_MATCH_THRESHOLD: 'Infinity' })).toThrow()
    })
  })

  /**
   * backlog 113 — GIT_COMMIT/BUILD_TIME, the health endpoint's build
   * fingerprint. Both are populated ONLY by the Docker build (see the
   * schema's own comment for the full chain) — a local `pnpm dev` boots
   * with neither set, which must stay a legitimate, non-throwing state
   * (HealthController is what turns "undefined" into the visible 'unknown').
   */
  describe('GIT_COMMIT / BUILD_TIME (backlog 113)', () => {
    it('both omitted (local dev boot) → ok, both undefined', () => {
      const env = validateEnv({ ...BASE_DEV })
      expect(env.GIT_COMMIT).toBeUndefined()
      expect(env.BUILD_TIME).toBeUndefined()
    })

    it('a real short SHA (Docker build-arg) → ok, stored as-is', () => {
      const env = validateEnv({ ...BASE_DEV, GIT_COMMIT: 'a1b2c3d' })
      expect(env.GIT_COMMIT).toBe('a1b2c3d')
    })

    it('a full 40-char SHA → ok, stored as-is', () => {
      const fullSha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
      const env = validateEnv({ ...BASE_DEV, GIT_COMMIT: fullSha })
      expect(env.GIT_COMMIT).toBe(fullSha)
    })

    // task-mutation-gate follow-up (PR #613, backlog 121/122) — the two
    // whitespace tests below this one (empty-string and whitespace-ONLY)
    // both land on the SAME outcome as "absent" no matter whether the
    // preprocess actually calls `.trim()` first: `GIT_COMMIT_SHAPE.test()`
    // already rejects a string that is entirely non-hex, trimmed or not.
    // Neither one can tell a real `.trim()` apart from a mutant that skips
    // it. This is the one shape that can: a SHA with real surrounding
    // whitespace, where trimming is the ONLY thing that turns a
    // shape-test failure into a pass. Without `.trim()`, `GIT_COMMIT_SHAPE`'s
    // `^`/`$` anchors reject the untrimmed string outright (leading/trailing
    // spaces are not hex) and this would wrongly fall through to `undefined`
    // instead of the real, trimmed commit.
    it('a SHA surrounded by whitespace is trimmed to the bare commit, not rejected as garbage', () => {
      const env = validateEnv({ ...BASE_DEV, GIT_COMMIT: '  a1b2c3d  ' })
      expect(env.GIT_COMMIT).toBe('a1b2c3d')
    })

    // security-review round 2 (task-cascade-apply, SR-H-1) — this used to
    // `.toThrow()`. DELIBERATELY CHANGED, not a regression: a manual
    // workflow_dispatch `image_tag` (see env.ts's GIT_COMMIT comment) is
    // free text an operator types, and the documented rollback flow sends
    // them to a tag list where a non-SHA tag (e.g. `main`) sits right next
    // to real SHAs — a typo there must not crash-loop the whole API. If you
    // are reading this because you are about to restore the `.toThrow()`
    // assertion below: don't — that is the exact defect this round fixed.
    // GIT_COMMIT is reference data for "did prod redeploy", never something
    // the process needs in order to run; a value that doesn't look real
    // must degrade to "absent" (→ HealthController's 'unknown'), the same
    // way an accidentally-empty build-arg already does two tests below.
    it('a non-hex/garbage GIT_COMMIT is treated as absent, not thrown', () => {
      const env = validateEnv({ ...BASE_DEV, GIT_COMMIT: 'not-a-sha!' })
      expect(env.GIT_COMMIT).toBeUndefined()
    })

    it('a hex SUFFIX preceded by non-hex garbage is ALSO treated as absent (the ^ anchor is load-bearing)', () => {
      // Without the leading `^`, /[0-9a-f]{7,40}$/i would match just the
      // "a1b2c3d" tail of this value and wrongly accept it as real.
      const env = validateEnv({ ...BASE_DEV, GIT_COMMIT: 'zzz-a1b2c3d' })
      expect(env.GIT_COMMIT).toBeUndefined()
    })

    it('a hex PREFIX followed by non-hex garbage is ALSO treated as absent (the $ anchor is load-bearing)', () => {
      // Without the trailing `$`, /^[0-9a-f]{7,40}/i would match just the
      // "a1b2c3d" head of this value and wrongly accept it as real.
      const env = validateEnv({ ...BASE_DEV, GIT_COMMIT: 'a1b2c3d-zzz' })
      expect(env.GIT_COMMIT).toBeUndefined()
    })

    it('BUILD_TIME is stored as-is (diagnostic-only, not parsed)', () => {
      const env = validateEnv({ ...BASE_DEV, BUILD_TIME: '2026-08-25T00:00:00Z' })
      expect(env.BUILD_TIME).toBe('2026-08-25T00:00:00Z')
    })

    // Regression, found by actually building+booting the API image with
    // NEITHER --build-arg supplied: apps/api/Dockerfile's `ARG GIT_COMMIT=`
    // default is an EMPTY STRING, and `ENV GIT_COMMIT=$GIT_COMMIT` bakes that
    // in as a PRESENT env var (not an absent one) — `.optional()` alone does
    // NOT catch this, because the key exists with value ''. Before the
    // preprocess above was added, this crash-looped the container on boot
    // (`Invalid environment variables: GIT_COMMIT: ... / BUILD_TIME: Too
    // small`). An empty string from an unset Docker build-arg must be treated
    // exactly like an absent variable, not like present-but-invalid input.
    it("an EMPTY string (Docker's default for an unset --build-arg) is treated as absent, not invalid", () => {
      const env = validateEnv({ ...BASE_DEV, GIT_COMMIT: '', BUILD_TIME: '' })
      expect(env.GIT_COMMIT).toBeUndefined()
      expect(env.BUILD_TIME).toBeUndefined()
    })

    // Same shape as the JOB_MATCH_THRESHOLD "blank line left behind" case
    // above: a whitespace-only value (not literally '') must ALSO fall
    // through to "absent", proving the preprocess trims rather than doing a
    // bare `=== ''` comparison.
    it('a WHITESPACE-ONLY value is trimmed to absent, not rejected as invalid', () => {
      const env = validateEnv({ ...BASE_DEV, GIT_COMMIT: '   ', BUILD_TIME: '   ' })
      expect(env.GIT_COMMIT).toBeUndefined()
      expect(env.BUILD_TIME).toBeUndefined()
    })
  })

  describe('LOCAL_MODEL_URL (SR-M-7)', () => {
    it('rejects a remote plain-http base', () => {
      expect(() => validateEnv({ ...BASE_DEV, LOCAL_MODEL_URL: 'http://evil.example' })).toThrow()
    })
    it.each([
      'http://localhost:11434',
      'http://127.0.0.1:11434',
      'http://[::1]:11434',
      'https://host.example',
    ])('accepts %s', (url) => {
      expect(validateEnv({ ...BASE_DEV, LOCAL_MODEL_URL: url }).LOCAL_MODEL_URL).toBe(url)
    })
  })
})

describe('validateEnv — vacancy-sourcing quota provider keys (r5 Task 3.5a)', () => {
  const KEYS = [
    'JOOBLE_API_KEY',
    'RAPIDAPI_KEY',
    'THEIRSTACK_API_KEY',
    'REED_API_KEY',
    'WEB3CAREER_API_TOKEN',
    'FINDWORK_API_TOKEN',
  ] as const

  it.each(KEYS)('%s omitted -> unconfigured (undefined), boot succeeds', (key) => {
    expect(validateEnv({ ...BASE_DEV })[key]).toBeUndefined()
  })

  it.each(KEYS)('%s empty or whitespace-only -> unconfigured, never an empty credential', (key) => {
    expect(validateEnv({ ...BASE_DEV, [key]: '' })[key]).toBeUndefined()
    expect(validateEnv({ ...BASE_DEV, [key]: '   ' })[key]).toBeUndefined()
  })

  it.each(KEYS)('%s set -> kept verbatim', (key) => {
    expect(validateEnv({ ...BASE_DEV, [key]: 'k-12345678' })[key]).toBe('k-12345678')
  })

  // SR-M-3: a key the redactor cannot represent must not be configurable. The floor is 8: AT it
  // accepted, one character BELOW it refused at boot, and the one-character key that leaked in the
  // review ('Z') refused.
  it.each(KEYS)('%s: 8 characters accepted, 7 refused, 1 refused', (key) => {
    expect(validateEnv({ ...BASE_DEV, [key]: '12345678' })[key]).toBe('12345678')
    expect(() => validateEnv({ ...BASE_DEV, [key]: '1234567' })).toThrow()
    expect(() => validateEnv({ ...BASE_DEV, [key]: 'Z' })).toThrow()
  })

  describe('CAREERJET_USER_IP is an IP address, not a credential', () => {
    it.each(['1.1.1.1', '203.0.113.250', '2001:db8::1'])('%s accepted verbatim', (ip) => {
      expect(validateEnv({ ...BASE_DEV, CAREERJET_USER_IP: ip }).CAREERJET_USER_IP).toBe(ip)
    })

    it.each(['', '   '])('blank %j -> unset', (blank) => {
      expect(
        validateEnv({ ...BASE_DEV, CAREERJET_USER_IP: blank }).CAREERJET_USER_IP,
      ).toBeUndefined()
    })

    it.each(['not-an-ip-address', '256.1.1.1', '1.1.1', '2001:db8::zz'])('%s refused', (bad) => {
      expect(() => validateEnv({ ...BASE_DEV, CAREERJET_USER_IP: bad })).toThrow()
    })
  })

  it('the floor is exported as 8', () => {
    expect(MIN_API_CREDENTIAL_CHARS).toBe(8)
  })

  it('Cloudflare credentials do not configure any quota provider (C-21)', () => {
    const env = validateEnv({
      ...BASE_DEV,
      CLOUDFLARE_ACCOUNT_ID: 'cf-account',
      CLOUDFLARE_AI_TOKEN: 'cf-token',
    })
    for (const key of KEYS) expect(env[key]).toBeUndefined()
  })
})

describe('ETHERSCAN_API_KEY (issue #1709)', () => {
  const KEY = 'etherscan-test-key-0123456789'

  it.each([undefined, '', '   '])('%j -> unset, boot succeeds even in production', (value) => {
    const env = validateEnv({ ...BASE_PROD_CREDS, ETHERSCAN_API_KEY: value })
    expect(env.ETHERSCAN_API_KEY).toBeUndefined()
  })

  it('a value too short to be a key is refused at boot', () => {
    expect(() => validateEnv({ ...BASE_DEV, ETHERSCAN_API_KEY: '1234567' })).toThrow(
      /ETHERSCAN_API_KEY/,
    )
  })

  // ConfigService reads the validated config before process.env, and the schema drops unknown keys.
  it('reaches ConfigService through the validated config', async () => {
    for (const [name, value] of Object.entries(BASE_PROD_CREDS)) vi.stubEnv(name, String(value))
    vi.stubEnv('ETHERSCAN_API_KEY', KEY)
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ validate: validateEnv, ignoreEnvFile: true })],
    }).compile()
    vi.stubEnv('ETHERSCAN_API_KEY', undefined)

    expect(moduleRef.get(ConfigService).get<string>('ETHERSCAN_API_KEY')).toBe(KEY)
    await moduleRef.close()
    vi.unstubAllEnvs()
  })
})

describe('validateEnv — the committed .env.example', () => {
  it('a plain copy passes: a blank line the schema rejects would stop the first local boot', () => {
    const example = parseEnv(readFileSync(resolve(__dirname, '../../.env.example'), 'utf8'))

    expect(Object.keys(example).length).toBeGreaterThan(0)
    expect(() => validateEnv(example)).not.toThrow()
  })
})
