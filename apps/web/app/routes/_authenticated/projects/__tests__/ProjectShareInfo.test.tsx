/**
 * Backlog 156: the project page shows the senior share the API resolved (project, then team, then
 * the senior's default), and names where it came from.
 */
import type { ComponentProps } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { ProjectDropShareInfo, ProjectShareInfo } from '../components/ProjectShares'

vi.mock('@/lib/axios', () => ({ api: { post: vi.fn() } }))

type ShareProps = ComponentProps<typeof ProjectShareInfo>

function renderShare(project: Partial<ShareProps['project']>, props: Partial<ShareProps> = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectShareInfo
        project={{
          id: 'p-1',
          companyName: 'Acme',
          seniorSharePercentOverride: null,
          seniorSharePercentDefault: 40,
          pendingSeniorShare: null,
          ...project,
        }}
        {...props}
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return screen.getByTestId('project-senior-share')
}

beforeEach(() => loadCatalog('uk'))

describe('ProjectShareInfo', () => {
  it.each([
    ['TEAM', 33, /^33%частка команди$/],
    ['USER_DEFAULT', 40, /^40%за замовчуванням$/],
    // A project without a senior share.
    [null, 0, /^0%$/],
  ] as const)('source %s', (source, percent, text) => {
    const share = renderShare({
      effectiveSeniorSharePercent: percent,
      effectiveSeniorShareSource: source,
    })
    expect(share.textContent).toMatch(text)
    expect(screen.queryByTestId('project-senior-share-override-badge')).toBeNull()
  })

  it('names the team share in English', async () => {
    await loadCatalog('en')
    expect(
      renderShare({ effectiveSeniorSharePercent: 33, effectiveSeniorShareSource: 'TEAM' }),
    ).toHaveTextContent('team share')
  })

  it('a share of this project names the usual one beside it, without a tooltip', () => {
    renderShare({
      seniorSharePercentOverride: 25,
      effectiveSeniorSharePercent: 25,
      effectiveSeniorShareSource: 'PROJECT',
    })
    expect(screen.getByTestId('project-senior-share-override-badge')).toHaveTextContent(
      'для цього проєкту, за замовчуванням 40%',
    )
  })

  it('the usual share beside it is the one of this senior', () => {
    renderShare({
      seniorSharePercentOverride: 25,
      seniorSharePercentDefault: 26,
      effectiveSeniorSharePercent: 25,
      effectiveSeniorShareSource: 'PROJECT',
    })
    expect(screen.getByTestId('project-senior-share-override-badge')).toHaveTextContent('26%')
  })

  it('claims no source when the team shares failed to load, override or not', () => {
    const share = renderShare({
      seniorSharePercentOverride: 30,
      effectiveSeniorSharePercent: null,
      effectiveSeniorShareSource: null,
    })
    expect(share).toHaveTextContent(/^30%$/)
  })

  it.each([
    ['uk', 'Невідомо'],
    ['en', 'Unknown'],
  ] as const)('a share the server could not work out is not made up (%s)', async (locale, text) => {
    await loadCatalog(locale)
    const share = renderShare({
      effectiveSeniorSharePercent: null,
      effectiveSeniorShareSource: null,
    })
    expect(share.textContent).toBe(text)
  })

  it('a manager-owned project with an old override shows 0% and no project mark', () => {
    const share = renderShare({
      seniorSharePercentOverride: 30,
      effectiveSeniorSharePercent: 0,
      effectiveSeniorShareSource: null,
    })
    expect(share).toHaveTextContent(/^0%$/)
  })

  it('resolves the share itself for an older API answer without the resolved fields', () => {
    expect(renderShare({})).toHaveTextContent(/^40%\s*за замовчуванням$/)
  })
})

describe('ProjectShareInfo: a proposal that waits', () => {
  const inForce = {
    effectiveSeniorSharePercent: 26,
    effectiveSeniorShareSource: 'USER_DEFAULT' as const,
  }
  const proposal = {
    percent: 35 as number | null,
    effectivePercentAfterApproval: 35,
    approverId: 'sen-1',
    approverName: 'Anna Kit',
  }

  it('stands beside the share in force and names who confirms it', () => {
    const share = renderShare({ ...inForce, pendingSeniorShare: proposal }, { viewerId: 'adm' })
    expect(share).toHaveTextContent(/^26%/)
    expect(screen.getByTestId('project-senior-share-pending-badge')).toHaveTextContent(
      'Запропоновано 35%',
    )
    expect(share).toHaveTextContent('Підтверджує Anna Kit. Поки діє 26%.')
    expect(screen.queryByTestId('cancel-pending-share-project')).toBeNull()
  })

  it.each([
    ['uk', 'Підтверджує Anna Kit. До того діє нинішня частка.', 'Невідомо'],
    ['en', 'Anna Kit has to confirm it. Until then the present share applies.', 'Unknown'],
  ] as const)(
    'with the present share unknown no percent is named (%s)',
    async (locale, text, was) => {
      await loadCatalog(locale)
      const share = renderShare(
        {
          effectiveSeniorSharePercent: null,
          effectiveSeniorShareSource: null,
          pendingSeniorShare: proposal,
        },
        { viewerId: 'adm', canCancelPendingShare: true },
      )
      expect(share).toHaveTextContent(text)
      expect(share).not.toHaveTextContent('40%')
      fireEvent.click(screen.getByTestId('cancel-pending-share-project'))
      const numbers = await screen.findByTestId('cancel-pending-share-numbers-project')
      const cells = within(numbers).getAllByRole('cell')
      expect(cells.slice(-2).map((cell) => cell.textContent)).toEqual([was, '35%'])
    },
  )

  it('a proposal to drop the project’s own share names the number that would follow', () => {
    renderShare({
      ...inForce,
      pendingSeniorShare: { ...proposal, percent: null, effectivePercentAfterApproval: 30 },
    })
    expect(screen.getByTestId('project-senior-share-pending-badge')).toHaveTextContent('30%')
  })

  it('a proposal of 0% is a proposal', () => {
    renderShare({ ...inForce, pendingSeniorShare: { ...proposal, percent: 0 } })
    expect(screen.getByTestId('project-senior-share-pending-badge')).toHaveTextContent(
      'Запропоновано 0%',
    )
  })

  it('the one who has to answer is not told about in the third person', () => {
    const share = renderShare({ ...inForce, pendingSeniorShare: proposal }, { viewerId: 'sen-1' })
    expect(share).not.toHaveTextContent('Підтверджує')
  })

  it('may be taken back by the one who may propose', () => {
    renderShare({ ...inForce, pendingSeniorShare: proposal }, { canCancelPendingShare: true })
    expect(screen.getByTestId('cancel-pending-share-project')).toHaveTextContent(
      'Скасувати пропозицію',
    )
  })
})

describe('ProjectDropShareInfo', () => {
  it.each([
    // own, usual, resolved by the API, text
    [null, 10, 10, '10%за замовчуванням'],
    [8, 10, 8, '8%для цього проєкту, за замовчуванням 10%'],
    [0, 10, 0, '0%для цього проєкту, за замовчуванням 10%'],
    [7, null, undefined, '7%для цього проєкту, за замовчуванням 5%'],
    [undefined, 12, undefined, '12%за замовчуванням'],
    [undefined, undefined, undefined, '5%за замовчуванням'],
  ])('own %s, usual %s, resolved %s', (own, usual, resolved, text) => {
    render(
      <ProjectDropShareInfo
        project={{
          dropSharePercentOverride: own,
          dropSharePercentDefault: usual,
          effectiveDropSharePercent: resolved,
        }}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByTestId('project-drop-share').textContent).toBe(text)
  })
})
