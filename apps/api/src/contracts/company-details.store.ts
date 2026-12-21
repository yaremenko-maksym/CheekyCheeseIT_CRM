import type { CompanyDetails } from '@crm/shared'
import { eq } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { companyDetails } from '../database/schema'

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
