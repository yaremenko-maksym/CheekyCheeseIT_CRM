/**
 * DocumentsModule — wires together the documents API.
 *
 *   DatabaseModule is global (see database.module.ts @Global()), so no need
 *   to import it explicitly — DatabaseService is injectable everywhere.
 *
 *   AuthModule is forwardRef'd because JwtAuthGuard / CurrentUser depend on
 *   @nestjs/jwt's JwtService, which is provided by AuthModule. We export
 *   DocumentsService so that future modules (Finance receipt integration,
 *   ProfileModule avatar uploads, ProjectsModule logo uploads) can reuse the
 *   upload pipeline directly.
 *
 *   `DocumentAccessLogRetentionCronService`'s `@Cron` is found by the one
 *   `ScheduleModule.forRoot()` in AppModule; never import another one here.
 */
import { Module, forwardRef } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { CompressionService } from './compression.service'
import { DocumentAccessLogRetentionCronService } from './document-access-log-retention.cron'
import { DocumentsController } from './documents.controller'
import { DocumentsReconciliationCronService } from './documents-reconciliation.cron'
import { DocumentsReconciliationService } from './documents-reconciliation.service'
import { DocumentsService } from './documents.service'
import { S3Service } from './s3.service'

@Module({
  imports: [forwardRef(() => AuthModule)],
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
