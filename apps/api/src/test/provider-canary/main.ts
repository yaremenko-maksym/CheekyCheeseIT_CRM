import { Logger } from '@nestjs/common'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { formatResult, parseResult, stepLines, verdictOf, type CheckResult } from './canary-result'
import { runChecks, type CanaryCheck, type CanaryEnv } from './run-checks'

/**
 * The provider canary's process entry (task-audit-hardening F2), run by
 * `.github/workflows/provider-canary*.yml`:
 *
 *   main.ts check <result-dir> <provider-id>...   one result file per provider, always exit 0
 *   main.ts verdict <result-dir> <provider-id>... print every result; exit 1 unless every provider
 *                                                 was checked and is ok
 *
 * Its logs are public. Nothing but the fixed vocabulary of `canary-result.ts` is ever written: the
 * result line (also the result file), then one `step=… status=… class=…` log line per failed step, and a note line for an OK without a schema match.
 */

export interface CanaryIo {
  readonly env: CanaryEnv
  readonly checks: readonly CanaryCheck[]
  write(line: string): void
  readFile(path: string): string | null
  writeFile(path: string, text: string): void
}

export async function main(argv: readonly string[], io: CanaryIo): Promise<number> {
  const [mode, dir, ...ids] = argv
  if ((mode !== 'check' && mode !== 'verdict') || dir === undefined || ids.length === 0) {
    io.write('usage: main.ts check|verdict <result-dir> <provider-id>...')
    return 2
  }
  const byId = new Map(io.checks.map((c) => [c.id, c]))
  const unknown = ids.filter((id) => !byId.has(id))
  if (unknown.length > 0) {
    io.write('unknown provider id in the arguments')
    return 2
  }
  if (mode === 'check') {
    const checks = ids.map((id) => byId.get(id) as CanaryCheck)
    for (const [id, result] of await runChecks(checks, io.env)) {
      const line = formatResult(id, result)
      io.writeFile(join(dir, `${id}.result`), `${line}\n`)
      io.write(line)
      for (const extra of stepLines(id, result)) io.write(extra)
    }
    return 0
  }
  const results = ids.map(
    (id) =>
      [id, parseResult(id, io.readFile(join(dir, `${id}.result`)))] as readonly [
        string,
        CheckResult,
      ],
  )
  const verdict = verdictOf(results)
  for (const line of verdict.lines) io.write(line)
  return verdict.passed ? 0 : 1
}

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/* c8 ignore start -- the process wiring; `main` above is what the specs drive. */
if (require.main === module) {
  // Production services log through Nest; their messages can carry a provider's reply. Silence all.
  Logger.overrideLogger(false)
  const crash = (): never => {
    process.stdout.write('provider canary crashed (class only, details withheld)\n')
    process.exit(1)
  }
  process.on('uncaughtException', crash)
  process.on('unhandledRejection', crash)
  void (async () => {
    // Loaded after the logger is silenced: building a check constructs no client, running it does.
    const { ALL_CHECKS } = await import('./providers')
    const argv = process.argv.slice(2)
    if (argv[0] === 'check' && argv[1] !== undefined) mkdirSync(argv[1], { recursive: true })
    const code = await main(argv, {
      env: process.env,
      checks: ALL_CHECKS,
      write: (line) => process.stdout.write(`${line}\n`),
      readFile: readOrNull,
      writeFile: (path, text) => writeFileSync(path, text),
    })
    // An abandoned fetch (a check past its timeout) would keep the step alive: end it here.
    process.exit(code)
  })().catch(crash)
}
/* c8 ignore stop */
