import type { ProjectDto } from '@crm/shared'

type ShareFields = Pick<
  ProjectDto,
  | 'seniorSharePercentOverride'
  | 'seniorSharePercentDefault'
  | 'effectiveSeniorSharePercent'
  | 'effectiveSeniorShareSource'
>

/**
 * The senior share to show for a project, and where it comes from.
 *
 * The API resolves project, then team, then the senior's default, and gives 0 for a manager-owned
 * project, so 0 is a real answer. `source: null` means "name no source": the project is
 * manager-owned, has no senior, or the team shares failed to load. In the last two the API's percent
 * is `null` too, and the stored number is the best there is.
 */
export function seniorShareInForce(project: ShareFields): {
  percent: number
  source: NonNullable<ProjectDto['effectiveSeniorShareSource']> | null
} {
  const stored = project.seniorSharePercentOverride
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
