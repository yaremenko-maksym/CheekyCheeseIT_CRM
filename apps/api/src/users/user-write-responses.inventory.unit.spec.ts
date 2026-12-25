/**
 * Audit hardening §K: every non-GET handler under `/api/users` is listed in
 * `test/__test-helpers__/user-write-responses.ts`, either as a user answer (driven over HTTP by
 * `user-write-responses.realdb.integration.spec.ts`) or with the reason it is not one.
 * Metadata walk of the `AppModule` graph; nothing is instantiated, nothing connects.
 */
import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'
import { collectHandlers, httpRoutesOf } from '../test/__test-helpers__/app-handlers'
import {
  NON_USER_WRITES,
  USER_WRITE_RESPONSES,
} from '../test/__test-helpers__/user-write-responses'

// `AppModule` validates env the moment it is evaluated (same as `endpoint-access.decisions.unit.spec.ts`).
vi.hoisted(() => {
  process.env['DATABASE_URL'] ||= 'postgresql://test:test@localhost:5432/test'
  process.env['GOOGLE_CLIENT_ID'] ||= 'test-google-client-id'
  process.env['GOOGLE_CLIENT_SECRET'] ||= 'test-google-client-secret'
  process.env['GOOGLE_CALLBACK_URL'] ||= 'http://localhost:3001/api/auth/google/callback'
  process.env['JWT_SECRET'] ||= 'x'.repeat(40)
  process.env['SESSION_SECRET'] ||= 'x'.repeat(40)
})
import { AppModule } from '../app.module'

const isUsersPath = (p: string) => p === '/api/users' || p.startsWith('/api/users/')
const userWrites = collectHandlers(AppModule)
  .filter((h) => httpRoutesOf(h).some((r) => r.method !== 'GET' && isUsersPath(r.path)))
  .map((h) => h.key)
  .sort()

describe('user write responses inventory (audit §K)', () => {
  it('reads a non-empty set of writes under /api/users', () => {
    expect(userWrites.length, 'non-GET handlers under /api/users').toBeGreaterThan(15)
  })

  it('every write under /api/users is listed exactly once', () => {
    const tested = new Set(Object.keys(USER_WRITE_RESPONSES))
    const exempt = new Set(Object.keys(NON_USER_WRITES))
    expect(
      userWrites.filter((k) => !tested.has(k) && !exempt.has(k)),
      'unlisted',
    ).toEqual([])
    expect(
      [...tested].filter((k) => exempt.has(k)),
      'listed twice',
    ).toEqual([])
  })

  it('no entry names a handler that is gone', () => {
    const listed = [...Object.keys(USER_WRITE_RESPONSES), ...Object.keys(NON_USER_WRITES)]
    expect(
      listed.filter((k) => !userWrites.includes(k)),
      'stale',
    ).toEqual([])
  })
})
