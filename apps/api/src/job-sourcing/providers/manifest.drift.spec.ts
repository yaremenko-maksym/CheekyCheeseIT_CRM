import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FIXTURE_ROOT } from '../../test/fixture-provenance'
import { buildManifest, type Manifest, readinessAt } from './manifest'
import { fakeCollectionContext } from '../../test/fake-collection-context'
import { readQuotaCredential } from '../quota-credentials'
import { writeHostKeyDelta, writeSeedDelta } from './manifest.generate'
import { MANIFEST_VALIDATION_ADAPTERS } from './manifest.adapters'
import { MANIFEST_DEFINITIONS } from './manifest.definitions'
import {
  type HostObservation,
  hostKeyProblems,
  hostPolicyOf,
  isValidHostKey,
} from './manifest.hosts'
import {
  GENERATE_COMMAND,
  HOST_KEY_DELTA_FILE,
  SEED_CLOCK,
  SEED_DELTA_FILE,
  generateHostKeyDelta,
  generateSeedDelta,
  hostKeyDeltaLocations,
  hostKeyRowsOf,
  seedDeltaLocations,
  seedRowsOf,
  storedReadinessAt,
} from './manifest.seed-sql'
import type { FetchProfile } from '../scheduling/next-slot'
import type { ReportingJobSourceProvider } from './reporting-provider'
import { createJoobleProvider } from './sources/jooble.provider'
import { createJSearchProvider } from './sources/jsearch.provider'
import { createReedProvider } from './sources/reed.provider'
import { createAdzunaProvider } from './sources/adzuna.provider'
import { createCareerjetProvider } from './sources/careerjet.provider'
import { createTheirStackProvider } from './sources/theirstack.provider'
import { createWeb3CareerProvider } from './sources/web3career.provider'
import { createFindworkProvider } from './sources/findwork.provider'

/**
 * DRIFT: the manifest is a statement about the tree, so it must fail when the tree moves without it.
 * Each case here enumerates something the repository holds (adapters, status constants, deadline
 * constants, fixture directories, the committed SQL) and requires the manifest to account for every
 * member. Adding an adapter, a `*_SOURCE_STATUS` or a fixture directory without touching the
 * manifest fails a test instead of being discovered later as a source that went live by omission.
 */

const SOURCES = join(__dirname, 'sources')
const DRIZZLE = join(__dirname, '..', '..', '..', 'drizzle')
const providerFiles = readdirSync(SOURCES).filter((f) => f.endsWith('.provider.ts'))
const text = (f: string) => readFileSync(join(SOURCES, f), 'utf8')

// Built on first use inside a test (see manifest.spec.ts: a build that throws at import or in a hook
// is invisible to a mutation run, which reads it as "no test failed").
let built: Manifest | undefined
// A fresh build per test (see manifest.spec.ts: coverage is attributed per test).
beforeEach(() => {
  built = undefined
})
const manifest = {
  get entries() {
    return (built ??= buildOnce()).entries
  },
  get types() {
    return (built ??= buildOnce()).types
  },
}
function buildOnce(): Manifest {
  return buildManifest({
    definitions: MANIFEST_DEFINITIONS,
    adapters: MANIFEST_VALIDATION_ADAPTERS,
    fixtureRoot: FIXTURE_ROOT,
  })
}

describe('every adapter in the tree is accounted for', () => {
  it('the adapter modules declare exactly the types the manifest marks implemented on the reporting contract', () => {
    // Adapters that are built through a factory name their type in `{ type: 'X', configSchema }`
    // or `type: 'X'` of a spec; both shapes are matched, and the quota/ATS helpers are skipped
    // because they carry no `type:` of their own. The literal may be wrapped by Stryker's
    // instrumentation (`type: stryMutAct_x("1") ? "" : (stryCov_x("1"), 'X')`) during a
    // mutation run, so the match allows anything between `type:` and the quoted name.
    const declared = providerFiles
      .flatMap((f) =>
        [...text(f).matchAll(/\btype: [^\n]*?'([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)'/g)].map(
          (m) => m[1]!,
        ),
      )
      .sort()
    const implemented = manifest.types
      .filter((t) => t.disposition.kind === 'IMPLEMENTED' && t.disposition.contract === 'REPORTING')
      .map((t) => t.type)
      .sort()
    expect(new Set(declared)).toEqual(new Set(implemented))
    expect(implemented).toHaveLength(45)
  })

  it('the adapter map used for validation holds exactly the IMPLEMENTED REPORTING types and nothing else', () => {
    expect([...MANIFEST_VALIDATION_ADAPTERS.keys()].sort()).toEqual(
      manifest.types
        .filter(
          (t) => t.disposition.kind === 'IMPLEMENTED' && t.disposition.contract === 'REPORTING',
        )
        .map((t) => t.type)
        .sort(),
    )
  })
})

describe('every readiness constant is reconciled', () => {
  it('each exported *_SOURCE_STATUS in an adapter is the one a definition imports', () => {
    const exported = providerFiles
      .flatMap((f) =>
        [...text(f).matchAll(/export const ([A-Z][A-Z0-9]*_SOURCE_STATUS)\b/g)].map((m) => m[1]!),
      )
      .sort()
    const reconciled = manifest.types.flatMap((t) => (t.status ? [t.status.symbol] : [])).sort()
    expect(reconciled).toEqual(exported)
    expect(exported).toHaveLength(28)
  })

  it('each exported *_DEADLINE in an adapter is the date a definition reads', () => {
    const exported = providerFiles
      .flatMap((f) => [...text(f).matchAll(/export const ([A-Z_]+_DEADLINE)\b/g)].map((m) => m[1]!))
      .sort()
    const read = manifest.types.flatMap((t) => t.deadlines.map((d) => d.symbol)).sort()
    expect(read).toEqual(exported)
    expect(exported).toEqual(['RECRUITEE_TOKEN_DEADLINE'])
  })
})

describe('every fixture directory is accounted for', () => {
  it('the directories under __fixtures__ are exactly the ones the definitions name', () => {
    const dirs = readdirSync(FIXTURE_ROOT, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
    const named = MANIFEST_DEFINITIONS.flatMap((d) => (d.fixtureDir ? [d.fixtureDir] : [])).sort()
    expect(named).toEqual(dirs)
    expect(new Set(named).size).toBe(named.length)
  })

  it('raw captures live outside __fixtures__, so a directory of evidence never reaches the manifest as a source', () => {
    expect(existsSync(join(SOURCES, '__raw-captures__'))).toBe(true)
    expect(readdirSync(FIXTURE_ROOT)).not.toContain('__raw-captures__')
  })
})

describe('the generated seed delta', () => {
  // Resolved inside each test: a call that throws while the describe is being collected fails the
  // file to load, which a mutation run cannot tell from "no test failed".
  const where = () => {
    const { manual, staged } = seedDeltaLocations(DRIZZLE)
    return { manual, staged, committed: existsSync(manual) ? manual : staged }
  }

  it('lives in exactly one place', () => {
    const { manual, staged } = where()
    expect([existsSync(manual), existsSync(staged)].filter(Boolean)).toHaveLength(1)
  })

  it('is byte-for-byte what the generator produces (run the generate script if this fails)', () => {
    expect(readFileSync(where().committed, 'utf8'), GENERATE_COMMAND).toBe(
      generateSeedDelta(manifest, SEED_CLOCK),
    )
  })

  it('tells the applier to run it in ONE transaction, which the step-3b guard depends on', () => {
    const sql = generateSeedDelta(manifest)
    expect(sql).toContain('psql -v ON_ERROR_STOP=1 --single-transaction < <this file>')
    expect(sql).toContain('RAISE EXCEPTION')
  })

  it('has a generate script that runs the generator', () => {
    const pkg = JSON.parse(
      readFileSync(join(__dirname, '..', '..', '..', 'package.json'), 'utf8'),
    ) as {
      scripts: Record<string, string>
    }
    expect(GENERATE_COMMAND).toBe('pnpm --filter @crm/api job-sources:manifest:generate')
    expect(pkg.scripts['job-sources:manifest:generate']).toBe(
      'tsx src/job-sourcing/providers/manifest.generate.ts',
    )
    expect(SEED_DELTA_FILE).toBe('2026-10-24_job_sources_manifest_delta.sql')
  })

  it('never deletes or truncates, never owns its transaction, and never names the live database', () => {
    const sql = generateSeedDelta(manifest)
    expect(sql).not.toMatch(/\b(DELETE\s+FROM|TRUNCATE)\b/i)
    expect(sql).not.toMatch(/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im)
    expect(sql).not.toMatch(/crm_db/)
    // The only tables it drops are its own temporaries.
    const drops = [...sql.matchAll(/DROP TABLE (?:IF EXISTS )?(\S+?);/g)].map((m) => m[1])
    expect(drops.every((d) => /_jsm_(doc|sources|blocks)$/.test(d!))).toBe(true)
  })

  it('writes every inserted row disabled and no row that is VERIFIED', () => {
    const { sources } = seedRowsOf(manifest)
    expect(sources).toHaveLength(63)
    expect(new Set(sources.map((s) => s.readiness))).toEqual(new Set(['CANDIDATE', 'BLOCKED']))
    // The reason column's own bound, and its own rule: a blocked row has one.
    for (const s of sources) {
      expect(s.readiness_reason === null, s.manifest_id).toBe(s.readiness === 'CANDIDATE')
      expect((s.readiness_reason ?? '').length).toBeLessThanOrEqual(500)
    }
  })

  it('snapshots readiness at the clock it names, not at the day it is read', () => {
    const rows = seedRowsOf(manifest).sources
    expect(rows.find((s) => s.manifest_id === 'recruitee.board.bunq')!.readiness).toBe('CANDIDATE')
    const after = seedRowsOf(manifest, new Date('2027-02-10T00:00:00.000Z')).sources
    expect(after.find((s) => s.manifest_id === 'recruitee.board.bunq')!.readiness).toBe('BLOCKED')
  })

  it('step 5 refreshes the stored readiness of every claimed row, and writes nothing else', () => {
    const sql = generateSeedDelta(manifest)
    const step = sql.slice(sql.indexOf('-- 5. refresh'), sql.indexOf('-- 6. meters'))
    // After the verify step and the type block, so it sees every row the earlier steps made.
    expect(sql.indexOf('-- 5. refresh')).toBeGreaterThan(sql.indexOf('-- 4. block'))
    expect(step).toContain('WHERE s.manifest_id = m.manifest_id')
    // Only a real change moves updated_at: a re-applied delta stays byte-identical.
    expect(step).toContain('s.readiness IS DISTINCT FROM')
    expect(step).toContain('s.readiness_reason IS DISTINCT FROM')
    // A smoke-earned VERIFIED is kept against a CANDIDATE manifest, and lost to a BLOCKED one.
    expect(step).toContain("AND NOT (s.readiness = 'VERIFIED' AND m.readiness = 'CANDIDATE')")
    const assigned = [...step.matchAll(/^\s*(?:SET\s+)?(\w+)\s+=(?!=)/gm)].map((m) => m[1])
    expect(assigned).toEqual(['readiness', 'readiness_reason', 'updated_at'])
    // The header's step list names it too.
    expect(sql).toMatch(/^--\s+5\. refresh\s+- /m)
  })

  it('blocks the types that are not ready, so a seeded row of one is not left a candidate', () => {
    const blocked = seedRowsOf(manifest).typeBlocks.map((b) => b.type)
    // SmartRecruiters and Working Nomads left this list in task sources-04: SmartRecruiters' only
    // blocker was the missing payload capture, now committed, and Working Nomads is permitted by
    // the owner decision of 2026-11-16. EU Remote Jobs is PROHIBITED by its own terms, which no
    // decision lifts, so it is the only type left blocking its rows.
    // Which step reverses a block already written to prod depends on whether the row is claimed
    // yet (CR-L-2, CR-L-10). The Working Nomads row comes from the 2026-10-05 seed and still has
    // `manifest_id IS NULL`, so it is STEP 1 (claim) that adopts it and writes the manifest's
    // CANDIDATE through its `CASE WHEN s.readiness='VERIFIED' AND m.readiness='CANDIDATE'` guard -
    // step 5 matches on `s.manifest_id = m.manifest_id` and cannot see an unclaimed row at all.
    // Step 5 is what keeps a row that is ALREADY claimed following the manifest on later
    // deploys; it only sees rows whose `manifest_id` still names an entry of the manifest.
    // Web3.career and Findwork are no longer blocked: the controlled authenticated smoke of
    // 2026-11-29 from the production server committed a capture for each (issue #1535). Adzuna
    // has a capture too, but its status constant holds it (STATUS_CONSTANT_BLOCKED) until the
    // owner decides on its licence terms. Careerjet is no longer blocked either: its capture of
    // 2026-12-26 replaced the hand-written example.
    expect(blocked).toEqual(['EUREMOTEJOBS_RSS', 'ADZUNA_API'])
  })

  it('the 2026-11-29 captures clear the capture blockers: only Adzuna status constant still holds', () => {
    const blockersOf = (t: string) =>
      manifest.types.find((d) => d.type === t)?.blockers.map((b) => b.code)
    // KEY_REQUIRED is the runtime's check before every run, never stored in the seed.
    expect(blockersOf('REED_API')).toEqual(['KEY_REQUIRED'])
    expect(blockersOf('WEB3CAREER_API')).toEqual(['KEY_REQUIRED'])
    expect(blockersOf('FINDWORK_API')).toEqual(['KEY_REQUIRED'])
    expect(blockersOf('CAREERJET_API')).toEqual(['KEY_REQUIRED'])
    // The capture is declared, so neither NO_CAPTURE nor NO_API_CAPTURE joins the held status.
    expect(blockersOf('ADZUNA_API')).toEqual(['KEY_REQUIRED', 'STATUS_CONSTANT_BLOCKED'])
  })

  it('stores no KEY_REQUIRED: a keyed row and type are not blocked by the key, which the runtime checks', () => {
    const { sources, typeBlocks } = seedRowsOf(manifest)
    const keyed = [
      'jooble.api.senior-developer-remote',
      'jsearch.rapidapi.backend',
      'jsearch.rapidapi.frontend',
      'jsearch.rapidapi.ai-engineer',
      'theirstack.api.senior',
      'reed.api.senior-developer-remote',
    ]
    for (const id of keyed) {
      const row = sources.find((s) => s.manifest_id === id)!
      expect([id, row.readiness, row.readiness_reason]).toEqual([id, 'CANDIDATE', null])
    }
    for (const s of [
      ...sources.map((x) => x.readiness_reason),
      ...typeBlocks.map((b) => b.reason),
    ]) {
      expect(s ?? '').not.toContain('KEY_REQUIRED')
    }
    // Only KEY_REQUIRED is dropped: any other blocker still blocks.
    const jooble = manifest.types.find((t) => t.type === 'JOOBLE_API')!
    expect(readinessAt(jooble, SEED_CLOCK).status).toBe('BLOCKED')
    expect(storedReadinessAt(jooble, SEED_CLOCK)).toEqual({ status: 'CANDIDATE', blockers: [] })
    const other = { code: 'NO_CAPTURE' as const, detail: 'x' }
    expect(
      storedReadinessAt({ ...jooble, blockers: [...jooble.blockers, other] }, SEED_CLOCK),
    ).toEqual({ status: 'BLOCKED', blockers: [other] })
    // A legacy row keeps its own readiness: the delta never stores a manifest status for it.
    const legacy = manifest.types.find(
      (t) => t.disposition.kind === 'IMPLEMENTED' && t.disposition.contract === 'LEGACY',
    )
    expect(legacy).toBeDefined()
    expect(storedReadinessAt(legacy!, SEED_CLOCK)).toEqual(readinessAt(legacy!, SEED_CLOCK))
    expect(storedReadinessAt(legacy!, SEED_CLOCK).status).toBe('LEGACY')
  })

  it('seeds one meter per metered account and binds the rows of that account', () => {
    const { sources, meters } = seedRowsOf(manifest)
    expect(meters).toEqual([
      { account_key: 'jooble:api-main', unit: 'REQUEST', window_kind: 'DAY', limit_amount: 50 },
      {
        account_key: 'jsearch:rapidapi-main',
        unit: 'REQUEST',
        window_kind: 'MONTH',
        limit_amount: 150,
      },
      {
        account_key: 'theirstack:api-main',
        unit: 'RECORD',
        window_kind: 'MONTH',
        limit_amount: 150,
      },
      { account_key: 'reed:api-main', unit: 'REQUEST', window_kind: 'DAY', limit_amount: 50 },
      { account_key: 'web3career:api-main', unit: 'REQUEST', window_kind: 'DAY', limit_amount: 50 },
      { account_key: 'findwork:api-main', unit: 'REQUEST', window_kind: 'DAY', limit_amount: 50 },
      { account_key: 'adzuna:api-main', unit: 'REQUEST', window_kind: 'DAY', limit_amount: 50 },
      { account_key: 'careerjet:api-main', unit: 'REQUEST', window_kind: 'DAY', limit_amount: 50 },
    ])
    const bound = sources
      .filter((s) => s.meter_account_key !== null)
      .map((s) => [s.manifest_id, s.meter_account_key, s.meter_unit, s.meter_window])
    expect(bound).toEqual([
      ['jooble.api.senior-developer-remote', 'jooble:api-main', 'REQUEST', 'DAY'],
      ['jsearch.rapidapi.backend', 'jsearch:rapidapi-main', 'REQUEST', 'MONTH'],
      ['jsearch.rapidapi.frontend', 'jsearch:rapidapi-main', 'REQUEST', 'MONTH'],
      ['jsearch.rapidapi.ai-engineer', 'jsearch:rapidapi-main', 'REQUEST', 'MONTH'],
      ['theirstack.api.senior', 'theirstack:api-main', 'RECORD', 'MONTH'],
      ['reed.api.senior-developer-remote', 'reed:api-main', 'REQUEST', 'DAY'],
      ['web3career.api.jobs', 'web3career:api-main', 'REQUEST', 'DAY'],
      ['findwork.api.developer-remote', 'findwork:api-main', 'REQUEST', 'DAY'],
      ['adzuna.api.it-jobs-pl', 'adzuna:api-main', 'REQUEST', 'DAY'],
      ['adzuna.api.it-jobs-de', 'adzuna:api-main', 'REQUEST', 'DAY'],
      ['adzuna.api.it-jobs-gb', 'adzuna:api-main', 'REQUEST', 'DAY'],
      ['careerjet.api.developer-gb', 'careerjet:api-main', 'REQUEST', 'DAY'],
      ['careerjet.api.developer-de', 'careerjet:api-main', 'REQUEST', 'DAY'],
      ['careerjet.api.developer-pl', 'careerjet:api-main', 'REQUEST', 'DAY'],
    ])
    const sql = generateSeedDelta(manifest)
    const meterStep = sql.slice(sql.indexOf('-- 6. meters'), sql.indexOf('-- 7. bind'))
    expect(meterStep).toContain('ON CONFLICT (account_key, unit, window_kind) DO NOTHING;')
    expect(meterStep).not.toMatch(/\bUPDATE\b/)
    const bind = sql.slice(sql.indexOf('-- 7. bind'), sql.indexOf('DROP TABLE _jsm_blocks;'))
    expect(bind).toContain('AND s.account_meter_id IS NULL;')
    const assigned = [...bind.matchAll(/^\s*(?:SET\s+)?(\w+)\s+=(?!=)/gm)].map((m) => m[1])
    expect(assigned).toEqual(['account_meter_id', 'updated_at'])
    expect(sql.indexOf('-- 6. meters')).toBeGreaterThan(sql.indexOf('-- 5. refresh'))
  })
})

describe('the generator writes the delta where the file already is', () => {
  const roots: string[] = []
  afterEach(() => {
    for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true })
  })
  const tmpRoot = () => {
    const r = mkdtempSync(join(tmpdir(), 'manifest-drizzle-'))
    roots.push(r)
    return r
  }

  it('creates manual-staged/ and writes there while the file has not been moved', () => {
    const root = tmpRoot()
    const written = writeSeedDelta(root)
    const { manual, staged } = seedDeltaLocations(root)
    expect(written).toBe(staged)
    expect(existsSync(manual)).toBe(false)
    expect(readFileSync(staged, 'utf8')).toBe(
      readFileSync(seedDeltaLocations(DRIZZLE).manual, 'utf8'),
    )
  })

  it('writes to manual/ once DevOps has moved the file there, and leaves manual-staged/ alone', () => {
    const root = tmpRoot()
    const { manual, staged } = seedDeltaLocations(root)
    mkdirSync(join(root, 'manual'))
    writeFileSync(manual, 'stale')
    expect(writeSeedDelta(root)).toBe(manual)
    expect(readFileSync(manual, 'utf8')).not.toBe('stale')
    expect(existsSync(staged)).toBe(false)
  })
})

describe('the seed SQL generator', () => {
  const entryOf = (m: Manifest, id: string) => m.entries.find((e) => e.id === id)!

  it('locates the delta under manual/ or manual-staged/ of the root it is given', () => {
    expect(seedDeltaLocations('/r')).toEqual({
      manual: join('/r', 'manual', SEED_DELTA_FILE),
      staged: join('/r', 'manual-staged', SEED_DELTA_FILE),
    })
  })

  it('writes an empty list as [] and a list as one element per line', () => {
    const empty = generateSeedDelta({ types: [], entries: [] })
    expect(empty).toContain('{"sources":[],"typeBlocks":[],"meters":[]}')
    const one = generateSeedDelta({
      types: [],
      entries: [entryOf(manifest as Manifest, 'remoteok.api.latest')],
    })
    expect(one).toContain('{"sources":[\n  {"manifest_id":"remoteok.api.latest"')
  })

  it('refuses data that would end its own dollar-quoted literal', () => {
    const e = entryOf(manifest as Manifest, 'remoteok.api.latest')
    expect(() =>
      generateSeedDelta({ types: [], entries: [{ ...e, config: { x: '$manifest$' } }] }),
    ).toThrow('the manifest data contains $manifest$, which would end its own literal')
  })
})

// ---------------------------------------------------------------------------
// Task 2.5 T8: host keys, rates and ban scopes
// ---------------------------------------------------------------------------

const KEY = readQuotaCredential('jooble', () => 'drift-spec-key')
/** A key AND its companion value (Adzuna's app id, Careerjet's egress IP), both fake. */
const PAIR = readQuotaCredential('adzuna', () => 'drift-spec-key')
/** Every reporting adapter, the keyed ones built WITH a (fake) key so they reach the network port. */
const OBSERVERS: ReadonlyMap<string, ReportingJobSourceProvider> = new Map(
  [
    ...MANIFEST_VALIDATION_ADAPTERS.values(),
    createJoobleProvider({ credential: KEY }),
    createJSearchProvider({ credential: KEY }),
    createTheirStackProvider({ credential: KEY }),
    createReedProvider({ credential: KEY }),
    createWeb3CareerProvider({ credential: KEY }),
    createFindworkProvider({ credential: KEY }),
    createAdzunaProvider({ credential: PAIR }),
    createCareerjetProvider({ credential: PAIR }),
  ].map((p) => [p.type, p as unknown as ReportingJobSourceProvider]),
)

/**
 * The hosts an entry's adapter ACTUALLY requests: its first request is recorded by a fake context
 * and refused, so nothing leaves the process. This is the measurement AC 14 rests on: the drift
 * rule compares keys over real request hosts, not over a second hand-written list of them.
 */
async function requestHostsOf(entry: Manifest['entries'][number]): Promise<string[]> {
  const adapter = OBSERVERS.get(entry.type)!
  const fake = fakeCollectionContext({ responses: [{ throws: new Error('drift-spec: stop') }] })
  const config = adapter.parseConfig({ ...entry.config, configVersion: entry.configVersion })
  await adapter.collectReport(config, fake.ctx).catch(() => undefined)
  return fake.sent.map((r) => new URL(r.url).host)
}

async function observations(m: Manifest): Promise<HostObservation[]> {
  const out: HostObservation[] = []
  for (const e of m.entries) {
    for (const requestHost of await requestHostsOf(e)) {
      out.push({ entryId: e.id, requestHost, hostKey: e.hostKey })
    }
  }
  return out
}

/** Zones of fetch profiles that are not a named IANA zone: `Intl` also accepts offsets like `+05:00`, the ADR (2026-10-25) does not. */
function zoneProblems(entries: readonly { id: string; fetchProfile: FetchProfile | null }[]) {
  return entries.flatMap((e) =>
    [e.fetchProfile?.window?.timeZone, e.fetchProfile?.fixedSlots?.timeZone]
      .filter((z): z is string => z !== undefined && !/^[A-Za-z]/.test(z))
      .map((z) => `${e.id}: zone ${z} is not a named IANA zone`),
  )
}

describe('every fetch profile names an IANA zone, not an offset', () => {
  it('every manifest entry uses a named zone', () => {
    expect(manifest.entries.some((e) => e.fetchProfile?.window?.timeZone === 'Europe/Kyiv')).toBe(
      true,
    )
    expect(zoneProblems(manifest.entries)).toEqual([])
  })
  it('positive control: an offset zone fails the rule, a named one passes', () => {
    const win = (timeZone: string): FetchProfile => ({
      intervalMinutes: 60,
      offIntervalMinutes: null,
      window: { timeZone, days: ['MON'], from: '08:00', to: '19:00' },
    })
    const fixed = (timeZone: string): FetchProfile => ({
      intervalMinutes: 1440,
      offIntervalMinutes: null,
      window: null,
      fixedSlots: { timeZone, times: ['09:00'] },
    })
    expect(
      zoneProblems([
        { id: 'a', fetchProfile: win('+05:00') },
        { id: 'b', fetchProfile: fixed('-0300') },
        { id: 'c', fetchProfile: win('Europe/Kyiv') },
        { id: 'd', fetchProfile: fixed('UTC') },
        { id: 'e', fetchProfile: null },
      ]),
    ).toEqual(['a: zone +05:00 is not a named IANA zone', 'b: zone -0300 is not a named IANA zone'])
  })
})

describe('T8: every reporting source has a host key that scopes what it really requests', () => {
  it('every entry carries a valid, non-empty key (the ADR drift rule)', () => {
    expect(manifest.entries).toHaveLength(63)
    for (const e of manifest.entries) expect(isValidHostKey(e.hostKey), e.id).toBe(true)
  })

  it('AC 14: the keys of real request hosts agree, and each key scopes its host', async () => {
    const obs = await observations(manifest as Manifest)
    // Non-vacuous: every entry reached its network port at least once.
    expect(new Set(obs.map((o) => o.entryId)).size).toBe(manifest.entries.length)
    expect(hostKeyProblems(obs)).toEqual([])
  })

  it('AC 14: tenants of one provider share one key (Workable, Personio, Greenhouse, Recruitee)', async () => {
    const keyOf = (id: string) => manifest.entries.find((e) => e.id === id)!.hostKey
    expect(keyOf('workable.board.huggingface')).toBe('apply.workable.com')
    expect(keyOf('workable.board.hirefellows')).toBe('apply.workable.com')
    expect(keyOf('personio.board.westwing')).toBe('personio.de')
    expect(keyOf('personio.board.personio')).toBe('personio.de')
    expect(keyOf('greenhouse.board.stripe')).toBe(keyOf('greenhouse.board.airbnb'))
    // Recruitee has one entry: its key is the apex, while its request host is the tenant's own.
    expect(keyOf('recruitee.board.bunq')).toBe('recruitee.com')
    const bunq = manifest.entries.find((e) => e.id === 'recruitee.board.bunq')!
    expect(await requestHostsOf(bunq)).toEqual(['bunq.recruitee.com'])
    const westwing = manifest.entries.find((e) => e.id === 'personio.board.westwing')!
    expect(await requestHostsOf(westwing)).toEqual(['westwing.jobs.personio.de'])
    // Lever's two regions are two API hosts and two data sets: two keys.
    expect(keyOf('lever.board.spotify')).toBe('api.lever.co')
    expect(keyOf('lever.board.eu.siteimprove')).toBe('api.eu.lever.co')
  })

  it('AC 14 positive control: a key that splits one real host fails the drift rule', async () => {
    const split = buildManifest({
      definitions: MANIFEST_DEFINITIONS.map((d) =>
        d.type === 'LEVER_ATS'
          ? {
              ...d,
              hostKey: (c) => (c['board'] === 'spotify' ? 'spotify.lever.co' : 'api.lever.co'),
            }
          : d,
      ),
      adapters: MANIFEST_VALIDATION_ADAPTERS,
      fixtureRoot: FIXTURE_ROOT,
    })
    // (It also files the EU board under the global key, a third problem the rule reports.)
    expect(hostKeyProblems(await observations(split))).toEqual([
      'lever.board.spotify: key spotify.lever.co does not scope its request host api.lever.co',
      'lever.board.eu.siteimprove: key api.lever.co does not scope its request host api.eu.lever.co',
      'api.lever.co is reached under 2 keys: api.lever.co, spotify.lever.co',
    ])
  })

  it('AC 13: the build refuses perDay on a type whose requestsPerRun is not 1', () => {
    const rebuilt = (type: string, over: Record<string, unknown>) => () =>
      buildManifest({
        definitions: MANIFEST_DEFINITIONS.map((d) => (d.type === type ? { ...d, ...over } : d)),
        adapters: MANIFEST_VALIDATION_ADAPTERS,
        fixtureRoot: FIXTURE_ROOT,
      })
    // Arbeitnow sends 5 requests a run.
    expect(rebuilt('ARBEITNOW_API', { hostRate: { perMinute: 2, perDay: 4 } })).toThrow(
      'HOST_RATE_INVALID: ARBEITNOW_API: perDay counts claims, and this type sends 5 requests a run',
    )
    // The same declaration on a one-request type builds, once its schedule fits 4 a day (U1b).
    const daily = { intervalMinutes: 1440, offIntervalMinutes: null, window: null }
    expect(
      rebuilt('REMOTEOK_API', { hostRate: { perMinute: 2, perDay: 4 }, fetchProfile: daily }),
    ).not.toThrow()
    // Hourly RemoteOK is 19 attempts a day (11 in the window, 8 outside): over 4.
    expect(rebuilt('REMOTEOK_API', { hostRate: { perMinute: 2, perDay: 4 } })).toThrow(
      "HOST_RATE_INVALID: REMOTEOK_API: 19 scheduled attempts a day exceed the host's 4",
    )
    expect(rebuilt('REMOTIVE_API', { hostRate: { perMinute: 0, perDay: 4 } })).toThrow(
      'HOST_RATE_INVALID',
    )
  })

  it('U11: the build refuses an out-of-range or inverted hostRequestBudget', () => {
    const rebuilt = (type: string, over: Record<string, unknown>) => () =>
      buildManifest({
        definitions: MANIFEST_DEFINITIONS.map((d) => (d.type === type ? { ...d, ...over } : d)),
        adapters: MANIFEST_VALIDATION_ADAPTERS,
        fixtureRoot: FIXTURE_ROOT,
      })
    expect(
      rebuilt('GREENHOUSE_ATS', { hostRequestBudget: { perMinute: 0, perHour: 120 } }),
    ).toThrow(
      'HOST_REQUEST_BUDGET_INVALID: GREENHOUSE_ATS: perMinute 0 is not an integer from 1 to 1000',
    )
    expect(rebuilt('LEVER_ATS', { hostRequestBudget: { perMinute: 10, perHour: 5 } })).toThrow(
      'HOST_REQUEST_BUDGET_INVALID: LEVER_ATS: perHour 5 is below perMinute 10',
    )
    // The real 2/120 budget on the board types builds without complaint.
    expect(rebuilt('GREENHOUSE_ATS', {})).not.toThrow()
  })

  it('the build refuses a reporting type with no key, and an entry whose key is not a host name', () => {
    const rebuilt = (over: Record<string, unknown>) => () =>
      buildManifest({
        definitions: MANIFEST_DEFINITIONS.map((d) =>
          d.type === 'REMOTEOK_API' ? { ...d, ...over } : d,
        ),
        adapters: MANIFEST_VALIDATION_ADAPTERS,
        fixtureRoot: FIXTURE_ROOT,
      })
    expect(rebuilt({ hostKey: undefined })).toThrow(
      'HOST_KEY_MISSING: REMOTEOK_API declares no hostKey',
    )
    expect(rebuilt({ hostKey: () => '' })).toThrow(
      'HOST_KEY_INVALID: remoteok.api.latest: host key "" is not a lowercase host name',
    )
    expect(rebuilt({ hostKey: () => 'https://remoteok.com' })).toThrow('HOST_KEY_INVALID')
    expect(rebuilt({ minIntervalHoursFloor: 721 })).toThrow(
      'CADENCE_INVALID: REMOTEOK_API: minIntervalHoursFloor 721 is not an integer from 0 to 720',
    )
    expect(rebuilt({ minIntervalHoursFloor: -1 })).toThrow('CADENCE_INVALID')
    expect(rebuilt({ minIntervalHoursFloor: 1.5 })).toThrow('CADENCE_INVALID')
    // U1b: RemoteOK's profile is hourly, so a 1 h floor is the largest it passes.
    expect(rebuilt({ minIntervalHoursFloor: 1 })).not.toThrow()
    // 720 passes the type's floor check; the entry's own 60 minutes are then refused against it.
    expect(rebuilt({ minIntervalHoursFloor: 720 })).toThrow(
      "CADENCE_INVALID: remoteok.api.latest: 60 min between attempts is under the 720 h the provider's terms allow",
    )
    expect(rebuilt({ minIntervalHoursFloor: 0 })).not.toThrow()
  })

  it('each reporting type declares exactly this key (a literal table, read off the definitions)', () => {
    const keyOf = (type: string, config: Record<string, unknown> = {}) =>
      MANIFEST_DEFINITIONS.find((d) => d.type === type)!.hostKey!(config)
    expect({
      REMOTEOK_API: keyOf('REMOTEOK_API'),
      REMOTIVE_API: keyOf('REMOTIVE_API'),
      HIMALAYAS_API: keyOf('HIMALAYAS_API'),
      JOBICY_API: keyOf('JOBICY_API'),
      ARBEITNOW_API: keyOf('ARBEITNOW_API'),
      JOBGETHER_API: keyOf('JOBGETHER_API'),
      HN_HIRING: keyOf('HN_HIRING'),
      GREENHOUSE_ATS: keyOf('GREENHOUSE_ATS'),
      LEVER_ATS: [keyOf('LEVER_ATS', { region: 'global' }), keyOf('LEVER_ATS', { region: 'eu' })],
      ASHBY_ATS: keyOf('ASHBY_ATS'),
      WORKABLE_ATS: keyOf('WORKABLE_ATS'),
      RECRUITEE_ATS: keyOf('RECRUITEE_ATS'),
      PERSONIO_ATS: [keyOf('PERSONIO_ATS', { tld: 'de' }), keyOf('PERSONIO_ATS', { tld: 'com' })],
      JOOBLE_API: keyOf('JOOBLE_API'),
      JSEARCH_API: keyOf('JSEARCH_API'),
      THEIRSTACK_API: keyOf('THEIRSTACK_API'),
      REED_API: keyOf('REED_API'),
      DJINNI_RSS: keyOf('DJINNI_RSS'),
      WWR_RSS: keyOf('WWR_RSS'),
      EUREMOTEJOBS_RSS: keyOf('EUREMOTEJOBS_RSS'),
    }).toEqual({
      REMOTEOK_API: 'remoteok.com',
      REMOTIVE_API: 'remotive.com',
      HIMALAYAS_API: 'himalayas.app',
      JOBICY_API: 'jobicy.com',
      ARBEITNOW_API: 'www.arbeitnow.com',
      JOBGETHER_API: 'jobgether.com',
      HN_HIRING: 'hn.algolia.com',
      GREENHOUSE_ATS: 'boards-api.greenhouse.io',
      LEVER_ATS: ['api.lever.co', 'api.eu.lever.co'],
      ASHBY_ATS: 'api.ashbyhq.com',
      WORKABLE_ATS: 'apply.workable.com',
      RECRUITEE_ATS: 'recruitee.com',
      PERSONIO_ATS: ['personio.de', 'personio.com'],
      JOOBLE_API: 'jooble.org',
      JSEARCH_API: 'jsearch.p.rapidapi.com',
      THEIRSTACK_API: 'api.theirstack.com',
      REED_API: 'www.reed.co.uk',
      DJINNI_RSS: 'djinni.co',
      WWR_RSS: 'weworkremotely.com',
      EUREMOTEJOBS_RSS: 'euremotejobs.com',
    })
  })

  it('types with no entry yet still name their real host (WorkingNomads, SmartRecruiters)', () => {
    const keyOf = (type: string) => MANIFEST_DEFINITIONS.find((d) => d.type === type)!.hostKey!({})
    expect(keyOf('WORKINGNOMADS_API')).toBe('www.workingnomads.com')
    expect(keyOf('SMARTRECRUITERS_ATS')).toBe('api.smartrecruiters.com')
  })

  it('a non-reporting type needs no key: DOU stays outside the ledger', () => {
    const dou = MANIFEST_DEFINITIONS.find((d) => d.type === 'DOU_RSS')!
    expect(dou.hostKey).toBeUndefined()
    expect(manifest.entries.some((e) => e.type === 'DOU_RSS')).toBe(false)
  })

  it('carries rate, floor and ban scope onto the built types', () => {
    const t = (type: string) => manifest.types.find((x) => x.type === type)!
    expect([t('REMOTIVE_API').hostRate, t('REMOTIVE_API').minIntervalHoursFloor]).toEqual([
      { perMinute: 2, perDay: 4 },
      6,
    ])
    expect(t('RECRUITEE_ATS').banScope).toBe('SOURCE')
    expect(t('PERSONIO_ATS').banScope).toBe('SOURCE')
    expect(t('GREENHOUSE_ATS').banScope).toBe('HOST')
    expect(t('GREENHOUSE_ATS').hostRate).toBeNull()
    expect(t('GREENHOUSE_ATS').minIntervalHoursFloor).toBe(0)
    expect(manifest.types.filter((x) => x.hostRate !== null).map((x) => x.type)).toEqual([
      'REMOTIVE_API',
    ])
    expect(manifest.types.filter((x) => x.banScope === 'SOURCE').map((x) => x.type)).toEqual([
      'RECRUITEE_ATS',
      'PERSONIO_ATS',
    ])
    expect(hostPolicyOf(manifest, 'remotive.com')).toEqual({
      rate: { perMinute: 2, perDay: 4 },
      floorHours: 6,
    })
  })
})

describe('T8: the generated host-key delta', () => {
  const where = () => {
    const { manual, staged } = hostKeyDeltaLocations(DRIZZLE)
    return { manual, staged, committed: existsSync(manual) ? manual : staged }
  }

  it('lives in exactly one place, and is byte-for-byte what the generator produces', () => {
    const { manual, staged, committed } = where()
    expect([existsSync(manual), existsSync(staged)].filter(Boolean)).toHaveLength(1)
    expect(readFileSync(committed, 'utf8'), GENERATE_COMMAND).toBe(generateHostKeyDelta(manifest))
    expect(HOST_KEY_DELTA_FILE).toBe('2026-10-24_job_sources_host_keys.sql')
    expect(hostKeyDeltaLocations('/r')).toEqual({
      manual: join('/r', 'manual', HOST_KEY_DELTA_FILE),
      staged: join('/r', 'manual-staged', HOST_KEY_DELTA_FILE),
    })
  })

  it('writes one row per entry, and only fills a NULL key of a manifest-owned row', () => {
    expect(hostKeyRowsOf(manifest)).toEqual(
      manifest.entries.map((e) => ({ manifest_id: e.id, host_key: e.hostKey })),
    )
    const sql = generateHostKeyDelta(manifest)
    expect(sql).toContain('WHERE s.manifest_id = k.manifest_id\n  AND s.host_key IS NULL;')
    expect(sql).toContain('psql -v ON_ERROR_STOP=1 --single-transaction < <this file>')
    expect(sql).not.toMatch(/\b(DELETE\s+FROM|TRUNCATE|INSERT\s+INTO)\b/i)
    expect(sql).not.toMatch(/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im)
    expect(sql).not.toMatch(/crm_db/)
    expect([...sql.matchAll(/DROP TABLE (?:IF EXISTS )?(\S+?);/g)].map((m) => m[1])).toEqual([
      'pg_temp._jsh_keys',
      '_jsh_keys',
    ])
  })

  it('an empty manifest writes an empty list, and data that would end its literal is refused', () => {
    expect(generateHostKeyDelta({ entries: [] })).toContain(
      'jsonb_to_recordset($hostkeys$[]$hostkeys$::jsonb)',
    )
    const e = manifest.entries[0]!
    expect(() => generateHostKeyDelta({ entries: [{ ...e, hostKey: '$hostkeys$' }] })).toThrow(
      'the manifest data contains $hostkeys$, which would end its own literal',
    )
  })

  it('the generator writes it where the file already is', () => {
    const root = mkdtempSync(join(tmpdir(), 'manifest-hostkeys-'))
    try {
      const { manual, staged } = hostKeyDeltaLocations(root)
      expect(writeHostKeyDelta(root)).toBe(staged)
      expect(readFileSync(staged, 'utf8')).toBe(readFileSync(where().committed, 'utf8'))
      mkdirSync(join(root, 'manual'))
      writeFileSync(manual, 'stale')
      expect(writeHostKeyDelta(root)).toBe(manual)
      expect(readFileSync(manual, 'utf8')).not.toBe('stale')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('the wave-3 payload fixtures are named by their definitions and exist on disk', () => {
  const expected: [string, readonly string[]][] = [
    ['FOURDAYWEEK_API', ['jobs-engineering.json']],
    ['GERMANTECHJOBS_API', ['jobs-light.json']],
    ['JOBTECH_API', ['jobs-data-it.json']],
    [
      'LARAJOBS_RSS',
      [
        'sitemap-index.xml',
        'sitemap-jobs.trimmed.xml',
        'job-recro-principal-engineer.visible.html.txt',
        'job-webreinvent-full-stack-laravel-developer.jsonld.html.txt',
      ],
    ],
  ]
  it.each(expected)(
    '%s names its payload fixtures, and each is a file in its fixture directory',
    (type, files) => {
      const def = MANIFEST_DEFINITIONS.find((d) => d.type === type)
      expect(def?.payloadFixtures).toEqual(files)
      for (const file of files) {
        expect(existsSync(join(FIXTURE_ROOT, def?.fixtureDir ?? '', file))).toBe(true)
      }
    },
  )
})

describe('the wave-3 definitions register their entry ids', () => {
  const entries: [string, string][] = [
    ['FOURDAYWEEK_API', 'fourdayweek.api.engineering'],
    ['GERMANTECHJOBS_API', 'germantechjobs.api.jobs'],
    ['JOBTECH_API', 'jobtech.api.data-it'],
  ]
  it.each(entries)('%s is registered under exactly the entry id %s', (type, id) => {
    const def = MANIFEST_DEFINITIONS.find((d) => d.type === type)
    expect(def?.entries.map((e) => e.id)).toEqual([id])
  })
})
