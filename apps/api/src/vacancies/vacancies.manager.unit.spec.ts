import type { ConfigService } from '@nestjs/config'
import type { SessionUser } from '@crm/shared'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'

import type { Env } from '../config/env'
import type { DatabaseService } from '../database/database.service'
import type { GoogleIndexingService } from './google-indexing.service'
import { isVacancyInScope, VACANCY_STAFF_ROLES, VacanciesService } from './vacancies.service'

/**
 * Manager-role plan PR 3b, part 1: a MANAGER works only the vacancies he created. The real
 * queries are pinned by `vacancies.manager-scope.rbac.integration.spec.ts`; these doubles let the
 * mutation gate see the scope branches. Every DB member not named here throws when touched, so a
 * refusal also proves nothing was read past the gate or written.
 */

const MANAGER = { id: 'manager-1', role: 'MANAGER' } as SessionUser
const ADMIN = { id: 'admin-1', role: 'ADMIN' } as SessionUser
const HR = { id: 'hr-1', role: 'HR' } as SessionUser
const SENIOR = { id: 'senior-1', role: 'SENIOR' } as SessionUser

function untouchable(path: string): unknown {
  return new Proxy(
    {},
    {
      get(_t, key) {
        throw new Error(`touched ${path}.${String(key)}`)
      },
    },
  )
}

function makeService(db: Record<string, unknown>) {
  const dbService = {
    db: new Proxy(db, {
      get(target, key) {
        if (key in target) return target[key as string]
        throw new Error(`touched db.${String(key)}`)
      },
    }),
  } as unknown as DatabaseService
  return new VacanciesService(
    dbService,
    untouchable('googleIndexing') as GoogleIndexingService,
    { get: () => 'https://landing.test' } as unknown as ConfigService<Env, true>,
  )
}

function withVacancy(row: { id: string; createdBy: string | null; status?: string } | undefined) {
  const findFirst = vi.fn().mockResolvedValue(row)
  return { findFirst, svc: makeService({ query: { vacancies: { findFirst } } }) }
}

async function refusal(promise: Promise<unknown>): Promise<{ status: number; code: unknown }> {
  const err = await promise.then(
    () => {
      throw new Error('expected a refusal')
    },
    (e: { getStatus(): number; getResponse(): { code?: unknown } }) => e,
  )
  return { status: err.getStatus(), code: err.getResponse().code }
}

describe('VACANCY_STAFF_ROLES / isVacancyInScope', () => {
  it('staff is exactly ADMIN, HR and MANAGER', () => {
    expect([...VACANCY_STAFF_ROLES].sort()).toEqual(['ADMIN', 'HR', 'MANAGER'])
  })

  it.each([
    [MANAGER, 'manager-1', true],
    [MANAGER, 'admin-1', false],
    [MANAGER, null, false],
    [ADMIN, 'manager-1', true],
    [HR, null, true],
  ] as const)('%o on a vacancy created by %s → %s', (actor, createdBy, expected) => {
    // `null` is outside the column's type (NOT NULL); the rows with it pin the refusal anyway.
    expect(isVacancyInScope(actor, { createdBy: createdBy as string })).toBe(expected)
  })
})

describe('VacanciesService — MANAGER scope', () => {
  describe('listAdmin', () => {
    function listHarness() {
      const wheres: (SQL | undefined)[] = []
      const select = (cols?: unknown) =>
        cols
          ? { from: () => ({ groupBy: async () => [] }) }
          : {
              from: () => ({
                where: (w: SQL | undefined) => {
                  wheres.push(w)
                  return { orderBy: async () => [] }
                },
              }),
            }
      return { wheres, svc: makeService({ select }) }
    }

    it('a MANAGER lists only the vacancies he created', async () => {
      const { svc, wheres } = listHarness()
      await svc.listAdmin(MANAGER)
      expect(wheres).toHaveLength(1)
      const compiled = new PgDialect().sqlToQuery(wheres[0]!)
      expect(compiled.sql).toContain('"created_by" =')
      expect(compiled.params).toEqual([MANAGER.id])
    })

    it.each([ADMIN, HR])('$role lists every vacancy (no filter)', async (actor) => {
      const { svc, wheres } = listHarness()
      await svc.listAdmin(actor)
      expect(wheres).toEqual([undefined])
    })

    it('a role outside the staff is refused before any query', async () => {
      const { svc, wheres } = listHarness()
      expect(await refusal(svc.listAdmin(SENIOR))).toEqual({ status: 403, code: 'ADMIN_HR_ONLY' })
      expect(wheres).toHaveLength(0)
    })
  })

  describe('getScopedRowOrThrow', () => {
    it('returns the row of a vacancy the MANAGER created', async () => {
      const row = { id: 'vac-1', createdBy: MANAGER.id }
      const { svc } = withVacancy(row)
      await expect(svc.getScopedRowOrThrow(MANAGER, 'vac-1')).resolves.toBe(row)
    })

    it.each([ADMIN.id, null])(
      'a vacancy created by %s is the missing-vacancy 404 for a MANAGER (S7-1)',
      async (createdBy) => {
        const { svc } = withVacancy({ id: 'vac-1', createdBy })
        expect(await refusal(svc.getScopedRowOrThrow(MANAGER, 'vac-1'))).toEqual({
          status: 404,
          code: 'VACANCY_NOT_FOUND',
        })
      },
    )

    it('ADMIN and HR get any vacancy', async () => {
      for (const actor of [ADMIN, HR]) {
        const row = { id: 'vac-1', createdBy: MANAGER.id }
        const { svc } = withVacancy(row)
        await expect(svc.getScopedRowOrThrow(actor, 'vac-1')).resolves.toBe(row)
      }
    })

    it('a role outside the staff is 403 before the lookup', async () => {
      const { svc, findFirst } = withVacancy({ id: 'vac-1', createdBy: SENIOR.id })
      expect(await refusal(svc.getScopedRowOrThrow(SENIOR, 'vac-1'))).toEqual({
        status: 403,
        code: 'ADMIN_HR_ONLY',
      })
      expect(findFirst).not.toHaveBeenCalled()
    })

    it('a missing vacancy stays 404', async () => {
      const { svc } = withVacancy(undefined)
      expect(await refusal(svc.getScopedRowOrThrow(MANAGER, 'vac-1'))).toEqual({
        status: 404,
        code: 'VACANCY_NOT_FOUND',
      })
    })
  })

  describe('update / remove', () => {
    it('update of another creator’s vacancy is the missing 404 and writes nothing', async () => {
      const { svc } = withVacancy({ id: 'vac-1', createdBy: ADMIN.id, status: 'DRAFT' })
      expect(await refusal(svc.update(MANAGER, 'vac-1', { title: 'x' } as never))).toEqual({
        status: 404,
        code: 'VACANCY_NOT_FOUND',
      })
    })

    it('remove of another creator’s vacancy is the missing 404 and deletes nothing', async () => {
      const { svc } = withVacancy({ id: 'vac-1', createdBy: ADMIN.id, status: 'DRAFT' })
      expect(await refusal(svc.remove(MANAGER, 'vac-1'))).toEqual({
        status: 404,
        code: 'VACANCY_NOT_FOUND',
      })
    })
  })

  describe('remove under the vacancy row lock (S7-7)', () => {
    /** The scoped pre-read sees `createdBy`; the transaction sees the locked row and the count. */
    function removeHarness(locked: { status: string } | undefined, applications: number) {
      const calls: string[] = []
      const tx = {
        select: (fields: Record<string, unknown>) => ({
          from: () => ({
            where: () =>
              'status' in fields
                ? {
                    for: (mode: string) => {
                      calls.push(`lock:${mode}`)
                      return Promise.resolve(locked ? [locked] : [])
                    },
                  }
                : (calls.push('count'), Promise.resolve([{ count: applications }])),
          }),
        }),
        delete: () => ({
          where: () => {
            calls.push('delete')
            return Promise.resolve()
          },
        }),
      }
      const findFirst = vi.fn().mockResolvedValue({ id: 'vac-1', createdBy: MANAGER.id })
      const svc = makeService({
        query: { vacancies: { findFirst } },
        transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
      })
      return { svc, calls }
    }

    it('a MANAGER deletes his own vacancy with no applications: lock, count, delete', async () => {
      const { svc, calls } = removeHarness({ status: 'DRAFT' }, 0)
      await svc.remove(MANAGER, 'vac-1')
      expect(calls).toEqual(['lock:update', 'count', 'delete'])
    })

    it('a MANAGER is refused 403 ADMIN_HR_ONLY on his own vacancy with applications', async () => {
      const { svc, calls } = removeHarness({ status: 'CLOSED' }, 1)
      expect(await refusal(svc.remove(MANAGER, 'vac-1'))).toEqual({
        status: 403,
        code: 'ADMIN_HR_ONLY',
      })
      expect(calls).toEqual(['lock:update', 'count'])
    })

    it.each([ADMIN, HR])('$role keeps 409 VACANCY_HAS_APPLICATIONS', async (actor) => {
      const { svc, calls } = removeHarness({ status: 'CLOSED' }, 2)
      expect(await refusal(svc.remove(actor, 'vac-1'))).toEqual({
        status: 409,
        code: 'VACANCY_HAS_APPLICATIONS',
      })
      expect(calls).not.toContain('delete')
    })

    it('a PUBLISHED vacancy under the lock is 409 before the count', async () => {
      const { svc, calls } = removeHarness({ status: 'PUBLISHED' }, 0)
      expect(await refusal(svc.remove(MANAGER, 'vac-1'))).toEqual({
        status: 409,
        code: 'VACANCY_CLOSE_BEFORE_DELETE',
      })
      expect(calls).toEqual(['lock:update'])
    })

    it('a vacancy deleted before the lock is 404', async () => {
      const { svc, calls } = removeHarness(undefined, 0)
      expect(await refusal(svc.remove(ADMIN, 'vac-1'))).toEqual({
        status: 404,
        code: 'VACANCY_NOT_FOUND',
      })
      expect(calls).toEqual(['lock:update'])
    })
  })

  describe('isMine', () => {
    it('true only for an existing vacancy he created, reading just createdBy', async () => {
      const { svc, findFirst } = withVacancy({ id: 'vac-1', createdBy: MANAGER.id })
      await expect(svc.isMine(MANAGER, 'vac-1')).resolves.toBe(true)
      expect(findFirst.mock.calls[0]![0]).toMatchObject({ columns: { createdBy: true } })
    })

    it('false for another creator’s vacancy', async () => {
      const { svc } = withVacancy({ id: 'vac-1', createdBy: ADMIN.id })
      await expect(svc.isMine(MANAGER, 'vac-1')).resolves.toBe(false)
    })

    it('false for a missing vacancy', async () => {
      const { svc } = withVacancy(undefined)
      await expect(svc.isMine(MANAGER, 'vac-1')).resolves.toBe(false)
      await expect(svc.isMine(ADMIN, 'vac-1')).resolves.toBe(false)
    })
  })
})
