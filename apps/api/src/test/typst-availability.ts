/**
 * Is the Typst binary reachable from this process?
 *
 * DELIBERATELY NOT A SKIP GATE. A suite that quietly does nothing when a tool
 * is missing is the exact failure this project keeps paying for: the check
 * reports green, nobody reads the word "skipped", and the first real signal
 * arrives from a user. So the specs that need Typst call `assertTypstAvailable`
 * and FAIL with an actionable message when it is absent.
 *
 * Every render also goes through the resume sandbox, which native Windows cannot
 * start (`real-sandbox.ts`). There this fails too, with that reason. A spec that
 * skips its render cases on such a platform calls it only behind `REAL_SANDBOX`.
 *
 * Production has it (PR #503 pins the Dockerfile's TYPST_VERSION at
 * /usr/local/bin/typst in the API image). A Linux x86_64 developer machine gets
 * the pinned build from `scripts/devops/install-typst-from-dockerfile.sh <dir>`,
 * then puts `<dir>` on PATH or sets TYPST_BIN. A macOS developer machine uses
 * Homebrew and checks the version. CI needs one step in the quality job — named
 * in the failure message so the fix is not a research project.
 */
import { execFileSync } from 'node:child_process'
import { typstBinary } from '../resumes/resume-typst.service'
import { REAL_SANDBOX } from './real-sandbox'

let cached: { ok: true; version: string } | { ok: false; reason: string } | null = null

export function typstAvailability(): { ok: true; version: string } | { ok: false; reason: string } {
  if (cached) return cached
  try {
    const version = execFileSync(typstBinary(), ['--version'], {
      encoding: 'utf8',
      timeout: 10_000,
    }).trim()
    cached = { ok: true, version }
  } catch (err: unknown) {
    cached = { ok: false, reason: err instanceof Error ? err.message : 'unknown error' }
  }
  return cached
}

export function assertTypstAvailable(): void {
  if (!REAL_SANDBOX) {
    throw new Error(
      'This platform cannot start the resume sandbox (/bin/sh with ulimit), so no resume can be ' +
        'rendered here. Run this spec on Linux, macOS or in WSL (docs/runbooks/wsl-git-push.md).',
    )
  }
  const availability = typstAvailability()
  if (availability.ok) return
  throw new Error(
    [
      `The Typst binary ("${typstBinary()}") is not runnable, so the resume renderer cannot be tested.`,
      `Reason: ${availability.reason}`,
      '',
      'This is a MISSING TOOL, not a broken test — and it is reported rather than skipped on purpose.',
      '  • locally, Linux x86_64:  scripts/devops/install-typst-from-dockerfile.sh "$HOME/.cache/crm-typst-bin"',
      '              then add that directory to PATH, or set TYPST_BIN=<dir>/typst',
      '  • locally, macOS:  brew install typst, then check that `typst --version` prints the',
      '              version in ARG TYPST_VERSION (apps/api/Dockerfile, stage "typst")',
      '              The install script above is Linux x86_64 only, so it does not help here.',
      '  • in CI:    add a step to the quality job installing the same version the',
      '              image pins (ARG TYPST_VERSION, apps/api/Dockerfile, stage "typst")',
      '  • in prod:  already present at /usr/local/bin/typst via PR #503',
    ].join('\n'),
  )
}
