import tseslint from '@typescript-eslint/eslint-plugin'
import tsparser from '@typescript-eslint/parser'
import vitest from '@vitest/eslint-plugin'
import testingLibrary from 'eslint-plugin-testing-library'
import pluginLingui from 'eslint-plugin-lingui'
import reactHooks from 'eslint-plugin-react-hooks'

import { testingLibraryTestQualityRules, vitestTestQualityRules } from '../../eslint.test-rules.mjs'

export default [
  {
    ignores: ['dist/**', 'app/routeTree.gen.ts'],
  },
  {
    files: ['app/**/*.{ts,tsx}'],
    plugins: {
      '@typescript-eslint': tseslint,
    },
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
      },
    },
    rules: {
      ...tseslint.configs.recommended.rules,
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-require-imports': 'error',
      // Animate with `m.*` under the root `LazyMotion` (routes/__root.tsx).
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'framer-motion', message: 'Import from motion/react; use m + LazyMotion.' },
            { name: 'motion/react', importNames: ['motion'], message: 'use m + LazyMotion' },
          ],
          patterns: [
            {
              group: ['framer-motion/*'],
              message: 'Import from motion/react; use m + LazyMotion.',
            },
            { group: ['motion/react-client'], message: 'use m + LazyMotion' },
          ],
        },
      ],
    },
  },
  {
    // `showPicker()` throws without a user gesture (telemetry #140, #91, #67): only the helper calls it.
    files: ['app/**/*.{ts,tsx}'],
    ignores: ['app/lib/native-picker.ts', 'app/**/*.{spec,test}.{ts,tsx}', 'app/**/__tests__/**'],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          property: 'showPicker',
          message:
            'Call openNativePicker() from lib/native-picker; it absorbs the documented rejections.',
        },
      ],
    },
  },
  {
    // Rules of Hooks + React Compiler diagnostics (react-hooks v6+ ships them in `recommended`).
    // The compiler skips a component that breaks one of its rules instead of miscompiling it,
    // so those diagnostics are warnings: the inventory of not-yet-optimized components.
    // Rules of Hooks stays an error.
    files: ['app/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...Object.fromEntries(
        Object.keys(reactHooks.configs.flat.recommended.rules).map((rule) => [rule, 'warn']),
      ),
      'react-hooks/rules-of-hooks': 'error',
    },
  },
  {
    // renderHook factories and pure `use*` helpers called directly in tests are not components.
    files: ['app/**/*.{spec,test}.{ts,tsx}', 'app/**/__tests__/**'],
    rules: { 'react-hooks/rules-of-hooks': 'warn' },
  },
  {
    // task-i18n-stage2-task9 (plan §Task 9), promoted to a hard gate in stage 6:
    // visible Cyrillic text in `apps/web/app` must go through the catalog.
    // Third `ignore` entry deliberately narrows the rule to lines that
    // actually contain Cyrillic: the goal is catching untranslated ru/uk
    // text, not flagging every English technical string (class names,
    // ids, single tokens) that `no-unlocalized-strings` would otherwise also
    // catch.
    files: ['app/**/*.{ts,tsx}'],
    ignores: ['app/**/*.{spec,test}.{ts,tsx}', 'app/**/__tests__/**'],
    plugins: { lingui: pluginLingui },
    rules: {
      'lingui/no-unlocalized-strings': [
        'error',
        {
          // CR-M-1 (#691): the upstream 'single lowercase token' pattern silenced one-word Cyrillic
          // text ('дроп', 'резюме'); a word with any Cyrillic letter must warn — only ALL-CAPS
          // identifiers and strings without Cyrillic stay silent during the module waves.
          ignore: ['^[A-Z0-9_-]+$', '^[^а-яёіїєґА-ЯЁІЇЄҐ]*$'],
          ignoreNames: [
            { regex: { pattern: 'className', flags: 'i' } },
            'data-testid',
            'src',
            'href',
            'type',
            'id',
            'key',
            'variant',
            'size',
            'role',
          ],
          ignoreFunctions: [
            'cn',
            'cva',
            'console.*',
            'Error',
            '*.includes',
            '*.startsWith',
            '*.endsWith',
            'vi.*',
            'expect',
            'describe',
            'it',
            'test',
          ],
        },
      ],
    },
  },
  {
    // stage 6: job-sourcing excluded (auto-submit paused, owner decision
    // 2026-08-23). Its Russian copy is not migrated and no new work is planned
    // on it until the approach changes; revisit together with that decision.
    files: ['app/components/job-sourcing/**/*.{ts,tsx}'],
    rules: {
      'lingui/no-unlocalized-strings': 'off',
    },
  },
  {
    // Same glob as vitest.config.ts `test.include`, so the linter's idea of
    // "this is a test file" cannot drift from the runner's.
    files: ['app/**/*.{spec,test}.{ts,tsx}'],
    plugins: {
      vitest,
      'testing-library': testingLibrary,
    },
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
      globals: vitest.environments.env.globals,
    },
    rules: {
      ...vitestTestQualityRules,
      ...testingLibraryTestQualityRules,
    },
  },
  {
    /**
     * `testing-library/no-node-access` — narrow, per-file exemptions.
     *
     * The rule stays ON for every other test in this package; these six files
     * assert on things that NO Testing Library query can reach, so the rule
     * cannot be satisfied here without deleting the assertion. Kept as one
     * reviewable list rather than ~40 scattered inline disables: adding a file
     * here is a visible act in a diff, whereas an inline disable in a 400-line
     * spec is not. The sibling rules — `no-container` and
     * `prefer-screen-queries`, the two that actually caught the 2026-08-07
     * portal-blindness defect — remain ON for every file below.
     *
     * Each entry is exempt for a stated, structural reason:
     */
    files: [
      // XSS/sanitisation assertions against a Radix Dialog. These queries are
      // deliberately scoped to `document.body` BECAUSE the dialog portals
      // there — this file is the repaired version of the very test that used
      // `container` and was blind to the portal (see
      // app/test/test-quality-rules.spec.ts). An injected `<script>` has no
      // ARIA role and no accessible name by definition; "no script element was
      // created" is not expressible as a screen query.
      'app/components/job-sourcing/__tests__/JobSuggestionDialog.test.tsx',
      // Same class: proves a receipt panel never renders `<object>`/`<iframe>`
      // and never emits a `javascript:` or `data:` href. Absence-of-a-dangerous-
      // element checks have no accessible-query form.
      'app/routes/_authenticated/finance/components/dialogs/__tests__/receipt-panel.test.tsx',
      // Rendered-markdown structure: `<mark class="preview-token-…">` spans and
      // the table cells around them. Token highlighting is a class contract, and
      // a `<mark>` carries no role.
      'app/routes/_authenticated/admin/__tests__/contracts-editor-layout.test.tsx',
      // Visual state asserted through utility classes (active pill background,
      // shadow). There is no accessible surface for "this button is painted with
      // bg-primary" — the a11y state (aria-pressed/aria-selected) is asserted
      // separately in the same file, by role.
      'app/components/ui/__tests__/segmented-toggle.test.tsx',
      // SVG internals (`<polyline>` vs `<path>`) of a sparkline. SVG shape
      // elements are presentational and expose no queryable role.
      'app/routes/_authenticated/routing/components/__tests__/EarningsSparkline.test.tsx',
      // Walks up from a label to its surrounding card to read the card's text.
      // The card is a plain styled `<div>` with no role and no testid; giving it
      // one would be a product change, which this task is explicitly barred from
      // making (see task-lint-teeth "Границы"). Flagged in the PR body as the
      // one entry here that a follow-up could remove.
      'app/components/user-profile/tabs/__tests__/OverviewTab.share-card.test.tsx',
      // Same class as the sparkline and the segmented toggle above, for the same
      // two reasons. (1) The per-type icon is an `<svg>` whose only machine-
      // visible identity is its class list — the tint tells the reader what
      // KIND of event this is, the `lucide-*` token tells «команда» from
      // «проект», and neither is a role or an accessible name. (2) The unread
      // marker is an `aria-hidden` dot: it is deliberately invisible to the
      // accessibility tree, so no screen query can reach it by construction.
      // Both are read INSIDE a row already obtained with `screen.getByTestId`,
      // so the portal-blindness this rule guards against cannot occur here.
      'app/components/layout/__tests__/notifications-bell.render.test.tsx',
      // task-notification-settings-ui (position 7b): the Radix `Switch`
      // thumb is a plain `<span>` with no role or accessible name — the
      // track/thumb token classes it asserts on (design spec §3) have no
      // queryable surface other than reaching the child node directly.
      'app/components/ui/__tests__/switch.test.tsx',
      // task-notification-settings-ui (position 7b), fix-round 2, PR #675:
      // same class as notifications-bell above — the `lucide-react` lock
      // icon on a disabled tab is an `<svg aria-hidden>` with no role and no
      // accessible name by construction; "this tab has a lock icon" has no
      // accessible-query form.
      'app/components/ui/__tests__/animated-tabs.test.tsx',
      // Same class as OverviewTab.share-card above: walks up from the
      // labelled tab button (found by role) to its surrounding scroll
      // wrapper — a plain styled `<div>` with no role, added purely to hide
      // a native scrollbar (UX-H-1). Giving it a testid would be a product
      // change for a test-only need.
      'app/components/user-profile/__tests__/UserProfileShell.notifications-tab.test.tsx',
    ],
    plugins: {
      'testing-library': testingLibrary,
    },
    rules: {
      'testing-library/no-node-access': 'off',
    },
  },
]
