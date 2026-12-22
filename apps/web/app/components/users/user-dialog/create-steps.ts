import type { FormIssues } from '../form-issues'

export type CreateStep = 1 | 2 | 3

/** The step that asks for a field; everything else is on the last one, «Виплати». */
const STEP_OF_FIELD: Record<string, CreateStep> = {
  displayName: 1,
  email: 1,
  personalEmail: 1,
  locale: 1,
  telegram: 1,
  phone: 1,
  role: 2,
  teamMode: 2,
  dropTeamId: 2,
  hrIds: 2,
  projectId: 2,
  techStack: 2,
  technicalRoles: 2,
}

/** The issues of the steps up to `step`: a later step has not been seen yet. */
export function issuesUpTo(issues: FormIssues, step: CreateStep): FormIssues {
  return Object.fromEntries(
    Object.entries(issues).filter(([field]) => (STEP_OF_FIELD[field] ?? 3) <= step),
  )
}

/** The first step that has something to fix, `null` when none has. */
export function firstBrokenStep(issues: FormIssues): CreateStep | null {
  const steps = Object.keys(issues).map((field) => STEP_OF_FIELD[field] ?? 3)
  return steps.length === 0 ? null : (Math.min(...steps) as CreateStep)
}
