/**
 * Backlog 156: the project page shows the senior share the API resolved (project, then team, then
 * the senior's default), and names where it came from.
 */
import type { ComponentProps } from 'react'
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ProjectShareInfo } from '../ProjectInfoRows'

type ShareProject = ComponentProps<typeof ProjectShareInfo>['project']

function renderShare(project: Partial<ShareProject>) {
  render(
    <TooltipProvider>
      <ProjectShareInfo
        project={{
          id: 'p-1',
          seniorSharePercentOverride: null,
          seniorSharePercentDefault: 40,
          pendingSeniorShare: null,
          ...project,
        }}
      />
    </TooltipProvider>,
    { wrapper: I18nTestProvider },
  )
  return screen.getByTestId('project-senior-share')
}

beforeEach(() => loadCatalog('uk'))

describe('ProjectShareInfo', () => {
  it('shows a team share and says it comes from the team', () => {
    const share = renderShare({
      effectiveSeniorSharePercent: 33,
      effectiveSeniorShareSource: 'TEAM',
    })
    expect(share).toHaveTextContent('33%')
    expect(share).toHaveTextContent('(частка команди)')
    expect(share).not.toHaveTextContent('(за замовчуванням)')
  })

  it('names the team share in English', async () => {
    await loadCatalog('en')
    expect(
      renderShare({ effectiveSeniorSharePercent: 33, effectiveSeniorShareSource: 'TEAM' }),
    ).toHaveTextContent('(team share)')
  })

  it('marks the senior default', () => {
    const share = renderShare({
      effectiveSeniorSharePercent: 40,
      effectiveSeniorShareSource: 'USER_DEFAULT',
    })
    expect(share).toHaveTextContent('40%')
    expect(share).toHaveTextContent('(за замовчуванням)')
  })

  it('shows 0% with no source label when the project has no senior share', () => {
    const share = renderShare({
      effectiveSeniorSharePercent: 0,
      effectiveSeniorShareSource: null,
    })
    expect(share).toHaveTextContent(/^0%$/)
  })

  it('keeps the badge, and no source label, for a project override', () => {
    const share = renderShare({
      seniorSharePercentOverride: 25,
      effectiveSeniorSharePercent: 25,
      effectiveSeniorShareSource: 'PROJECT',
    })
    expect(share).toHaveTextContent('25%')
    expect(screen.getByTestId('project-senior-share-override-badge')).toBeInTheDocument()
    expect(share).not.toHaveTextContent('(')
  })

  it('claims no source when the team shares failed to load, override or not', () => {
    const share = renderShare({
      seniorSharePercentOverride: 30,
      effectiveSeniorSharePercent: null,
      effectiveSeniorShareSource: null,
    })
    expect(share).toHaveTextContent(/^30%$/)
    expect(screen.queryByTestId('project-senior-share-override-badge')).toBeNull()
  })

  it('a manager-owned project with an old override shows 0% and no project badge', () => {
    const share = renderShare({
      seniorSharePercentOverride: 30,
      effectiveSeniorSharePercent: 0,
      effectiveSeniorShareSource: null,
    })
    expect(share).toHaveTextContent(/^0%$/)
    expect(screen.queryByTestId('project-senior-share-override-badge')).toBeNull()
  })

  it('resolves the share itself for an older API answer without the resolved fields', () => {
    expect(renderShare({})).toHaveTextContent(/^40%\s*\(за замовчуванням\)$/)
  })
})
