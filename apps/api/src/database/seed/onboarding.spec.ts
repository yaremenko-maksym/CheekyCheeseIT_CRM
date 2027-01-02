import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContractCompanyDetails } from '../../contracts/company-details.store'
import { assertReadyToOffer } from '../../contracts/contract-ready-check'
import { renderContractSnapshot } from '../../contracts/contract-rendering'
import { MANAGER_CONTRACT } from '../seed-templates/contract-manager'
import * as schema from '../schema'
import type { DrizzleTx } from '../types'
import { DMYTRO_ID, HR0_ID, HR2_ID, KOSTYA_ID, SENIOR_SHARED_ID, SOFIA_ID } from './ids'
import { seedOnboarding } from './onboarding'
import { d, type SeedDb } from './shared'
import { SEED_USERS } from './users.data'

// The real PDF renderer is irrelevant to which rows are written; a fixed buffer stands in.
vi.mock('../../contracts/contract-pdf.service', () => ({
  ContractPdfService: class {
    generateContractPdf(): Promise<{ pdfBuffer: Buffer }> {
      return Promise.resolve({ pdfBuffer: Buffer.from('pdf') })
    }
  },
}))
vi.mock('../../common/pdf/pdf-generation.service', () => ({ PdfGenerationService: class {} }))

/**
 * Task 7.6a — the job-queue E2E users are onboarded (a signed contract of their role's template,
 * and a ToS acceptance), otherwise the queue answers them 403 ONBOARDING_REQUIRED.
 */
const recordInserts = () => {
  const inserts: { table: unknown; values: Record<string, unknown>; id: string }[] = []
  const db = {
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        const id = `row-${inserts.length + 1}`
        inserts.push({ table, values, id })
        const rows = [{ id }]
        return Object.assign(Promise.resolve(rows), { returning: () => Promise.resolve(rows) })
      },
    }),
    update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
  } as unknown as SeedDb
  return { db, inserts }
}

beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => undefined))
afterEach(() => vi.restoreAllMocks())

describe('seedOnboarding — the job-queue E2E users', () => {
  it.each([
    [
      HR2_ID,
      'HR',
      'Бондар Ірина Петрівна',
      18,
      'UA213223130000026007233566005 (monobank)',
      'Bank UAH FOP',
    ],
    [
      HR0_ID,
      'HR',
      'Мороз Юлія Андріївна',
      19,
      'UA213223130000026007233566006 (ПриватБанк)',
      'Bank UAH FOP',
    ],
    [
      SENIOR_SHARED_ID,
      'SENIOR',
      'Савчук Тарас Миколайович',
      20,
      '0x1aE0EA34a72D944a8C7603FfB3eC30a6669E454C',
      'USDT ERC-20',
    ],
  ])(
    'signs %s a %s contract and accepts the ToS',
    async (userId, role, name, num, requisites, method) => {
      const { db, inserts } = recordInserts()
      await seedOnboarding({ db })
      const template = inserts.find(
        (i) => i.table === schema.contractTemplates && i.values['targetRole'] === role,
      )!
      const tosVersionId = inserts.find((i) => i.table === schema.tosVersions)!.id
      const signed = inserts.filter(
        (i) => i.table === schema.signedContracts && i.values['userId'] === userId,
      )
      expect(signed.map((i) => i.values)).toEqual([
        expect.objectContaining({
          templateId: template.id,
          bodyMarkdownSnapshot: expect.stringContaining(requisites) as unknown,
          signedTypedName: name,
          signedAt: d(2025, 11, 15),
          contractNumber: `CHK-${num}-2025`,
          variablesFilled: expect.objectContaining({
            employeeName: name,
            preferredMethod: method,
            requisites,
          }) as unknown,
        }),
      ])
      const contract = inserts.find(
        (i) => i.table === schema.employeeContracts && i.values['userId'] === userId,
      )
      expect(contract!.values['bodyMarkdown']).toContain(requisites)
      const customVariables = template.values['customVariables'] as { key: string }[]
      expect(Object.keys(contract!.values['customValues'] as object)).toEqual(
        customVariables.map((v) => v.key),
      )
      const tos = inserts.filter(
        (i) => i.table === schema.tosAcceptances && i.values['userId'] === userId,
      )
      expect(tos.map((i) => i.values['tosVersionId'])).toEqual([tosVersionId])
    },
  )
})

it('the contract Dmytro has not signed yet says in Ukrainian that he gave no requisites', async () => {
  const { db, inserts } = recordInserts()
  await seedOnboarding({ db })
  const contract = inserts.find(
    (i) => i.table === schema.employeeContracts && i.values['userId'] === DMYTRO_ID,
  )
  expect(contract!.values['bodyMarkdown']).toContain('- Реквізити: не вказано\n')
})

it('every seeded contract can be marked ready with the seeded company details', async () => {
  const { db, inserts } = recordInserts()
  await seedOnboarding({ db })
  const companyRows = inserts.filter((i) => i.table === schema.companyDetails)
  expect(companyRows).toHaveLength(1)
  const company = companyRows[0]!.values as ContractCompanyDetails
  expect(company.companyContactEmail).toBe('contracts@cheekycheese.dev')
  const contracts = inserts
    .filter((i) => i.table === schema.employeeContracts)
    .map((i) => i.values as schema.EmployeeContract)
  expect(contracts).toHaveLength(20)
  const usersById = new Map(SEED_USERS.map((u) => [u.id, u as schema.User]))

  for (const contract of contracts) {
    const user = usersById.get(contract.userId)!
    const rendered = renderContractSnapshot(
      contract.bodyMarkdown,
      user,
      company,
      d(2025, 6, 5),
      contract.customValues ?? {},
    )
    expect(rendered).toMatchObject({ unfilledKeys: [], emptyCompanyKeys: [], complete: true })
    await expect(
      assertReadyToOffer({} as DrizzleTx, contract, user, company, 'en'),
    ).resolves.toBeUndefined()
  }
})

it('every seeded contract past DRAFT freezes the seeded company details', async () => {
  const { db, inserts } = recordInserts()
  await seedOnboarding({ db })
  const company = inserts.find((i) => i.table === schema.companyDetails)!.values
  const contracts = inserts.filter((i) => i.table === schema.employeeContracts).map((i) => i.values)
  expect(contracts.map((c) => c['status']).sort()).toEqual([
    'READY_TO_SIGN',
    ...Array<string>(19).fill('SIGNED'),
  ])
  for (const contract of contracts) expect(contract['companyDetailsSnapshot']).toEqual(company)
})

it('the JUNIOR contract takes the default of a custom variable from its template', async () => {
  const { db, inserts } = recordInserts()
  await seedOnboarding({ db })
  const { bodyMarkdownSnapshot } = inserts.find(
    (i) => i.table === schema.signedContracts && i.values['userId'] === SOFIA_ID,
  )!.values
  expect(bodyMarkdownSnapshot).toContain('суд за місцезнаходженням Виконавця')
  expect(bodyMarkdownSnapshot).toContain('TEST-REG-00000000')
})

it('no seeded signed contract keeps a raw {{token}} in its text', async () => {
  const { db, inserts } = recordInserts()
  await seedOnboarding({ db })
  const snapshots = inserts
    .filter((i) => i.table === schema.signedContracts)
    .map((i) => i.values['bodyMarkdownSnapshot'] as string)
  expect(snapshots.length).toBeGreaterThan(0)
  expect(snapshots.flatMap((s) => s.match(/\{\{\w+\}\}/g) ?? [])).toEqual([])
})

// Company-account removal S2 (D10): the seed MANAGER (the former second ADMIN) needs no employee
// contract but must accept the ToS like any non-ADMIN, otherwise every request answers him 403
// ONBOARDING_REQUIRED.
describe('seedOnboarding — the seed MANAGER', () => {
  it('accepts the ToS for Kostya and signs him no contract', async () => {
    const { db, inserts } = recordInserts()
    await seedOnboarding({ db })
    const tosVersionId = inserts.find((i) => i.table === schema.tosVersions)!.id
    const tos = inserts.filter(
      (i) => i.table === schema.tosAcceptances && i.values['userId'] === KOSTYA_ID,
    )
    expect(tos.map((i) => i.values['tosVersionId'])).toEqual([tosVersionId])
    expect(tos[0]!.values['acceptedIp']).toBe('127.0.0.1')
    expect(console.log).toHaveBeenCalledWith(
      '  ✓ 1 MANAGER ToS acceptance inserted (no contract: MANAGER is exempt)',
    )
    const contracts = inserts.filter(
      (i) =>
        (i.table === schema.signedContracts || i.table === schema.employeeContracts) &&
        i.values['userId'] === KOSTYA_ID,
    )
    expect(contracts).toEqual([])
  })
})

// PR #1521 (ACCOUNTANT removed): the seed writes one active template per
// non-ADMIN role — four — and its progress line reports that same count.
describe('seedOnboarding — contract templates', () => {
  it('inserts exactly the SENIOR, JUNIOR, HR, DROP and MANAGER templates and logs the count', async () => {
    const { db, inserts } = recordInserts()
    await seedOnboarding({ db })
    const templates = inserts.filter((i) => i.table === schema.contractTemplates)
    expect(templates.map((i) => i.values['targetRole'])).toEqual([
      'SENIOR',
      'JUNIOR',
      'HR',
      'DROP',
      'MANAGER',
    ])
    expect(console.log).toHaveBeenCalledWith('  ✓ 5 contract templates (active) inserted')
    // the MANAGER row is active and carries the manager body and its variables
    const manager = templates[4]!.values
    expect(manager['isActive']).toBe(true)
    expect(manager['bodyMarkdown']).toBe(MANAGER_CONTRACT.bodyMarkdown)
    expect(manager['customVariables']).toBe(MANAGER_CONTRACT.customVariables)
  })
})
