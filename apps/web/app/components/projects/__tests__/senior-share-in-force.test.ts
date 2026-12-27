import { describe, expect, it } from 'vitest'
import { seniorShareInForce } from '../senior-share-in-force'

const project = {
  seniorSharePercentOverride: 30,
  seniorSharePercentDefault: 26,
  effectiveSeniorSharePercent: 35,
  effectiveSeniorShareSource: 'TEAM',
} as const

describe('seniorShareInForce', () => {
  it('takes the percent and the source from the API, over the stored override and default', () => {
    expect(seniorShareInForce(project)).toEqual({ percent: 35, source: 'TEAM' })
  })

  it('keeps 0% of a manager-owned project and claims no source for it', () => {
    expect(
      seniorShareInForce({
        ...project,
        effectiveSeniorSharePercent: 0,
        effectiveSeniorShareSource: null,
      }),
    ).toEqual({ percent: 0, source: null })
  })

  it('a percent the API could not work out is unknown, but for an own share', () => {
    const failed = {
      ...project,
      effectiveSeniorSharePercent: null,
      effectiveSeniorShareSource: null,
    }
    expect(seniorShareInForce(failed)).toEqual({ percent: 30, source: null })
    expect(seniorShareInForce({ ...failed, seniorSharePercentOverride: 0 })).toEqual({
      percent: 0,
      source: null,
    })
    expect(seniorShareInForce({ ...failed, seniorSharePercentOverride: null })).toEqual({
      percent: null,
      source: null,
    })
  })

  it('an answer without the resolved fields: override, then default, then 40', () => {
    const { seniorSharePercentDefault } = project
    expect(
      seniorShareInForce({ seniorSharePercentOverride: 0, seniorSharePercentDefault }),
    ).toEqual({ percent: 0, source: 'PROJECT' })
    expect(
      seniorShareInForce({ seniorSharePercentOverride: null, seniorSharePercentDefault }),
    ).toEqual({ percent: 26, source: 'USER_DEFAULT' })
  })
})
