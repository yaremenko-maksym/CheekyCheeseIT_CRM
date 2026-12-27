/**
 * A typed or cut link can carry any search value. The router runs `validateSearch` on it, and a
 * throw there replaces the whole page with the error screen, so a bad value has to be dropped.
 */
import { describe, expect, it } from 'vitest'
import { Route as documents } from '../documents'
import { Route as interviews } from '../interviews/index'
import { Route as onboarding } from '../onboarding/index'
import { Route as projects } from '../projects/index'
import { Route as team } from '../team/index'
import { Route as vacancy } from '../vacancies/$vacancyId'

const ID = '11111111-2222-4333-8444-555555555555'

type Search = Record<string, unknown>

function read(route: { options: { validateSearch?: unknown } }, search: Search): unknown {
  const validate = route.options.validateSearch as
    ((value: Search) => unknown) | { parse: (value: Search) => unknown }
  return typeof validate === 'function' ? validate(search) : validate.parse(search)
}

describe('a bad search value is dropped, the good ones stay', () => {
  it.each([
    ['openTx', 'not-a-uuid', { openDocId: ID, category: 'INVOICE', view: 'grid' }],
    ['openDocId', 'not-a-uuid', { openTx: ID, category: 'INVOICE', view: 'grid' }],
    ['category', 'NOPE', { openDocId: ID, openTx: ID, view: 'list' }],
    ['view', 'NOPE', { openDocId: ID, openTx: ID, category: 'SCAN' }],
  ])('/documents: %s', (key, bad, good) => {
    expect(read(documents, { ...good, [key]: bad })).toEqual(good)
  })

  it.each([
    ['/interviews', interviews, { seniorId: 1 }, { seniorId: ID }],
    ['/onboarding', onboarding, { step: 'NOPE' }, { step: 'tos' }],
    ['/onboarding', onboarding, { step: 'NOPE' }, { step: 'contract' }],
    ['/projects', projects, { status: 'NOPE' }, { status: 'ARCHIVED' }],
    ['/team', team, { archived: 'NOPE' }, { archived: true }],
    ['/vacancies/$vacancyId', vacancy, { tab: 'NOPE' }, { tab: 'applications' }],
    ['/vacancies/$vacancyId', vacancy, { tab: 'NOPE' }, { tab: 'details' }],
  ])('%s', (_, route, bad, good) => {
    expect(read(route, bad)).toEqual({})
    expect(read(route, good)).toEqual(good)
  })
})
