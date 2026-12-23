import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DAILY_CHECKS, WEEKLY_CHECKS } from './providers'
import type { CanaryCheck } from './run-checks'

/**
 * The workflows are what runs the canary: this spec reads them as text (no YAML parser is a
 * dependency of apps/api) and holds them to the entry point and to each check's own secrets.
 */
const WORKFLOWS = join(__dirname, '..', '..', '..', '..', '..', '.github', 'workflows')
const ENTRY = 'pnpm --filter @crm/api exec tsx src/test/provider-canary/main.ts'
const DIR = '"$RUNNER_TEMP/provider-canary"'

interface Step {
  readonly text: string
  readonly run: string
  readonly secretEnv: ReadonlyMap<string, string>
}

function stepsOf(yml: string): Step[] {
  return yml
    .split(/\n(?= {6}- )/)
    .slice(1)
    .map((text) => {
      const secretEnv = new Map<string, string>()
      for (const m of text.matchAll(/^ {10}([A-Z0-9_]+): \$\{\{ secrets\.([A-Z0-9_]+) \}\}$/gm)) {
        secretEnv.set(m[1]!, m[2]!)
      }
      return { text, run: /^ {8}run: (.*)$/m.exec(text)?.[1] ?? '', secretEnv }
    })
}

describe.each([
  ['provider-canary.yml', DAILY_CHECKS],
  ['provider-canary-weekly.yml', WEEKLY_CHECKS],
] as const)('%s', (file: string, checks: readonly CanaryCheck[]) => {
  const yml = readFileSync(join(WORKFLOWS, file), 'utf8')
  const steps = stepsOf(yml)
  const ids = checks.map((c) => c.id)

  it('runs only on schedule and workflow_dispatch, from main, with contents: read', () => {
    const on = /^on:\n((?: {2}.*\n|\n)*)/m.exec(yml)?.[1] ?? ''
    expect(on).toMatch(/^ {2}schedule:$/m)
    expect(on).toMatch(/^ {2}workflow_dispatch:/m)
    expect(on).not.toMatch(/pull_request|push:/)
    expect(yml).toMatch(/^permissions:\n {2}contents: read\n\n/m)
    expect(yml).toContain("if: github.ref == 'refs/heads/main'")
  })

  it('each provider has exactly one step: the entry point, its own id, only its own secrets', () => {
    for (const check of checks) {
      const own = steps.filter((s) => s.run === `${ENTRY} check ${DIR} ${check.id}`)
      expect(own, check.id).toHaveLength(1)
      const step = own[0]!
      expect([...step.secretEnv.keys()].sort(), check.id).toEqual([...check.secrets].sort())
      for (const [env, secret] of step.secretEnv) expect(secret).toBe(env)
      expect(step.text, check.id).toContain('if: ${{ !cancelled() }}')
    }
  })

  it('no step but a provider step sees a secret', () => {
    const providerSteps = steps.filter((s) => s.run.startsWith(`${ENTRY} check `))
    expect(providerSteps).toHaveLength(checks.length)
    const others = steps.filter((s) => !providerSteps.includes(s))
    for (const s of others) expect(s.text).not.toContain('secrets.')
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

it('every provider check is wired into exactly one workflow', () => {
  const all = [...DAILY_CHECKS, ...WEEKLY_CHECKS].map((c) => c.id)
  expect(new Set(all).size).toBe(all.length)
})
