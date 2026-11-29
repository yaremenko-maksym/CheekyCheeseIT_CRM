import { describe, expect, it } from 'vitest'
import { validateEnv } from './env'

// The minimum a development boot needs (mirrors BASE_DEV in env.spec.ts).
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

const flag = (v?: string | boolean) =>
  validateEnv({ ...BASE_DEV, ...(v === undefined ? {} : { JOB_ROLE_AI_ENABLED: v }) })
    .JOB_ROLE_AI_ENABLED

describe('JOB_ROLE_AI_ENABLED (senior roles PR 3)', () => {
  it('JOB_ROLE_AI_ENABLED defaults to false and parses "true"', () => {
    expect(flag()).toBe(false)
    expect(flag('false')).toBe(false)
    expect(flag('1')).toBe(false)
  })

  it('is on for "true" in any case', () => {
    expect(flag('true')).toBe(true)
    expect(flag('TRUE')).toBe(true)
  })

  it('takes an already-boolean value as it is', () => {
    expect(flag(true)).toBe(true)
    expect(flag(false)).toBe(false)
  })
})

// The role pass no longer meters a hosted budget (Jev only, 2026-11-29). The key may still be set
// on a host's env file: boot ignores it, whatever its value, instead of failing.
describe('JOB_ROLE_AI_DAILY_BUDGET is retired (AC4)', () => {
  it.each(['72', '0', '500', 'abc', ''])(
    'boot accepts and drops JOB_ROLE_AI_DAILY_BUDGET=%j',
    (v) => {
      const env = validateEnv({ ...BASE_DEV, JOB_ROLE_AI_DAILY_BUDGET: v })
      expect(env.JOB_ROLE_AI_ENABLED).toBe(false)
      expect(Object.keys(env)).not.toContain('JOB_ROLE_AI_DAILY_BUDGET')
    },
  )
})
