import { beforeAll, describe, expect, it } from 'vitest'
import { i18n } from '@lingui/core'
import type { ProjectDetailDto, UpdateProjectDto } from '@crm/shared'
import { loadCatalog } from '@/test/i18n'
import { moneyChanges } from '../project-money-changes'
import { detail } from './project-fixture'

beforeAll(async () => {
  await loadCatalog('uk')
})

const lines = (request: UpdateProjectDto, project: Partial<ProjectDetailDto> = {}) =>
  moneyChanges(request, detail({ rate: 2400, currency: 'USD', ...project }), i18n, 'uk').map(
    ({ key, label, was, becomes }) =>
      `${key} | ${label} | ${was} | ${becomes}`.replace(/\u00a0|\u202f/g, ' '),
  )

describe('moneyChanges', () => {
  it('a save without money asks nothing', () => {
    expect(lines({ name: 'New', techStack: null })).toEqual([])
  })

  it('a rate names both currencies: a new currency alone is a new rate', () => {
    expect(lines({ rate: 2700, currency: 'USD' })).toEqual([
      'rate | Ставка | 2 400 USD | 2 700 USD',
    ])
    expect(lines({ rate: 2400, currency: 'EUR' })).toEqual([
      'rate | Ставка | 2 400 USD | 2 400 EUR',
    ])
  })

  it('a project without a rate says so', () => {
    expect(lines({ rate: 100, currency: 'USD' }, { rate: null })).toEqual([
      'rate | Ставка | Не вказано | 100 USD',
    ])
  })

  it('a share is compared with the one in force, wherever that comes from', () => {
    expect(
      lines(
        { seniorSharePercentOverride: 0, dropSharePercentOverride: 7 },
        {
          effectiveSeniorSharePercent: 33,
          effectiveSeniorShareSource: 'TEAM',
          effectiveDropSharePercent: 5,
        },
      ),
    ).toEqual(['senior-share | Частка сеньйора | 33% | 0%', 'drop-share | Частка дропа | 5% | 7%'])
  })

  it.each([
    ['uk', '35%, частка команди | 35%, частка проєкту'],
    ['en', '35%, team share | 35%, project share'],
  ] as const)('an own share equal to the one of the team names both (%s)', async (locale, text) => {
    await loadCatalog(locale)
    const team = { effectiveSeniorSharePercent: 35, effectiveSeniorShareSource: 'TEAM' as const }
    const [line] = lines({ seniorSharePercentOverride: 35 }, team)
    const [other] = lines({ seniorSharePercentOverride: 36 }, team)
    const [own] = lines(
      { seniorSharePercentOverride: 35 },
      { effectiveSeniorSharePercent: 35, effectiveSeniorShareSource: 'PROJECT' },
    )
    await loadCatalog('uk')
    expect(line).toContain(text)
    expect(other).toContain('| 35% | 36%')
    expect(own).toContain('| 35% | 35%')
  })

  it('no share in the request is no line', () => {
    expect(lines({ seniorSharePercentOverride: undefined })).toEqual([])
  })

  it('a removed project share says what applies then, without a number the page cannot know', () => {
    expect(
      lines(
        { seniorSharePercentOverride: null, dropSharePercentOverride: null },
        {
          seniorSharePercentOverride: 30,
          seniorSharePercentDefault: 40,
          effectiveSeniorSharePercent: 30,
          effectiveSeniorShareSource: 'PROJECT',
          effectiveDropSharePercent: 9,
          dropSharePercentDefault: 7,
        },
      ),
    ).toEqual([
      'senior-share | Частка сеньйора | 30% | Без частки проєкту: частка команди, а якщо її немає, 40%',
      // A drop has no team share: here the number is certain.
      'drop-share | Частка дропа | 9% | 7%',
    ])
    expect(lines({ dropSharePercentOverride: null }, { effectiveDropSharePercent: 9 })).toEqual([
      'drop-share | Частка дропа | 9% | 5%',
    ])
  })

  it('a removed project share names the usual one of this senior', () => {
    const [line] = lines(
      { seniorSharePercentOverride: null },
      { seniorSharePercentOverride: 30, seniorSharePercentDefault: 26 },
    )
    expect(line).toContain('26%')
    expect(line).not.toContain('40%')
  })

  it('a present share the server could not work out is not made up', () => {
    const unknown = { effectiveSeniorSharePercent: null, effectiveSeniorShareSource: null }
    expect(lines({ seniorSharePercentOverride: 35 }, unknown)).toEqual([
      'senior-share | Частка сеньйора | Невідомо | 35%',
    ])
    expect(
      lines({ seniorSharePercentOverride: 35 }, { ...unknown, seniorSharePercentOverride: 30 }),
    ).toEqual(['senior-share | Частка сеньйора | 30% | 35%'])
  })
})
