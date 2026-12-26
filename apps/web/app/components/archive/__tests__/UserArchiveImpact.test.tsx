/**
 * task-i18n-stage3b (Task 2 / PR2), Step 1. `UserArchiveImpact` is the
 * single source of "what archiving this person changes" copy, rendered by
 * `components/archive/ArchiveConfirmDialog` (entityType='user'),
 * `components/users/ArchiveUserConfirmDialog` and
 * `user-profile/admin-actions/ArchiveUserDialog`. Covers all six roles,
 * both locales, and the deferred copy fixes COPY-L-31/L-32.
 */

import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ArchiveImpact } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { UserArchiveImpact, UserArchiveImpactSummary } from '../UserArchiveImpact'

type UserImpact = Extract<ArchiveImpact, { type: 'user' }>
const base = { type: 'user' as const, pendingTransactions: [] }

const cases: Array<[string, UserImpact]> = [
  [
    'archive-warning-senior',
    {
      ...base,
      role: 'SENIOR',
      teamName: 'Alpha',
      projectsCount: 2,
      projectNames: ['P1', 'P2'],
      hrAccountantsOnTeam: 1,
      juniorsAffected: 3,
    },
  ],
  ['archive-warning-senior', { ...base, role: 'DROP', teamName: null, projectsCount: 1 }],
  ['archive-warning-hr', { ...base, role: 'HR', teamsCount: 5 }],
  ['archive-warning-junior', { ...base, role: 'JUNIOR', projectsCount: 2 }],
  ['archive-warning-admin', { ...base, role: 'ADMIN' }],
  ['archive-warning-manager', { ...base, role: 'MANAGER', teamsCount: 2 }],
]

describe('UserArchiveImpact', () => {
  it.each(cases)(
    '%s renders for role, keeps the name testid, no raw enum or jargon',
    async (testId, impact) => {
      for (const locale of ['uk', 'en'] as const) {
        await loadCatalog(locale)
        const { unmount } = render(
          <UserArchiveImpact entityName="Олена Коваль" impact={impact} />,
          {
            wrapper: I18nTestProvider,
          },
        )
        const block = screen.getByTestId(testId)
        expect(screen.getByTestId('archive-confirm-user-name')).toHaveTextContent('Олена Коваль')
        expect(block.textContent).not.toMatch(
          /\b(SENIOR|JUNIOR|DROP|ADMIN|MANAGER)\b|senior\+team|cascade/,
        )
        unmount()
      }
    },
  )

  it('COPY-L-32: uk text never agrees with the person’s gender (no «архівований»/«архівована»)', async () => {
    await loadCatalog('uk')
    for (const [, impact] of cases) {
      const { container, unmount } = render(
        <UserArchiveImpact entityName="Олена" impact={impact} />,
        {
          wrapper: I18nTestProvider,
        },
      )
      expect(container.textContent).not.toMatch(/архівован(ий|а)/)
      unmount()
    }
  })

  it('COPY-L-31: the SENIOR/DROP branch without a team still says it can be restored', async () => {
    await loadCatalog('uk')
    render(<UserArchiveImpact entityName="Олена" impact={cases[1]![1]} />, {
      wrapper: I18nTestProvider,
    })
    expect(screen.getByTestId('archive-warning-senior')).toHaveTextContent(
      'Відновлення можливе: профіль повернеться, але проєкти відновлювати окремо.',
    )
  })

  it('SENIOR/DROP without a team: exact text, distinct from the with-team branch (mutation-gate round)', async () => {
    // Pins the no-team branch byte-for-byte: catches the `projectNames ?? []`
    // ArrayDeclaration default, the `!impact.teamName` guard being forced
    // false/emptied (which would fall through to the WITH-team text even
    // though teamName is null), the `projectsCount ?? 0` LogicalOperator
    // inside the Plural, and the joining `{' '}` between the two <Trans>
    // nodes (a `toHaveTextContent` substring check would miss all of these
    // — only an exact, normalized-whitespace comparison catches them).
    await loadCatalog('uk')
    render(
      <UserArchiveImpact
        entityName="Олена"
        impact={{ ...base, role: 'DROP', teamName: null, projectsCount: 1 }}
      />,
      { wrapper: I18nTestProvider },
    )
    const block = screen.getByTestId('archive-warning-senior')
    const text = (block.textContent ?? '').replace(/\s+/g, ' ').trim()
    expect(text).toBe(
      'В архів піде профіль Олена разом з усіма проєктами (1 проєкт). ' +
        'Вхід у CRM для цього облікового запису буде закрито. ' +
        'Відновлення можливе: профіль повернеться, але проєкти відновлювати окремо.',
    )
  })

  it('SENIOR with a team: exact text, distinct branch, project-names suffix, genitive plurals', async () => {
    await loadCatalog('uk')
    render(
      <UserArchiveImpact
        entityName="Олена"
        impact={{
          ...base,
          role: 'SENIOR',
          teamName: 'Alpha',
          projectsCount: 2,
          projectNames: ['P1', 'P2'],
          hrAccountantsOnTeam: 1,
          juniorsAffected: 3,
        }}
      />,
      { wrapper: I18nTestProvider },
    )
    const block = screen.getByTestId('archive-warning-senior')
    const text = (block.textContent ?? '').replace(/\s+/g, ' ').trim()
    expect(text).toBe(
      'Олена та «Alpha»: це пов’язана пара, архівувати окремо не можна. ' +
        'В архів підуть: профіль сеньйора, команда і всі її проєкти (2 проєкти: P1, P2). ' +
        'Вхід у CRM для цього облікового запису буде закрито. ' +
        'У команді 1 HR, на проєктах: 3 джуніори: їхні профілі залишаються активними, ' +
        'оплату вони отримують як і раніше. ' +
        'HR лишаються у складі команди. ' +
        'Профіль і команду можна відновити з архіву, а проєкти відновлюються окремо.',
    )
  })

  it.each([
    [
      'names every senior the archive detaches',
      'Ігор, Олена',
      'буде закрито. Активних сеньйорів буде від’єднано від команди без архівації: Ігор, Олена. Профіль і команду можна відновити з архіву, а проєкти відновлюються окремо.',
    ],
    [
      'uses the singular for one senior',
      'Ігор',
      'буде закрито. Активного сеньйора буде від’єднано від команди без архівації: Ігор. Профіль і команду можна відновити з архіву, а проєкти відновлюються окремо.',
    ],
    [
      'says nothing about a senior when the team has none',
      null,
      'буде закрито. Профіль і команду можна відновити з архіву, а проєкти відновлюються окремо.',
    ],
  ])('DROP with a team: %s', async (_name, detachedSeniorName, expected) => {
    await loadCatalog('uk')
    render(
      <UserArchiveImpact
        entityName="Олена"
        impact={{
          ...base,
          role: 'DROP',
          teamName: 'Alpha',
          projectsCount: 1,
          detachedSeniorName,
        }}
      />,
      { wrapper: I18nTestProvider },
    )
    const text = (screen.getByTestId('archive-warning-senior').textContent ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(text.endsWith(expected), text).toBe(true)
  })

  it.each([
    ['Ihor', 'The active senior will be unassigned from the team without being archived: Ihor.'],
    [
      'Ihor, Olena',
      'Active seniors will be unassigned from the team without being archived: Ihor, Olena.',
    ],
  ])(
    'DROP with a team, English: agrees with the number of seniors (%s)',
    async (names, expected) => {
      await loadCatalog('en')
      render(
        <UserArchiveImpact
          entityName="Olena"
          impact={{ ...base, role: 'DROP', teamName: 'Alpha', detachedSeniorName: names }}
        />,
        { wrapper: I18nTestProvider },
      )
      expect(screen.getByTestId('archive-warning-senior').textContent).toContain(expected)
    },
  )

  it('SENIOR with a team: singular agreement when total affected HR and juniors is 1', async () => {
    await loadCatalog('uk')
    render(
      <UserArchiveImpact
        entityName="Олена"
        impact={{
          ...base,
          role: 'SENIOR',
          teamName: 'Alpha',
          projectsCount: 1,
          projectNames: ['P1'],
          hrAccountantsOnTeam: 1,
          juniorsAffected: 0,
        }}
      />,
      { wrapper: I18nTestProvider },
    )
    const block = screen.getByTestId('archive-warning-senior')
    const text = (block.textContent ?? '').replace(/\s+/g, ' ').trim()
    expect(text).toContain('профіль залишається активним, оплата надходить як і раніше.')
  })

  it('SENIOR with a team: plural agreement when total affected HR and juniors is 21 (CR-M-1 exact singular only on =1)', async () => {
    await loadCatalog('uk')
    render(
      <UserArchiveImpact
        entityName="Олена"
        impact={{
          ...base,
          role: 'SENIOR',
          teamName: 'Alpha',
          projectsCount: 1,
          projectNames: ['P1'],
          hrAccountantsOnTeam: 1,
          juniorsAffected: 20,
        }}
      />,
      { wrapper: I18nTestProvider },
    )
    const block = screen.getByTestId('archive-warning-senior')
    const text = (block.textContent ?? '').replace(/\s+/g, ' ').trim()
    expect(text).toContain('їхні профілі залишаються активними, оплату вони отримують як і раніше.')
  })

  it('SENIOR with a team: staff impact sentence is omitted when both HR and juniors are 0', async () => {
    await loadCatalog('uk')
    const { rerender } = render(
      <UserArchiveImpact
        entityName="Олена"
        impact={{
          ...base,
          role: 'SENIOR',
          teamName: 'Alpha',
          projectsCount: 2,
          projectNames: ['P1', 'P2'],
          hrAccountantsOnTeam: 0,
          juniorsAffected: 0,
        }}
      />,
      { wrapper: I18nTestProvider },
    )
    const block = screen.getByTestId('archive-warning-senior')
    const text = (block.textContent ?? '').replace(/\s+/g, ' ').trim()
    expect(text).not.toContain('У команді')
    expect(text).not.toContain('оплату вони отримують')
    expect(text).not.toContain('профіль залишається активним')
    expect(text).not.toContain('HR лишаються')
    expect(text).toBe(
      'Олена та «Alpha»: це пов’язана пара, архівувати окремо не можна. ' +
        'В архів підуть: профіль сеньйора, команда і всі її проєкти (2 проєкти: P1, P2). ' +
        'Вхід у CRM для цього облікового запису буде закрито. ' +
        'Профіль і команду можна відновити з архіву, а проєкти відновлюються окремо.',
    )

    // Also covers undefined / omitted fields defaulting to 0
    rerender(
      <UserArchiveImpact
        entityName="Олена"
        impact={{
          ...base,
          role: 'SENIOR',
          teamName: 'Alpha',
          projectsCount: 2,
          projectNames: ['P1', 'P2'],
        }}
      />,
    )
    const textUndefined = (screen.getByTestId('archive-warning-senior').textContent ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    expect(textUndefined).toBe(text)
  })

  it('HR/JUNIOR/ADMIN: each branch is role-unique, not confusable with a neighbour (mutation-gate round)', async () => {
    // mutation-gate survivors: a guard's role literal forced to `''`/its
    // condition forced `false`/its block emptied all fall through to the
    // next `if` or the ADMIN fallback; the JUNIOR guard forced `true`
    // renders JUNIOR text even for ADMIN. A per-role
    // UNIQUE substring, checked on every OTHER role's output too, catches
    // every one of these branch-confusion mutants at once.
    await loadCatalog('uk')
    const rows: Array<[UserImpact, string]> = [
      [{ ...base, role: 'HR', teamsCount: 3 }, '(роль HR)'],
      [{ ...base, role: 'MANAGER', teamsCount: 3 }, '(роль менеджера)'],
      [{ ...base, role: 'JUNIOR', projectsCount: 2 }, 'Самі проєкти залишаться активними'],
      [{ ...base, role: 'ADMIN' }, 'Нічого пов’язаного архівувати не треба'],
    ]
    for (const [impact, unique] of rows) {
      const { container, unmount } = render(
        <UserArchiveImpact entityName="Олена" impact={impact} />,
        { wrapper: I18nTestProvider },
      )
      expect(container.textContent).toContain(unique)
      for (const [, otherUnique] of rows) {
        if (otherUnique === unique) continue
        expect(container.textContent).not.toContain(otherUnique)
      }
      unmount()
    }
  })

  it('HR: exact text, including the joining space and the teamsCount plural value', async () => {
    // mutation-gate survivors: the `{' '}` between "прибрано з" and the
    // <strong>/<Plural> element, the one CLOSING the </strong>, and the
    // `teamsCount ?? 0` LogicalOperator inside the Plural (a `&&` mutant
    // turns a truthy 3 into 0 — "few"/"many" share the SAME uk word
    // "команд", so only the exact NUMBER distinguishes them).
    await loadCatalog('uk')
    render(
      <UserArchiveImpact entityName="Олена" impact={{ ...base, role: 'HR', teamsCount: 3 }} />,
      {
        wrapper: I18nTestProvider,
      },
    )
    const text = (screen.getByTestId('archive-warning-hr').textContent ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    expect(text).toBe(
      'В архів піде профіль Олена; його буде прибрано з 3 команд (роль HR). Самі команди ' +
        'залишаться активними. Вхід у CRM для цього облікового запису буде закрито. ' +
        'Профіль можна відновити з архіву.',
    )
  })

  it('MANAGER: team count and the manager role, never the ADMIN "nothing to archive" text', async () => {
    // Archiving a MANAGER ends his team rows, so the preview names the team count. uk only, like
    // the other exact-text cases: under Stryker the instrumented macro misses the en catalog id.
    await loadCatalog('uk')
    render(
      <UserArchiveImpact entityName="Олена" impact={{ ...base, role: 'MANAGER', teamsCount: 3 }} />,
      { wrapper: I18nTestProvider },
    )
    const text = (screen.getByTestId('archive-warning-manager').textContent ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    expect(text).toBe(
      'В архів піде профіль Олена; його буде прибрано з 3 команд (роль менеджера). Самі команди ' +
        'залишаться активними. Вхід у CRM для цього облікового запису буде закрито. ' +
        'Профіль можна відновити з архіву.',
    )
  })

  it('MANAGER without teams: 0 teams, still the manager branch', async () => {
    await loadCatalog('uk')
    render(<UserArchiveImpact entityName="Олена" impact={{ ...base, role: 'MANAGER' }} />, {
      wrapper: I18nTestProvider,
    })
    const text = screen.getByTestId('archive-warning-manager').textContent ?? ''
    expect(text).toContain('з 0 команд (роль менеджера)')
  })

  it('JUNIOR: exact text, including the joining space before "Профіль можна відновити"', async () => {
    // CI Mutation Gate (@crm/web) survivor round B: the `{' '}` between this
    // branch's own Trans and the trailing restore-sentence Trans was added
    // by round B (COPY-M-3) but never covered by an exact-text assertion —
    // only HR got one in round A, since that branch existed
    // before round B's trailing sentence was added to JUNIOR/ADMIN too.
    await loadCatalog('uk')
    render(
      <UserArchiveImpact
        entityName="Олена"
        impact={{ ...base, role: 'JUNIOR', projectsCount: 2 }}
      />,
      { wrapper: I18nTestProvider },
    )
    const text = (screen.getByTestId('archive-warning-junior').textContent ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    expect(text).toBe(
      'В архів піде профіль Олена; його буде прибрано з 2 активних проєктів. Самі проєкти ' +
        'залишаться активними. Вхід у CRM для цього облікового запису буде закрито. ' +
        'Профіль можна відновити з архіву.',
    )
  })

  it('ADMIN: exact text, including the joining space before "Профіль можна відновити"', async () => {
    // Same CI survivor class as the JUNIOR test above, for the ADMIN branch.
    await loadCatalog('uk')
    render(<UserArchiveImpact entityName="Олена" impact={{ ...base, role: 'ADMIN' }} />, {
      wrapper: I18nTestProvider,
    })
    const text = (screen.getByTestId('archive-warning-admin').textContent ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    expect(text).toBe(
      'В архів піде профіль Олена. Нічого пов’язаного архівувати не треба. ' +
        'Вхід у CRM для цього облікового запису буде закрито. Профіль можна відновити з архіву.',
    )
  })

  it('HR/JUNIOR counts after «з» are genitive in uk (1 команди, 5 команд, 2 активних проєктів)', async () => {
    await loadCatalog('uk')
    const { rerender } = render(
      <UserArchiveImpact entityName="Олена" impact={{ ...base, role: 'HR', teamsCount: 1 }} />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByTestId('archive-warning-hr')).toHaveTextContent('з 1 команди')
    rerender(
      <UserArchiveImpact entityName="Олена" impact={{ ...base, role: 'HR', teamsCount: 5 }} />,
    )
    expect(screen.getByTestId('archive-warning-hr')).toHaveTextContent('з 5 команд')
    rerender(
      <UserArchiveImpact
        entityName="Олена"
        impact={{ ...base, role: 'JUNIOR', projectsCount: 2 }}
      />,
    )
    expect(screen.getByTestId('archive-warning-junior')).toHaveTextContent('з 2 активних проєктів')
  })
})

describe('UserArchiveImpactSummary (users.md §2.1 N2: the line above the phone keyboard)', () => {
  const tx = (id: string) => ({
    id,
    type: 'SALARY' as const,
    salaryMonth: '2026-07',
    txDate: null,
    amount: '500.00',
    currency: 'USD',
  })
  const summaries: Array<[string, UserImpact, string, string]> = [
    [
      'SENIOR with a team and projects',
      {
        ...base,
        role: 'SENIOR',
        teamName: 'Alpha',
        projectsCount: 2,
        pendingTransactions: [tx('a'), tx('b')],
      },
      'Олена, команда «Alpha» і 2 проєкти підуть в архів. 2 незакриті транзакції залишаться й підлягатимуть виплаті.',
      'Олена, the “Alpha” team and 2 projects will be archived. 2 open transactions will remain payable.',
    ],
    [
      'DROP with a team and no project',
      { ...base, role: 'DROP', teamName: 'Alpha', projectsCount: 0 },
      'Олена і команда «Alpha» підуть в архів.',
      'Олена and the “Alpha” team will be archived.',
    ],
    [
      'SENIOR with projects and no team',
      { ...base, role: 'SENIOR', teamName: null, projectsCount: 5 },
      'Олена і 5 проєктів підуть в архів.',
      'Олена and 5 projects will be archived.',
    ],
    [
      'DROP with nothing counted',
      { ...base, role: 'DROP', teamName: null },
      'Профіль Олена піде в архів.',
      'The profile Олена will be archived.',
    ],
    [
      'HR',
      { ...base, role: 'HR', teamsCount: 1, pendingTransactions: [tx('a')] },
      'Профіль Олена піде в архів, його буде прибрано з 1 команди. 1 незакрита транзакція залишиться й підлягатиме виплаті.',
      'The profile Олена will be archived and removed from 1 team. 1 open transaction will remain payable.',
    ],
    [
      'MANAGER',
      { ...base, role: 'MANAGER' },
      'Профіль Олена піде в архів, його буде прибрано з 0 команд.',
      'The profile Олена will be archived and removed from 0 teams.',
    ],
    [
      'JUNIOR',
      { ...base, role: 'JUNIOR', projectsCount: 2 },
      'Профіль Олена піде в архів, його буде прибрано з 2 активних проєктів.',
      'The profile Олена will be archived and removed from 2 active projects.',
    ],
    [
      'ADMIN',
      { ...base, role: 'ADMIN' },
      'Профіль Олена піде в архів.',
      'The profile Олена will be archived.',
    ],
  ]

  it.each(summaries)('%s', async (_name, impact, uk, en) => {
    for (const [locale, text] of [
      ['uk', uk],
      ['en', en],
    ] as const) {
      await loadCatalog(locale)
      const { unmount } = render(<UserArchiveImpactSummary entityName="Олена" impact={impact} />, {
        wrapper: I18nTestProvider,
      })
      expect(screen.getByTestId('archive-impact-summary').textContent).toBe(text)
      unmount()
    }
  })
})
