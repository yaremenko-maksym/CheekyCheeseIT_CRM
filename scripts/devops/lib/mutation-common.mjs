/** Paths, `fail()`, git and the step summary, shared by every part of the mutation gate. */
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
export const REPORT_DIR = path.join(REPO_ROOT, 'reports/mutation')

export function git(args, { allowFail = false } = {}) {
  // quotePath off: a non-ASCII path stays as it is, else no package matches it and the file is skipped.
  const res = spawnSyncCapture('git', ['-c', 'core.quotePath=false', ...args])
  if (res.code !== 0 && !allowFail) {
    fail(`git ${args.join(' ')} failed (exit ${res.code}):\n${res.output}`)
  }
  return res
}

/** Runs a command to completion, returning its exit code AND its output. */
function spawnSyncCapture(cmd, args) {
  try {
    const stdout = execFileSync(cmd, args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { code: 0, output: stdout }
  } catch (err) {
    return {
      code: typeof err.status === 'number' ? err.status : 1,
      output: `${err.stdout ?? ''}${err.stderr ?? ''}${err.message ?? ''}`,
    }
  }
}

export function fail(message) {
  console.error(`::error::mutation-gate: ${message}`)
  process.exit(2)
}

export function summary(lines) {
  const file = process.env.GITHUB_STEP_SUMMARY
  if (!file) return
  try {
    appendFileSync(file, lines.join('\n') + '\n')
  } catch {
    /* a summary that cannot be written must not fail the gate */
  }
}
