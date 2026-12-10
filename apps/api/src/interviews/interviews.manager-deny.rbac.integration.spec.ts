import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  reachedReason,
  sweepManagerDeny,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Interviews, recordings, vacancies, job sourcing, tailored resumes, admin summary and the
 * meeting-recorder admin: MANAGER default deny over the real app (manager-role plan PR 2).
 *
 * Every handler here carries `@Roles(...)` without MANAGER, so RolesGuard refuses before the
 * handler body runs: no sourcing run, no external fetch, no write can start. The exceptions are
 * the job-sourcing grants of PR 3b (`JOB_SOURCING_GRANTS`) and the tailored resume grants of
 * #1615 group 1 (`TAILORED_GRANTS`), which are scoped, not refused.
 */

const NS = 'b2a10006-0006'
const VACANCY_ID = nsId(NS, 10)
const APPLICATION_ID = nsId(NS, 11)
const PREVIEW_URL = `/api/vacancies/${VACANCY_ID}/applications/${APPLICATION_ID}/resume-preview-url`

const HIRING_GRANT = 'PR 3b-1 grant: scoped — <module>.manager-scope.rbac.integration.spec.ts'
/** Manager-role plan PR 3b-1: the hiring handlers that open to MANAGER, scoped. */
const PR_3B_HIRING_GRANTS = Object.fromEntries([
  ...['hrSummary', 'boardSeniors', 'findBySenior', 'create', 'update', 'move', 'remove'].map(
    (h) => [`InterviewsController.${h}`, HIRING_GRANT.replace('<module>', 'interviews')],
  ),
  // `removeApplication` (a candidate-file hard-delete) is not granted and stays in the sweep.
  ...[
    'list',
    'create',
    'update',
    'remove',
    'listApplications',
    'updateApplication',
    'getResumeUrl',
  ].map((h) => [`VacanciesController.${h}`, HIRING_GRANT.replace('<module>', 'vacancies')]),
])

const CONTROLLERS = [
  'InterviewsController',
  'InterviewRecordingsController',
  'InterviewMeetingRecordingsController',
  'VacanciesController',
  'JobSourcingController',
  'JobQueueController',
  'JobSourceAdminController',
  'JobSourceSwitchController',
  'TailoredResumesController',
  'AdminController',
  'MeetingRecorderAdminController',
]

/**
 * Manager-role plan PR 3b (part 2): the job-sourcing handlers granted to a scoped MANAGER. Their
 * in-scope / out-of-scope answers are proved in `job-sourcing.manager-scope.rbac.integration.spec.ts`.
 */
const GRANTED_SOURCING = 'PR 3b grant — job-sourcing.manager-scope.rbac.integration.spec.ts'
const JOB_SOURCING_GRANTS: Record<string, string> = Object.fromEntries(
  [
    ...[
      'listSuggestions',
      'updateStatus',
      'openOpportunity',
      'listExclusions',
      'createExclusion',
      'deleteExclusion',
    ].map((h) => `JobSourcingController.${h}`),
    ...[
      'createManualCard',
      'parseManual',
      'pickManual',
      'list',
      'seniorOptions',
      'card',
      'sources',
      'seniors',
      'submit',
      'cancel',
      'dismiss',
      'undo',
      'opened',
    ].map((h) => `JobQueueController.${h}`),
  ].map((key) => [key, GRANTED_SOURCING]),
)

/** Issue #1615 group 1: the tailored resume handlers granted to a MANAGER in his queue scope. */
const TAILORED_GRANTS: Record<string, string> = Object.fromEntries(
  ['list', 'generate', 'edit', 'detail', 'pdf'].map((h) => [
    `TailoredResumesController.${h}`,
    '#1615 group 1 grant — tailored-resumes.manager-scope.rbac.integration.spec.ts',
  ]),
)

describe.skipIf(!hasDatabaseUrl())(
  'interviews / vacancies / job sourcing — MANAGER deny over HTTP',
  () => {
    let app: ManagerDenyApp

    async function cleanup(): Promise<void> {
      await app.pool.query(`DELETE FROM vacancy_applications WHERE id = $1`, [APPLICATION_ID])
      await app.pool.query(`DELETE FROM vacancies WHERE id = $1`, [VACANCY_ID])
    }

    beforeAll(async () => {
      app = await bootManagerDenyApp(NS)
      await cleanup()
      await app.pool.query(
        `INSERT INTO vacancies (id, slug, title, description_md, domain, seniority, employment_type, location, created_by)
       VALUES ($1, $2, 'Deny spec vacancy', 'body', 'OTHER', 'SENIOR', 'FULL_TIME', 'Remote', $3)`,
        [VACANCY_ID, `deny-${NS}`, app.admin.id],
      )
      await app.pool.query(
        `INSERT INTO vacancy_applications (id, vacancy_id, full_name, email, resume_s3_key, resume_size_bytes)
       VALUES ($1, $2, 'Deny Candidate', 'candidate@deny.test', 'deny-spec/resume.pdf', 10)`,
        [APPLICATION_ID, VACANCY_ID],
      )
    }, 300_000)

    afterAll(async () => {
      if (app) await cleanup()
      await app?.close()
    })

    it('sweep: every handler refuses the MANAGER', async () => {
      const r = await sweepManagerDeny(app, CONTROLLERS, {
        except: {
          'VacanciesController.getResumePreviewUrl': 'hiding 404 — proved below on a real row',
          ...PR_3B_HIRING_GRANTS,
          ...JOB_SOURCING_GRANTS,
          ...TAILORED_GRANTS,
        },
      })
      expect(r.unknownKeys).toEqual([])
      expect(r.failures).toEqual([])
      // A floor, not a count: PR 3b grants take handlers out of the sweep (19 job-sourcing ones in
      // 3b-2 left 48; the 14 hiring ones in 3b-1 left 34; the 5 tailored ones of #1615 group 1
      // leave 29), and an empty or tiny sweep is what this line exists to catch. Fails below 29
      // (PR #1580 round 2 S18-5, round 3 S19-4), so a single grant that silently takes a handler
      // out of the sweep fails here.
      expect(r.swept.length).toBeGreaterThan(28)
    })

    it('resume preview: the hiding 404 is a refusal — the ADMIN control reaches the same application', async () => {
      const admin = await app.call(app.admin, 'GET', PREVIEW_URL)
      expect(reachedReason(admin)).toBeNull()
      expect(admin.status).toBe(200)
      const mgr = await app.call(app.manager, 'GET', PREVIEW_URL)
      expect(mgr.status).toBe(404)
      expect(JSON.stringify(mgr.body)).toContain('APPLICATION_NOT_FOUND')
      expect(JSON.stringify(mgr.body)).not.toContain('deny-spec/resume.pdf')
    })
  },
)
