import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import type { PublicVacancy } from '@crm/shared'
import { CareersPageContent } from '@/components/marketing/pages/careers-page-content'
import { getDictionary } from '@/i18n/dictionaries'

const dict = getDictionary('en')

const ROLE: PublicVacancy = {
  slug: 'role-a',
  title: 'Role A',
  domain: 'AI',
  seniority: 'SENIOR',
  employmentType: 'FULL_TIME',
  location: 'Remote · EU',
  publishedAt: '2026-07-01T00:00:00.000Z',
  isFallback: false,
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  salaryPeriod: null,
}

async function renderPage(vacancies: PublicVacancy[]) {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <CareersPageContent vacancies={vacancies} dict={dict} />,
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  await screen.findByRole('heading', { level: 1 })
}

describe('CareersPageContent', () => {
  it('points to the open roles below only when there are some', async () => {
    await renderPage([ROLE])
    expect(screen.getByText(dict.careers.p2)).toBeInTheDocument()
  })

  it('does not point to open roles when the list is empty', async () => {
    await renderPage([])
    expect(screen.queryByText(dict.careers.p2)).toBeNull()
  })
})
