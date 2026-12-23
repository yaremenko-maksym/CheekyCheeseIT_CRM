/**
 * backlog 113 — GET /api/health build fingerprint.
 *
 * Coverage:
 *  R1-a: GIT_COMMIT/BUILD_TIME set (Docker image build) → both echoed
 *        verbatim in the response.
 *  R1-b: GIT_COMMIT/BUILD_TIME unset (local `pnpm dev` / any non-Docker
 *        boot) → both report the literal string 'unknown', never '' and
 *        never a fabricated value.
 *  R1-f: security-review round 2 (task-cascade-apply, SR-H-1) — a garbage,
 *        non-SHA GIT_COMMIT (as `ConfigService.get()` can hand back straight
 *        off `process.env` — see health.controller.ts's doc block) reports
 *        'unknown' too, rather than being echoed as if it were real.
 *
 * Pattern follows auth.controller.spec.ts: no NestJS testing module
 * overhead, direct class instantiation with a typed ConfigService stub.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Logger } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { FastifyReply } from 'fastify'
import type { Env } from '../config/env'
import type { DatabaseService } from '../database/database.service'
import { HealthController, READINESS_SHARE_MS, READINESS_TIMEOUT_MS } from './health.controller'

// `vi.fn()`, not a plain arrow function that ignores its 2nd argument: a
// stub that never looks at what it was called WITH cannot tell `{ infer:
// true }` apart from `{}` or `{ infer: false }` — both read exactly the same
// override map either way, so a mutant swapping that options object was
// invisible to this suite until the assertions on `.mock.calls` below were
// added (task-mutation-gate-mechanical AC4's whole point: a "reads right"
// test and a "calls right" test catch different mutants).
function makeConfig(overrides: Partial<Record<'GIT_COMMIT' | 'BUILD_TIME', string>>) {
  const get = vi.fn((key: string) => (overrides as Record<string, string | undefined>)[key])
  return { get } as unknown as ConfigService<Env> & { get: typeof get }
}

function makeDatabase(
  execute: (query?: SQL) => Promise<unknown> = async () => [],
): DatabaseService {
  return { db: { execute } } as unknown as DatabaseService
}

describe('HealthController.ready', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  function callReady(execute: (query?: SQL) => Promise<unknown>) {
    const status = vi.fn()
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const controller = new HealthController(makeConfig({}), makeDatabase(execute))
    return { status, warn, answer: controller.ready({ status } as unknown as FastifyReply) }
  }

  it('answers ok, leaves the status alone and clears its timer when the query answers', async () => {
    vi.useFakeTimers()
    const execute = vi.fn(async (_query?: SQL) => [{ one: 1 }])
    const { status, answer } = callReady(execute)

    expect(await answer).toEqual({ status: 'ok' })
    expect(new PgDialect().sqlToQuery(execute.mock.calls[0]![0]!).sql).toBe('SELECT 1')
    expect(status).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('answers 503 without the cause when the query rejects; the log names the cause', async () => {
    const { status, warn, answer } = callReady(async () => {
      // what drizzle throws when the driver cannot connect
      throw Object.assign(new Error('Failed query: SELECT 1'), {
        query: 'SELECT 1',
        params: [],
        cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }),
      })
    })

    expect(await answer).toEqual({ status: 'unavailable' })
    expect(status.mock.calls).toEqual([[503]])
    expect(warn.mock.calls).toEqual([
      [expect.stringMatching(/^Readiness check failed: .*db_message="ECONNREFUSED"/)],
    ])
  })

  it('answers 503 at the timeout, not before, when the query hangs', async () => {
    vi.useFakeTimers()
    const { status, warn, answer } = callReady(() => new Promise(() => undefined))

    await vi.advanceTimersByTimeAsync(READINESS_TIMEOUT_MS - 1)
    expect(status).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(await answer).toEqual({ status: 'unavailable' })
    expect(status.mock.calls).toEqual([[503]])
    expect(warn.mock.calls).toEqual([['Readiness check failed: Error: no answer in 2000 ms']])
  })
})

describe('HealthController.ready on a hung pool', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  function makeReady() {
    vi.useFakeTimers()
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const answers: Array<() => void> = []
    const execute = vi.fn(() => new Promise<void>((resolve) => answers.push(resolve)))
    const controller = new HealthController(makeConfig({}), makeDatabase(execute))
    const reply = { status: vi.fn() } as unknown as FastifyReply
    return { execute, answers, ready: () => controller.ready(reply) }
  }

  it('leaves one query for all calls, and asks again once that one is answered', async () => {
    const { execute, answers, ready } = makeReady()

    const hung = Promise.all([ready(), ready()])
    await vi.advanceTimersByTimeAsync(READINESS_TIMEOUT_MS)
    expect(await hung).toEqual([{ status: 'unavailable' }, { status: 'unavailable' }])
    const late = ready()
    expect(execute).toHaveBeenCalledTimes(1)

    answers[0]!()
    expect(await late).toEqual({ status: 'ok' })
    const next = ready()
    expect(execute).toHaveBeenCalledTimes(2)
    answers[1]!()
    expect(await next).toEqual({ status: 'ok' })
  })

  it('gives up a lost query after the share time; its late answer does not free the new one', async () => {
    const { execute, answers, ready } = makeReady()

    const first = ready()
    await vi.advanceTimersByTimeAsync(READINESS_SHARE_MS - 1)
    const second = ready()
    expect(execute).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    const third = ready()
    expect(execute).toHaveBeenCalledTimes(2)

    answers[0]!()
    expect(await first).toEqual({ status: 'unavailable' })
    expect(await second).toEqual({ status: 'ok' })
    const fourth = ready()
    expect(execute).toHaveBeenCalledTimes(2)
    answers[1]!()
    expect(await Promise.all([third, fourth])).toEqual([{ status: 'ok' }, { status: 'ok' }])
  })

  it('answers a caller of the given-up query also when the new query answers first', async () => {
    const { answers, ready } = makeReady()

    const first = ready()
    await vi.advanceTimersByTimeAsync(READINESS_SHARE_MS - 1)
    const joined = ready()
    await vi.advanceTimersByTimeAsync(1)
    const third = ready()

    answers[1]!()
    expect(await third).toEqual({ status: 'ok' })
    answers[0]!()
    expect(await joined).toEqual({ status: 'ok' })
    expect(await first).toEqual({ status: 'unavailable' })
  })
})

describe('HealthController', () => {
  it('R1-a: echoes commit + build time verbatim when the build set them', () => {
    const controller = new HealthController(
      makeConfig({ GIT_COMMIT: 'abc1234', BUILD_TIME: '2026-08-25T00:00:00Z' }),
      makeDatabase(),
    )

    const result = controller.check()

    expect(result.status).toBe('ok')
    expect(result.commit).toBe('abc1234')
    expect(result.buildTime).toBe('2026-08-25T00:00:00Z')
  })

  it('R1-b: reports the literal "unknown" — never "" — when unset (local boot)', () => {
    const controller = new HealthController(makeConfig({}), makeDatabase())

    const result = controller.check()

    expect(result.status).toBe('ok')
    expect(result.commit).toBe('unknown')
    expect(result.commit).not.toBe('')
    expect(result.buildTime).toBe('unknown')
    expect(result.buildTime).not.toBe('')
  })

  // Regression, found by actually building+booting the API image with
  // neither --build-arg supplied: ConfigService.get() falls back to raw
  // process.env when its validated value is undefined, and the Dockerfile's
  // `ARG GIT_COMMIT=` default bakes an EMPTY STRING into process.env, not an
  // absent key — so a real container returned `"commit":""` before this was
  // fixed to `||` (see health.controller.ts's own doc for the mechanism).
  // The stub below reproduces exactly what ConfigService.get() returns in
  // that scenario: an empty string, not undefined.
  it('R1-d: an EMPTY string from ConfigService (unset Docker build-arg) also reports "unknown"', () => {
    const controller = new HealthController(
      makeConfig({ GIT_COMMIT: '', BUILD_TIME: '' }),
      makeDatabase(),
    )

    const result = controller.check()

    expect(result.commit).toBe('unknown')
    expect(result.buildTime).toBe('unknown')
  })

  // security-review round 2 (task-cascade-apply, SR-H-1). `makeConfig`'s stub
  // is deliberately a stand-in for BOTH of `ConfigService.get()`'s possible
  // sources here: the Zod-VALIDATED value (real image builds) and the RAW,
  // un-validated `process.env` value it falls back to when the validated one
  // is `undefined` (a manual `workflow_dispatch image_tag` typo, e.g. the
  // rollback runbook's non-SHA `main` tag — see env.ts's GIT_COMMIT comment
  // for the full deploy.yml chain). This spec cannot tell those two sources
  // apart — from `HealthController`'s point of view they are the identical
  // string 'main' — which is exactly why `resolveGitCommit` re-validates the
  // SHAPE at read time instead of trusting whichever source produced it.
  it('R1-f: a non-SHA GIT_COMMIT ("main" — the rollback runbook\'s moving tag) reports "unknown", not the raw string', () => {
    const controller = new HealthController(makeConfig({ GIT_COMMIT: 'main' }), makeDatabase())

    const result = controller.check()

    expect(result.commit).toBe('unknown')
    expect(result.commit).not.toBe('main')
  })

  it('R1-c: timestamp is a fresh, well-formed ISO string on every call', () => {
    const controller = new HealthController(makeConfig({}), makeDatabase())

    const result = controller.check()

    expect(() => new Date(result.timestamp).toISOString()).not.toThrow()
    expect(new Date(result.timestamp).toISOString()).toBe(result.timestamp)
  })

  // `{ infer: true }` is NestJS's documented way of saying "resolve this
  // key's type from the Env schema, don't treat the 2nd argument as a
  // default value" (see @nestjs/config's ConfigService.get — an options
  // object without `infer: true` is read as a plain default value instead).
  // R1-a/b/d above only check the RETURN of a stub that ignores its
  // arguments, so `{ infer: true }` silently becoming `{}` or `{ infer:
  // false }` changed nothing they could see. This asserts the call shape
  // itself, on the real `ConfigService<Env>` contract.
  it('R1-e: calls config.get with the exact key + { infer: true } options NestJS expects', () => {
    const config = makeConfig({ GIT_COMMIT: 'abc1234', BUILD_TIME: '2026-08-25T00:00:00Z' })
    const controller = new HealthController(config, makeDatabase())

    controller.check()

    expect(config.get).toHaveBeenCalledWith('GIT_COMMIT', { infer: true })
    expect(config.get).toHaveBeenCalledWith('BUILD_TIME', { infer: true })
  })
})
