import { Module } from '@nestjs/common'
import { DatabaseModule } from '../database/database.module'
import { PdfModule } from '../common/pdf/pdf.module'
import { NotificationsModule } from '../notifications/notifications.module'
import { UsersModule } from '../users/users.module'
import { CompanyDetailsController } from './company-details.controller'
import { CompanyDetailsService } from './company-details.service'
import { ContractTemplatesController } from './contract-templates.controller'
import { ContractTemplatesService } from './contract-templates.service'
import { EmployeeContractsController } from './employee-contracts.controller'
import { EmployeeContractsService } from './employee-contracts.service'
import { ContractVerifyService } from './contract-verify.service'
import { ContractsVerifyController } from './contracts-verify.controller'
import { OnboardingContractController } from './onboarding-contract.controller'
import { SignedContractsController } from './signed-contracts.controller'
import { SignedContractsService } from './signed-contracts.service'
import { ContractPdfService } from './contract-pdf.service'

/**
 * Onboarding Phase 6A — bundles MSA template management + sign mechanism.
 * A3-1 — adds per-employee contract lifecycle (EmployeeContractsService).
 *
 * Services are exported so OnboardingModule can resolve user's MSA status
 * (sign requirement + contractReady check) without importing controllers.
 */
@Module({
  // task-notification-types-producers (position 6): EmployeeContractsService produces
  // the "awaiting decision: an employee contract to sign" notification.
  // UsersModule exports AuditLogService, which CompanyDetailsService writes its audit row through.
  imports: [DatabaseModule, PdfModule, NotificationsModule, UsersModule],
  controllers: [
    ContractTemplatesController,
    ContractsVerifyController,
    SignedContractsController,
    EmployeeContractsController,
    OnboardingContractController,
    CompanyDetailsController,
  ],
  providers: [
    ContractTemplatesService,
    SignedContractsService,
    ContractVerifyService,
    ContractPdfService,
    EmployeeContractsService,
    CompanyDetailsService,
  ],
  exports: [ContractTemplatesService, SignedContractsService, EmployeeContractsService],
})
export class ContractsModule {}
