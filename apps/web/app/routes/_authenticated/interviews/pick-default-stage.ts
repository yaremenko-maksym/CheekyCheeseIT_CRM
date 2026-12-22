import type { InterviewDto, InterviewStage } from '@crm/shared'
import { ACTIVE_STAGES } from './constants'

/** The stage the phone opens on: the first active stage with a card, else the first active stage. */
export function pickDefaultStage(
  byStage: Record<InterviewStage, readonly InterviewDto[]>,
): InterviewStage {
  return ACTIVE_STAGES.find((stage) => byStage[stage].length > 0) ?? 'SUBMITTED'
}
