/**
 * axe (WCAG 2.2 A and AA) on every page the shell offers each role, against the committed
 * `a11y-baseline.json`.
 *
 * The baseline is a ratchet: a new rule or a higher count fails, and so does a lower one, so
 * the file always says what is broken now. After a fix rewrite it with
 * `pnpm --filter @crm/e2e a11y:baseline` (local only, see `scripts/update-a11y-baseline.mjs`): the
 * command refuses to raise a number. This spec cannot see a number raised by hand or with
 * `--allow-growth`, so read the diff of the file.
 *
 * A pass does not prove that a page is accessible: axe finds only what a machine can decide, and
 * what it could not decide (`incomplete`) is not counted here.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import {
  BASELINE,
  compare,
  pageKey,
  PARTS_DIR,
  scan,
  writePart,
  type Violation,
} from '../fixtures/a11y-ratchet'
import { settled } from '../fixtures/settled'
import { D, destinationsOf, SHELL, type ShellRole } from '../fixtures/shell-destinations'
import { expect, test } from './fixtures'
import { mockRolePages, openRolePage } from './fixtures/role-pages'

const ROLES = Object.keys(SHELL) as ShellRole[]
const DESKTOP = 1440
const PHONE = 375

/**
 * The width of a text link decides whether `target-size` reports it, so two things that differ
 * between macOS and the CI runner are pinned:
 *   - the font: the app takes Inter from Google Fonts, and without it, or before it arrives, text
 *     falls back to the font of the machine;
 *   - the scrollbar: 15px of the scrolled panel on Linux, an overlay on macOS (and on a phone).
 */
const SAME_ON_EVERY_OS = `* { scrollbar-width: none; } @font-face { font-family: Inter; font-weight: 100 900; src: url(data:font/ttf;base64,${readFileSync(
  resolve(__dirname, '../../api/src/assets/fonts/Roboto-Regular.ttf'),
  'base64',
)}); }`

/** Every role at 1440; at 375 every page once, as ADMIN if the ADMIN menu has it. */
const CASES = [
  ...ROLES.flatMap((role) =>
    destinationsOf(role).map(({ path }) => ({ role, path, width: DESKTOP })),
  ),
  ...Object.values(D).map(({ path }) => ({
    role: ROLES.find((role) => destinationsOf(role).some((d) => d.path === path)) as ShellRole,
    path,
    width: PHONE,
  })),
]

async function open(page: Page, role: ShellRole, path: string, width: number): Promise<void> {
  await page.setViewportSize({ width, height: width === PHONE ? 812 : 900 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  // the counts must not depend on the day of the run (overdue marks, month lists, "today")
  await page.clock.setFixedTime('2026-12-15T09:00:00.000Z')
  await page.route(/fonts\.googleapis\.com/, (r) => r.abort())
  await mockRolePages(page, role)
  await openRolePage(page, role, path)
  await page.addStyleTag({ content: SAME_ON_EVERY_OS })
  await page.evaluate(() => document.fonts.load('16px Inter'))
  await settled(page)
}

async function scanLoaded(page: Page): Promise<Violation[]> {
  const { violations, passes } = await scan(page)
  expect(passes, 'rules that axe passed: 0 means that it saw no page').toBeGreaterThan(0)
  return violations
}

/** A destination that the app offers and `shell-destinations.ts` does not list would go unchecked. */
async function expectListedMenu(page: Page, role: ShellRole): Promise<void> {
  const hrefs = await page
    .getByTestId('desktop-sidebar')
    .locator('a')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href')))
  const listed = destinationsOf(role).map((dest) => dest.path)
  expect([...new Set(hrefs)].sort(), 'the rendered menu, and shell-destinations.ts').toEqual(
    listed.sort(),
  )
}

test.describe('a11y: axe on every shell page', () => {
  for (const { role, path, width } of CASES) {
    test(`${role} ${path} at ${width}`, async ({ page }) => {
      await open(page, role, path, width)

      // The profile is on every role's list, so this check costs no page load of its own.
      if (path === D.profile.path && width === DESKTOP) await expectListedMenu(page, role)

      const found = await scanLoaded(page)
      const key = pageKey(path, width)
      if (PARTS_DIR) return writePart(key, role, found)
      const problems = compare(`${key} ${role}`, found, BASELINE[`${key} ${role}`] ?? BASELINE[key])
      expect(problems, problems.join('\n')).toEqual([])
    })
  }
})

test.describe('a11y: the ratchet itself', () => {
  test('a button without a name in a real page is reported', async ({ page }) => {
    await open(page, 'JUNIOR', D.legend.path, DESKTOP)
    await page.locator('#app-content').evaluate((app) => {
      app.append(document.createElement('button'))
    })
    const key = pageKey(D.legend.path, DESKTOP)
    const problems = compare(key, await scanLoaded(page), BASELINE[key])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(`${key}: button-name on 1 nodes, the baseline allows 0. https://`)
    expect(problems[0]).toContain('button')
  })

  test('a count that went down and a rule that is gone ask to tighten the baseline', () => {
    const found = [{ id: 'color-contrast', helpUrl: 'https://example.test', selectors: ['p'] }]
    expect(compare('/x @1440', found, { 'color-contrast': 1 })).toEqual([])
    const problems = compare('/x @1440', found, { 'color-contrast': 2, label: 1 })
    expect(problems).toHaveLength(2)
    expect(problems[0]).toContain('color-contrast on 1 nodes, the baseline lists 2: tighten')
    expect(problems[0]).toContain('Still there: https://example.test\n    p')
    expect(problems[1]).toContain('label on 0 nodes, the baseline lists 1: tighten')
    expect(problems[1]).toContain('The rule is gone, so no node is left to list.')
  })

  test('every baseline entry belongs to a page that is checked', () => {
    const read = CASES.map(({ role, path, width }) => {
      const key = pageKey(path, width)
      return Object.hasOwn(BASELINE, `${key} ${role}`) ? `${key} ${role}` : key
    })
    expect(Object.keys(BASELINE).filter((key) => !read.includes(key))).toEqual([])
  })
})
