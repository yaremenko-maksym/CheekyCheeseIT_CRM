/**
 * role-select.locale.test.tsx — task-i18n-stage3a (Task 1), Step 1.
 *
 * `useRoleLabel(role)` is the canon for JSX role labels — it resolves
 * `ROLE_LABEL_MESSAGES[role]` against the ACTIVE catalog, so switching
 * locale changes what it returns without a remount. task-i18n-stage3b-pr3
 * (Step 3): the legacy `ROLE_LABELS: Record<Role, string>` export this
 * replaced has been removed — see "Опасность: удаление легаси" in the plan.
 *
 * Catalog access is through `loadCatalog`/`I18nTestProvider` (SPEC-H-1) —
 * the ONLY working path; `@crm/shared/i18n/locales/...` does not resolve.
 */
import { describe, expect, it, vi } from 'vitest'
import { render, renderHook, screen } from '@testing-library/react'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { useRoleLabel, RoleSelect, ROLE_LABEL_MESSAGES, ROLE_BADGE_VARIANT } from '../role-select'

describe('useRoleLabel', () => {
  it('translates ADMIN per active locale', async () => {
    await loadCatalog('uk')
    const { result: uk } = renderHook(() => useRoleLabel('ADMIN'), { wrapper: I18nTestProvider })
    expect(uk.current).toBe('Адміністратор')
    await loadCatalog('en')
    const { result: en } = renderHook(() => useRoleLabel('ADMIN'), { wrapper: I18nTestProvider })
    expect(en.current).toBe('Admin')
  })

  // MUT-1 (fix-round 2): only ADMIN was ever exercised — JUNIOR's own
  // `msg\`...\`` entry in `ROLE_LABEL_MESSAGES` could be mutated to empty
  // with no test noticing.
  it('translates JUNIOR per active locale; the retired ACCOUNTANT role has no entry (PR 1d)', async () => {
    await loadCatalog('uk')
    const { result: junior } = renderHook(() => useRoleLabel('JUNIOR'), {
      wrapper: I18nTestProvider,
    })
    expect(junior.current).toBe('Джуніор')
    expect(Object.keys(ROLE_LABEL_MESSAGES)).toEqual([
      'ADMIN',
      'SENIOR',
      'JUNIOR',
      'HR',
      'DROP',
      'MANAGER',
    ])
  })

  it('translates MANAGER per active locale (manager-role plan PR 2)', async () => {
    await loadCatalog('uk')
    const { result: uk } = renderHook(() => useRoleLabel('MANAGER'), { wrapper: I18nTestProvider })
    expect(uk.current).toBe('Менеджер')
    await loadCatalog('en')
    const { result: en } = renderHook(() => useRoleLabel('MANAGER'), { wrapper: I18nTestProvider })
    expect(en.current).toBe('Manager')
  })
})

// task-i18n-stage3b-pr3, Step 1: PR3 migrates the last two consumers
// (`UserDialog.tsx`, `components/users/constants.ts`) and drops both legacy
// exports — see the plan's "Опасность: удаление легаси".
describe('legacy ROLE_LABELS exports are gone (wave b, PR3)', () => {
  it('role-select no longer exports ROLE_LABELS', async () => {
    expect('ROLE_LABELS' in (await import('../role-select'))).toBe(false)
  })
  it('components/users/constants no longer exports ROLE_LABELS', async () => {
    expect('ROLE_LABELS' in (await import('@/components/users/constants'))).toBe(false)
  })
})

// MUT-1 (fix-round 2): `RoleSelect`/`RoleLabel` themselves had ZERO render
// tests before this round — only the standalone `useRoleLabel` hook was
// exercised.
describe('RoleSelect', () => {
  it('defaults the trigger aria-label to "Роль" when no ariaLabel prop is given', async () => {
    await loadCatalog('uk')
    render(<RoleSelect value="SENIOR" onChange={vi.fn()} />, { wrapper: I18nTestProvider })
    expect(screen.getByRole('combobox', { name: 'Роль' })).toBeInTheDocument()
  })

  it('uses a caller-supplied ariaLabel instead of the default', async () => {
    await loadCatalog('uk')
    render(<RoleSelect value="SENIOR" onChange={vi.fn()} ariaLabel="Роль співробітника" />, {
      wrapper: I18nTestProvider,
    })
    expect(screen.getByRole('combobox', { name: 'Роль співробітника' })).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Роль' })).not.toBeInTheDocument()
  })

  it('renders the current value’s translated label inside the trigger badge (RoleLabel)', async () => {
    await loadCatalog('uk')
    render(<RoleSelect value="JUNIOR" onChange={vi.fn()} />, { wrapper: I18nTestProvider })
    expect(screen.getByText('Джуніор')).toBeInTheDocument()
  })
})

describe('ROLE_BADGE_VARIANT (manager-role plan PR 2)', () => {
  it('MANAGER uses the outline badge until a design task picks his colour', () => {
    expect(ROLE_BADGE_VARIANT.MANAGER).toBe('outline')
  })

  // QA-L-2: MANAGER gets the shared `outline` placeholder badge. The picker's DROP badge
  // (`accountant`) differs from the users list (`drop`); that divergence is pre-existing and kept.
  it('pins the picker badge per role; MANAGER is the outline placeholder', () => {
    expect(ROLE_BADGE_VARIANT).toEqual({
      ADMIN: 'admin',
      SENIOR: 'senior',
      JUNIOR: 'junior',
      HR: 'hr',
      DROP: 'accountant',
      MANAGER: 'outline',
    })
  })
})
