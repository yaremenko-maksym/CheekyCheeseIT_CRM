/**
 * Real-DB test of the public contract check: which `signed_contracts` rows answer. The life cycle
 * is written to the tables the way `EmployeeContractsService` leaves it. Skips without DATABASE_URL;
 * a set but unreachable or unmigrated database fails.
 */
import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { captureRejection } from '../common/testing/capture-rejection'
import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import { contractTemplates, employeeContracts, signedContracts, users } from '../database/schema'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { ContractVerifyService } from './contract-verify.service'

const ADMIN_ID = randomUUID()
const USER_ID = randomUUID()
const TEMPLATE_ID = randomUUID()
const CONTRACT_ID = randomUUID()
const OLD_ID = randomUUID()
const CURRENT_ID = randomUUID()
const hex = () => randomUUID().slice(0, 6).toUpperCase()
const OLD_NUMBER = `CHK-${hex()}`
const CURRENT_NUMBER = `CHK-${hex()}`

describe.skipIf(!hasDatabaseUrl())('ContractVerifyService: real DB', () => {
  let pool: Pool
  let db: ReturnType<typeof drizzle<typeof schema>>
  let service: ContractVerifyService

  const setContract = (values: Partial<typeof employeeContracts.$inferInsert>) =>
    db.update(employeeContracts).set(values).where(eq(employeeContracts.id, CONTRACT_ID))

  const setArchived = (archivedAt: Date | null) =>
    db.update(users).set({ archivedAt }).where(eq(users.id, USER_ID))

  const expectNotFound = async (id: string) => {
    const error = await captureRejection(() => service.verifyContract(id))
    expect(error).toMatchObject({
      status: 404,
      response: { code: 'SIGNED_CONTRACT_NOT_FOUND' },
    })
  }

  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'employee_contracts', column: 'signed_contract_id' }])
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    db = drizzle(pool, { schema })
    service = new ContractVerifyService({ db } as unknown as DatabaseService)

    await db.insert(users).values(
      (
        [
          [ADMIN_ID, 'ADMIN'],
          [USER_ID, 'JUNIOR'],
        ] as const
      ).map(([id, role]) => ({
        id,
        role,
        email: `contract-verify-${id}@test.spec`,
        displayName: 'Contract Verify Spec',
        googleId: `contract-verify-${id}`,
      })),
    )
    await db.insert(contractTemplates).values({
      id: TEMPLATE_ID,
      targetRole: 'JUNIOR',
      version: 1_000_000 + Math.floor(Math.random() * 1_000_000_000),
      bodyMarkdown: 'body',
      createdByUserId: ADMIN_ID,
    })
    await db.insert(signedContracts).values(
      [
        { id: OLD_ID, contractNumber: OLD_NUMBER, signedAt: new Date('2026-06-10T09:00:00Z') },
        // already 1 January in Kyiv
        {
          id: CURRENT_ID,
          contractNumber: CURRENT_NUMBER,
          signedAt: new Date('2026-12-31T22:30:00Z'),
        },
      ].map((row) => ({
        ...row,
        userId: USER_ID,
        templateId: TEMPLATE_ID,
        bodyMarkdownSnapshot: 'body',
        signedTypedName: 'Contract Verify Spec',
        signedIp: '203.0.113.7',
      })),
    )
    await db.insert(employeeContracts).values({
      id: CONTRACT_ID,
      userId: USER_ID,
      sourceTemplateId: TEMPLATE_ID,
      bodyMarkdown: 'body',
      createdByUserId: ADMIN_ID,
      status: 'SIGNED',
      signedContractId: CURRENT_ID,
    })
  }, 30_000)

  afterAll(async () => {
    await db.delete(employeeContracts).where(eq(employeeContracts.id, CONTRACT_ID))
    await db.delete(signedContracts).where(eq(signedContracts.userId, USER_ID))
    await db.delete(contractTemplates).where(eq(contractTemplates.id, TEMPLATE_ID))
    await db.delete(users).where(inArray(users.id, [ADMIN_ID, USER_ID]))
    await pool.end()
  }, 30_000)

  it('the contract in force: three facts, the UTC day as on the PDF', async () => {
    expect(await service.verifyContract(CURRENT_ID)).toEqual({
      signed: true,
      contractNumber: CURRENT_NUMBER,
      signedOn: '2026-12-31',
    })
  })

  it('a contract that a later signature replaced is not found', () => expectNotFound(OLD_ID))

  it('an unknown id is not found', () => expectNotFound(randomUUID()))

  it('the id of the employee contract is not found', () => expectNotFound(CONTRACT_ID))

  it('a reverted contract is not found, before and after it is ready to sign again', async () => {
    await setContract({ status: 'DRAFT', signedContractId: null })
    await expectNotFound(CURRENT_ID)
    await setContract({ status: 'READY_TO_SIGN' })
    await expectNotFound(CURRENT_ID)
    await setContract({ status: 'SIGNED', signedContractId: CURRENT_ID })
  })

  it('a cancelled contract keeps its link to the signature and is not found', async () => {
    await setContract({ status: 'CANCELLED' })
    await expectNotFound(CURRENT_ID)
    await setContract({ status: 'SIGNED' })
  })

  it('the contract of an archived employee answers the same three facts', async () => {
    await setArchived(new Date())
    expect(await service.verifyContract(CURRENT_ID)).toEqual({
      signed: true,
      contractNumber: CURRENT_NUMBER,
      signedOn: '2026-12-31',
    })
    await setArchived(null)
  })

  it('a replaced, cancelled or reverted contract of an archived employee is not found', async () => {
    await setArchived(new Date())
    await expectNotFound(OLD_ID)
    await setContract({ status: 'CANCELLED' })
    await expectNotFound(CURRENT_ID)
    await setContract({ status: 'DRAFT', signedContractId: null })
    await expectNotFound(CURRENT_ID)
    await setContract({ status: 'SIGNED', signedContractId: CURRENT_ID })
    await setArchived(null)
  })
})
