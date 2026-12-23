import { createAdzunaProvider } from '../job-sourcing/providers/sources/adzuna.provider'
import { createCareerjetProvider } from '../job-sourcing/providers/sources/careerjet.provider'
import { createFindworkProvider } from '../job-sourcing/providers/sources/findwork.provider'
import { createJoobleProvider } from '../job-sourcing/providers/sources/jooble.provider'
import { createJSearchProvider } from '../job-sourcing/providers/sources/jsearch.provider'
import { createReedProvider } from '../job-sourcing/providers/sources/reed.provider'
import { createTheirStackProvider } from '../job-sourcing/providers/sources/theirstack.provider'
import { createWeb3CareerProvider } from '../job-sourcing/providers/sources/web3career.provider'
import { cloudflareCheck, jevCheck, openRouterCheck } from './ai-checks'
import { etherscanCheck } from './etherscan-check'
import { jobSourceCheck } from './job-source-check'
import type { CanaryCheck } from './run-checks'

/**
 * Every provider the canary checks, by the schedule it runs on. Daily: requests whose daily cost is
 * one call against a request quota of its own (or a free tier). Weekly: JSearch (a hard 200 requests
 * a month) and TheirStack (billed per returned record), where a daily call would spend a real share
 * of the month.
 */
export const DAILY_CHECKS: readonly CanaryCheck[] = [
  etherscanCheck(),
  jevCheck(),
  cloudflareCheck(),
  openRouterCheck(),
  jobSourceCheck({
    id: 'jooble',
    type: 'JOOBLE_API',
    provider: 'jooble',
    build: createJoobleProvider,
    smallest: { maxPages: 1 },
  }),
  jobSourceCheck({
    id: 'reed',
    type: 'REED_API',
    provider: 'reed',
    build: createReedProvider,
    smallest: { maxPages: 1, resultsToTake: 1 },
  }),
  jobSourceCheck({
    id: 'adzuna',
    type: 'ADZUNA_API',
    provider: 'adzuna',
    build: createAdzunaProvider,
    smallest: { maxPages: 1, resultsPerPage: 1 },
  }),
  jobSourceCheck({
    id: 'careerjet',
    type: 'CAREERJET_API',
    provider: 'careerjet',
    build: createCareerjetProvider,
    smallest: { maxPages: 1, pageSize: 1 },
  }),
  jobSourceCheck({
    id: 'web3career',
    type: 'WEB3CAREER_API',
    provider: 'web3career',
    build: createWeb3CareerProvider,
    smallest: { limit: 1 },
  }),
  jobSourceCheck({
    id: 'findwork',
    type: 'FINDWORK_API',
    provider: 'findwork',
    build: createFindworkProvider,
    smallest: { maxPages: 1 },
  }),
]

export const WEEKLY_CHECKS: readonly CanaryCheck[] = [
  jobSourceCheck({
    id: 'jsearch',
    type: 'JSEARCH_API',
    provider: 'jsearch',
    build: createJSearchProvider,
    smallest: { maxPages: 1 },
  }),
  jobSourceCheck({
    id: 'theirstack',
    type: 'THEIRSTACK_API',
    provider: 'theirstack',
    build: createTheirStackProvider,
    smallest: { maxPages: 1, limit: 1 },
  }),
]

export const ALL_CHECKS: readonly CanaryCheck[] = [...DAILY_CHECKS, ...WEEKLY_CHECKS]
