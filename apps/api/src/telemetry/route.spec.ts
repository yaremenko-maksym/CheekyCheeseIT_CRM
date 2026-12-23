import { describe, expect, it } from 'vitest'
import { toPathname } from './route'

describe('toPathname', () => {
  it('strips a query string carrying an OAuth code/state (HIGH security fix)', () => {
    expect(toPathname('/auth/google/callback?code=secret&state=x')).toBe('/auth/google/callback')
  })

  it('redacts the one-time token of an invite link, which sits in the path', () => {
    expect(toPathname(`/api/auth/invite/${'a1'.repeat(32)}`)).toBe('/api/auth/invite/[redacted]')
  })

  it('redacts that token when a character of the path is percent-encoded', () => {
    expect(toPathname(`/api/auth/%69nvite/${'a1'.repeat(32)}?x=1`)).toBe(
      '/api/auth/%69nvite/[redacted]',
    )
  })

  it('drops what Postgres refuses to store', () => {
    expect(toPathname('/te\0am/\uD83Dx')).toBe('/team/x')
  })

  it('strips a hash fragment', () => {
    expect(toPathname('/finance#section-2')).toBe('/finance')
  })

  it('strips both a query string and a hash fragment (query first, then hash)', () => {
    expect(toPathname('/finance?tab=history#row-3')).toBe('/finance')
  })

  it('leaves a plain path untouched', () => {
    expect(toPathname('/api/telemetry/digest')).toBe('/api/telemetry/digest')
  })

  it('handles the full request.url shape (as seen by TelemetryExceptionFilter)', () => {
    expect(toPathname('/api/finance/transactions?filter=pending&sort=desc')).toBe(
      '/api/finance/transactions',
    )
  })

  it('returns an empty string for an empty input', () => {
    expect(toPathname('')).toBe('')
  })

  it('returns an empty string for a bare query string with no path', () => {
    expect(toPathname('?code=secret')).toBe('')
  })
})
