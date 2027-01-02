import 'reflect-metadata'
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  closeSync,
  ftruncateSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Logger } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  alertContractPattern,
  alertPattern,
  findAlertScript,
} from './__test-helpers__/alert-patterns'
import { DatabaseModule } from './database.module'
import {
  PRIVILEGE_JOURNAL_MARK_MS,
  PrivilegeDeniedReporter,
  installPrivilegeDeniedReporter,
  privilegeDeniedLine,
  privilegeDeniedSink,
} from './privilege-denied-reporter'

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    openSync: vi.fn(fs.openSync),
    appendFileSync: vi.fn(fs.appendFileSync),
    ftruncateSync: vi.fn(fs.ftruncateSync),
    closeSync: vi.fn(fs.closeSync),
  }
})

describe('DatabaseModule wiring', () => {
  // vitest cannot resolve constructor parameters by type, so a provider that is written but
  // never registered would pass every other test here. This pins the registration itself.
  it('registers the privilege-denied reporter next to DatabaseService', () => {
    const providers = Reflect.getMetadata('providers', DatabaseModule) as unknown[]
    expect(providers).toContain(PrivilegeDeniedReporter)
  })
})

describe('PrivilegeDeniedReporter lifecycle', () => {
  it('installs on the pool drizzle exposes as $client, at application bootstrap', () => {
    const pool = { query: vi.fn(), connect: vi.fn() }
    const original = pool.query
    const reporter = new PrivilegeDeniedReporter({ db: { $client: pool } } as never)

    reporter.onApplicationBootstrap()

    expect(pool.query).not.toBe(original) // wrapped
  })

  // The alert anchors on `[DatabasePrivilege] db_privilege_denied sqlstate=42501` and drops
  // records below its level threshold — so the REAL text Nest writes is what is pinned here,
  // not a spy on Logger.prototype: level ERROR, bracketed context directly before the token.
  it('writes `ERROR [DatabasePrivilege] db_privilege_denied sqlstate=42501 …` in Nest’s real text output', async () => {
    const written: string[] = []
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      written.push(String(chunk))
      return true
    })
    try {
      const pool = { query: vi.fn(() => Promise.reject(denied())), connect: vi.fn() }
      new PrivilegeDeniedReporter({ db: { $client: pool } } as never).onApplicationBootstrap()

      await (pool.query as () => Promise<unknown>)().catch(() => undefined)
    } finally {
      stderr.mockRestore()
    }

    const text = written.join('').replace(/\u001b\[[0-9;]*m/g, '')
    expect(text).toMatch(
      /ERROR \[DatabasePrivilege\] db_privilege_denied sqlstate=42501 table=document_access_log ctx=pool/,
    )
    expect(text).toMatch(/\[DatabasePrivilege\] db_privilege_denied sqlstate=42501/)
    // The strongest pin available without running the shell watch: what Nest really wrote,
    // against the pattern the alert itself publishes.
    expect(alertContractPattern().test(text)).toBe(true)
  })

  it('logs the canonical line at ERROR through a Logger whose context is DatabasePrivilege', async () => {
    const seen: { message: unknown; context: unknown }[] = []
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(function (
      this: Logger,
      message: unknown,
    ) {
      seen.push({ message, context: (this as unknown as { context?: unknown }).context })
    })
    try {
      const pool = {
        query: vi.fn(() => Promise.reject(denied())),
        connect: vi.fn(),
      }
      new PrivilegeDeniedReporter({ db: { $client: pool } } as never).onApplicationBootstrap()

      await (pool.query as () => Promise<unknown>)().catch(() => undefined)

      expect(seen).toEqual([
        {
          message: 'db_privilege_denied sqlstate=42501 table=document_access_log ctx=pool',
          context: 'DatabasePrivilege',
        },
      ])
    } finally {
      errorSpy.mockRestore()
    }
  })
})

describe('PrivilegeDeniedReporter journal', () => {
  const append = vi.mocked(appendFileSync)
  const open = vi.mocked(openSync)
  let dir = ''
  let file = ''
  const journal = (): string => readFileSync(file, 'utf8')

  // The writer runs on a real file; only the production path is swapped for a temporary one.
  beforeEach(async () => {
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    dir = mkdtempSync(join(tmpdir(), 'privilege-journal-'))
    file = join(dir, 'journal.jsonl')
    append.mockReset()
    vi.mocked(ftruncateSync).mockReset()
    vi.mocked(closeSync).mockReset()
    open.mockReset().mockImplementation((_path, flags, mode) => fs.openSync(file, flags, mode))
    vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true })
  })

  /** The next append meets a disk with room for `bytes` more: it takes them and fails. */
  async function fullAfter(bytes: number): Promise<void> {
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    append.mockImplementationOnce((target, text) => {
      fs.appendFileSync(target, String(text).slice(0, bytes))
      throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
    })
  }

  /** The real watch script over `text`. */
  const watch = (text: string) =>
    spawnSync('bash', [findAlertScript()], { input: `${text}JOURNAL_READ\n`, encoding: 'utf8' })

  /** `<refusals> <lines of another shape>`, counted by the deploy's own filter. */
  function deployCounts(text: string): string {
    const script = join(dirname(findAlertScript()), 'deploy-stack-on-vps.sh')
    const filter = /^PRIVILEGE_JOURNAL_COUNTS=.*$/m.exec(readFileSync(script, 'utf8'))![0]
    return spawnSync('bash', ['-c', `${filter}; echo "$PRIVILEGE_JOURNAL_COUNTS"`], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PRIVILEGE_JOURNAL: `written\n${text}`.trimEnd(), // as `$(…)` leaves it
        PRIVILEGE_JOURNAL_SINCE: '2026-01-01T00:00:00.000',
      },
    }).stdout.trim()
  }

  function boot(nodeEnv: string): () => Promise<unknown> {
    vi.stubEnv('NODE_ENV', nodeEnv)
    const pool = {
      query: vi.fn(() => Promise.reject(drizzleWrapped(denied(), ['a@b.example']))),
      connect: vi.fn(),
    }
    new PrivilegeDeniedReporter({ db: { $client: pool } } as never).onApplicationBootstrap()
    return () => (pool.query as () => Promise<unknown>)()
  }

  it('writes a mark at bootstrap, byte for byte what the watch and the deploy look for', () => {
    vi.useFakeTimers({ now: new Date('2026-12-27T10:00:00.000Z') })
    boot('production')
    // The literal path: the deploy script and the compose bind mount name this very one.
    expect(open.mock.calls).toEqual([['/var/lib/crm-privilege-journal/journal.jsonl', 'a+', 0o644]])
    expect(journal()).toBe('{"ts":"2026-12-27T10:00:00.000Z","line":"writer alive"}\n')
  })

  it('appends one record per 42501: the time first, then the contract line, no parameter value', async () => {
    const query = boot('production')
    await query().catch(() => undefined)

    const written = String(append.mock.calls[1]?.[1])
    // The whole record, byte for byte: the standing watch refuses a line of any other shape, and
    // the deploy reads the time by position (characters 8-26).
    expect(written).toMatch(
      /^\{"ts":"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z","line":"db_privilege_denied sqlstate=42501 table=document_access_log ctx=pool"\}\n$/,
    )
    expect(append).toHaveBeenCalledTimes(2)
  })

  it('the sink for a second pool writes into the same journal', () => {
    boot('production')
    privilegeDeniedSink('db_privilege_denied sqlstate=42501 table=users ctx=pool')
    expect(String(append.mock.calls[1]?.[1])).toContain('table=users ctx=pool')
  })

  it('writes no file outside production', async () => {
    await boot('test')().catch(() => undefined)
    expect(open).not.toHaveBeenCalled()
  })

  it('a journal that cannot be written changes nothing for the caller', async () => {
    append.mockImplementation(() => {
      throw Object.assign(new Error('read-only'), { code: 'EROFS' })
    })
    const query = boot('production')
    await expect(query()).rejects.toThrow('Failed query')
    const said = vi.mocked(process.stdout.write).mock.calls.map(([text]) => String(text))
    expect(said.join('')).toContain('privilege journal not writable: EROFS')
  })

  it('writes the same refusal once per mark, and another one at once', async () => {
    vi.useFakeTimers()
    const query = boot('production')
    for (let i = 0; i < 50; i += 1) await query().catch(() => undefined)
    expect(append).toHaveBeenCalledTimes(2) // the mark and one record
    privilegeDeniedSink('db_privilege_denied sqlstate=42501 table=users ctx=pool')
    expect(append).toHaveBeenCalledTimes(3)

    vi.advanceTimersByTime(PRIVILEGE_JOURNAL_MARK_MS)
    await query().catch(() => undefined)
    expect(append).toHaveBeenCalledTimes(5)
  })

  // Windows cannot truncate a file opened for append (EPERM). Production and CI run Linux.
  const canTruncateAppend = process.platform !== 'win32'

  // A full disk takes the first bytes of the refusal and has room again at the next mark.
  it.each<[string, boolean, number, number, string]>([
    ...(canTruncateAppend
      ? [['is cut off, and the whole one follows', true, 3, 1, '1 0'] as const]
      : []),
    ['that cannot be cut off damages its own line only', false, 4, 2, '1 1'],
  ])(
    'the half record of a full disk %s',
    async (_name, canTruncate, lines, watchExit, deployCount) => {
      vi.useFakeTimers({ now: Date.now() - 2 * PRIVILEGE_JOURNAL_MARK_MS })
      const query = boot('production')
      await fullAfter(8)
      if (!canTruncate)
        vi.mocked(ftruncateSync).mockImplementationOnce(() => {
          throw Object.assign(new Error('input/output'), { code: 'EIO' })
        })
      await query().catch(() => undefined)
      vi.advanceTimersByTime(PRIVILEGE_JOURNAL_MARK_MS)
      vi.useRealTimers()

      expect(journal().split('\n').slice(0, -1)).toHaveLength(lines)
      expect(watch(journal()).status).toBe(watchExit)
      expect(deployCounts(journal())).toBe(deployCount)
      const said = vi.mocked(process.stdout.write).mock.calls.map(([text]) => String(text))
      expect(said.join('')).toContain('privilege journal not writable: ENOSPC')
      // Every append, the failed one too, gives its descriptor back.
      expect(vi.mocked(closeSync).mock.calls).toEqual(open.mock.results.map((r) => [r.value]))
    },
  )

  it.runIf(canTruncateAppend)(
    'a half mark of a full disk leaves a clean journal, not a refusal',
    async () => {
      await fullAfter(8)
      vi.useFakeTimers({ now: Date.now() - PRIVILEGE_JOURNAL_MARK_MS })
      boot('production')
      expect(journal()).toBe('')
      vi.advanceTimersByTime(PRIVILEGE_JOURNAL_MARK_MS)
      vi.useRealTimers()
      expect(watch(journal()).status).toBe(0)
      expect(deployCounts(journal())).toBe('0 0')
    },
  )

  it('starts on a new line after a record that a killed process left half written', () => {
    writeFileSync(file, '{"ts":"2')
    boot('production')
    expect(journal()).toMatch(/^\{"ts":"2\n\{"ts":"[^"]+","line":"writer alive"\}\n$/)
  })

  // What the writer leaves behind, read by the real watch script: exit 0 = clean, 1 = a refusal,
  // 2 = the watch cannot tell. Minute 1 has one refusal unless the row says otherwise.
  type Scenario = {
    full?: [number, number] | []
    down?: number
    refusals?: 'none' | 'one' | 'many'
  }
  it.each<[string, number, Scenario]>([
    ['a healthy disk and no refusal', 0, { refusals: 'none' }],
    ['a healthy disk and a refusal', 1, {}],
    ['a disk that is full at the refusal and has room later', 1, { full: [1, 5] }],
    ['a disk that stays full', 2, { full: [1, 60] }],
    ['a disk that is full from the start', 2, { full: [0, 60] }],
    ['an API that is down for an hour', 2, { refusals: 'none', down: 60 }],
    ['an API that is down for 25 minutes', 0, { refusals: 'none', down: 25 }],
    ['a refusal every second', 1, { refusals: 'many' }],
  ])(
    'the watch after %s: exit %i',
    (_name, expected, { full = [], down = 0, refusals = 'one' }) => {
      let written = ''
      let minute = 0
      append.mockImplementation((_fd, text) => {
        if (full.length > 0 && minute >= full[0]! && minute < full[1]!)
          throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
        written += String(text)
      })
      vi.useFakeTimers({ now: Date.now() - (60 + down) * 60_000 })
      boot('production')
      for (minute = 1; minute < 60; minute += 1) {
        vi.advanceTimersByTime(60_000)
        for (
          let i = 0;
          i < (refusals === 'many' ? 60 : refusals === 'one' && minute === 1 ? 1 : 0);
          i += 1
        )
          privilegeDeniedSink('db_privilege_denied sqlstate=42501 table=users ctx=pool')
      }
      vi.useRealTimers()

      const seen = watch(written)
      expect(seen.status, seen.stdout).toBe(expected)
      expect(written.split('\n').length).toBeLessThan(12) // a flood adds one line per mark
    },
  )
})

/** What `pg` throws for a statement the role is not granted. */
function denied(message = 'permission denied for table document_access_log', extra = {}) {
  return Object.assign(new Error(message), { severity: 'ERROR', code: '42501', ...extra })
}

/** What drizzle throws around it. */
function drizzleWrapped(cause: unknown, params: unknown[] = []): Error {
  return Object.assign(new Error(`Failed query: select 1\nparams: ${params.join(',')}`), {
    query: 'select 1',
    params,
    cause,
  })
}

describe('privilegeDeniedLine — the alert contract', () => {
  it('is the canonical line for a bare driver 42501 (what a pool-level wrapper sees)', () => {
    expect(privilegeDeniedLine(denied(), 'pool')).toBe(
      'db_privilege_denied sqlstate=42501 table=document_access_log ctx=pool',
    )
  })

  it('is the same line when drizzle has wrapped it (the error is on .cause)', () => {
    expect(privilegeDeniedLine(drizzleWrapped(denied()), 'client')).toBe(
      'db_privilege_denied sqlstate=42501 table=document_access_log ctx=client',
    )
  })

  it('takes the table from the driver’s own field when it supplies one', () => {
    expect(privilegeDeniedLine(denied('permission denied', { table: 'users' }), 'pool')).toBe(
      'db_privilege_denied sqlstate=42501 table=users ctx=pool',
    )
  })

  it('reads a view the same way as a table', () => {
    expect(privilegeDeniedLine(denied('permission denied for view visible_projects'), 'pool')).toBe(
      'db_privilege_denied sqlstate=42501 table=visible_projects ctx=pool',
    )
  })

  it.each([
    'permission denied for schema public',
    'permission denied for sequence users_id_seq',
    'must be owner of table users',
    'permission denied to create role',
  ])('still reports a 42501 that names no table (%s), with table=-', (message) => {
    expect(privilegeDeniedLine(denied(message), 'pool')).toBe(
      'db_privilege_denied sqlstate=42501 table=unknown ctx=pool',
    )
  })

  it('does not take a table out of the middle of a message', () => {
    expect(privilegeDeniedLine(denied('xx permission denied for table users'), 'pool')).toBe(
      'db_privilege_denied sqlstate=42501 table=unknown ctx=pool',
    )
  })

  it('sanitises the identifier to [A-Za-z0-9_$.]', () => {
    expect(privilegeDeniedLine(denied('permission denied', { table: 'we ird"t' }), 'pool')).toBe(
      'db_privilege_denied sqlstate=42501 table=we?ird?t ctx=pool',
    )
  })

  it('is null for every other SQLSTATE, and for non-database errors', () => {
    const other = Object.assign(new Error('x'), { severity: 'ERROR', code: '23505' })
    expect(privilegeDeniedLine(other, 'pool')).toBeNull()
    expect(privilegeDeniedLine(new Error('permission denied for table users'), 'pool')).toBeNull()
    expect(privilegeDeniedLine(null, 'pool')).toBeNull()
  })

  // The alert's patterns come from ONE shared test constant (`alert-patterns.ts`, which names
  // the script that owns them), so renaming a token here or there fails a test instead of
  // silently un-wiring the alert. The canonical line must match the CONTRACT pattern, on the
  // exact logger output shape too.
  it('is matched by the alert’s contract pattern, as logged by Nest', () => {
    const logged = `ERROR [DatabasePrivilege] ${privilegeDeniedLine(denied(), 'pool')}`
    expect(logged).toBe(
      'ERROR [DatabasePrivilege] db_privilege_denied sqlstate=42501 table=document_access_log ctx=pool',
    )
    expect(alertContractPattern().test(logged)).toBe(true)
    expect(alertPattern().test(logged)).toBe(true)
  })

  // Two tiers, kept apart: the CONTRACT (anchored on the logger context) and the SECONDARY
  // English-text tier, which pages too but is reported apart by the alert.
  it('the text tier pages but is not the contract; case-insensitive', () => {
    for (const text of ['Permission Denied for table x', 'MUST BE OWNER of table x']) {
      expect(alertPattern().test(text)).toBe(true)
      expect(alertContractPattern().test(text)).toBe(false)
    }
  })

  it('a bare SQLSTATE or the old fragment field is no hit at all', () => {
    for (const bare of ['sqlstate=42501', 'code: 42501', 'db_sqlstate=42501', 'db_state=42501']) {
      expect(alertPattern().test(bare)).toBe(false)
      expect(alertContractPattern().test(bare)).toBe(false)
    }
  })

  it('the contract needs the bracketed context: unanchored text is not a contract hit', () => {
    const unanchored = 'db_privilege_denied sqlstate=42501 table=x ctx=pool'
    expect(alertContractPattern().test(unanchored)).toBe(false)
    expect(alertContractPattern().test(`[DatabasePrivilege] ${unanchored}`)).toBe(true)
    // ...and it needs the SQLSTATE on the same line.
    expect(alertContractPattern().test('[DatabasePrivilege] db_privilege_denied table=x')).toBe(
      false,
    )
    // "The token first, the rest in any order": sqlstate may come last, many characters later.
    const reordered =
      '[DatabasePrivilege] db_privilege_denied table=document_access_log ctx=pool sqlstate=42501'
    expect(alertContractPattern().test(reordered)).toBe(true)
    expect(alertPattern().test(reordered)).toBe(true)
  })

  it('never carries a statement, a parameter value, detail or where', () => {
    const leaky = denied('permission denied for table document_access_log', {
      detail: 'Key (x)=(SECRET-VALUE-123)',
      where: 'SECRET-VALUE-123',
    })
    const line = privilegeDeniedLine(drizzleWrapped(leaky, ['SECRET-VALUE-123']), 'pool') ?? ''
    expect(line).not.toContain('SECRET-VALUE-123')
    expect(line).not.toContain('select')
  })
})

type Sink = ReturnType<typeof vi.fn<(line: string) => void>>

function fakePool(query: (...a: unknown[]) => unknown, client?: { query: unknown }) {
  return {
    query: vi.fn(query),
    connect: vi.fn((...a: unknown[]) =>
      typeof a[0] === 'function' ? 'connect-callback-result' : Promise.resolve(client),
    ),
  }
}

describe('installPrivilegeDeniedReporter — wraps the pool without changing what it returns', () => {
  it('reports a 42501 from pool.query once, ctx=pool, and the caller still sees the SAME rejection', async () => {
    const err = denied()
    const sink: Sink = vi.fn()
    const pool = fakePool(() => Promise.reject(err))
    installPrivilegeDeniedReporter(pool as never, sink)

    await expect((pool.query as (...a: unknown[]) => Promise<unknown>)('select 1')).rejects.toBe(
      err,
    )

    expect(sink).toHaveBeenCalledTimes(1)
    expect(sink).toHaveBeenCalledWith(
      'db_privilege_denied sqlstate=42501 table=document_access_log ctx=pool',
    )
  })

  it('passes its arguments and `this` through to the original query', async () => {
    const sink: Sink = vi.fn()
    const original = vi.fn(function (this: unknown) {
      return Promise.resolve(this)
    })
    const pool = { query: original, connect: vi.fn() }
    installPrivilegeDeniedReporter(pool as never, sink)

    const result = await (pool.query as (...a: unknown[]) => Promise<unknown>)('select $1', [1])

    expect(original).toHaveBeenCalledWith('select $1', [1])
    expect(result).toBe(pool)
  })

  it('says nothing for a success, and returns the original result', async () => {
    const sink: Sink = vi.fn()
    const pool = fakePool(() => Promise.resolve({ rows: [1] }))
    installPrivilegeDeniedReporter(pool as never, sink)

    await expect(
      (pool.query as (...a: unknown[]) => Promise<unknown>)('select 1'),
    ).resolves.toEqual({ rows: [1] })
    expect(sink).not.toHaveBeenCalled()
  })

  it('says nothing for a rejection that is not a 42501', async () => {
    const sink: Sink = vi.fn()
    const other = Object.assign(new Error('boom'), { severity: 'ERROR', code: '23505' })
    const pool = fakePool(() => Promise.reject(other))
    installPrivilegeDeniedReporter(pool as never, sink)

    await expect((pool.query as (...a: unknown[]) => Promise<unknown>)('select 1')).rejects.toBe(
      other,
    )
    expect(sink).not.toHaveBeenCalled()
  })

  it('returns a non-promise result (a Submittable, or a callback-style call) untouched', () => {
    const sink: Sink = vi.fn()
    const submittable = { submit: () => undefined }
    const pool = fakePool(() => submittable)
    installPrivilegeDeniedReporter(pool as never, sink)

    expect((pool.query as (...a: unknown[]) => unknown)('select 1', () => undefined)).toBe(
      submittable,
    )
    expect(sink).not.toHaveBeenCalled()
  })

  it.each([[undefined], [null], ['text'], [42]])(
    'returns a %s result untouched, without reading .then off it',
    (value) => {
      const sink: Sink = vi.fn()
      const pool = fakePool(() => value)
      installPrivilegeDeniedReporter(pool as never, sink)

      expect((pool.query as (...a: unknown[]) => unknown)('select 1')).toBe(value)
      expect(sink).not.toHaveBeenCalled()
    },
  )

  it('a throwing sink cannot change the caller’s rejection or leak an unhandled one', async () => {
    const err = denied()
    const sink: Sink = vi.fn(() => {
      throw new Error('logger is broken')
    })
    const pool = fakePool(() => Promise.reject(err))
    installPrivilegeDeniedReporter(pool as never, sink)

    await expect((pool.query as (...a: unknown[]) => Promise<unknown>)('select 1')).rejects.toBe(
      err,
    )
    await new Promise((resolve) => setImmediate(resolve)) // an unhandled rejection would fail the run here
  })

  it('reports a 42501 on a checked-out client (a transaction) with ctx=client', async () => {
    const err = denied()
    const sink: Sink = vi.fn()
    const client = { query: vi.fn(() => Promise.reject(err)) }
    const pool = fakePool(() => Promise.resolve(), client)
    installPrivilegeDeniedReporter(pool as never, sink)

    const checkedOut = (await (pool.connect as () => Promise<typeof client>)()) as typeof client
    await expect(
      (checkedOut.query as (...a: unknown[]) => Promise<unknown>)('select 1'),
    ).rejects.toBe(err)

    expect(checkedOut).toBe(client)
    expect(sink).toHaveBeenCalledTimes(1)
    expect(sink).toHaveBeenCalledWith(
      'db_privilege_denied sqlstate=42501 table=document_access_log ctx=client',
    )
  })

  it('patches a pooled client once even when it is checked out again', async () => {
    const err = denied()
    const sink: Sink = vi.fn()
    const client = { query: vi.fn(() => Promise.reject(err)) }
    const pool = fakePool(() => Promise.resolve(), client)
    installPrivilegeDeniedReporter(pool as never, sink)

    await (pool.connect as () => Promise<unknown>)()
    const again = (await (pool.connect as () => Promise<typeof client>)()) as typeof client
    await expect((again.query as (...a: unknown[]) => Promise<unknown>)('select 1')).rejects.toBe(
      err,
    )

    expect(sink).toHaveBeenCalledTimes(1) // not once per wrapping layer
  })

  // CR-M-2: a role without CONNECT is refused by pool.connect() itself — which is where ALL of
  // drizzle's transaction() starts — and that rejection never reaches a patched client.
  it('reports a 42501 raised by connect() itself, ctx=client, and the caller sees the SAME rejection', async () => {
    const err = denied('permission denied for database crm_db')
    const sink: Sink = vi.fn()
    const pool = { query: vi.fn(), connect: vi.fn(() => Promise.reject(err)) }
    installPrivilegeDeniedReporter(pool as never, sink)

    await expect((pool.connect as () => Promise<unknown>)()).rejects.toBe(err)

    expect(sink).toHaveBeenCalledTimes(1)
    expect(sink).toHaveBeenCalledWith('db_privilege_denied sqlstate=42501 table=unknown ctx=client')
  })

  it('says nothing for a connect() that fails for another reason', async () => {
    const other = Object.assign(new Error('password authentication failed'), {
      severity: 'FATAL',
      code: '28P01',
    })
    const sink: Sink = vi.fn()
    const pool = { query: vi.fn(), connect: vi.fn(() => Promise.reject(other)) }
    installPrivilegeDeniedReporter(pool as never, sink)

    await expect((pool.connect as () => Promise<unknown>)()).rejects.toBe(other)

    expect(sink).not.toHaveBeenCalled()
  })

  it('a throwing sink cannot change a connect() rejection either', async () => {
    const err = denied()
    const sink: Sink = vi.fn(() => {
      throw new Error('logger is broken')
    })
    const pool = { query: vi.fn(), connect: vi.fn(() => Promise.reject(err)) }
    installPrivilegeDeniedReporter(pool as never, sink)

    await expect((pool.connect as () => Promise<unknown>)()).rejects.toBe(err)
    await new Promise((resolve) => setImmediate(resolve))
  })

  it('leaves connect(callback) alone', () => {
    const sink: Sink = vi.fn()
    const pool = fakePool(() => Promise.resolve())
    installPrivilegeDeniedReporter(pool as never, sink)

    expect((pool.connect as (...a: unknown[]) => unknown)(() => undefined)).toBe(
      'connect-callback-result',
    )
  })

  it('installing twice on one pool reports each failure once', async () => {
    const sink: Sink = vi.fn()
    const pool = fakePool(() => Promise.reject(denied()))
    installPrivilegeDeniedReporter(pool as never, sink)
    installPrivilegeDeniedReporter(pool as never, sink)

    await (pool.query as (...a: unknown[]) => Promise<unknown>)('select 1').catch(() => undefined)

    expect(sink).toHaveBeenCalledTimes(1)
  })
})
