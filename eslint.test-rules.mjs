/**
 * Single source of truth for the test-quality rule set (task-lint-teeth, 2026-08-08).
 *
 * WHY THIS FILE EXISTS AT ALL, instead of the rules being pasted into each
 * package's `eslint.config.mjs`: five packages have tests, and a rule set
 * copy-pasted five times drifts. One package quietly loses a rule, nobody
 * notices, and we are back to hand-searching for vacuum tests — which is the
 * exact failure this task was opened to fix. Kept as plain rule maps rather
 * than a flat-config array so each package keeps full control over its own
 * `files`/`ignores`/parser wiring.
 *
 * The plugin objects are passed IN by the caller rather than imported here.
 * This file lives at the repo root, where the plugins are not direct
 * dependencies, so a top-level `import vitest from '@vitest/eslint-plugin'`
 * would resolve against the root's node_modules and break under pnpm's
 * strict, non-hoisted layout. Each package imports its own plugin copy and
 * hands it over; resolution stays package-local and honest.
 *
 * Severity is `error`, never `warn`, on purpose. A warning leaves the exit
 * code at 0, which means CI stays green while the defect ships — the same
 * "green but not actually checked" pathology these rules exist to catch.
 */

/**
 * Vitest — the four defects this session actually hit, plus the two adjacent
 * ones that share a root cause with them.
 *
 * Applies to: @crm/api, @crm/web, @crm/landing, @crm/shared.
 */
export const vitestTestQualityRules = {
  // A test body with no assertion at all. The headline defect: it cannot fail,
  // so it reports "passing" for code that was never exercised.
  //
  // KNOWN LIMIT — read before trusting this rule (code-review round 2,
  // measured, not assumed): the allow-list below matches on the CALLEE NAME
  // ONLY. The rule never looks inside the named function. Two mutations proved
  // it: renaming a real helper `assertNavigatedTo` → `navigateTo`, body
  // untouched, produced 4 errors; keeping the name and EMPTYING the body
  // produced 0 errors and exit 0. So an assertion-free helper called
  // `assertFoo()` satisfies this rule completely.
  //
  // That makes "the helper really asserts" a human-verified property, not a
  // linted one — and 24 test bodies now lean on it (20 in apps/e2e, 4 in
  // apps/api). It is a deliberate trade: without the allow-list, every spec
  // that legitimately factors assertions into a shared helper reports as
  // assertion-free, which would bury the real signal. Closing the gap needs
  // mutation testing (a gutted helper fails when the mutant survives), which
  // is the next wave of this programme — NOT something this rule can do.
  'vitest/expect-expect': [
    'error',
    {
      // `assertX(...)` local helpers wrap the real `expect` in several specs;
      // without this they read as assertion-free to the rule.
      assertFunctionNames: ['expect', 'expect*', 'assert*', 'verify*'],
    },
  ],

  // An assertion reachable only through an `if`/`try`/`catch`. When the branch
  // is not taken the assertion never runs and the test still goes green — it
  // silently degrades into a no-op instead of failing.
  'vitest/no-conditional-expect': 'error',

  // An assertion outside any `it`/`test` block. It runs at collection time, so
  // the test it was meant to guard has no assertion of its own.
  'vitest/no-standalone-expect': 'error',

  // A malformed assertion: `expect(x).toBe` with the matcher never called,
  // `expect()` with no argument, a missing `await` on an async matcher. Reads
  // like a check, executes as nothing — the classic can't-fail test.
  //
  // `maxArgs: 2` is a correction, not a loosening. Vitest's documented
  // signature is `expect(actual, message?)` — the second argument is the custom
  // failure message (https://vitest.dev/api/expect). The rule defaults to
  // `maxArgs: 1` (Jest's signature), which reports every one of our
  // `expect(value, 'why this matters')` call sites as malformed. Leaving the
  // default would have meant either deleting real diagnostic messages or
  // switching the whole rule off — and the rule's actual teeth (matcher never
  // invoked, `expect()` with no argument) come from `minArgs` and the
  // matcher check, both untouched here.
  'vitest/valid-expect': ['error', { maxArgs: 2 }],

  // `expect(promise).resolves...` whose promise is neither awaited nor
  // returned. The assertion resolves after the test has already passed, so a
  // rejection is reported against an unrelated test, or lost entirely.
  'vitest/valid-expect-in-promise': 'error',

  // A `describe` callback that is async or takes a done-callback: its body can
  // silently fail to register the tests inside it, and zero registered tests
  // also reports as green.
  'vitest/valid-describe-callback': 'error',
}

/**
 * Testing Library — the portal blindness.
 *
 * Applies to: @crm/web, @crm/landing.
 *
 * `container`-scoped queries were the concrete defect of 2026-08-07/08: Radix
 * renders a Dialog into a portal hung off `document.body`, NOT inside the
 * `container` node that `render()` returns. So `container.querySelector('script')`
 * inspects a subtree the dialog was never in, always finds nothing, and the
 * XSS-sanitisation assertion built on it passes with the sanitiser fully
 * removed. Three review rounds went into finding that by hand.
 */
export const testingLibraryTestQualityRules = {
  // Queries scoped to `container` / the render result instead of `screen`.
  // `screen` is bound to `document.body`, so it sees portalled content.
  'testing-library/prefer-screen-queries': 'error',

  // `container.querySelector(...)` and friends — the precise form the vacuum
  // test used. Distinct from the rule above, which only covers Testing Library
  // query methods; this one covers escaping into raw DOM through `container`.
  'testing-library/no-container': 'error',

  // Raw DOM traversal (`.querySelector`, `.firstChild`, `.children`) on any
  // node, not just `container`. Same blindness, one step removed.
  'testing-library/no-node-access': 'error',

  // An async query (`findBy*`) or event helper whose promise is not awaited:
  // the assertion runs before the DOM settles, so it passes on an empty tree.
  'testing-library/await-async-queries': 'error',
  'testing-library/await-async-utils': 'error',

  // `getBy*` inside `waitFor` for an element expected to be absent — passes
  // instantly for the wrong reason. `queryBy*` is the honest form.
  'testing-library/prefer-presence-queries': 'error',
}

const ASSERTION_HELPER_NAME = /^(assert|verify|expect)(?=[A-Z])/
/** What asserts by itself: `expect`, node's `assert`, and a configured `softExpect`. */
const ASSERTION_FUNCTION_NAME = /^(expect|assert|[a-z]+Expect)$/

/**
 * Playwright — same four defects, different runner.
 *
 * Applies to: @crm/e2e, whose 110 spec files had no linter at all.
 */
export const playwrightTestQualityRules = {
  // Same convention as the Vitest rule above: a spec may delegate its
  // assertions to a shared `assertX(...)` helper (e.g.
  // `assertAnchor` in navigation.spec.ts). Without this
  // the rule reads those tests as assertion-free.
  //
  // NOTE the different option: this plugin's `assertFunctionNames` matches
  // EXACT names only — the `assert*` glob the Vitest plugin accepts is silently
  // ignored here (verified against the rule source, which feeds the list to a
  // literal name match and keeps regexes in a separate `assertFunctionPatterns`
  // option). Getting this wrong is invisible: the config loads fine and the
  // rule just keeps reporting.
  //
  // `assertFunctionPatterns` matches the callee NAME only, as in the Vitest rule
  // above, and this package is outside the mutation gate. The other half of the
  // check is `test-quality/assertion-helper-asserts` (below): a helper with such
  // a name must have an assertion in its body. Both read one pattern, so a name
  // that the body check does not know (`verify`, `assert_x`) is not trusted here.
  'playwright/expect-expect': ['error', { assertFunctionPatterns: [ASSERTION_HELPER_NAME.source] }],
  'playwright/no-conditional-expect': 'error',
  'playwright/no-standalone-expect': 'error',
  // `maxArgs: 2` for the same reason as the Vitest rule above — Playwright's
  // signature is `expect(actual, message?)` too.
  'playwright/valid-expect': ['error', { maxArgs: 2 }],
  'playwright/valid-expect-in-promise': 'error',
  'playwright/valid-describe-callback': 'error',

  // Playwright-specific: `expect(await locator.textContent()).toBe(...)`
  // resolves once with no retry, so it races the UI and is flaky-by-
  // construction. `expect(locator).toHaveText(...)` retries until timeout.
  'playwright/prefer-web-first-assertions': 'error',

  // `test.only` / `test.describe.only` left in a commit silently skips every
  // other spec in the file while still reporting a green run.
  'playwright/no-focused-test': 'error',
}

/** Every AST node below `node`, `node` included. */
function* descendants(node, visitorKeys) {
  yield node
  for (const key of visitorKeys[node.type] ?? []) {
    for (const child of [node[key]].flat()) {
      if (child) yield* descendants(child, visitorKeys)
    }
  }
}

/**
 * `expect(x)`, `expect.poll(x)`, `test.expect(x)`, `assert.ok(x)`, `assertOther(x)`,
 * `board.assertReady()`; never a call of itself, `this.` included.
 */
function isAssertionCall(node, ownName) {
  if (node.type !== 'CallExpression') return false
  const { callee } = node
  const asserts = (name = '') =>
    ASSERTION_FUNCTION_NAME.test(name) || (name !== ownName && ASSERTION_HELPER_NAME.test(name))
  if (callee.type === 'Identifier') return asserts(callee.name)
  if (callee.type !== 'MemberExpression') return false
  if (ASSERTION_FUNCTION_NAME.test(callee.object.name ?? '')) return true
  // `board.assertReady()` inside another `assertReady` is that object's method, not itself.
  return callee.object.type === 'ThisExpression'
    ? asserts(callee.property.name)
    : ASSERTION_FUNCTION_NAME.test(callee.property.name ?? '') ||
        ASSERTION_HELPER_NAME.test(callee.property.name ?? '')
}

/**
 * Backlog 24 (owner decision 2026-12-15). `expect-expect` accepts a test that
 * only calls `assertX(...)` because of the helper's name, so a helper whose body
 * was emptied kept all of those tests green. This rule checks the body: it must
 * call `expect`, throw, or hand over to another assertion helper.
 *
 * Not checked: that the assertion is a useful one, or that it is reached; a helper
 * wrapped in a call or an `as` cast, or under a string key; two empty helpers that
 * call each other.
 *
 * Applies to: @crm/e2e. The other packages with tests are in the mutation gate.
 */
export const assertionHelperPlugin = {
  rules: {
    'assertion-helper-asserts': {
      meta: {
        type: 'problem',
        schema: [],
        messages: {
          empty:
            '`{{name}}` is named like an assertion, so a test that only calls it counts as a test with an assertion. Its body has none: call `expect`, throw, or rename it.',
        },
      },
      create(context) {
        const { visitorKeys } = context.sourceCode
        const check = (id, fn) => {
          const name = id?.name ?? ''
          if (!ASSERTION_HELPER_NAME.test(name) || !/Function/.test(fn?.type) || !fn.body) return
          for (const node of descendants(fn.body, visitorKeys)) {
            if (node.type === 'ThrowStatement' || isAssertionCall(node, name)) return
          }
          context.report({ node: id, messageId: 'empty', data: { name } })
        }
        return {
          FunctionDeclaration: (node) => check(node.id, node),
          VariableDeclarator: (node) => check(node.id, node.init),
          Property: (node) => check(node.key, node.value),
          PropertyDefinition: (node) => check(node.key, node.value),
          MethodDefinition: (node) => check(node.key, node.value),
        }
      },
    },
  },
}
