/** QA-M-40: the move body may carry the hire dialog's values, only with HIRED and nothing extra. */
import { describe, expect, it } from 'vitest'
import { moveInterviewSchema } from './interviews'

const PROJECT = {
  name: 'Client project',
  companyName: 'Client',
  domain: 'Other',
  logoDocumentId: null,
  logoExternalUrl: null,
  rate: 1500,
  currency: 'USD',
  startDate: '2026-12-01T00:00:00.000Z',
}

describe('moveInterviewSchema', () => {
  it('a plain move needs no project', () => {
    expect(moveInterviewSchema.parse({ stage: 'TECH_INTERVIEW', position: 2 })).toEqual({
      stage: 'TECH_INTERVIEW',
      position: 2,
    })
  })

  it('a move to HIRED keeps the project values', () => {
    expect(moveInterviewSchema.parse({ stage: 'HIRED', position: 0, project: PROJECT })).toEqual({
      stage: 'HIRED',
      position: 0,
      project: PROJECT,
    })
  })

  it('a project with any other stage is refused on the project path', () => {
    const r = moveInterviewSchema.safeParse({
      stage: 'OFFER_RECEIVED',
      position: 0,
      project: PROJECT,
    })
    expect(r.success).toBe(false)
    expect(r.error?.issues).toEqual([
      expect.objectContaining({ path: ['project'], message: 'zod.PROJECT_ONLY_WITH_HIRED' }),
    ])
  })

  it('the project is strict: a field beyond the dialog (seniorId) is refused', () => {
    const r = moveInterviewSchema.safeParse({
      stage: 'HIRED',
      position: 0,
      project: { ...PROJECT, seniorId: '00000000-0000-4000-8000-000000000001' },
    })
    expect(r.success).toBe(false)
  })

  it('the project keeps the create limits: rate 0 and both logo sources are refused', () => {
    const bad = [
      { ...PROJECT, rate: 0 },
      {
        ...PROJECT,
        logoDocumentId: '00000000-0000-4000-8000-000000000001',
        logoExternalUrl: 'https://x.example/l.png',
      },
    ]
    for (const project of bad) {
      expect(moveInterviewSchema.safeParse({ stage: 'HIRED', position: 0, project }).success).toBe(
        false,
      )
    }
  })
})
