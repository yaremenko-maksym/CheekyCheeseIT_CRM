/**
 * Backlog #40 and 421, on doubles (the integration specs run the real queries).
 *
 * #40: `loadSuggestionRows` (pass 2 of `listSuggestions`) scopes ITSELF to the senior's NEW
 * suggestions, so an id from another senior or an already-answered suggestion is not returned even
 * if a caller hands it in. A double cannot filter rows, so the where clause is rendered and its
 * parameters asserted.
 * 421: `listSources` sorts by (type, id), the ADMIN source page's order, so a toggle cannot move
 * a source.
 */
import type { SessionUser } from '@crm/shared'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'

import { JobSourcingService, SUGGESTIONS_PAGE_SIZE } from './job-sourcing.service'
import { JobSourceRegistry } from './registry/job-source-registry'

vi.mock('./dirty-producers')

const dialect = new PgDialect()
const ADMIN = { id: 'd1000000-0000-4000-aa00-0000000000a1', role: 'ADMIN' } as SessionUser
const SENIOR_ID = 'd1000000-0000-4000-aa00-000000000002'
const IN_SCOPE = 'd1000000-0000-4000-aa00-000000000010'
const OTHER_SENIORS = 'd1000000-0000-4000-aa00-000000000011'

/** A drizzle select chain that records each call and resolves to the next queued row set. */
function recordingDb(results: unknown[][]) {
  const calls: { method: string; args: unknown[] }[] = []
  const select = () => {
    const chain: Record<string, unknown> = {}
    for (const method of ['from', 'innerJoin', 'leftJoin', 'where', 'orderBy']) {
      chain[method] = (...args: unknown[]) => {
        calls.push({ method, args })
        return chain
      }
    }
    chain['then'] = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(results.shift() ?? []).then(resolve, reject)
    return chain
  }
  return { db: { db: { select } }, calls }
}

const newService = (db: unknown) =>
  new JobSourcingService(
    db as never,
    {} as never,
    Object.create(JobSourceRegistry.prototype) as JobSourceRegistry,
  )

const whereParams = (calls: { method: string; args: unknown[] }[], nth: number): unknown[] => {
  const wheres = calls.filter((c) => c.method === 'where')
  return dialect.sqlToQuery(wheres[nth]!.args[0] as SQL).params
}

describe('loadSuggestionRows — scoped by the query itself (backlog #40)', () => {
  it('binds the senior id and status NEW next to the id list', async () => {
    const h = recordingDb([[]])
    const service = newService(h.db) as unknown as {
      loadSuggestionRows(seniorId: string, ids: string[]): Promise<unknown[]>
    }
    await service.loadSuggestionRows(SENIOR_ID, [IN_SCOPE, OTHER_SENIORS])
    const params = whereParams(h.calls, 0)
    expect(params).toEqual(expect.arrayContaining([IN_SCOPE, OTHER_SENIORS, SENIOR_ID, 'NEW']))
    // The rendered where ANDs all three, so an out-of-scope id cannot pass on the id list alone.
    const text = dialect.sqlToQuery(
      h.calls.filter((c) => c.method === 'where')[0]!.args[0] as SQL,
    ).sql
    expect(text).toMatch(/"senior_id" = \$\d+/)
    expect(text).toMatch(/"status" = \$\d+/)
    expect(text.match(/ and /g)?.length).toBe(2)
  })

  it('an empty id list reads nothing', async () => {
    const h = recordingDb([])
    const service = newService(h.db) as unknown as {
      loadSuggestionRows(seniorId: string, ids: string[]): Promise<unknown[]>
    }
    expect(await service.loadSuggestionRows(SENIOR_ID, [])).toEqual([])
    expect(h.calls).toEqual([])
  })

  it('listSuggestions passes its own resolved senior to pass 2', async () => {
    const candidate = {
      id: IN_SCOPE,
      companyName: 'Acme',
      title: 'Dev',
      url: 'https://x',
      sourceType: 'DOU_RSS',
    }
    const h = recordingDb([[candidate], []])
    const service = newService(h.db)
    const internals = service as unknown as Record<string, unknown>
    internals['assertCanAccessSenior'] = vi.fn(async () => SENIOR_ID)
    vi.spyOn(service, 'buildExclusionSet').mockResolvedValue([])
    vi.spyOn(service, 'getSeniorStack').mockResolvedValue([])
    const load = vi.fn(async () => [])
    internals['loadSuggestionRows'] = load
    await service.listSuggestions(SENIOR_ID, ADMIN)
    expect(load).toHaveBeenCalledWith(SENIOR_ID, [IN_SCOPE])
  })

  it('an unranked queue loads only one page of full rows in pass 2, freshest first', async () => {
    const ids = Array.from(
      { length: SUGGESTIONS_PAGE_SIZE + 5 },
      (_, i) => `d1000000-0000-4000-aa00-${String(100 + i).padStart(12, '0')}`,
    )
    const candidates = ids.map((id) => ({
      id,
      companyName: 'Acme',
      title: 'Dev',
      url: `https://x/${id}`,
      sourceType: 'DOU_RSS',
    }))
    const h = recordingDb([candidates])
    const service = newService(h.db)
    const internals = service as unknown as Record<string, unknown>
    internals['assertCanAccessSenior'] = vi.fn(async () => SENIOR_ID)
    vi.spyOn(service, 'buildExclusionSet').mockResolvedValue([])
    vi.spyOn(service, 'getSeniorStack').mockResolvedValue([])
    const load = vi.fn(async () => [])
    internals['loadSuggestionRows'] = load
    const result = await service.listSuggestions(SENIOR_ID, ADMIN)
    expect(load).toHaveBeenCalledWith(SENIOR_ID, ids.slice(0, SUGGESTIONS_PAGE_SIZE))
    // `total` still counts every visible row, not only the loaded page.
    expect(result.total).toBe(ids.length)
  })
})

describe('listSources — a stable order (backlog 421)', () => {
  it('orders by source type, then id', async () => {
    const h = recordingDb([[]])
    await newService(h.db).listSources(ADMIN)
    const orderBy = h.calls.find((c) => c.method === 'orderBy')
    expect(orderBy).toBeDefined()
    const rendered = orderBy!.args.map((col) => (col as { name: string }).name)
    expect(rendered).toEqual(['type', 'id'])
  })
})
