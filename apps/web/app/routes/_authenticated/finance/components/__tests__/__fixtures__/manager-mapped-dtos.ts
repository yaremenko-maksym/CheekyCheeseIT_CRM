/**
 * PR 7b fix round 5 (SO-7): the MANAGER DTOs the component tests render, produced by the real
 * `mapTxForManager` and asserted by `apps/api/src/finance/manager-dto-fixture.unit.spec.ts`.
 * Parsed through the shared schema, so a test never renders a shape the API cannot send.
 */
import { transactionSchema, type TransactionDto } from '@crm/shared'
import FIXTURE from './manager-mapped-dtos.json'

export const MANAGER_DTO = Object.fromEntries(
  Object.entries(FIXTURE).map(([name, dto]) => [name, transactionSchema.parse(dto)]),
) as Record<keyof typeof FIXTURE, TransactionDto>
