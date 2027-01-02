import '../test/__test-helpers__/stub-heavy-packages'
import 'reflect-metadata'
import { Logger } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DocumentsReconciliationCronService } from './documents-reconciliation.cron'
import { DocumentsModule } from './documents.module'
import type { DocumentsReconciliationService } from './documents-reconciliation.service'

function makeCron(reconcileOrphans: DocumentsReconciliationService['reconcileOrphans']) {
  return new DocumentsReconciliationCronService({
    reconcileOrphans,
  } as unknown as DocumentsReconciliationService)
}

const report = (keys: string[]) => ({
  scannedObjects: 5,
  dbKeys: 5,
  orphans: keys.map((key) => ({ key, sizeBytes: 100, lastModified: new Date(0) })),
  orphanBytes: keys.length * 100,
  deleted: 0,
  dryRun: true,
})

describe('DocumentsReconciliationCronService', () => {
  const warn = vi.fn()
  const error = vi.fn()

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(warn)
    vi.spyOn(Logger.prototype, 'error').mockImplementation(error)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    warn.mockReset()
    error.mockReset()
  })

  it('runs weekly from DocumentsModule', () => {
    expect(
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        DocumentsReconciliationCronService.prototype.reportOrphans,
      ),
    ).toMatchObject({ cronTime: '20 5 * * 0' })
    expect(Reflect.getMetadata('providers', DocumentsModule)).toContain(
      DocumentsReconciliationCronService,
    )
  })

  it('reports a signed invoice nobody refers to, and only ever as a dry run', async () => {
    const reconcile = vi.fn(async () =>
      report(['documents/INVOICE/u/a.pdf', 'documents/OTHER/u/b']),
    )

    await makeCron(reconcile).reportOrphans()

    expect(reconcile).toHaveBeenCalledExactlyOnceWith({ dryRun: true })
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      '2 stored file(s) without a row, 200 bytes: ' +
        'an ADMIN can remove them with POST /api/documents/reconcile-orphans',
    )
    expect(error).not.toHaveBeenCalled()
  })

  it('stays silent when every file has its row', async () => {
    await makeCron(vi.fn(async () => report([]))).reportOrphans()

    expect(warn).not.toHaveBeenCalled()
  })

  it('logs a failure of the storage and does not throw it into the scheduler', async () => {
    const cron = makeCron(vi.fn().mockRejectedValue(new Error('storage is down')))

    await expect(cron.reportOrphans()).resolves.toBeUndefined()

    expect(error).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('Weekly check for stored files without a row failed'),
      expect.anything(),
    )
  })
})
