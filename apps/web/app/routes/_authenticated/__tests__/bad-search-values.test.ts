/**
 * A typed or cut link can carry any search value. The router runs `validateSearch` on it, and a
 * throw there replaces the whole page with the error screen, so a bad value has to be dropped.
 */
import { describe, expect, it } from 'vitest'
import { Route as documents } from '../documents'
import { Route as finance } from '../finance/index'
import { Route as interviews } from '../interviews/index'
import { Route as onboarding } from '../onboarding/index'
import { Route as projects } from '../projects/index'
import { Route as team } from '../team/route'
import { Route as users } from '../users/index'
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

  // The router puts the raw search under the checked one, so a dropped key has to be there, empty.
  it.each([
    ['/finance', finance, 'status', ['x', 'pending', 1, true], ['PENDING', 'PENDING_CASH_CONFIRM']],
    ['/interviews', interviews, 'seniorId', [1, 'abc', 'ALL', ID.slice(0, -1)], [ID, 'all']],
    ['/onboarding', onboarding, 'step', ['NOPE'], ['tos', 'contract']],
    ['/projects', projects, 'status', ['NOPE'], ['ARCHIVED']],
    ['/projects', projects, 'archived', ['NOPE', 'true', 1, 0, null], [true, false]],
    ['/vacancies/$vacancyId', vacancy, 'tab', ['NOPE'], ['applications', 'details']],
  ])('%s %#', (_, route, key, bad, good) => {
    for (const value of bad) {
      expect(read(route, { [key]: value })).toStrictEqual({ [key]: undefined })
    }
    for (const value of good) expect(read(route, { [key]: value })).toStrictEqual({ [key]: value })
    expect(read(route, {})).toStrictEqual({})
  })

  // These two read the checked search once more on the page, so a dropped key may be absent.
  it.each([
    ['/team', team, 'status', ['NOPE', 1], { status: 'archived' }],
    ['/team', team, 'sort', ['NOPE', 1], { sort: 'members' }],
    ['/team', team, 'archived', ['NOPE', 1, 0, null, false], { status: 'archived' }],
    ['/users', users, 'status', ['NOPE', 1], { status: 'all' }],
    ['/users', users, 'role', ['NOPE', 1], { role: 'HR' }],
    ['/users', users, 'sort', ['NOPE', 1], { sort: '-added' }],
    ['/users', users, 'archived', ['NOPE', 1, 0, null, false], { status: 'archived' }],
  ])('%s %#', (_, route, key, bad, good) => {
    for (const value of bad) {
      expect(read(route, { q: 'ann', [key]: value })).toStrictEqual({ q: 'ann' })
    }
    expect(read(route, good)).toStrictEqual(good)
  })

  it.each([
    ['/team', team],
    ['/users', users],
  ])('%s: an old archive link opens the archive', (_, route) => {
    expect(read(route, { archived: true })).toStrictEqual({ status: 'archived' })
  })
})
