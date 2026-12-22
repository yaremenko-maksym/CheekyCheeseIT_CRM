import type { CompanyDetails } from '@crm/shared'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { companyDetails } from '../../database/schema'
import type * as schema from '../../database/schema'

type Db = NodePgDatabase<typeof schema>

/** Every field filled, with obvious fakes. */
export const TEST_COMPANY_DETAILS: CompanyDetails = {
  companyName: 'Test Company',
  companyLegalName: 'Test Company Legal B.V.',
  companyAddress: 'Test Street 1, Test City',
  companyCountry: 'Testland',
  companyContactEmail: 'contracts@example.com',
  companyRegNumber: 'TEST-REG-000',
  companyVat: 'TEST-VAT-000',
  companyBank: 'Test Bank\nAccount: TEST-ACC-000',
  companyAuthorityBasis: 'Test charter',
}

/** Writes the single `company_details` row the way a save does. */
export async function storeCompanyDetails(db: Db, details: CompanyDetails): Promise<void> {
  await db
    .insert(companyDetails)
    .values({ id: 1, ...details })
    .onConflictDoUpdate({ target: companyDetails.id, set: details })
}

/** The row is shared by all specs: call this first, and the returned function at the end. */
export async function keepCompanyDetails(db: Db): Promise<() => Promise<void>> {
  const [before] = await db.select().from(companyDetails)
  return async () => {
    await db.delete(companyDetails)
    if (before) await db.insert(companyDetails).values(before)
  }
}
