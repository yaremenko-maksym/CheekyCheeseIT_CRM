import { dirname, resolve, sep } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const apiRoot = resolve(__dirname, '../..')
// TypeScript reports every path with forward slashes, on Windows too.
const repoRoot = resolve(apiRoot, '../..').split(sep).join('/')

// pnpm hard-links packages: an install or a removal in any other checkout touches these files too,
// and the watcher took each touch for an edit (one session restarted the API more than 100 times).
describe('nest start --watch', () => {
  it('does not watch installed packages, so an install in another checkout restarts nothing', () => {
    const config = resolve(apiRoot, 'tsconfig.build.json')
    const { config: json, error } = ts.readConfigFile(config, ts.sys.readFile)
    const parsed = ts.parseJsonConfigFileContent(json, ts.sys, dirname(config))

    expect(error).toBeUndefined()
    expect(parsed.errors).toEqual([])
    expect(parsed.watchOptions).toEqual({
      excludeFiles: [`${repoRoot}/**/node_modules/**`],
      excludeDirectories: [`${repoRoot}/**/node_modules`],
    })
  })
})
