/**
 * Owner decision 2026-12-26: a pending project share proposal ends with its ground. What the mutation
 * gate can execute of `share-proposal-cancel.realdb.integration.spec.ts`, which proves the same on a
 * real Postgres.
 */
import { asc, eq, inArray } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import { RestartTransaction } from '../database/pg-errors'
import { projects, teams } from '../database/schema'
import { ProjectShareChangeService } from './project-share-change.service'

const TYPE = 'PROJECT_SENIOR_SHARE'
const compile = (sql: unknown) => {
  const { sql: text, params } = new PgDialect().sqlToQuery(sql as never)
  return { text, params }
}

type Read = { fields?: unknown; table: unknown; where?: unknown; order?: unknown; lock?: string }

function harness(opts: { rows?: object[]; cancelled?: string[]; pending?: string[][] } = {}) {
  const steps: string[] = []
  const reads: Read[] = []
  const writes: Array<{ values: Record<string, unknown>; where: unknown }> = []
  const tx = {
    select: (fields?: unknown) => ({
      from: (table: unknown) => {
        const read: Read = { fields, table }
        reads.push(read)
        const chain = Object.assign(Promise.resolve(opts.rows ?? []), {
          where: (where: unknown) => ((read.where = where), chain),
          orderBy: (order: unknown) => ((read.order = order), chain),
          for: (lock: string) => {
            read.lock = lock
            steps.push(`${table === teams ? 'team' : 'project'} ${lock}`)
            return chain
          },
        })
        return chain
      },
    }),
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: async (where: unknown) => {
          steps.push(table === projects ? 'project write' : 'other write')
          writes.push({ values, where })
        },
      }),
    }),
  }
  const pending = [...(opts.pending ?? [])]
  const approvals = {
    cancelPendingInTx: vi.fn(async (..._args: unknown[]) => {
      steps.push('approvals')
      return opts.cancelled ?? []
    }),
    getPendingApproverIds: vi.fn(async (..._args: unknown[]) => {
      steps.push('pending?')
      return new Map((pending.shift() ?? []).map((id) => [id, ['senior-1']]))
    }),
  }
  const record = vi.fn(async (..._args: unknown[]) => undefined)
  const svc = new ProjectShareChangeService(
    {} as never,
    approvals as never,
    {} as never,
    { record } as never,
    {} as never,
  )
  return { svc, tx: tx as never, steps, reads, writes, approvals, record }
}

const P1 = { id: 'p1', pendingSeniorSharePercentOverride: 35 }
const P2 = { id: 'p2', pendingSeniorSharePercentOverride: null }

describe('ProjectShareChangeService.cancelPendingOfProjectsInTx', () => {
  it('no project: touches nothing', async () => {
    const h = harness()
    await h.svc.cancelPendingOfProjectsInTx(h.tx, [], 'admin-1')
    expect(h.steps).toEqual([])
  })

  it('approvals, then the team, then the projects, read again before the write', async () => {
    const h = harness({ rows: [P1], cancelled: ['p1'] })
    const team = { id: 't1', strength: 'no key update' as const }
    await h.svc.cancelPendingOfProjectsInTx(h.tx, ['p1'], 'admin-1', team)

    expect(h.steps).toEqual([
      'approvals',
      'team no key update',
      'project update',
      'pending?',
      'project write',
    ])
    expect(h.approvals.cancelPendingInTx).toHaveBeenCalledWith(h.tx, TYPE, ['p1'])
    expect(h.approvals.getPendingApproverIds).toHaveBeenCalledWith(TYPE, ['p1'], h.tx)
    const [teamRead, projectRead] = h.reads
    expect(teamRead!.fields).toEqual({ id: teams.id })
    expect(compile(teamRead!.where)).toEqual(compile(eq(teams.id, 't1')))
    expect(compile(projectRead!.where)).toEqual(compile(inArray(projects.id, ['p1'])))
    expect(compile(projectRead!.order)).toEqual(compile(asc(projects.id)))
  })

  it.each(['admin-1', null])(
    'clears and records only the project whose proposal it cancelled (actor %s)',
    async (actorId) => {
      const h = harness({ rows: [P1, P2], cancelled: ['p1'] })
      await h.svc.cancelPendingOfProjectsInTx(h.tx, ['p1', 'p2'], actorId)

      expect(h.writes).toHaveLength(1)
      expect(h.writes[0]!.values).toEqual({
        pendingSeniorSharePercentOverride: null,
        updatedAt: expect.any(Date),
      })
      expect(compile(h.writes[0]!.where)).toEqual(compile(eq(projects.id, 'p1')))
      const changes = { pendingSeniorSharePercentOverride: { before: 35, after: null } }
      expect(h.record.mock.calls).toEqual([
        [{ actorId, targetId: 'p1', action: 'project_edited', changes }, h.tx],
      ])
    },
  )

  it('a proposal to clear the override is recorded as null before', async () => {
    const h = harness({ rows: [P2], cancelled: ['p2'] })
    await h.svc.cancelPendingOfProjectsInTx(h.tx, ['p2'], 'admin-1')
    expect(h.record.mock.calls[0]![0]).toMatchObject({
      changes: { pendingSeniorSharePercentOverride: { before: null, after: null } },
    })
  })

  it('nothing was pending: the projects stay locked, nothing is written', async () => {
    const h = harness({ rows: [P1] })
    await h.svc.cancelPendingOfProjectsInTx(h.tx, ['p1'], 'admin-1')
    expect(h.steps).toEqual(['approvals', 'project update', 'pending?'])
    expect(h.record).not.toHaveBeenCalled()
  })

  it('a proposal that appeared while it waited: starts the transaction again', async () => {
    const h = harness({ rows: [P1], cancelled: ['p1'], pending: [['p1']] })
    await expect(h.svc.cancelPendingOfProjectsInTx(h.tx, ['p1'], 'admin-1')).rejects.toThrow(
      new RestartTransaction('a share was proposed while the cancel waited'),
    )
    expect(h.writes).toEqual([])
  })
})

describe('ProjectShareChangeService.cancelPendingOfSeniorInTx', () => {
  it('passes on the projects of the person with an open proposal, and those named by the caller', async () => {
    const h = harness({ rows: [P1, P2], pending: [['p2']] })
    const cancel = vi.spyOn(h.svc, 'cancelPendingOfProjectsInTx').mockResolvedValue(undefined)
    const team = { id: 't1', strength: 'update' as const }
    await h.svc.cancelPendingOfSeniorInTx(h.tx, 'senior-1', 'admin-1', team, ['p9'])

    expect(h.reads[0]!.fields).toEqual({ id: projects.id })
    expect(compile(h.reads[0]!.where)).toEqual(compile(eq(projects.seniorId, 'senior-1')))
    expect(h.approvals.getPendingApproverIds.mock.calls).toEqual([[TYPE, ['p1', 'p2'], h.tx]])
    expect(cancel.mock.calls).toEqual([[h.tx, ['p2', 'p9'], 'admin-1', team]])
  })

  it('no open proposal and no other project: nothing is locked', async () => {
    const h = harness({ rows: [P1] })
    await h.svc.cancelPendingOfSeniorInTx(h.tx, 'senior-1', null)
    expect(h.steps).toEqual(['pending?'])
  })
})
