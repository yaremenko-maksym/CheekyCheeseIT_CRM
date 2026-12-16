import { describe, expect, it } from 'vitest'
import { DEFAULT_PAYOUT_CONFIRMATION_THRESHOLD, validateEnv } from './env'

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

const thresholdOf = (v?: string) =>
  validateEnv({
    ...BASE_DEV,
    ...(v === undefined ? {} : { PAYOUT_CONFIRMATION_THRESHOLD: v }),
  }).PAYOUT_CONFIRMATION_THRESHOLD

describe('PAYOUT_CONFIRMATION_THRESHOLD (company-account removal S2, D4)', () => {
  it('defaults to 12', () => {
    expect(DEFAULT_PAYOUT_CONFIRMATION_THRESHOLD).toBe(12)
    expect(thresholdOf()).toBe(12)
  })

  it('accepts an integer in 1..200', () => {
    expect(thresholdOf('6')).toBe(6)
    expect(thresholdOf('1')).toBe(1)
    expect(thresholdOf('200')).toBe(200)
  })

  it('refuses to boot on 0, 201, a negative, a fraction or a word', () => {
    expect(() => thresholdOf('0')).toThrow()
    expect(() => thresholdOf('201')).toThrow()
    expect(() => thresholdOf('-3')).toThrow()
    expect(() => thresholdOf('2.5')).toThrow()
    expect(() => thresholdOf('abc')).toThrow()
  })

  it('a blank value is the default, not 0', () => {
    expect(thresholdOf('')).toBe(12)
    expect(thresholdOf('  ')).toBe(12)
  })
})
