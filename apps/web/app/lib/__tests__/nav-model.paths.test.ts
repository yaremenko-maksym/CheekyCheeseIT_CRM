import { beforeEach, describe, expect, it } from 'vitest'
import { i18n } from '@lingui/core'
import { loadCatalog } from '@/test/i18n'
import { NAV_GROUPS, navItemForPath } from '@/lib/nav-model'

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('navItemForPath', () => {
  it.each([
    ['/', 'dashboard'],
    ['/finance', 'finance'],
    ['/finance/tx/42', 'finance'],
    ['/projects/7', 'projects'],
    ['/project', 'project'],
  ])('%s belongs to %s', (path, id) => {
    expect(navItemForPath(path)?.id).toBe(id)
  })

  it.each(['/elsewhere', '/financex', '/x/finance/', '//finance'])(
    '%s belongs to no item (the dashboard matches `/` exactly)',
    (path) => {
      expect(navItemForPath(path)).toBeUndefined()
    },
  )
})

describe('NAV_GROUPS', () => {
  it('names the groups in order', () => {
    expect(NAV_GROUPS.map((g) => i18n._(g.label))).toEqual([
      'Огляд',
      'Гроші',
      'Люди',
      'Робота',
      'Найм',
      'Система',
    ])
  })
})
