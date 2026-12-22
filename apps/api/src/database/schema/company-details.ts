/**
 * `company_details`: the one row of company requisites printed in contracts, edited by an ADMIN.
 * Production gets the table and its first row only through
 * `drizzle/manual/2026-12-21_company_details.sql`; `db:push` builds the table without the row.
 */
import { sql } from 'drizzle-orm'
import { check, integer, pgTable, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { users } from './users'

export const companyDetails = pgTable(
  'company_details',
  {
    id: smallint('id').primaryKey().default(1),
    companyName: text('company_name').notNull(),
    companyLegalName: text('company_legal_name').notNull(),
    companyAddress: text('company_address').notNull(),
    companyCountry: text('company_country').notNull(),
    companyContactEmail: text('company_contact_email').notNull().default(''),
    companyRegNumber: text('company_reg_number').notNull().default(''),
    companyVat: text('company_vat').notNull().default(''),
    companyBank: text('company_bank').notNull().default(''),
    companyAuthorityBasis: text('company_authority_basis').notNull().default(''),
    // Optimistic lock: a save carries the version it read.
    version: integer('version').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [check('ck_company_details_single_row', sql`${t.id} = 1`)],
)

export type CompanyDetailsRow = typeof companyDetails.$inferSelect

export type NewCompanyDetailsRow = typeof companyDetails.$inferInsert
