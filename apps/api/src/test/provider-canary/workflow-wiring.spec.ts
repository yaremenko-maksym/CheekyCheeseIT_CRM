import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_TIMEOUT_MS } from '@crm/inference'
import { describe, expect, it } from 'vitest'
import { RESUME_EXTRACTION_MODELS } from '../../resumes/resume-ai.service'
import { REPO_ROOT } from '../__test-helpers__/repo-root'
import { DAILY_CHECKS, WEEKLY_CHECKS } from './providers'
import { RETRY_WAIT_MS, type CanaryCheck } from './run-checks'

/**
 * The workflows are what runs the canary: this spec reads them as text (no YAML parser is a
 * dependency of apps/api) and holds them to the entry point and to each check's own secrets.
 */
const WORKFLOWS = join(REPO_ROOT, '.github', 'workflows')
const ENTRY = 'pnpm --filter @crm/api exec tsx src/test/provider-canary/main.ts'
const DIR = '"$RUNNER_TEMP/provider-canary"'

/** Any reference to the `secrets` context, whatever its form; prose in a comment line is not one. */
const SECRET_REF = /\$\{\{.*\bsecrets\b|^(?![ \t]*#).*\bsecrets\b/im
/** The one form the workflows use, and the only one `stepsOf` reads. */
const SECRET_ENV = /^ {10}([A-Z0-9_]+): \$\{\{ secrets\.([A-Z0-9_]+) \}\}$/gm

interface Step {
  readonly text: string
  readonly run: string
  readonly timeoutMinutes: number | null
  readonly secretEnv: ReadonlyMap<string, string>
}

function stepsOf(yml: string): Step[] {
  return yml
    .split(/\n(?= {6}- )/)
    .slice(1)
    .map((text) => {
      const secretEnv = new Map<string, string>()
      for (const m of text.matchAll(SECRET_ENV)) {
        secretEnv.set(m[1]!, m[2]!)
      }
      const limit = /^ {8}timeout-minutes: (\d+)$/m.exec(text)?.[1]
      return {
        text,
        run: /^(?: {6}- | {8})run: (.*)$/m.exec(text)?.[1] ?? '',
        timeoutMinutes: limit === undefined ? null : Number(limit),
        secretEnv,
      }
    })
}

describe.each([
  ['provider-canary.yml', DAILY_CHECKS, /^\d+ \d+ \* \* \*$/],
  ['provider-canary-weekly.yml', WEEKLY_CHECKS, /^\d+ \d+ \* \* [0-6]$/],
] as const)('%s', (file: string, checks: readonly CanaryCheck[], cadence: RegExp) => {
  const yml = readFileSync(join(WORKFLOWS, file), 'utf8')
  const steps = stepsOf(yml)
  const ids = checks.map((c) => c.id)

  it('runs only on schedule and workflow_dispatch, from main, with contents: read', () => {
    const on = /^on:\n([\s\S]*?)^[^\s#]/m.exec(yml)?.[1] ?? ''
    const triggers = [...on.matchAll(/^ {2}([^\s#][^:\n]*)/gm)].map((m) => m[1]!)
    expect(triggers.sort()).toEqual(['schedule', 'workflow_dispatch'])
    expect(yml).toMatch(/^permissions:\n {2}contents: read\n\n/m)
    expect(yml).toContain("if: github.ref == 'refs/heads/main'")
  })

  it('has one cron entry, at the cadence the provider quotas allow', () => {
    const crons = [...yml.matchAll(/^ *- cron: (.*)$/gm)].map((m) => m[1]!)
    expect(crons).toHaveLength(1)
    expect(crons[0]!.replaceAll("'", '')).toMatch(cadence)
  })

  it('runs never overlap and never cancel each other', () => {
    const group = file.replace('.yml', '')
    expect(yml).toContain(`\nconcurrency:\n  group: ${group}\n  cancel-in-progress: false\n`)
  })

  it('the checkout leaves no token behind', () => {
    const checkouts = steps.filter((s) => s.text.includes('actions/checkout@'))
    expect(checkouts).toHaveLength(1)
    expect(checkouts[0]!.text).toMatch(/^ {10}persist-credentials: false$/m)
  })

  it('installs, then builds the workspace packages, before the first provider step', () => {
    const before = steps.slice(
      0,
      steps.findIndex((s) => s.run.startsWith(`${ENTRY} check `)),
    )
    expect(before.map((s) => s.run).filter((run) => run !== '')).toEqual([
      'pnpm install --frozen-lockfile',
      'pnpm --filter @crm/shared --filter @crm/inference build',
    ])
  })

  it('names no secret before the first provider step (no workflow-wide or job-wide env)', () => {
    const head = yml.slice(
      0,
      yml.indexOf(steps.find((s) => s.run.startsWith(`${ENTRY} check `))!.text),
    )
    expect(head).toContain('jobs:')
    expect(head).not.toMatch(SECRET_REF)
  })

  it('every limit fits: two attempts and the wait in a step, all the steps in the job', () => {
    for (const check of checks) {
      const step = steps.find((s) => s.run === `${ENTRY} check ${DIR} ${check.id}`)!
      expect(2 * check.timeoutMs + RETRY_WAIT_MS, check.id).toBeLessThan(
        (step.timeoutMinutes ?? 0) * 60_000,
      )
    }
    const runSteps = steps.filter((s) => s.run !== '')
    for (const s of runSteps) expect(s.timeoutMinutes, s.run).not.toBeNull()
    const sum = runSteps.reduce((n, s) => n + (s.timeoutMinutes ?? 0), 0)
    const job = Number(/^ {4}timeout-minutes: (\d+)$/m.exec(yml)?.[1])
    expect(sum).toBeLessThan(job)
    // Not hours: a hung run must still end long before the next one is due.
    expect(job).toBeLessThanOrEqual(sum + 15)
  })

  it('each provider has exactly one step: the entry point, its own id, only its own secrets', () => {
    for (const check of checks) {
      const own = steps.filter((s) => s.run === `${ENTRY} check ${DIR} ${check.id}`)
      expect(own, check.id).toHaveLength(1)
      const step = own[0]!
      expect([...step.secretEnv.keys()].sort(), check.id).toEqual([...check.secrets].sort())
      for (const [env, secret] of step.secretEnv) expect(secret).toBe(env)
      expect(step.text.replaceAll(SECRET_ENV, ''), check.id).not.toMatch(SECRET_REF)
      expect(step.text, check.id).toContain('if: ${{ !cancelled() }}')
    }
  })

  it('no step but a provider step sees a secret', () => {
    const providerSteps = steps.filter((s) => s.run.startsWith(`${ENTRY} check `))
    expect(providerSteps).toHaveLength(checks.length)
    const others = steps.filter((s) => !providerSteps.includes(s))
    for (const s of others) expect(s.text).not.toMatch(SECRET_REF)
  })

  it('the last step is the verdict over every provider, run whatever the others did', () => {
    const last = steps.at(-1)!
    expect(last.run).toBe(`${ENTRY} verdict ${DIR} ${ids.join(' ')}`)
    expect(last.text).toContain('if: ${{ !cancelled() }}')
    expect(last.text).not.toContain('continue-on-error')
  })

  it('pins every action to a full commit sha', () => {
    for (const m of yml.matchAll(/uses: (\S+)/g)) expect(m[1]).toMatch(/@[0-9a-f]{40}$/)
  })
})

describe('SECRET_REF', () => {
  it.each([
    'KEY: ${{ secrets.KEY }}',
    'KEY: ${{secrets.KEY}}',
    "KEY: ${{ secrets['KEY'] }}",
    'KEY: ${{ secrets [ "KEY" ] }}',
    'KEY: ${{ SECRETS.KEY }}',
    'KEY: ${{ toJSON(secrets) }}',
    "KEY: ${{ format('{0}', secrets.KEY) }}",
    "if: secrets.KEY != ''",
    'secrets: inherit',
    '# echo ${{ secrets.KEY }}',
  ])('matches %s', (line) => {
    expect(`steps:\n  ${line}\n`).toMatch(SECRET_REF)
  })

  it.each(['# each step has only its own secrets', 'reason=secret_missing'])(
    'does not match %s',
    (line) => {
      expect(`steps:\n  ${line}\n`).not.toMatch(SECRET_REF)
    },
  )
})

it('the limit of one attempt holds every call the production client can make in it', () => {
  // Not exported by production, so read from its source. Under Stryker, read the real file: the
  // sandbox copy is instrumented and reprinted, and the pattern below no longer matches it.
  const dir = __dirname.replace(/[/\\]\.stryker-tmp[/\\]sandbox-[^/\\]+/, '')
  const source = readFileSync(join(dir, '..', '..', 'resumes', 'resume-ai.service.ts'), 'utf8')
  const callMs = Number(
    /^const REQUEST_TIMEOUT_MS = ([\d_]+)$/m.exec(source)![1]!.replaceAll('_', ''),
  )
  const limitOf = (id: string) => DAILY_CHECKS.find((c) => c.id === id)!.timeoutMs
  // Two attempts, plus one move for each further model.
  expect(limitOf('cloudflare-ai')).toBeGreaterThan((RESUME_EXTRACTION_MODELS.length + 1) * callMs)
  // The check asks every free vendor, so the limit bounds the whole attempt (a run of slow models ends
  // as `timeout`). It must at least fit the catalogue and both chat calls of one model.
  expect(limitOf('openrouter')).toBeGreaterThan(DEFAULT_TIMEOUT_MS + 2 * DEFAULT_TIMEOUT_MS)
})

it('every provider check is wired into exactly one workflow', () => {
  const all = [...DAILY_CHECKS, ...WEEKLY_CHECKS].map((c) => c.id)
  expect(new Set(all).size).toBe(all.length)
})
