/**
 * task-project-status-filter-ui (design spec §5 table). Pins the exact
 * label text for all four `ProjectStatusFilter` values: a plain "renders something" assertion elsewhere would not catch
 * a swapped/blanked string, which is exactly the mutant class the mutation
 * gate reported here (StringLiteral mutants on every value).
 *
 * task-i18n-stage3c-pr3 (Task 3, Step 2): the map is now
 * `Record<ProjectStatusFilter, MessageDescriptor>` — resolved through the
 * REAL compiled catalog (`loadCatalog`/`i18n._`, SPEC-H-1), not read as a
 * plain string, so a mutated/emptied `msg` template is still caught.
 */
import { describe, expect, it } from 'vitest'
import { i18n } from '@lingui/core'
import { ROLE_VARIANT as USER_ROLE_VARIANT } from '@/components/users/constants'
import { loadCatalog } from '@/test/i18n'
import {
  PAYMENT_TYPE_MESSAGES,
  PROJECT_STATUS_FILTERS,
  projectStatusTabsFor,
  ROLE_VARIANT,
  STATUS_FILTER_LABEL_MESSAGES,
} from '../constants'

describe('ROLE_VARIANT', () => {
  it('a DROP has none; a MANAGER looks as in the users list', () => {
    expect(ROLE_VARIANT).toEqual({
      ADMIN: 'admin',
      SENIOR: 'senior',
      JUNIOR: 'junior',
      HR: 'hr',
      MANAGER: 'outline',
    })
    expect(ROLE_VARIANT.MANAGER).toBe(USER_ROLE_VARIANT.MANAGER)
  })
})

describe('PROJECT_STATUS_FILTERS / STATUS_FILTER_LABEL_MESSAGES (design spec §2/§5)', () => {
  it('lists exactly the four values, in the design spec §2 order', () => {
    expect(PROJECT_STATUS_FILTERS).toEqual(['ACTIVE', 'PENDING', 'REJECTED', 'ARCHIVED'])
  })

  it('labels match the canon (uk) — COPY-H-proj-5/M-8', async () => {
    await loadCatalog('uk')
    expect(i18n._(STATUS_FILTER_LABEL_MESSAGES.ACTIVE)).toBe('Активні')
    expect(i18n._(STATUS_FILTER_LABEL_MESSAGES.PENDING)).toBe('Очікують рішення')
    expect(i18n._(STATUS_FILTER_LABEL_MESSAGES.REJECTED)).toBe('Відхилені')
    expect(i18n._(STATUS_FILTER_LABEL_MESSAGES.ARCHIVED)).toBe('Архів')
  })

  it('labels translate to en', async () => {
    await loadCatalog('en')
    expect(i18n._(STATUS_FILTER_LABEL_MESSAGES.ACTIVE)).toBe('Active')
    expect(i18n._(STATUS_FILTER_LABEL_MESSAGES.PENDING)).toBe('Awaiting decision')
    expect(i18n._(STATUS_FILTER_LABEL_MESSAGES.REJECTED)).toBe('Rejected')
    expect(i18n._(STATUS_FILTER_LABEL_MESSAGES.ARCHIVED)).toBe('Archived')
  })
})

describe('PAYMENT_TYPE_MESSAGES (COPY-H-proj-5)', () => {
  it('resolves all three payment types on uk and en', async () => {
    await loadCatalog('uk')
    expect(i18n._(PAYMENT_TYPE_MESSAGES.FOP)).toBe('ФОП')
    expect(i18n._(PAYMENT_TYPE_MESSAGES.GIG_CONTRACT)).toBe('гіг-контракт')
    expect(i18n._(PAYMENT_TYPE_MESSAGES.USDT)).toBe('USDT')
    await loadCatalog('en')
    expect(i18n._(PAYMENT_TYPE_MESSAGES.FOP)).toBe('FOP')
    expect(i18n._(PAYMENT_TYPE_MESSAGES.GIG_CONTRACT)).toBe('gig contract')
    expect(i18n._(PAYMENT_TYPE_MESSAGES.USDT)).toBe('USDT')
  })
})

describe('projectStatusTabsFor (design spec §2 table)', () => {
  it('ADMIN gets all four tabs, SENIOR active + pending', () => {
    expect(projectStatusTabsFor('ADMIN')).toEqual(['ACTIVE', 'PENDING', 'REJECTED', 'ARCHIVED'])
    expect(projectStatusTabsFor('SENIOR')).toEqual(['ACTIVE', 'PENDING'])
  })

  // #1615 g3 (owner 2026-12-10): a MANAGER opens his archived projects read-only.
  it('MANAGER gets active + archived', () => {
    expect(projectStatusTabsFor('MANAGER')).toEqual(['ACTIVE', 'ARCHIVED'])
  })

  it.each(['HR', 'JUNIOR', 'DROP', undefined] as const)(
    '%s gets the active list only (no tab bar)',
    (role) => {
      expect(projectStatusTabsFor(role)).toEqual(['ACTIVE'])
    },
  )
})
