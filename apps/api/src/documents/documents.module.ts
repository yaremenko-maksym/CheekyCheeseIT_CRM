/**
 * DocumentsModule — wires together the documents API.
 *
 *   DatabaseModule is global (see database.module.ts @Global()), so no need
 *   to import it explicitly — DatabaseService is injectable everywhere.
 *
 *   AuthModule is not imported: JwtAuthGuard is global (APP_GUARD). We export
 *   DocumentsService so that future modules (Finance receipt integration,
 *   ProfileModule avatar uploads, ProjectsModule logo uploads) can reuse the
 *   upload pipeline directly.
 *
 *   `DocumentAccessLogRetentionCronService`'s `@Cron` is found by the one
 *   `ScheduleModule.forRoot()` in AppModule; never import another one here.
 */
import { Module } from '@nestjs/common'
import { CompressionService } from './compression.service'
import { DocumentAccessLogRetentionCronService } from './document-access-log-retention.cron'
import { DocumentsController } from './documents.controller'
import { DocumentsReconciliationCronService } from './documents-reconciliation.cron'
import { DocumentsReconciliationService } from './documents-reconciliation.service'
import { DocumentsService } from './documents.service'
import { S3Service } from './s3.service'

@Module({
  controllers: [DocumentsController],
  providers: [
    DocumentsService,
    S3Service,
    CompressionService,
    DocumentsReconciliationService,
    DocumentsReconciliationCronService,
    DocumentAccessLogRetentionCronService,
  ],
  exports: [DocumentsService, S3Service, CompressionService, DocumentsReconciliationService],
})
export class DocumentsModule {}
