/** The start of a project is a day, stored as its midnight in UTC: every reader sees that same day. */
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ProjectFacts } from '@/components/my-project/MyProjectBlocks'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { ProjectsDeskTable } from '../components/ProjectsDeskTable'
import { ProjectOverviewTab } from '../ProjectOverviewTab'
import { detail, project } from './project-fixture'

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children?: React.ReactNode }) => <a href="#project">{children}</a>,
}))
vi.mock('@/components/projects/ProjectLogo', () => ({ ProjectLogo: () => null }))
vi.mock('@/components/projects/ProjectLegendSection', () => ({ ProjectLegendSection: () => null }))
vi.mock('@/components/projects/ProjectCredentialsSection', () => ({
  ProjectCredentialsSection: () => null,
}))
vi.mock('../components/ProjectShares', () => ({
  ProjectShareInfo: () => null,
  ProjectDropShareInfo: () => null,
}))

const START = { startDate: '2026-03-15T00:00:00.000Z' }
const PLACES = {
  'the list': (
    <ProjectsDeskTable
      projects={[project('p-1', START)]}
      loading={false}
      viewer={{ id: 'admin', role: 'ADMIN' }}
      reasonPending={false}
    />
  ),
  'the overview': (
    <ProjectOverviewTab
      project={detail(START)}
      viewerId="viewer-1"
      viewerRole="ADMIN"
      canSeeProjectFinance
      canEditOverride
      canAccessLegend
      canManageCredentials
    />
  ),
  'the page of a junior': <ProjectFacts project={project('p-1', START)} />,
}

/** What reads the zone of the reader gets this one. `TZ` alone does not reach a test in a thread. */
function readIn(timeZone: string, hours: number) {
  const { DateTimeFormat } = Intl
  vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (locale, options) {
    return new DateTimeFormat(locale, { timeZone, ...options })
  })
  vi.spyOn(Date.prototype, 'getDate').mockImplementation(function (this: Date) {
    return new Date(this.getTime() + hours * 3_600_000).getUTCDate()
  })
}

beforeEach(() => loadCatalog('uk'))
afterEach(() => {
  vi.restoreAllMocks()
})

it.each(
  Object.entries(PLACES).flatMap(([place, view]) =>
    (
      [
        ['America/New_York', -4],
        ['Pacific/Kiritimati', 14],
      ] as const
    ).map(([zone, hours]) => [place, zone, hours, view] as const),
  ),
)('%s in %s', (_, zone, hours, view) => {
  readIn(zone, hours)
  render(view, { wrapper: I18nTestProvider })
  expect(screen.getByText('15.03.2026')).toBeInTheDocument()
})
