/**
 * Page-level guard for the localized JSON-LD URLs (CR-M-1): the helper specs in
 * seo.spec.ts pass the page URL explicitly, so they cannot notice a page that
 * passes the `en` canonical instead. This renders the uk vacancy detail page and
 * reads the JSON-LD it actually emits into `<head>`.
 */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import type { PublicVacancyDetail } from '@crm/shared'
import { VacancyDetailPageContent } from '@/components/marketing/pages/vacancy-detail-page-content'
import { getDictionary } from '@/i18n/dictionaries'
import { SITE_ORIGIN } from '@/lib/seo'

const SLUG = 'senior-ml-engineer'
const UK_CANONICAL = `${SITE_ORIGIN}/uk/careers/${SLUG}/`

const VACANCY: PublicVacancyDetail = {
  slug: SLUG,
  title: 'Senior ML Engineer',
  domain: 'AI',
  seniority: 'SENIOR',
  employmentType: 'FULL_TIME',
  location: 'Remote',
  publishedAt: '2026-07-01T00:00:00.000Z',
  descriptionMd: '## About\n\nBuild things.',
  isFallback: false,
  relatedVacancies: [],
  skills: null,
  experienceMonths: null,
  qualifications: null,
  responsibilities: null,
  jobBenefits: null,
  workHours: null,
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  salaryPeriod: null,
}

async function renderUkVacancyPage() {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <VacancyDetailPageContent
          vacancy={VACANCY}
          hreflangExcludes={[]}
          slug={SLUG}
          vacancyCount={1}
          locale="uk"
          dict={getDictionary('uk')}
        />
      ),
    }),
    history: createMemoryHistory({ initialEntries: [`/uk/careers/${SLUG}`] }),
  })
  render(<RouterProvider router={router} />)
  await screen.findByRole('heading', { level: 1 })
  // The JSON-LD lives in <head>, which no Testing Library query reaches (same
  // reason as document-head.spec.tsx).
  // eslint-disable-next-line testing-library/no-node-access
  const script = document.getElementById('seo-json-ld')
  if (!script?.textContent) throw new Error('page emitted no seo-json-ld script')
  return JSON.parse(script.textContent) as {
    '@type': string
    url?: string
    itemListElement?: { item: string }[]
  }[]
}

afterEach(() => {
  cleanup()
})

describe('VacancyDetailPageContent — localized JSON-LD (uk)', () => {
  it('emits the JobPosting url as the uk canonical, not the en one', async () => {
    const jsonLd = await renderUkVacancyPage()
    const jobPosting = jsonLd.find((node) => node['@type'] === 'JobPosting')
    expect(jobPosting?.url).toBe(UK_CANONICAL)
  })

  it('ends the BreadcrumbList on the uk canonical, not the en one', async () => {
    const jsonLd = await renderUkVacancyPage()
    const breadcrumb = jsonLd.find((node) => node['@type'] === 'BreadcrumbList')
    const items = breadcrumb?.itemListElement ?? []
    expect(items.at(-1)?.item).toBe(UK_CANONICAL)
  })
})
