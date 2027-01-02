import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { withBuildLock } from '../build-lock'
import { API_ROOT, REPO_ROOT } from './repo-root'

/**
 * The compiled `@crm/api` build that specs load instead of the source.
 *
 * vitest transforms TypeScript with esbuild, which emits no decorator
 * metadata, so the real `AppModule` graph only resolves from `tsc` output
 * (full reasoning: `app.module.container.spec.ts` file doc). This module owns
 * the build cache `app.module.container.spec.ts` introduced, so every spec
 * that boots the real graph shares one compile.
 */

export const CACHE_DIR = join(API_ROOT, '.build-cache', 'dist')
const LOCK_DIR = join(API_ROOT, '.build-cache', '.lock')
const MARKER = join(CACHE_DIR, 'app.module.js')
/**
 * JavaScript only: the type check (`pnpm typecheck` runs its own) and the declarations took two
 * thirds of the compile's CPU time. The emitted `.js` is byte for byte that of a full compile.
 */
const JS_ONLY = ['--noCheck', '--declaration', 'false', '--declarationMap', 'false']
const req = createRequire(join(API_ROOT, 'package.json'))

/** Every file this compile's OUTPUT depends on — walked fresh each run. */
function inputFiles(): string[] {
  const files: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else files.push(full)
    }
  }
  walk(join(API_ROOT, 'src'))
  files.push(
    join(API_ROOT, 'tsconfig.json'),
    join(API_ROOT, 'tsconfig.build.json'),
    join(REPO_ROOT, 'tsconfig.base.json'),
  )
  return files
}

/** Strictly newer than EVERY input — one stale or missing input forces a rebuild. */
function isCacheFresh(): boolean {
  if (!existsSync(MARKER)) return false
  const cacheMtime = statSync(MARKER).mtimeMs
  return inputFiles().every((f) => statSync(f).mtimeMs < cacheMtime)
}

function buildDist(): void {
  try {
    // tsc through Node itself: Windows has only `pnpm.cmd`, which cannot be started without a shell.
    const tsc = req.resolve('typescript/bin/tsc')
    const args = ['-p', 'tsconfig.build.json', '--outDir', CACHE_DIR, ...JS_ONLY]
    execFileSync(process.execPath, [tsc, ...args], { cwd: API_ROOT, stdio: 'pipe' })
  } catch (err) {
    const e = err as { stdout?: Buffer; stderr?: Buffer }
    console.error(
      '[compiled-api] `tsc -p tsconfig.build.json` failed:\n',
      e.stdout?.toString(),
      e.stderr?.toString(),
    )
    throw err
  }
}

/** Builds the cache when stale (under the shared build lock). */
export async function ensureCompiledApi(): Promise<void> {
  // Re-check freshness UNDER the lock: another process may have just built it.
  await withBuildLock(
    () => {
      if (!isCacheFresh()) buildDist()
    },
    { lockDir: LOCK_DIR },
  )
}

/** `require` of a compiled file, path relative to `src/` without the extension. */
export function requireCompiled<T>(relPath: string): T {
  return req(join(CACHE_DIR, `${relPath}.js`)) as T
}

/** `require` of a package as the compiled build sees it (one module instance with it). */
export function requireFromApi<T>(id: string): T {
  return req(id) as T
}
