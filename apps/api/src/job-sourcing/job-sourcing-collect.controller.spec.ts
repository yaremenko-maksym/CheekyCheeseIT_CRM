import { HttpException, HttpStatus } from '@nestjs/common'
import type { JobCollectionRunDto, SessionUser } from '@crm/shared'
import { describe, expect, it } from 'vitest'
import { captureRejection } from '../common/testing/capture-rejection'
import { JobSourcingController } from './job-sourcing.controller'
import type { JobSourcingService } from './job-sourcing.service'

const ADMIN = { id: '00000000-0000-4000-8000-000000000001', role: 'ADMIN' } as SessionUser
const failure: JobCollectionRunDto['failures'][number] = {
  sourceType: 'DOU_RSS',
  message: 'boom',
  budgetExhausted: false,
}
const result: JobCollectionRunDto['results'][number] = {
  sourceType: 'DOU_RSS',
  fetched: 1,
  created: 1,
  duplicates: 0,
  invalid: 0,
  merged: 0,
  filtered: 0,
  suggestionsCreated: 0,
}

const controllerFor = (run: JobCollectionRunDto) =>
  new JobSourcingController({
    collectAllAsActor: () => Promise.resolve(run),
  } as unknown as JobSourcingService)

/** The ADMIN manual run (`POST /job-sourcing/collect`). */
describe('JobSourcingController.collect', () => {
  it('nothing succeeded: 503 with JOB_SOURCING_COLLECTION_FAILED', async () => {
    const run: JobCollectionRunDto = { results: [], failures: [failure] }
    const err = await captureRejection(() => controllerFor(run).collect(ADMIN))
    expect(err).toBeInstanceOf(HttpException)
    const http = err as HttpException
    expect(http.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE)
    expect(http.getResponse()).toEqual({
      statusCode: 503,
      code: 'JOB_SOURCING_COLLECTION_FAILED',
      params: undefined,
      message: 'Collection failed: no source completed. Try again later.',
    })
  })

  it('a partial run is a 200 that carries its failures', async () => {
    const run: JobCollectionRunDto = { results: [result], failures: [failure] }
    await expect(controllerFor(run).collect(ADMIN)).resolves.toEqual(run)
  })

  it('an empty run with no failures is a 200, not a 503 (nothing failed)', async () => {
    const run: JobCollectionRunDto = { results: [], failures: [] }
    await expect(controllerFor(run).collect(ADMIN)).resolves.toEqual(run)
  })
})
