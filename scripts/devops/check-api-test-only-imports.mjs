#!/usr/bin/env node
// Product code of the API must not import a test-only file: such a file is written for tests, and
// the mutation gate leaves most of them out, so the code would ship without that check.
//
// Test-only: `__test-helpers__`, `__fixtures__`, `__ats__`, `src/test` (except
// assert-not-live-db.ts, product code that lives there), any spec, and the source manifests
// `manifest*.ts`, which read `src/test` and are out of the product build (tsconfig.build.json).
//
// The TypeScript parser finds the imports, so a string or a comment is never taken for code. A
// path built at run time, a `require` under another name, or `module` passed on as a value cannot
// be read here, so product code may not have one. A variable or parameter of your own with the
// name `module` counts as that `module` too: give it another name. Not seen:
// `new Function('return import(x)')`, and a module object taken out of `module.parent`,
// `module.children` or `require.cache`, unless its `require` is called on the spot with the plain
// path of a test-only file.
//
// Run: node scripts/devops/check-api-test-only-imports.mjs [repo root]
// Tests: scripts/devops/tests/test-check-api-test-only-imports.sh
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

/** The `b` of `a.b` and `a['b']`. */
function memberName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text
  const key = ts.isElementAccessExpression(node) && node.argumentExpression
  return key && ts.isStringLiteralLike(key) ? key.text : undefined
}

/** The name a node stands for: `b`, `a.b` and `a['b']` all give `b`. */
const nameOf = (node) => (ts.isIdentifier(node) ? node.text : memberName(node))

/** True for `module` and `require.main`, whose `require` is the one of this file. */
function isModule(expression) {
  const node = ts.skipOuterExpressions(expression)
  if (ts.isIdentifier(node)) return node.text === 'module'
  return memberName(node) === 'main' && nameOf(node.expression) === 'require'
}

/** True when an identifier names a thing of its own, or a type, and does not read the global. */
function isOnlyAName(node) {
  const { parent } = node
  if (ts.isShorthandPropertyAssignment(parent)) return false
  if (ts.isExportSpecifier(parent) && !parent.parent.parent.moduleSpecifier)
    return Boolean(parent.propertyName) && parent.name === node
  const isName = parent.name === node || parent.propertyName === node
  return isName || ts.isTypeQueryNode(parent) || ts.isQualifiedName(parent)
}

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
    else if (memberName(node) === 'require') visitMemberRequire(node)
    else if (ts.isIdentifier(node) && node.text === 'require') visitRequire(node)
    else if (nameOf(node) === 'createRequire') visitCreateRequire(node)
    if (ts.isExpression(node) && !ts.isOuterExpression(node) && isModule(node)) visitModule(node)
    ts.forEachChild(node, visit)
  }
  /** `callee` loads a module: read its path, or refuse when it is not called on the spot. */
  const loadCall = (callee) => {
    const call = callee.parent
    if (ts.isCallExpression(call) && call.expression === callee) load(call.arguments[0])
    else found.add('COMPUTED-IMPORT')
  }
  // `x.require(...)` is somebody's method unless `x` is the module: then only a path that is
  // plainly a test-only file counts.
  const visitMemberRequire = (node) => {
    const arg = ts.isCallExpression(node.parent) && node.parent.arguments[0]
    if (isModule(node.expression)) loadCall(node)
    else if (arg && ts.isStringLiteralLike(arg)) load(arg)
  }
  const visitRequire = (node) => {
    const { parent } = node
    if (isOnlyAName(node) || ts.isTypeOfExpression(parent)) return
    const member = parent.expression === node && memberName(parent)
    if (['main', 'cache', 'extensions'].includes(member)) return
    loadCall(member === 'resolve' ? parent : node)
  }
  /** True when only the truth of a value is used: `if (x)`, `!x`, `x ? a : b`, `x && a`. */
  const isTested = (node) => {
    const user = ts.walkUpOuterExpressions(node)
    const isUsed = (operand) => operand && ts.skipOuterExpressions(operand) === node
    if (ts.isIfStatement(user)) return isUsed(user.expression)
    if (ts.isPrefixUnaryExpression(user)) return isUsed(user.operand)
    if (ts.isConditionalExpression(user)) return isUsed(user.condition)
    const operator = ts.isBinaryExpression(user) && user.operatorToken.kind
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken)
      return isUsed(user.left) || isTested(user)
    return operator === ts.SyntaxKind.BarBarToken && isTested(user)
  }
  // The module may be compared, tested or have one named member read; as a value it could go
  // anywhere.
  const visitModule = (node) => {
    if (ts.isIdentifier(node) && isOnlyAName(node)) return
    const user = ts.walkUpOuterExpressions(node)
    const isRead =
      memberName(user) !== undefined && ts.skipOuterExpressions(user.expression) === node
    const isCompared =
      ts.isBinaryExpression(user) &&
      [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(
        user.operatorToken.kind,
      )
    if (!isRead && !isCompared && !ts.isTypeOfExpression(user) && !isTested(node))
      found.add('COMPUTED-IMPORT')
  }
  // `const require = createRequire(<this file>)` keeps the name and the folder this guard reads.
  const visitCreateRequire = (node) => {
    if (node.parent.propertyName !== node && isOnlyAName(node)) return
    const call = node.parent
    const declared = ts.isCallExpression(call) && call.expression === node && call.parent
    const isOwn =
      declared &&
      ts.isVariableDeclaration(declared) &&
      declared.name.getText() === 'require' &&
      ['__filename', 'import.meta.url'].includes(call.arguments[0]?.getText())
    if (!isOwn) found.add('COMPUTED-IMPORT')
  }
  const text = readFileSync(path.join(root, file), 'utf8')
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true))
  return found
}

const bad = files.flatMap((f) => [...problems(f)].map((name) => `${name} ${f}`))
console.log(`SCANNED ${files.length > 0 ? 'some' : 'none'}: ${files.length} product files`)
for (const line of bad) console.log(line)
process.exit(files.length > 0 && bad.length === 0 ? 0 : 1)
