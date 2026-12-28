import type { HiredProjectDto } from '@crm/shared'

/** The values of the hire form: a first hire is refused without them (backlog 569). */
export const HIRED_PROJECT: HiredProjectDto = {
  name: 'Hired project',
  companyName: 'Hired client',
  domain: 'AI / ML',
  rate: 5000,
  currency: 'USD',
  startDate: '2026-12-01T00:00:00.000Z',
}
