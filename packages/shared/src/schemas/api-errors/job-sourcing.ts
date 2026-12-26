import type { MessageDescriptor } from '@lingui/core'

/**
 * r5 Phase 1 (vacancy-sourcing store) error contract for the `job_opportunities`
 * domain. Codes only for what the core store delivers (opportunities, source
 * records, the record -> opportunity link, ADMIN team triage). Codes for
 * metering, why-matched, score components, assignment versions and scoped
 * dismissals depend on tables delivered by follow-up PRs and are added there.
 * All codes are static (no `{token}` params).
 *
 * r5 Phase 6 T0 adds the `/job-queue` codes (`JOB_QUEUE_*`). A visibility miss
 * has NO code of its own: an opportunity outside the viewer's scope answers
 * with the same `JOB_OPPORTUNITY_NOT_FOUND` 404 as one that does not exist, so
 * the two cannot be told apart (the open-opportunity precedent). None of the
 * queue codes names, counts or hints at another team's activity.
 */
export const JOB_SOURCING_ERROR_CODES = [
  'JOB_OPPORTUNITY_NOT_FOUND',
  'JOB_SOURCE_RECORD_NOT_FOUND',
  'JOB_SOURCE_RECORD_ALREADY_LINKED',
  'JOB_TRIAGE_ASSIGNMENT_NOT_ALLOWED',
  'JOB_QUEUE_POSSIBLE_DUPLICATE_CLAIMED',
  'JOB_QUEUE_REFRESH_REQUIRED',
  'JOB_QUEUE_CURSOR_MALFORMED',
  'JOB_QUEUE_VERSION_CONFLICT',
  'JOB_QUEUE_IDEMPOTENCY_CONFLICT',
  'JOB_QUEUE_POLICY_UNAVAILABLE',
  // r5 Phase 6 manual card (`POST /job-queue/manual`), both 422.
  'JOB_QUEUE_SENIOR_INELIGIBLE',
  'JOB_QUEUE_RESUME_UNUSABLE',
  // r5 Phase 6 manual card, 409: an opportunity with this application link already exists. Generic:
  // it names no team and no card.
  'JOB_QUEUE_MANUAL_DUPLICATE',
  // r5 Task 6.5: the ADMIN source switch (`PATCH /job-sourcing/sources/:id`).
  'JOB_SOURCE_NOT_FOUND',
  'JOB_SOURCE_NOT_READY',
  'JOB_SOURCE_AUTH_PAUSED',
  // r5 Task 6.4b, 404: the ADMIN unsubscribe names a subscription that does not exist.
  'JOB_TRIAGE_SUBSCRIPTION_NOT_FOUND',
  // Backlog 426, 409: the team already holds a live grant on this opportunity; `expiresAt` is that
  // grant's expiry (ISO instant), so the dialog can say until when. Revoke first to change it.
  'JOB_QUEUE_TRIAGE_ALREADY_GRANTED',
  // Backlog 426, 422: the opportunity is not a triage item (a live LEAD match, or EXCLUDED at its
  // current revision), so the ADMIN grant is refused.
  'JOB_QUEUE_TRIAGE_NOT_ELIGIBLE',
  // ADR 2026-11-03 §H.8, 503: the ADMIN manual run collected nothing and its model stage stopped on
  // the AI limits. Static: no provider, count or reset time.
  'JOB_SOURCING_AI_LIMITS_EXHAUSTED',
  // 503: a manual run collected nothing because no source completed (an error or a deliberate stop); the causes go to the log.
  'JOB_SOURCING_COLLECTION_FAILED',
  // External vacancy intake PR 2, 503: `POST /job-queue/manual/parse` could not reach the model, or
  // it timed out or answered unusably. Static: no provider and no cause.
  'JOB_QUEUE_PARSE_UNAVAILABLE',
  'JOB_SOURCING_SENIOR_REQUIRED',
  'JOB_EXCLUSION_VALUE_EMPTY',
] as const
export type JobSourcingErrorCode = (typeof JOB_SOURCING_ERROR_CODES)[number]

export const JOB_SOURCING_ERROR_PARAMS = {
  JOB_OPPORTUNITY_NOT_FOUND: [],
  JOB_SOURCE_RECORD_NOT_FOUND: [],
  JOB_SOURCE_RECORD_ALREADY_LINKED: [],
  JOB_TRIAGE_ASSIGNMENT_NOT_ALLOWED: [],
  JOB_QUEUE_POSSIBLE_DUPLICATE_CLAIMED: [],
  JOB_QUEUE_REFRESH_REQUIRED: [],
  JOB_QUEUE_CURSOR_MALFORMED: [],
  JOB_QUEUE_VERSION_CONFLICT: [],
  JOB_QUEUE_IDEMPOTENCY_CONFLICT: [],
  JOB_QUEUE_POLICY_UNAVAILABLE: [],
  JOB_QUEUE_SENIOR_INELIGIBLE: [],
  JOB_QUEUE_RESUME_UNUSABLE: [],
  JOB_QUEUE_MANUAL_DUPLICATE: [],
  JOB_SOURCE_NOT_FOUND: [],
  JOB_SOURCE_NOT_READY: [],
  JOB_SOURCE_AUTH_PAUSED: [],
  JOB_TRIAGE_SUBSCRIPTION_NOT_FOUND: [],
  JOB_QUEUE_TRIAGE_ALREADY_GRANTED: ['expiresAt'],
  JOB_QUEUE_TRIAGE_NOT_ELIGIBLE: [],
  JOB_SOURCING_AI_LIMITS_EXHAUSTED: [],
  JOB_SOURCING_COLLECTION_FAILED: [],
  JOB_QUEUE_PARSE_UNAVAILABLE: [],
  JOB_SOURCING_SENIOR_REQUIRED: [],
  JOB_EXCLUSION_VALUE_EMPTY: [],
} as const satisfies Record<JobSourcingErrorCode, readonly string[]>

export const JOB_SOURCING_ERROR_MESSAGES: Record<JobSourcingErrorCode, MessageDescriptor> = {
  JOB_OPPORTUNITY_NOT_FOUND: /* i18n */ {
    id: 'api-error.JOB_OPPORTUNITY_NOT_FOUND',
    message: 'Зовнішню вакансію не знайдено',
  },
  JOB_SOURCE_RECORD_NOT_FOUND: /* i18n */ {
    id: 'api-error.JOB_SOURCE_RECORD_NOT_FOUND',
    message: 'Запис джерела не знайдено',
  },
  JOB_SOURCE_RECORD_ALREADY_LINKED: /* i18n */ {
    id: 'api-error.JOB_SOURCE_RECORD_ALREADY_LINKED',
    message: 'Запис джерела вже прив’язано до вакансії',
  },
  JOB_TRIAGE_ASSIGNMENT_NOT_ALLOWED: /* i18n */ {
    id: 'api-error.JOB_TRIAGE_ASSIGNMENT_NOT_ALLOWED',
    message:
      'Цій команді не можна призначати вакансії на розгляд. Оновіть сторінку й виберіть іншу команду',
  },
  JOB_QUEUE_POSSIBLE_DUPLICATE_CLAIMED: /* i18n */ {
    id: 'api-error.JOB_QUEUE_POSSIBLE_DUPLICATE_CLAIMED',
    message:
      'Цього сеньйора вже подано на схожу вакансію. Перевірте її й підтвердьте запис подачі.',
  },
  JOB_QUEUE_REFRESH_REQUIRED: /* i18n */ {
    id: 'api-error.JOB_QUEUE_REFRESH_REQUIRED',
    message: 'Список застарів. Оновіть його.',
  },
  JOB_QUEUE_CURSOR_MALFORMED: /* i18n */ {
    id: 'api-error.JOB_QUEUE_CURSOR_MALFORMED',
    message: 'Не вдалося відкрити цю сторінку списку. Оновіть список.',
  },
  JOB_QUEUE_VERSION_CONFLICT: /* i18n */ {
    id: 'api-error.JOB_QUEUE_VERSION_CONFLICT',
    message: 'Дані змінилися. Оновіть картку й повторіть.',
  },
  JOB_QUEUE_IDEMPOTENCY_CONFLICT: /* i18n */ {
    id: 'api-error.JOB_QUEUE_IDEMPOTENCY_CONFLICT',
    message: 'Цей запит уже виконано з іншими даними. Оновіть картку й повторіть.',
  },
  JOB_QUEUE_POLICY_UNAVAILABLE: /* i18n */ {
    id: 'api-error.JOB_QUEUE_POLICY_UNAVAILABLE',
    message: 'Не вдалося перевірити доступ. Спробуйте пізніше.',
  },
  JOB_QUEUE_SENIOR_INELIGIBLE: /* i18n */ {
    id: 'api-error.JOB_QUEUE_SENIOR_INELIGIBLE',
    message:
      'Цього сеньйора не можна подати на цю вакансію від цієї команди. Оберіть іншого сеньйора або іншу команду.',
  },
  JOB_QUEUE_RESUME_UNUSABLE: /* i18n */ {
    id: 'api-error.JOB_QUEUE_RESUME_UNUSABLE',
    message: 'Це резюме не можна використати для цього сеньйора. Оберіть інше.',
  },
  JOB_QUEUE_MANUAL_DUPLICATE: /* i18n */ {
    id: 'api-error.JOB_QUEUE_MANUAL_DUPLICATE',
    message: 'Вакансія з цим посиланням уже є в системі. Нову картку не створено.',
  },
  JOB_SOURCE_NOT_FOUND: /* i18n */ {
    id: 'api-error.JOB_SOURCE_NOT_FOUND',
    message: 'Джерело вакансій не знайдено',
  },
  JOB_SOURCE_NOT_READY: /* i18n */ {
    id: 'api-error.JOB_SOURCE_NOT_READY',
    message:
      'Джерело ще не готове: завершіть налаштування (перевірка готовності, підключення, лічильник квоти), потім увімкніть його',
  },
  JOB_SOURCE_AUTH_PAUSED: /* i18n */ {
    id: 'api-error.JOB_SOURCE_AUTH_PAUSED',
    message:
      'Джерело призупинено, бо провайдер відмовив у доступі: спершу зніміть паузу, потім увімкніть його',
  },
  JOB_TRIAGE_SUBSCRIPTION_NOT_FOUND: /* i18n */ {
    id: 'api-error.JOB_TRIAGE_SUBSCRIPTION_NOT_FOUND',
    message: 'Підписку на розгляд не знайдено. Оновіть сторінку й повторіть.',
  },
  JOB_QUEUE_TRIAGE_ALREADY_GRANTED: /* i18n */ {
    id: 'api-error.JOB_QUEUE_TRIAGE_ALREADY_GRANTED',
    message: 'Ця команда вже бачить цю вакансію до кінця {expiresAt}. Виберіть іншу команду.',
  },
  JOB_QUEUE_TRIAGE_NOT_ELIGIBLE: /* i18n */ {
    id: 'api-error.JOB_QUEUE_TRIAGE_NOT_ELIGIBLE',
    message:
      'Цю вакансію вже не можна призначити команді: для неї знайшовся сеньйор або її прибрали з черги.',
  },
  JOB_SOURCING_AI_LIMITS_EXHAUSTED: /* i18n */ {
    id: 'api-error.JOB_SOURCING_AI_LIMITS_EXHAUSTED',
    message:
      'Пошук вакансій тимчасово недоступний: ліміти AI-моделей вичерпано. Спробуйте пізніше.',
  },
  JOB_SOURCING_COLLECTION_FAILED: /* i18n */ {
    id: 'api-error.JOB_SOURCING_COLLECTION_FAILED',
    message: 'Збір не вдався: жодне джерело не відпрацювало. Спробуйте пізніше.',
  },
  JOB_QUEUE_PARSE_UNAVAILABLE: /* i18n */ {
    id: 'api-error.JOB_QUEUE_PARSE_UNAVAILABLE',
    message: 'Розпізнавання тексту зараз недоступне. Спробуйте ще раз або заповніть поля вручну.',
  },
  JOB_SOURCING_SENIOR_REQUIRED: /* i18n */ {
    id: 'api-error.JOB_SOURCING_SENIOR_REQUIRED',
    message: 'Виберіть сеньйора, щоб побачити вакансії для нього',
  },
  JOB_EXCLUSION_VALUE_EMPTY: /* i18n */ {
    id: 'api-error.JOB_EXCLUSION_VALUE_EMPTY',
    message: 'Запис стоп-листа має містити хоча б одну літеру або цифру',
  },
}

export const JOB_SOURCING_ERROR_FALLBACK_EN: Record<JobSourcingErrorCode, string> = {
  JOB_OPPORTUNITY_NOT_FOUND: 'External vacancy not found',
  JOB_SOURCE_RECORD_NOT_FOUND: 'Source record not found',
  JOB_SOURCE_RECORD_ALREADY_LINKED: 'This source record is already linked to a vacancy',
  JOB_TRIAGE_ASSIGNMENT_NOT_ALLOWED:
    'Vacancies cannot be assigned to this team for review. Refresh the page and choose another team',
  JOB_QUEUE_POSSIBLE_DUPLICATE_CLAIMED:
    'This senior has already been submitted to a similar vacancy. Review it and confirm to log the submission.',
  JOB_QUEUE_REFRESH_REQUIRED: 'The list is out of date. Refresh it.',
  JOB_QUEUE_CURSOR_MALFORMED: 'This page of the list could not be opened. Refresh the list.',
  JOB_QUEUE_VERSION_CONFLICT: 'The data has changed. Refresh the card and try again.',
  JOB_QUEUE_IDEMPOTENCY_CONFLICT:
    'This request was already made with different data. Refresh the card and try again.',
  JOB_QUEUE_POLICY_UNAVAILABLE: 'Access could not be checked. Try again later.',
  JOB_QUEUE_SENIOR_INELIGIBLE:
    'This senior cannot be submitted to this vacancy from this team. Choose another senior or another team.',
  JOB_QUEUE_RESUME_UNUSABLE: 'This resume cannot be used for this senior. Choose another one.',
  JOB_QUEUE_MANUAL_DUPLICATE: 'A vacancy with this link already exists. No new card was created.',
  JOB_SOURCE_NOT_FOUND: 'The source was not found',
  JOB_SOURCE_NOT_READY:
    'The source is not ready yet: finish its setup (readiness check, connection, quota meter), then switch it on',
  JOB_SOURCE_AUTH_PAUSED:
    'The source is paused because the provider refused access: clear the pause first, then switch it on',
  JOB_TRIAGE_SUBSCRIPTION_NOT_FOUND:
    'Triage subscription not found. Refresh the page and try again.',
  JOB_QUEUE_TRIAGE_ALREADY_GRANTED:
    'This team can already see this vacancy until the end of {expiresAt}. Choose another team.',
  JOB_QUEUE_TRIAGE_NOT_ELIGIBLE:
    'This vacancy can no longer be assigned to a team: a senior now matches it, or it has left the queue.',
  JOB_SOURCING_AI_LIMITS_EXHAUSTED:
    'Vacancy search is temporarily unavailable: AI model limits are used up. Try again later.',
  JOB_SOURCING_COLLECTION_FAILED: 'Collection failed: no source completed. Try again later.',
  JOB_QUEUE_PARSE_UNAVAILABLE:
    'Reading the vacancy text is unavailable right now. Try again or fill in the fields by hand.',
  JOB_SOURCING_SENIOR_REQUIRED: 'Choose a senior to see their vacancies',
  JOB_EXCLUSION_VALUE_EMPTY: 'A stop-list entry needs at least one letter or digit',
}
