import { describe, expect, it } from 'vitest'
import { i18n } from '@lingui/core'
import { loadCatalog } from '@/test/i18n'
import {
  activeJuniors,
  listedSeniorShare,
  owesDecision,
  PROJECT_SORT_MESSAGES,
  PROJECT_SORTS,
  projectRate,
  projectsOfView,
  searchProjects,
  showsDrop,
  sortProjects,
} from '../projects-list'
import { member, project } from './project-fixture'

const ids = (list: { id: string }[]) => list.map((p) => p.id)

describe('sortProjects', () => {
  const list = [
    project('Beta', { rate: 200, startDate: '2026-03-01T00:00:00.000Z' }),
    project('Gamma', { rate: null, startDate: '2026-01-01T00:00:00.000Z' }),
    project('Alpha', { rate: 1000, startDate: '2026-02-01T00:00:00.000Z' }),
  ]

  it.each([
    ['companyName:asc', ['Alpha', 'Beta', 'Gamma']],
    ['companyName:desc', ['Gamma', 'Beta', 'Alpha']],
    // Numbers, not text (200 before 1000); a masked rate counts as nothing.
    ['rate:asc', ['Gamma', 'Beta', 'Alpha']],
    ['rate:desc', ['Alpha', 'Beta', 'Gamma']],
    ['startDate:asc', ['Gamma', 'Alpha', 'Beta']],
    ['startDate:desc', ['Beta', 'Alpha', 'Gamma']],
  ] as const)('%s', (sort, order) => {
    expect(ids(sortProjects(list, sort))).toEqual(order)
  })

  it('keeps the given order between equals and leaves the source alone', () => {
    const same = [project('B', { rate: 5 }), project('A', { rate: 5 })]
    expect(ids(sortProjects(same, 'rate:desc'))).toEqual(['B', 'A'])
    expect(ids(sortProjects(same, 'rate:asc'))).toEqual(['B', 'A'])
    sortProjects(list, 'companyName:asc')
    expect(ids(list)).toEqual(['Beta', 'Gamma', 'Alpha'])
  })

  it('offers every field in both directions, each with its own words', async () => {
    await loadCatalog('uk')
    expect(PROJECT_SORTS.map((s) => i18n._(PROJECT_SORT_MESSAGES[s]))).toEqual([
      'За компанією',
      'За компанією, від Я до А',
      'За ставкою, від меншої',
      'За ставкою, від більшої',
      'За стартом, від давніших',
      'За стартом, від нових',
    ])
  })
})

describe('projectsOfView', () => {
  const archivedAt = '2026-04-01T00:00:00.000Z'
  const list = [
    project('active'),
    project('draft', { status: 'DRAFT' }),
    project('rejected', { status: 'REJECTED' }),
    project('archived', { archivedAt }),
  ]
  it.each([
    ['ACTIVE', ['active']],
    ['PENDING', ['draft']],
    ['REJECTED', ['rejected']],
    // The archive is an answer of its own and is shown as it came.
    ['ARCHIVED', ['active', 'draft', 'rejected', 'archived']],
  ] as const)('%s', (view, shown) => {
    expect(ids(projectsOfView(list, view))).toEqual(shown)
  })
})

describe('searchProjects', () => {
  const masked = project('Delta', { seniorName: null, techStack: null })
  const list = [project('Alpha', { techStack: 'Rust' }), masked]
  it('passes over masked fields and keeps a space inside the text', () => {
    expect(ids(searchProjects(list, 'RUST'))).toEqual(['Alpha'])
    expect(ids(searchProjects(list, 'null'))).toEqual([])
    expect(ids(searchProjects(list, 'alpha app'))).toEqual(['Alpha'])
    expect(ids(searchProjects(list, 'alphaapp'))).toEqual([])
    expect(searchProjects(list, ' ')).toBe(list)
  })
})

describe('projectRate', () => {
  it('groups thousands and never breaks before the currency', () => {
    expect(projectRate({ rate: 3200, currency: 'USD' }, 'uk')).toBe('3\u00a0200\u00a0USD')
    expect(projectRate({ rate: 3200, currency: 'EUR' }, 'en')).toBe('3,200\u00a0EUR')
  })
  it('says nothing where the API masks it, and 0 is an amount', () => {
    expect(projectRate({ rate: null, currency: null }, 'uk')).toBeNull()
    expect(projectRate({ rate: 0, currency: 'USD' }, 'uk')).toBe('0\u00a0USD')
    expect(projectRate({ rate: 7, currency: null }, 'uk')).toBe('7')
  })
})

it('activeJuniors: juniors who are still on the project', () => {
  const now = member('Now')
  const members = [
    member('Gone', { leftAt: '2026-02-01T00:00:00.000Z' }),
    member('Hr', { role: 'HR' }),
    now,
  ]
  expect(activeJuniors(project('Alpha', { members }))).toEqual([now])
})

describe('owesDecision', () => {
  const both = { status: 'DRAFT', seniorId: 's', dropId: 'd' } as const
  it.each([
    ['the senior', project('A', both), 's', true],
    ['the drop', project('A', both), 'd', true],
    ['anyone else', project('A', both), 'x', false],
    ['no viewer', project('A', { ...both, seniorId: null, dropId: null }), undefined, false],
    ['a senior who confirmed', project('A', { ...both, seniorApprovalPending: false }), 's', false],
    ['a drop who confirmed', project('A', { ...both, dropApprovalPending: false }), 'd', false],
    [
      'the drop after the senior',
      project('A', { ...both, seniorApprovalPending: false }),
      'd',
      true,
    ],
    ['an active project', project('A', { ...both, status: 'ACTIVE' }), 's', false],
    ['an archived draft', project('A', { ...both, archivedAt: '2026-01-02' }), 's', false],
  ] as const)('%s', (_who, p, viewer, owes) => {
    expect(owesDecision(p, viewer)).toBe(owes)
  })
})

describe('what only some roles see in a row', () => {
  it('the share in force: the senior alone, as the API resolved it', () => {
    const p = project('A', { effectiveSeniorSharePercent: 33, effectiveSeniorShareSource: 'TEAM' })
    expect(listedSeniorShare(p, 'SENIOR')).toBe(33)
    expect(listedSeniorShare(project('A', { seniorSharePercentOverride: 31 }), 'SENIOR')).toBe(31)
    for (const role of ['ADMIN', 'MANAGER', 'HR', 'JUNIOR', 'DROP', undefined] as const) {
      expect(listedSeniorShare(p, role)).toBeUndefined()
    }
  })

  it('a share the API could not work out is unknown, not left out', () => {
    const p = project('A', { effectiveSeniorSharePercent: null, effectiveSeniorShareSource: null })
    expect(listedSeniorShare(p, 'SENIOR')).toBeNull()
    expect(listedSeniorShare(p, 'ADMIN')).toBeUndefined()
  })

  it('that a drop stands behind the project: ADMIN and HR alone', () => {
    const p = project('A', { dropId: 'd' })
    expect(showsDrop(p, 'ADMIN')).toBe(true)
    expect(showsDrop(p, 'HR')).toBe(true)
    for (const role of ['SENIOR', 'MANAGER', 'JUNIOR', 'DROP', undefined] as const) {
      expect(showsDrop(p, role)).toBe(false)
    }
    expect(showsDrop(project('A'), 'ADMIN')).toBe(false)
  })
})
