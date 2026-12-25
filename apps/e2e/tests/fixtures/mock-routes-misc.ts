import type { Page } from '@playwright/test'
import { type MockUser } from './mock-data'
import { API_GLOB, API_RE, jsonValid, noContent } from './route-helpers'
import { apiErrorEnvelopeSchema } from '../../../../packages/shared/src/schemas/api-errors'
import {
  contractStatusMeDtoSchema,
  signedContractSchema,
} from '../../../../packages/shared/src/schemas/contracts'
import {
  documentSchema,
  presignedDownloadSchema,
} from '../../../../packages/shared/src/schemas/documents'
import {
  contractVariablesResponseSchema,
  employeeContractSchema,
} from '../../../../packages/shared/src/schemas/employee-contracts'
import {
  dropPaymentDtoSchema,
  dropProjectDtoSchema,
  dropSelfSummarySchema,
  paginatedDropIncomesSchema,
} from '../../../../packages/shared/src/schemas/finance/reports'
import { salaryMetaSchema } from '../../../../packages/shared/src/schemas/legends'
import { onboardingStatusSchema } from '../../../../packages/shared/src/schemas/onboarding'

const NEW_DOCUMENT_ID = 'd5000000-0000-4000-8000-000000000001'

// The DocumentDto shape document-mapping.util builds (no s3Key; uploadedByDisplayName joined in).
export function mockDocument(ownerId: string, id: string | undefined, name: string) {
  return {
    id,
    ownerId,
    projectId: null,
    category: 'RESUME',
    name,
    originalName: name,
    thumbnailS3Key: null,
    sizeBytes: 1024,
    mimeType: 'application/pdf',
    uploadedBy: ownerId,
    uploadedByDisplayName: null,
    deletedAt: null,
    deletedBy: null,
    createdAt: '2026-05-01T10:00:00.000Z',
  }
}

export async function mockMiscRoutes(page: Page, user: MockUser) {
  // Onboarding (Phase 6B) — default: fully onboarded, no wizard redirect.
  // Tests that need unboarded state call mockOnboardingApi() AFTER mockAuthAs();
  // Playwright's LIFO route-handler stack ensures the later registration wins.
  await page.route(`${API_GLOB}/onboarding/status`, (r) =>
    jsonValid(r, onboardingStatusSchema, {
      requiresContract: false,
      requiresTos: false,
      contractReady: false,
      contractTemplate: null,
      tosVersion: null,
      tosUpdateAvailable: false,
      latestTosVersion: null,
    }),
  )

  // Documents (PHASE 6) — register specific sub-routes before the generic one.
  // navigation.spec.ts and others click sidebar → /documents which mounts
  // DocumentsPage → useDocuments() → GET /documents. Without these mocks the
  // request hits the real backend → 401 → axios interceptor → location.href =
  // '/login' → user gets logged out mid-navigation (root cause for PR #48 fails).
  await page.route(new RegExp(`${API_RE}/documents/([^/?]+)/download$`), (r) =>
    jsonValid(r, presignedDownloadSchema, {
      url: 'http://localhost:9000/crm-documents/mock-download',
      expiresAt: '2099-01-01T00:00:00.000Z',
    }),
  )
  await page.route(new RegExp(`${API_RE}/documents/([^/?]+)/thumbnail$`), (r) =>
    jsonValid(r, presignedDownloadSchema.nullable(), null),
  )
  await page.route(new RegExp(`${API_RE}/documents/([^/?]+)/restore$`), (r) =>
    jsonValid(
      r,
      documentSchema,
      mockDocument(user.id, r.request().url().split('/').slice(-2, -1)[0], 'restored.pdf'),
    ),
  )
  await page.route(new RegExp(`${API_RE}/documents/([^/?]+)/hard$`), (r) => noContent(r))
  // No GET /documents/:id exists in the API; the branch stays valid in case a spec reaches it.
  await page.route(new RegExp(`${API_RE}/documents/([^/?]+)$`), (r) =>
    r.request().method() === 'DELETE'
      ? noContent(r)
      : jsonValid(
          r,
          documentSchema,
          mockDocument(user.id, r.request().url().split('/').at(-1), 'mock.pdf'),
        ),
  )
  await page.route(new RegExp(`${API_RE}/documents(\\?.*)?$`), (r) =>
    r.request().method() === 'POST'
      ? jsonValid(r, documentSchema, mockDocument(user.id, NEW_DOCUMENT_ID, 'uploaded.pdf'), 201)
      : jsonValid(r, documentSchema.array(), []),
  )

  // Employee contracts (A3-2) — guard against ContractFillForm firing
  // GET /contract/variables which hits the real backend → 401 → axios
  // interceptor → window.location = '/login' on any test that opens a
  // profile page with the contract tab mounted.
  // Sub-routes must be registered BEFORE the generic /contract$ pattern so
  // they match first (Playwright uses LIFO within a registration sequence;
  // later-registered routes take priority over earlier ones).
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract/variables$`), (r) =>
    jsonValid(r, contractVariablesResponseSchema, { variables: [], customVariables: [] }),
  )
  // The API answers the updated DRAFT row (minus the company snapshot).
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract/custom-values$`), (r) => {
    if (r.request().method() !== 'PATCH') return r.fallback()
    return jsonValid(r, employeeContractSchema, {
      id: 'ec000000-0000-4000-8000-000000000001',
      userId: r.request().url().split('/').at(-3),
      sourceTemplateId: 'ec000000-0000-4000-8000-000000000002',
      bodyMarkdown: '# Contract',
      status: 'DRAFT',
      signedContractId: null,
      createdByUserId: user.id,
      customValues: { city: 'Kyiv' },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
  })
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract/pdf$`), (r) =>
    r.fulfill({ status: 200, contentType: 'application/pdf', body: Buffer.from('%PDF-1.4') }),
  )
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract/(ready|revert|reset)$`), (r) =>
    r.fallback(),
  )
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract$`), (r) => {
    if (r.request().method() === 'GET') {
      // Default: 404 "no template" — tests that need a real contract
      // register their own handler AFTER mockAuthAs so it takes priority (LIFO).
      // task-i18n-stage2-task5: body is the API error envelope
      // (`apiErrorEnvelopeSchema`) — `WizardStep2`/`ContractTab` now branch
      // on `code`, not `message` substring matching.
      // apiError('CONTRACT_TEMPLATE_MISSING') carries no params, so the API sends none.
      return jsonValid(
        r,
        apiErrorEnvelopeSchema,
        {
          statusCode: 404,
          code: 'CONTRACT_TEMPLATE_MISSING',
          message: 'No active contract template for this role. Add one under Contracts',
        },
        404,
      )
    }
    return r.fallback()
  })

  // Compliance audit trail (Phase 6 polish PR3)

  // task-junior-ux-2-hub: GET /contracts/me — JUNIOR hub uses this.
  // The API returns the caller's signed contracts as a list (empty when none), never a 404.
  // Tests that need a SIGNED contract register their own handler AFTER mockAuthAs (LIFO priority).
  await page.route(new RegExp(`${API_RE}/contracts/me$`), (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    return jsonValid(r, signedContractSchema.array(), [])
  })

  // task-junior-ux-hub: GET /contracts/me/status — ContractStatusCard (JUNIOR hub).
  // Must be registered BEFORE the generic /contracts/me$ route so it matches first (LIFO).
  // Default: 200 null, which is what the API sends when there is no contract. junior-hub.spec.ts overrides this after mockAuthAs for
  // SIGNED/READY_TO_SIGN scenarios. Without this mock the request hits the real backend
  // → 401 → axios interceptor → /login redirect → networkidle never settles
  // → navigation.spec.ts JUNIOR tests timeout at 30 000 ms.
  await page.route(new RegExp(`${API_RE}/contracts/me/status$`), (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    return jsonValid(r, contractStatusMeDtoSchema.nullable(), null)
  })

  // task-junior-ux-hub: GET /users/me/salary-meta — SalarySnapshotCard (JUNIOR hub).
  // Default: null salary (role has no salary configured). junior-hub.spec.ts overrides
  // for the salary-populated scenarios. Without this mock same timeout failure as above.
  await page.route(new RegExp(`${API_RE}/users/me/salary-meta$`), (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    return jsonValid(r, salaryMetaSchema, {
      monthlySalary: null,
      salaryCurrency: null,
      changedAt: null,
    })
  })

  // Drop role - phase 2: DROP hub «Мой роутинг» + finance cabinet.
  //
  // GET /api/finance/drop/me/summary → DropSelfSummaryDto
  // GET /api/finance/drop/me/incomes → PaginatedDropIncomes
  // GET /api/finance/drop/me/payments → DropPaymentDto[]
  // GET /api/projects/drop/me → DropProjectDto[]
  //
  // Without these mocks the requests hit the real backend → 401 → axios
  // interceptor → window.location = '/login' — identical failure mode to the
  // JUNIOR hub mocks above. Defaults produce a minimal non-error state so the
  // hub renders its cards. Specs that need specific data register their own
  // handlers AFTER mockAuthAs (LIFO) so they take priority.
  await page.route(new RegExp(`${API_RE}/finance/drop/me/summary$`), (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    return jsonValid(r, dropSelfSummarySchema, {
      balance: 0,
      dropSharePercent: 5,
      pendingIncomesCount: 0,
      debtToCompany: 0,
      // task-drop-sees-own-obligations: dropSelfSummarySchema now REQUIRES
      // these two fields — omitting them fails the FE's Zod `.parse()`,
      // which silently error-states the whole hub/finance page (MED-3,
      // security-review PR #523 round 1: this exact gap broke
      // drop-share-usdt-gates.spec.ts via the missing `drop-add-income`
      // testid, downstream of this fixture, not of anything in that spec).
      pendingObligationAmount: 0,
      pendingObligationCount: 0,
    })
  })
  await page.route(new RegExp(`${API_RE}/finance/drop/me/incomes(\\?.*)?$`), (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    return jsonValid(r, paginatedDropIncomesSchema, { items: [], total: 0, page: 1, limit: 20 })
  })
  await page.route(new RegExp(`${API_RE}/finance/drop/me/payments$`), (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    return jsonValid(r, dropPaymentDtoSchema.array(), [])
  })
  await page.route(new RegExp(`${API_RE}/projects/drop/me$`), (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    return jsonValid(r, dropProjectDtoSchema.array(), [])
  })
}
