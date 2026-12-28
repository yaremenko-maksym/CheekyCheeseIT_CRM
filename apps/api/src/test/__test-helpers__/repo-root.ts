import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * The checkout's top folder. The mutation run copies `apps/api` two folders deeper, where
 * `../../..` from a spec ends inside the package: a spec that reads a file outside `src/`, or
 * starts a tool of the package, takes the path from here.
 */
function findRepoRoot(dir: string): string {
  if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir
  if (dirname(dir) === dir) throw new Error('no pnpm-workspace.yaml above this spec')
  return findRepoRoot(dirname(dir))
}

export const REPO_ROOT = findRepoRoot(__dirname)
export const API_ROOT = join(REPO_ROOT, 'apps', 'api')
