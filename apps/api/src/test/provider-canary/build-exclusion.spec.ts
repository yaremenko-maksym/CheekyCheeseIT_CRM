import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

// The canary imports the source manifest (`manifest.definitions.ts`), which must never reach the
// production build (`manifest.spec.ts`). tsc's `exclude` does not stop transitive imports, so the
// canary itself must be excluded; otherwise the build pulls the manifest back in through it.
const API = join(__dirname, '..', '..', '..')

describe('the provider canary stays out of the production build', () => {
  it('lives under src/test and the build tsconfig excludes its directory', () => {
    expect(relative(API, __dirname).split('\\').join('/')).toBe('src/test/provider-canary')
    const build = JSON.parse(readFileSync(join(API, 'tsconfig.build.json'), 'utf8')) as {
      exclude: string[]
    }
    expect(build.exclude).toContain('src/test/provider-canary/**')
  })
})
