import { z } from 'zod'

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/**
 * Source of a posting. The enum (rather than a bare string) is what makes
 * adding a source a matter of appending a member + a provider implementation.
 * Order is the pg-enum order (`job_source_type`); `DOU_RSS` stays first.
 */
export const jobSourceTypeSchema = z.enum([
  'DOU_RSS',
  'REMOTEOK_API',
  'REMOTIVE_API',
  'HIMALAYAS_API',
  'JOBICY_API',
  'ARBEITNOW_API',
  'WORKINGNOMADS_API',
  'JOBGETHER_API',
  'HN_HIRING',
  'GREENHOUSE_ATS',
  'LEVER_ATS',
  'ASHBY_ATS',
  'WORKABLE_ATS',
  'SMARTRECRUITERS_ATS',
  'RECRUITEE_ATS',
  'PERSONIO_ATS',
  'JOOBLE_API',
  'JSEARCH_API',
  'THEIRSTACK_API',
  'REED_API',
  'DJINNI_RSS',
  'WWR_RSS',
  'EUREMOTEJOBS_RSS',
  'JUSTJOIN_HTML',
  'NOFLUFF_HTML',
  'LANDINGJOBS_HTML',
  'NEXTLEVELJOBS_HTML',
  'DICE_HTML',
  'THEHUB_HTML',
  'WTTJ_HTML',
  'PYTHONORG_RSS',
  'SOLIDJOBS_RSS',
  'BERLINSTARTUPJOBS_RSS',
  'HELLOWORLD_RSS',
  'LARAJOBS_RSS',
  'RELOCATEME_HTML',
  'REACTJOBS_HTML',
  'REMOTEIO_HTML',
  'REMOTEFIRSTJOBS_HTML',
  'JOBSPRESSO_HTML',
  'FOURDAYWEEK_API',
  'GERMANTECHJOBS_API',
  'JOBTECH_API',
  'WEB3CAREER_API',
  'FINDWORK_API',
  'ADZUNA_API',
  'CAREERJET_API',
])

/** Lifecycle of a posting offered to one senior. */
export const jobSuggestionStatusSchema = z.enum(['NEW', 'APPLIED', 'REJECTED'])

/** What an exclusion entry matches on. */
export const jobExclusionKindSchema = z.enum(['COMPANY', 'KEYWORD'])

/**
 * The period a source's request budget is measured over — task-vacancy-matching
 * §4. Deliberately an enum of the windows real providers actually publish
 * rather than a free interval: Adzuna caps 250 A DAY, JSearch 200 A MONTH.
 */
export const jobSourceBudgetWindowSchema = z.enum(['DAY', 'MONTH'])

/**
 * How a source is allowed to be collected — task-vacancy-matching §5.
 *
 * The distinction is forced by arithmetic, not taste: JSearch allows 200
 * requests A MONTH, i.e. about six a day. On a schedule it is useless; aimed by
 * hand at one senior it is plenty. So each source declares whether the cron may
 * touch it, whether a human may, or both.
 */
export const jobSourceTriggerModeSchema = z.enum(['SCHEDULED', 'MANUAL', 'BOTH'])

/**
 * Who the exclusion applies to:
 *   GLOBAL — the whole studio (set by ADMIN/HR);
 *   SENIOR — one senior's personal list.
 */
export const jobExclusionScopeSchema = z.enum(['GLOBAL', 'SENIOR'])

/**
 * Where an exclusion came from:
 *   MANUAL  — typed in by a human, stored in `job_exclusion_filters`;
 *   PROJECT — DERIVED at query time from the senior's own projects (their
 *             clients). Derived entries have no row and cannot be deleted —
 *             they are recomputed on every read, so they can never go stale
 *             (and can never be forgotten, which is the point: the senior's own
 *             client is the one company they must never be offered).
 */
export const jobExclusionOriginSchema = z.enum(['MANUAL', 'PROJECT'])
