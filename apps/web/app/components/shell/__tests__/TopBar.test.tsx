import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { loadCatalog } from '@/test/i18n'
import { TopBar } from '../TopBar'
import { renderInRouter } from './shell-test-utils'

let standalone = false
vi.mock('@/hooks/use-standalone', () => ({ useStandalone: () => standalone }))
vi.mock('@/components/layout/notifications-bell', () => ({
  NotificationsBell: () => <button type="button">bell</button>,
}))

const PATHS = ['/', '/finance', '/projects', '/projects/$projectId']

function renderBar(entries: string[]) {
  return renderInRouter(
    (outlet) => (
      <>
        <TopBar variant="mobile" />
        {outlet}
      </>
    ),
    { paths: PATHS, entries },
  )
}

beforeEach(async () => {
  standalone = false
  await loadCatalog('uk')
})

describe('TopBar — standalone back button on a tab root shows only when there is history', () => {
  it('standalone + history → back button on a tab root', async () => {
    standalone = true
    renderBar(['/', '/finance'])
    await screen.findByText('/finance', { selector: 'p' })
    expect(screen.getByRole('button', { name: 'Назад' })).toBeInTheDocument()
  })

  it('standalone without history → no back button', async () => {
    standalone = true
    renderBar(['/finance'])
    await screen.findByText('/finance', { selector: 'p' })
    expect(screen.queryByRole('button', { name: 'Назад' })).toBeNull()
  })

  it('history in a browser tab (not standalone) → no back button', async () => {
    renderBar(['/', '/finance'])
    await screen.findByText('/finance', { selector: 'p' })
    expect(screen.queryByRole('button', { name: 'Назад' })).toBeNull()
  })

  it('a pushed screen always has its back chevron, standalone or not, history or not', async () => {
    renderBar(['/projects/42'])
    await screen.findByText('/projects/$projectId', { selector: 'p' })
    expect(screen.getByRole('button', { name: 'Назад' })).toBeInTheDocument()
  })

  it('titles the bar with the nav label of the route', async () => {
    renderBar(['/finance'])
    expect(await screen.findByRole('heading', { name: 'Фінанси' })).toBeInTheDocument()
  })
})
