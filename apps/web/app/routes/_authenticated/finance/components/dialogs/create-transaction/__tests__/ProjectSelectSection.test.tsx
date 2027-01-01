/**
 * `ProjectSelectSection`: the project picker shows for an EXPENSE only when it is PROJECT-scoped,
 * and the MANAGER empty-project hint shows only for a MANAGER's EXPENSE with no ACTIVE project.
 */
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExpenseScope } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { ProjectSelectSection } from '../ProjectSelectSection'
import type { DialogTxType, ProjectOption } from '../shared'

const DRAFT_ONLY = [{ id: 'p-draft', name: 'Draft Project', seniorId: 's-1', status: 'DRAFT' }]
const ACTIVE = [{ id: 'p-active', name: 'Active Project', seniorId: 's-1', status: 'ACTIVE' }]

beforeEach(async () => {
  await loadCatalog('uk')
})

function renderSection(opts: {
  type: DialogTxType
  expenseScope?: ExpenseScope
  isManager?: boolean
  projects?: ProjectOption[]
}) {
  render(
    <ProjectSelectSection
      type={opts.type}
      projectId=""
      fieldErrors={{}}
      adminProjects={ACTIVE as ProjectOption[]}
      dropProjects={[]}
      myProjects={[]}
      projects={opts.projects ?? (DRAFT_ONLY as ProjectOption[])}
      isManager={opts.isManager ?? false}
      userId="u-1"
      onProjectChange={vi.fn()}
      projectsLoaded
      projectsLoadFailed={false}
      projectsRetrying={false}
      onRetryProjects={vi.fn()}
      archivedLoadFailed={false}
      archivedRetrying={false}
      onRetryArchived={vi.fn()}
      {...(opts.expenseScope ? { expenseScope: opts.expenseScope } : {})}
    />,
    { wrapper: I18nTestProvider },
  )
}

const HINT = 'manager-expense-no-projects-hint'

describe('ProjectSelectSection — project picker', () => {
  it('a GENERAL expense shows no project picker', () => {
    renderSection({ type: 'EXPENSE', expenseScope: 'GENERAL' })
    expect(screen.queryByTestId('create-transaction-project-trigger')).not.toBeInTheDocument()
    expect(screen.queryByText('Проєкт')).not.toBeInTheDocument()
  })

  it('a PROJECT expense shows the project picker', () => {
    renderSection({ type: 'EXPENSE', expenseScope: 'PROJECT' })
    expect(screen.getByTestId('create-transaction-project-trigger')).toBeInTheDocument()
    expect(screen.getByText('Проєкт')).toBeInTheDocument()
  })

  it('a non-EXPENSE type outside the income set ignores a PROJECT scope', () => {
    renderSection({ type: 'SALARY', expenseScope: 'PROJECT' })
    expect(screen.queryByTestId('create-transaction-project-trigger')).not.toBeInTheDocument()
  })
})

describe('ProjectSelectSection — MANAGER empty-project hint', () => {
  it('a MANAGER EXPENSE with no ACTIVE project shows the hint', () => {
    renderSection({ type: 'EXPENSE', isManager: true })
    expect(screen.getByTestId(HINT)).toHaveTextContent(
      'У вас немає активного проєкту, за яким можна внести витрату.',
    )
  })

  it('a MANAGER EXPENSE with an ACTIVE project shows no hint', () => {
    renderSection({ type: 'EXPENSE', isManager: true, projects: ACTIVE as ProjectOption[] })
    expect(screen.queryByTestId(HINT)).not.toBeInTheDocument()
  })

  it('an ADMIN EXPENSE with no ACTIVE project shows no hint', () => {
    renderSection({ type: 'EXPENSE', isManager: false })
    expect(screen.queryByTestId(HINT)).not.toBeInTheDocument()
  })

  it('an ADMIN non-EXPENSE with no ACTIVE project shows no hint', () => {
    renderSection({ type: 'SALARY', isManager: false })
    expect(screen.queryByTestId(HINT)).not.toBeInTheDocument()
  })

  it('a MANAGER ADMIN_INCOME with no ACTIVE project shows no expense hint', () => {
    renderSection({ type: 'ADMIN_INCOME', isManager: true })
    expect(screen.queryByTestId(HINT)).not.toBeInTheDocument()
  })
})
