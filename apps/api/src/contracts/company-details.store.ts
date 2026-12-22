import { COMPANY_DETAIL_KEYS, type CompanyDetails } from '@crm/shared'
import { eq } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { companyDetails, type EmployeeContract } from '../database/schema'

/**
 * The details one contract is rendered with. The contact email is optional because contracts marked
 * ready before the details became editable never had it: their token must stay as it was.
 */
export type ContractCompanyDetails = Omit<CompanyDetails, 'companyContactEmail'> & {
  companyContactEmail?: string
}

/** The values the code printed before the details became editable. Older contracts keep them. */
export const LEGACY_COMPANY_DETAILS: Readonly<Omit<CompanyDetails, 'companyContactEmail'>> = {
  companyName: 'Cheeky Cheese IT',
  companyLegalName: 'VolkerWessels Nederland IE B.V.',
  companyAddress: 'Reggesingel 4, NL-7461 BA Rijssen',
  companyCountry: 'Netherlands',
  companyRegNumber: '',
  companyVat: '',
  companyBank: '',
  companyAuthorityBasis: '',
}

export interface StoredCompanyDetails {
  details: CompanyDetails
  /** 0 when the row does not exist yet: a first save then expects version 0. */
  version: number
  updatedAt: Date | null
}

/** The stored company details. A missing row (dev and CI after `db:push`) reads as the old values. */
export async function readCompanyDetails(
  db: Pick<DatabaseService['db'], 'select'>,
): Promise<StoredCompanyDetails> {
  const [row] = await db.select().from(companyDetails).where(eq(companyDetails.id, 1)).limit(1)
  if (!row) {
    return {
      details: { ...LEGACY_COMPANY_DETAILS, companyContactEmail: '' },
      version: 0,
      updatedAt: null,
    }
  }
  const { id: _id, version, updatedAt, updatedBy: _updatedBy, ...details } = row
  return { details, version, updatedAt }
}

/**
 * The details one contract is rendered with: a draft (or no contract yet) follows the stored ones; a
 * contract marked ready keeps what it was checked with. Without a snapshot it was marked ready
 * before the details became editable, so it keeps the old values.
 */
export async function companyDetailsForContract(
  db: Pick<DatabaseService['db'], 'select'>,
  contract: Pick<EmployeeContract, 'status' | 'companyDetailsSnapshot'> | null,
): Promise<ContractCompanyDetails> {
  if (contract === null || contract.status === 'DRAFT')
    return (await readCompanyDetails(db)).details
  return contract.companyDetailsSnapshot ?? LEGACY_COMPANY_DETAILS
}

/** The company fields the PDF letterhead prints. */
export type ContractHeaderCompany = Pick<
  ContractCompanyDetails,
  'companyLegalName' | 'companyAddress' | 'companyCountry'
>

/** The letterhead of a signed contract, from the values frozen in it (older rows may miss some). */
export function signedContractCompany(variablesFilled: unknown): ContractHeaderCompany {
  const filled = (variablesFilled ?? {}) as Record<string, unknown>
  const pick = (key: keyof ContractHeaderCompany): string => {
    const value = filled[key]
    return typeof value === 'string' ? value : LEGACY_COMPANY_DETAILS[key]
  }
  return {
    companyLegalName: pick('companyLegalName'),
    companyAddress: pick('companyAddress'),
    companyCountry: pick('companyCountry'),
  }
}

/** A contract row for an HTTP response. The snapshot holds all company details, ADMIN-only data. */
export function withoutCompanySnapshot(
  contract: EmployeeContract,
): Omit<EmployeeContract, 'companyDetailsSnapshot'> {
  const { companyDetailsSnapshot: _snapshot, ...row } = contract
  return row
}

/**
 * A signed row for its signer. `variablesFilled` holds every company value, also the ones the text
 * does not use, and those are ADMIN-only data.
 */
export function withoutCompanyValues<T extends { variablesFilled: unknown }>(row: T): T {
  const hidden: readonly string[] = COMPANY_DETAIL_KEYS
  const variablesFilled = Object.fromEntries(
    Object.entries(row.variablesFilled ?? {}).filter(([key]) => !hidden.includes(key)),
  )
  return { ...row, variablesFilled }
}
