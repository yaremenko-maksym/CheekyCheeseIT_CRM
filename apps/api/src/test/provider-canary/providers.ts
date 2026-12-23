import { createAdzunaProvider } from '../../job-sourcing/providers/sources/adzuna.provider'
import { createCareerjetProvider } from '../../job-sourcing/providers/sources/careerjet.provider'
import { createFindworkProvider } from '../../job-sourcing/providers/sources/findwork.provider'
import { createJoobleProvider } from '../../job-sourcing/providers/sources/jooble.provider'
import { createJSearchProvider } from '../../job-sourcing/providers/sources/jsearch.provider'
import { createReedProvider } from '../../job-sourcing/providers/sources/reed.provider'
import { createTheirStackProvider } from '../../job-sourcing/providers/sources/theirstack.provider'
import { createWeb3CareerProvider } from '../../job-sourcing/providers/sources/web3career.provider'
import { cloudflareCheck, jevCheck, openRouterCheck } from './ai-checks'
import { etherscanCheck } from './etherscan-check'
import { jobSourceCheck, type JobSourceCanary } from './job-source-check'
import type { CanaryCheck } from './run-checks'

/**
 * Daily job sources: one request a day against a request quota of the source's own (a 50/day own
 * budget, provider limit unpublished). `smallest` narrows the seeded config to one page, fewest
 * records.
 */
export const DAILY_JOB_SOURCES: readonly JobSourceCanary[] = [
  {
    id: 'jooble',
    type: 'JOOBLE_API',
    provider: 'jooble',
    build: createJoobleProvider,
    smallest: { maxPages: 1 },
  },
  {
    id: 'reed',
    type: 'REED_API',
    provider: 'reed',
    build: createReedProvider,
    smallest: { maxPages: 1, resultsToTake: 1 },
  },
  {
    id: 'adzuna',
    type: 'ADZUNA_API',
    provider: 'adzuna',
    build: createAdzunaProvider,
    smallest: { maxPages: 1, resultsPerPage: 1 },
  },
  {
    id: 'careerjet',
    type: 'CAREERJET_API',
    provider: 'careerjet',
    build: createCareerjetProvider,
    smallest: { maxPages: 1, pageSize: 1 },
  },
  {
    id: 'web3career',
    type: 'WEB3CAREER_API',
    provider: 'web3career',
    build: createWeb3CareerProvider,
    smallest: { limit: 1 },
  },
  {
    id: 'findwork',
    type: 'FINDWORK_API',
    provider: 'findwork',
    build: createFindworkProvider,
    smallest: { maxPages: 1 },
  },
]

/**
 * Weekly job sources: JSearch (a hard 200 requests a month) and TheirStack (billed per returned
 * record, 150 a month own budget), where a daily call would spend a real share of the month.
 */
export const WEEKLY_JOB_SOURCES: readonly JobSourceCanary[] = [
  {
    id: 'jsearch',
    type: 'JSEARCH_API',
    provider: 'jsearch',
    build: createJSearchProvider,
    smallest: { maxPages: 1 },
  },
  {
    id: 'theirstack',
    type: 'THEIRSTACK_API',
    provider: 'theirstack',
    build: createTheirStackProvider,
    smallest: { maxPages: 1, limit: 1 },
  },
]

export const DAILY_CHECKS: readonly CanaryCheck[] = [
  etherscanCheck(),
  jevCheck(),
  cloudflareCheck(),
  openRouterCheck(),
  ...DAILY_JOB_SOURCES.map((s) => jobSourceCheck(s)),
]

export const WEEKLY_CHECKS: readonly CanaryCheck[] = WEEKLY_JOB_SOURCES.map((s) =>
  jobSourceCheck(s),
)

export const ALL_CHECKS: readonly CanaryCheck[] = [...DAILY_CHECKS, ...WEEKLY_CHECKS]
