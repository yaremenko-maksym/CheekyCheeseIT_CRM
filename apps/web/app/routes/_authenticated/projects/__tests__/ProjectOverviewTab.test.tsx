import { render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectDetailDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { ProjectOverviewTab, type ProjectOverviewTabProps } from '../ProjectOverviewTab'
import { detail } from './project-fixture'

vi.mock('@/components/projects/ProjectLegendSection', () => ({
  ProjectLegendSection: (props: object) => (
    <div data-testid="legend-section">{JSON.stringify(props)}</div>
  ),
}))
vi.mock('@/components/projects/ProjectCredentialsSection', () => ({
  ProjectCredentialsSection: (props: object) => (
    <div data-testid="credentials-section">{JSON.stringify(props)}</div>
  ),
}))
vi.mock('../components/ProjectShares', () => ({
  ProjectShareInfo: ({ canCancelPendingShare, viewerId }: Record<string, unknown>) => (
    <i>{`senior ${String(canCancelPendingShare)} ${String(viewerId)}`}</i>
  ),
  ProjectDropShareInfo: () => <i>drop share</i>,
}))

beforeEach(() => loadCatalog('uk'))

function setup(over: Partial<ProjectDetailDto> = {}, props: Partial<ProjectOverviewTabProps> = {}) {
  render(
    <ProjectOverviewTab
      project={detail(over)}
      viewerId="viewer-1"
      viewerRole="ADMIN"
      canSeeProjectFinance
      canEditOverride
      canAccessLegend
      canManageCredentials
      {...props}
    />,
    { wrapper: I18nTestProvider },
  )
}

/** Label and value of every row of a section. */
const rows = (testId: string) =>
  within(screen.getByTestId(testId))
    .getAllByTestId('project-info-row')
    .map((row) =>
      [within(row).getByRole('term'), within(row).getByRole('definition')].map((c) =>
        c.textContent.replace(/\s/g, ' '),
      ),
    )

describe('ProjectOverviewTab: the facts', () => {
  it('every field filled in', () => {
    setup({
      companyName: 'Acme',
      rate: 2400,
      currency: 'EUR',
      paymentType: 'GIG_CONTRACT',
      startDate: '2026-03-15T23:30:00.000Z',
      archivedAt: '2026-05-01T23:30:00.000Z',
      domain: 'FinTech',
      techStack: 'React',
      teamSize: '7',
      benefits: 'Insurance',
      salaryReview: 'Yearly',
      corpTech: 'Laptop',
    })
    expect(rows('project-details')).toEqual([
      ['Компанія', 'Acme'],
      ['Ставка', '2 400 EUR'],
      ['Тип оплати', 'гіг-контракт'],
      ['Старт', '15.03.2026'],
      ['В архіві з', '01.05.2026'],
      ['Домен', 'FinTech'],
      ['Стек технологій', 'React'],
      ['Склад команди', '7'],
      ['Бенефіти', 'Insurance'],
      ['Перегляд зарплати', 'Yearly'],
      ['Корпоративна техніка', 'Laptop'],
    ])
  })

  it('an empty field is said in words; a live project has no archive date', () => {
    setup()
    const facts = rows('project-details')
    expect(facts.map(([label]) => label)).not.toContain('В архіві з')
    expect(facts.filter(([, value]) => value === 'Не вказано')).toHaveLength(6)
    expect(screen.getByTestId('project-notes')).toHaveTextContent('Не вказано')
  })

  it.each([
    [{ rate: null }, 'rate'],
    [{ currency: null }, 'currency'],
  ])('a hidden %j leaves no row for it', (over) => {
    setup(over)
    expect(rows('project-details').map(([label]) => label)).not.toContain('Ставка')
  })

  it('a JUNIOR gets no payment type row, even if a value came', () => {
    setup({ paymentType: 'FOP' }, { viewerRole: 'JUNIOR' })
    expect(rows('project-details').map(([label]) => label)).not.toContain('Тип оплати')
  })

  it('notes keep their text; blank notes are no notes', () => {
    setup({ notesGeneral: ' First\nSecond ' })
    expect(screen.getByTestId('project-notes-text').textContent).toBe('First\nSecond')
  })

  it('blank notes', () => {
    setup({ notesGeneral: '  ' })
    expect(screen.queryByTestId('project-notes-text')).toBeNull()
  })
})

describe('ProjectOverviewTab: what depends on the viewer', () => {
  it('the shares: the drop’s only on a project with a drop', () => {
    setup({ dropId: 'drop-1' })
    expect(rows('project-shares')).toEqual([
      ['Частка сеньйора', 'senior true viewer-1'],
      ['Частка дропа', 'drop share'],
    ])
  })

  it('without a drop there is one share', () => {
    setup({}, { canEditOverride: false })
    expect(rows('project-shares')).toEqual([['Частка сеньйора', 'senior false viewer-1']])
  })

  it('no shares without the right to finance', () => {
    setup({ dropId: 'drop-1' }, { canSeeProjectFinance: false })
    expect(screen.queryByTestId('project-shares')).toBeNull()
  })

  it('hands the rights on to the legend and the passwords', () => {
    setup()
    expect(screen.getByTestId('legend-section')).toHaveTextContent(
      '{"projectId":"p-1","canAccess":true}',
    )
    expect(screen.getByTestId('credentials-section')).toHaveTextContent(
      '{"projectId":"p-1","canEdit":true}',
    )
  })

  it('and withholds them', () => {
    setup({}, { canAccessLegend: false, canManageCredentials: false })
    expect(screen.getByTestId('legend-section')).toHaveTextContent('"canAccess":false')
    expect(screen.queryByTestId('credentials-section')).toBeNull()
  })
})
