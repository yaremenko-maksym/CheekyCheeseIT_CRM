import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { CreateResult } from '../CreateResult'
import { buildUserDialogDefaults } from '../form-defaults'
import type { UserFormValue } from '../requests'

const TEAMS = [
  { id: 't1', name: 'Захід' },
  { id: 't2', name: 'Схід' },
]

const CREATED = { id: 'u-9', salaryUsd: 1000, seniorSharePercent: 26 }

function show(
  over: Partial<UserFormValue>,
  teams: typeof TEAMS | undefined = TEAMS,
  created = CREATED,
) {
  const value = {
    ...buildUserDialogDefaults(null, { hrOnly: false }),
    displayName: 'Дарина Ярошенко',
    email: 'daryna@example.com',
    monthlySalary: '1000',
    ...over,
  }
  render(<CreateResult value={value} created={created} teams={teams} noTemplate={false} />, {
    wrapper: I18nTestProvider,
  })
  return screen
    .getAllByRole('term')
    .map((term) => [
      term.textContent,
      term.nextElementSibling?.textContent?.replace(/\s/g, ' ') ?? null,
    ])
}

beforeEach(() => loadCatalog('uk'))

describe('CreateResult', () => {
  it('a JUNIOR: who, his salary and that he has no contract yet', () => {
    const rows = show({})
    expect(rows.map(([label]) => label)).toEqual([
      'Ім’я',
      'Роль',
      'Email',
      'Місячна зарплата',
      'Контракт',
    ])
    expect(rows[0]?.[1]).toBe('Дарина Ярошенко')
    expect(rows[1]?.[1]).toBe('Джуніор')
    expect(rows[2]?.[1]).toBe('daryna@example.com')
    expect(rows[3]?.[1]).toMatch(/1 ?000/)
    expect(rows[4]?.[1]).toBe('Не додано')
  })

  it('a salary in another currency stands with the USD amount that was saved', () => {
    const over = { monthlySalary: '48000', salaryCurrency: 'UAH' } as const
    const salary = show(over, TEAMS, { ...CREATED, salaryUsd: 1156.63 })[3]?.[1]
    expect(salary).toMatch(/48 ?000.*\(.*1 ?156[.,]63.*\)/)
  })

  it('takes the focus, but not from Tab', () => {
    show({})
    const heading = screen.getByRole('heading', { name: 'Користувача створено' })
    expect(heading).toHaveFocus()
    expect(heading).toHaveAttribute('tabindex', '-1')
  })

  it('a long email breaks before «@» only', () => {
    show({})
    expect(screen.getByText(/daryna/).innerHTML).toBe('daryna<wbr>@example.com')
  })

  it('a SENIOR: his share, and the drop team he joined', () => {
    const joined = { role: 'SENIOR', teamMode: 'JOIN_DROP_TEAM', dropTeamId: 't2' } as const
    // The share in force, not the one in the form: a changed one waits for the senior.
    expect(show({ ...joined, seniorSharePercent: 50 }).slice(3, 5)).toEqual([
      ['Частка', '26%'],
      ['Команда дропа', 'Схід'],
    ])
  })

  it.each([
    ['a team of his own', { role: 'SENIOR', teamMode: 'CREATE_NEW', dropTeamId: 't2' }, TEAMS],
    ['another role', { role: 'JUNIOR', teamMode: 'JOIN_DROP_TEAM', dropTeamId: 't2' }, TEAMS],
    ['no list', { role: 'SENIOR', teamMode: 'JOIN_DROP_TEAM', dropTeamId: 't2' }, undefined],
  ])('no drop team: %s', (_, over, teams) => {
    if (teams) show(over as Partial<UserFormValue>, teams)
    else {
      const value = {
        ...buildUserDialogDefaults(null, { hrOnly: false }),
        ...(over as Partial<UserFormValue>),
      }
      render(
        <CreateResult value={value} created={CREATED} teams={undefined} noTemplate={false} />,
        { wrapper: I18nTestProvider },
      )
    }
    expect(screen.queryByText('Команда дропа')).toBeNull()
  })
})
