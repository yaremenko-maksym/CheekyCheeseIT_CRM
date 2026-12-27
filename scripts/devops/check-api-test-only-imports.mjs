#!/usr/bin/env node
// Product code of the API must not import a test-only file: the mutation gate never mutates
// those files, so such code would ship without that check.
//
// Test-only: `__test-helpers__`, `__fixtures__`, `__ats__`, `src/test` (except
// assert-not-live-db.ts, product code that lives there), any spec, and the source manifests
// `manifest*.ts`, which read `src/test` and are out of the product build (tsconfig.build.json).
//
// The TypeScript parser finds the imports, so a string or a comment is never taken for code. A
// path built at run time, or a `require` under another name, cannot be read here, so product
// code may not have one.
//
// Run: node scripts/devops/check-api-test-only-imports.mjs [repo root]
// Tests: scripts/devops/tests/test-mutation-gate-scope.sh
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const root = process.argv[2] ?? here
const ts = createRequire(path.join(here, 'apps/api/package.json'))('typescript')

const TEST_ONLY =
  /\/(__test-helpers__|__fixtures__|__ats__)(\/|$)|^apps\/api\/src\/test(\/(?!assert-not-live-db(\.[jt]s)?$)|$)|\.(spec|test)(\.[cm]?[jt]sx?)?$|^apps\/api\/src\/job-sourcing\/providers\/manifest[^/]*$/

const files = execFileSync('git', ['-C', root, 'ls-files', '-z', '--', 'apps/api/src'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
  .split('\0')
  .filter((f) => /\.[cm]?[jt]sx?$/.test(f) && !TEST_ONLY.test(f))

/** What is wrong with the module references of one file: a set of short names. */
function problems(file) {
  const found = new Set()
  const load = (arg) => {
    if (!arg || !ts.isStringLiteralLike(arg)) return found.add('COMPUTED-IMPORT')
    const target = arg.text.startsWith('.')
      ? path.posix.join(path.posix.dirname(file), arg.text)
      : `/${arg.text}`
    if (TEST_ONLY.test(target)) found.add('PRODUCT-IMPORTS-TEST-HELPER')
  }
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) load(node.moduleSpecifier)
    else if (ts.isExportDeclaration(node) && node.moduleSpecifier) load(node.moduleSpecifier)
    else if (ts.isExternalModuleReference(node)) load(node.expression)
    else if (ts.isImportTypeNode(node)) load(node.argument.literal)
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      load(node.arguments[0])
    else if (ts.isIdentifier(node) && node.text === 'require') visitRequire(node)
    else if (ts.isIdentifier(node) && node.text === 'createRequire') visitCreateRequire(node)
    ts.forEachChild(node, visit)
  }
  const visitRequire = (node) => {
    const { parent } = node
    const isMember = ts.isPropertyAccessExpression(parent)
    if (isMember && parent.name === node) return // `x.require` is somebody's method
    if (ts.isVariableDeclaration(parent) && parent.name === node) return
    if (isMember && parent.name.text === 'main') return
    const callee = isMember && parent.name.text === 'resolve' ? parent : node
    if (ts.isCallExpression(callee.parent) && callee.parent.expression === callee)
      load(callee.parent.arguments[0])
    else found.add('COMPUTED-IMPORT')
  }
  // `const require = createRequire(...)` keeps the name this guard looks for.
  const visitCreateRequire = (node) => {
    const { parent } = node
    if (ts.isImportSpecifier(parent) && !parent.propertyName) return
    const callee = ts.isPropertyAccessExpression(parent) ? parent : node
    const call = callee.parent
    const declared = ts.isCallExpression(call) && call.expression === callee && call.parent
    if (declared && ts.isVariableDeclaration(declared) && declared.name.getText() === 'require')
      return
    found.add('COMPUTED-IMPORT')
  }
  const text = readFileSync(path.join(root, file), 'utf8')
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true))
  return found
}

const bad = files.flatMap((f) => [...problems(f)].map((name) => `${name} ${f}`))
console.log(`SCANNED ${files.length > 0 ? 'some' : 'none'}: ${files.length} product files`)
for (const line of bad) console.log(line)
process.exit(files.length > 0 && bad.length === 0 ? 0 : 1)
