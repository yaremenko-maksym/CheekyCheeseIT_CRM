import { formatNumber, type ProjectDetailDto, type UpdateProjectDto } from '@crm/shared'
import type { I18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { seniorShareInForce } from '@/components/projects/senior-share-in-force'
import { dropShareInForce } from './components/ProjectShares'

export interface MoneyChange {
  key: 'rate' | 'senior-share' | 'drop-share'
  label: string
  was: string
  becomes: string
}

const RATE = msg`Ставка`
const SENIOR_SHARE = msg`Частка сеньйора`
const DROP_SHARE = msg`Частка дропа`
const NO_RATE = msg`Не вказано`
const UNKNOWN = msg`Невідомо`

/** What a save would change in the money of a project, old beside new; empty when it changes none. */
export function moneyChanges(
  request: UpdateProjectDto,
  project: ProjectDetailDto,
  i18n: I18n,
  locale: Parameters<typeof formatNumber>[1],
): MoneyChange[] {
  const changes: MoneyChange[] = []
  if (request.rate !== undefined) {
    const amount = (rate: number | null, currency: string | null | undefined) =>
      rate === null ? i18n._(NO_RATE) : `${formatNumber(rate, locale)} ${currency}`
    changes.push({
      key: 'rate',
      label: i18n._(RATE),
      was: amount(project.rate, project.currency),
      becomes: amount(request.rate, request.currency),
    })
  }
  const senior = request.seniorSharePercentOverride
  if (senior !== undefined) {
    const { percent: inForce, source } = seniorShareInForce(project)
    // The same number twice would read as no change: what changes is whose share it is.
    const sameAsTeam = source === 'TEAM' && senior === inForce
    const usual = project.seniorSharePercentDefault ?? 40
    changes.push({
      key: 'senior-share',
      label: i18n._(SENIOR_SHARE),
      was:
        inForce === null
          ? i18n._(UNKNOWN)
          : sameAsTeam
            ? i18n._(msg`${inForce}%, частка команди`)
            : `${inForce}%`,
      // While the project has its own share, the page does not know the one of the team.
      becomes:
        senior === null
          ? i18n._(msg`Без частки проєкту: частка команди, а якщо її немає, ${usual}%`)
          : sameAsTeam
            ? i18n._(msg`${senior}%, частка проєкту`)
            : `${senior}%`,
    })
  }
  const drop = request.dropSharePercentOverride
  if (drop !== undefined) {
    changes.push({
      key: 'drop-share',
      label: i18n._(DROP_SHARE),
      was: `${dropShareInForce(project)}%`,
      becomes: `${drop ?? project.dropSharePercentDefault ?? 5}%`,
    })
  }
  return changes
}
