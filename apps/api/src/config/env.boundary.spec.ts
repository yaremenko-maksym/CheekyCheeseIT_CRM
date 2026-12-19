import { describe, expect, it } from 'vitest'
import { validateEnv, WORKER_ONLY_ENV_KEYS } from './env'

/**
 * Backlog 363, second half: the branches of `env.ts` that a mutation run over the whole file left
 * alive. The refused values are compared by the whole message, so a guard that points at the wrong
 * variable, or says nothing, is red.
 */

const DEV = {
  DATABASE_URL: 'postgres://user:pass@localhost:5432/crm',
  GOOGLE_CLIENT_ID: 'google-client-id',
  GOOGLE_CLIENT_SECRET: 'google-client-secret',
  GOOGLE_CALLBACK_URL: 'http://localhost:3001/api/auth/google/callback',
  JWT_SECRET: 'jwt-secret-at-least-32-chars-000000',
  SESSION_SECRET: 'session-secret-at-least-32-chars-0',
}

const PRODUCTION = {
  ...DEV,
  NODE_ENV: 'production',
  FRONTEND_URL: 'https://app.example.com',
  AWS_ACCESS_KEY_ID: 'real-access-key-id',
  AWS_SECRET_ACCESS_KEY: 'real-secret-access-key',
  CREDENTIALS_ENC_KEY: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
  TURNSTILE_SECRET_KEY: 'real-turnstile-secret',
  TELEMETRY_DIGEST_TOKEN: 'real-digest-token-at-least-32-chars-00',
  TELEMETRY_SESSION_SALT: 'real-session-salt-at-least-32-chars-00',
}

const refusal = (config: Record<string, unknown>): string => {
  try {
    validateEnv(config)
  } catch (err) {
    return (err as Error).message
  }
  return 'accepted'
}

describe('validateEnv — defaults of a local boot', () => {
  it('fills what a developer leaves out', () => {
    expect(validateEnv(DEV)).toMatchObject({
      NODE_ENV: 'development',
      FRONTEND_URL: 'http://localhost:3000',
      CREDENTIALS_ENC_KEY: 'dev-only-credentials-key-change-in-production-0000',
      S3_ENDPOINT: 'http://localhost:9000',
      S3_REGION: 'us-east-1',
      S3_FORCE_PATH_STYLE: true,
      CONTACT_FROM_EMAIL: 'site@cheekycheese.tech',
      CONTACT_PUBLIC_EMAIL: 'hr@cheekycheese.tech',
    })
  })

  it('accepts NODE_ENV=test', () => {
    expect(validateEnv({ ...DEV, NODE_ENV: 'test' }).NODE_ENV).toBe('test')
  })
})

describe('validateEnv — boolean flags', () => {
  it.each(['THROTTLE_RELAXED', 'S3_FORCE_PATH_STYLE', 'S3_USE_SSE'] as const)(
    '%s reads "TRUE" as true and takes a real boolean unchanged',
    (key) => {
      expect(validateEnv({ ...DEV, [key]: 'TRUE' })[key]).toBe(true)
      expect(validateEnv({ ...DEV, [key]: true })[key]).toBe(true)
      expect(validateEnv({ ...DEV, [key]: false })[key]).toBe(false)
    },
  )
})

describe('validateEnv — optional keys', () => {
  it.each([
    'RESEND_API_KEY',
    'CLOUDFLARE_ACCOUNT_ID',
    'CLOUDFLARE_AI_TOKEN',
    'JEV_API_KEY',
    'OPENROUTER_API_KEY',
    'LOCAL_MODEL_KEY',
    'LOCAL_MODEL_NAME',
  ] as const)('%s is kept when set and refused when blank', (key) => {
    expect(validateEnv({ ...DEV, [key]: 'some-value' })[key]).toBe('some-value')
    expect(refusal({ ...DEV, [key]: '' })).toContain(`\n  ${key}: `)
  })

  it('INFERENCE_EXTRACTION_PROVIDER takes the two API providers and refuses the worker one', () => {
    for (const provider of ['local', 'openrouter']) {
      expect(
        validateEnv({ ...DEV, INFERENCE_EXTRACTION_PROVIDER: provider })
          .INFERENCE_EXTRACTION_PROVIDER,
      ).toBe(provider)
    }
    expect(refusal({ ...DEV, INFERENCE_EXTRACTION_PROVIDER: 'router' })).toContain(
      '\n  INFERENCE_EXTRACTION_PROVIDER: ',
    )
  })

  it('LOCAL_MODEL_URL over plain http to another host is refused with the reason', () => {
    expect(refusal({ ...DEV, LOCAL_MODEL_URL: 'http://models.example.com' })).toBe(
      'Invalid environment variables:\n' +
        '  LOCAL_MODEL_URL: LOCAL_MODEL_URL must be https:// or a loopback host (localhost/127.0.0.1/[::1])',
    )
  })
})

describe('validateEnv — production', () => {
  it('accepts a config with every secret replaced', () => {
    expect(validateEnv(PRODUCTION).NODE_ENV).toBe('production')
  })

  it('refuses a missing FRONTEND_URL', () => {
    expect(refusal({ ...PRODUCTION, FRONTEND_URL: undefined })).toBe(
      'Invalid environment variables:\n  FRONTEND_URL: required in production (no default allowed)',
    )
  })

  it.each([
    [
      'CREDENTIALS_ENC_KEY',
      'must be overridden in production (the dev default leaks all credential passwords). Generate: openssl rand -hex 32',
    ],
    [
      'TURNSTILE_SECRET_KEY',
      'must be overridden in production (the default is Cloudflare\'s "always passes" test secret — leaving it set disables anti-bot protection on the public vacancy-apply endpoint)',
    ],
    [
      'TELEMETRY_DIGEST_TOKEN',
      'must be overridden in production (the dev default is public — leaving it set lets anyone read GET /api/telemetry/digest). Generate: openssl rand -hex 32',
    ],
    [
      'TELEMETRY_SESSION_SALT',
      'must be overridden in production (the dev default is public — leaving it set defeats session_hash privacy). Generate: openssl rand -hex 32',
    ],
  ])('refuses the dev default of %s', (key, reason) => {
    expect(refusal({ ...PRODUCTION, [key]: undefined })).toBe(
      `Invalid environment variables:\n  ${key}: ${key} ${reason}`,
    )
  })

  it('names the key for the change_me placeholder', () => {
    expect(
      refusal({ ...PRODUCTION, CREDENTIALS_ENC_KEY: 'change_me_run_openssl_rand_hex_32' }),
    ).toMatch(/\n {2}CREDENTIALS_ENC_KEY: CREDENTIALS_ENC_KEY must not use the placeholder/)
  })

  it('reports every refused variable, one per line', () => {
    const lines = refusal({
      ...PRODUCTION,
      TELEMETRY_DIGEST_TOKEN: undefined,
      TELEMETRY_SESSION_SALT: undefined,
    }).split('\n')
    expect(lines).toHaveLength(3)
    expect(lines[1]).toMatch(/^ {2}TELEMETRY_DIGEST_TOKEN: /)
    expect(lines[2]).toMatch(/^ {2}TELEMETRY_SESSION_SALT: /)
  })
})

describe("validateEnv — the extraction worker's keys", () => {
  it('refuses each of them by name, never by value', () => {
    const config = Object.fromEntries(WORKER_ONLY_ENV_KEYS.map((key) => [key, 'sensitive-value']))
    expect(refusal({ ...DEV, ...config })).toBe(
      'Invalid environment variables:\n' +
        '  GEMINI_API_KEY: worker-only key, not allowed in the API env\n' +
        '  GROQ_API_KEY: worker-only key, not allowed in the API env\n' +
        '  ROUTER_LOCAL_MODEL_URL: worker-only key, not allowed in the API env',
    )
  })

  it('a key left blank does not fail the boot', () => {
    expect(validateEnv({ ...DEV, GEMINI_API_KEY: '' }).NODE_ENV).toBe('development')
  })
})
