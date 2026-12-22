import { describe, expect, it } from 'vitest'
import type { InterviewDto, InterviewStage } from '@crm/shared'
import { ALL_STAGES } from '../constants'
import { pickDefaultStage } from '../pick-default-stage'

const CARD = { id: 'x' } as InterviewDto

function byStage(filled: InterviewStage[]): Record<InterviewStage, readonly InterviewDto[]> {
  return Object.fromEntries(
    ALL_STAGES.map((stage): [InterviewStage, readonly InterviewDto[]] => [
      stage,
      filled.includes(stage) ? [CARD] : [],
    ]),
  ) as Record<InterviewStage, readonly InterviewDto[]>
}

describe('pickDefaultStage', () => {
  it('returns the first active stage that has a card, in pipeline order', () => {
    // catches: the phone opening on an empty stage (or on the last non-empty one) while earlier stages hold cards
    expect(pickDefaultStage(byStage(['FINAL_INTERVIEW', 'ENGLISH_CHECK']))).toBe('ENGLISH_CHECK')
  })

  it('falls back to SUBMITTED when no stage has a card', () => {
    // catches: an undefined/terminal default when the board is empty, which leaves no chip checked
    expect(pickDefaultStage(byStage([]))).toBe('SUBMITTED')
  })

  it('ignores terminal stages even when only they hold cards', () => {
    // catches: the phone opening on HIRED / REJECTED / ARCHIVED instead of the live pipeline
    expect(pickDefaultStage(byStage(['HIRED', 'REJECTED', 'ARCHIVED']))).toBe('SUBMITTED')
  })
})
