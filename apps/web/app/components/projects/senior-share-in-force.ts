import type { ProjectDto } from '@crm/shared'

type ShareFields = Pick<
  ProjectDto,
  | 'seniorSharePercentOverride'
  | 'seniorSharePercentDefault'
  | 'effectiveSeniorSharePercent'
  | 'effectiveSeniorShareSource'
>

export type SeniorShareInForce =
  | { percent: number; source: NonNullable<ProjectDto['effectiveSeniorShareSource']> | null }
  /** Not known. */
  | { percent: null; source: null }

/**
 * The senior share to show for a project, and where it comes from.
 *
 * The API resolves project, then team, then the senior's default, and gives 0 for a manager-owned
 * project, so 0 is a real answer. `source: null` means "name no source": the project is
 * manager-owned, has no senior, or the team shares failed to load. In the last two the API's percent
 * is `null` too. A share of the project itself applies all the same; without one the percent is not
 * known, and the default would be a guess.
 */
export function seniorShareInForce(project: ShareFields): SeniorShareInForce {
  const stored = project.seniorSharePercentOverride
  if (project.effectiveSeniorSharePercent === null && stored == null)
    return { percent: null, source: null }
  // An older API answer has no source field at all; only then is it worked out here.
  const storedSource = stored == null ? 'USER_DEFAULT' : 'PROJECT'
  return {
    percent:
      project.effectiveSeniorSharePercent ?? stored ?? project.seniorSharePercentDefault ?? 40,
    source:
      project.effectiveSeniorShareSource === undefined
        ? storedSource
        : project.effectiveSeniorShareSource,
  }
}
