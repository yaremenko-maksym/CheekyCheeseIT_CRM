import type { MessageDescriptor } from '@lingui/core'

/**
 * task-i18n-stage4-task3 (Track A). Error codes for `documents`/`contracts`/
 * `teams`/`legends`/`approvals`/`interviews`/`notifications` throw-sites
 * that used to carry a literal Russian or English message — `apiError()`
 * call sites now route through these codes instead. Source locale is
 * Ukrainian (spec decision: Russian leaves the product; see `CONTEXT.md`).
 *
 * Two codes keep their PRE-EXISTING literal names
 * (`ADMIN_DOES_NOT_SIGN_CONTRACTS`, `LEGAL_NAME_REQUIRED`) rather than a
 * fresh `<MODULE>_...` name: `apps/web/app/components/onboarding/
 * SignContractStep.tsx` already matched the raw exception message against
 * these exact strings via `.includes()` (task plan Step 1, "сообщение =
 * идентификатор" — COPY-H-api-3) — this PR switches that call site to
 * `getApiErrorCode(err) === '<name>'`, so keeping the name avoids a
 * pointless rename on both sides of the same PR.
 *
 * A number of codes here are reused ACROSS this file's own modules, and a
 * few reuse codes Task 1 already registered in `auth-users-projects.ts`
 * (`USER_NOT_FOUND`, `PROJECT_NOT_FOUND`, `SENIOR_NOT_FOUND`,
 * `DROP_NOT_FOUND`, `HR_REQUIRED_MINIMUM_ONE`,
 * `JUNIOR_ALREADY_ON_ANOTHER_PROJECT`) — dedupe is deliberate (audit §696
 * п.5 / lesson #7, task-i18n-stage4-lessons-701): the underlying refusal is
 * the same across call sites, and no distinguishing context is lost by
 * sharing one code. Reused codes are declared in `auth-users-projects.ts`
 * and are NOT redeclared here (would fail this file's own
 * "no code declared twice" invariant test).
 *
 * `role`/`category`/`expectedRole`/`actualRole`/`status` params are ICU
 * `select` enum values, never PII (lesson #4 — no raw enum leaks into text,
 * `CONTEXT.md` glossary labels only). `mimeType`/`declaredMime`/
 * `detectedMime`/`maxMb`/`keys` are technical values with no personal data.
 */
export const DOCUMENTS_CONTRACTS_NOTIFICATIONS_ERROR_CODES = [
  // documents
  'DOCUMENT_MIME_NOT_ALLOWED',
  'DOCUMENT_CONTENT_UNRECOGNIZED',
  'DOCUMENT_CONTENT_TYPE_MISMATCH',
  'DOCUMENT_TOO_LARGE',
  'DOCUMENT_PROJECT_ID_REQUIRED',
  'DOCUMENT_NOT_FOUND',
  'DOCUMENT_DELETE_OWNER_OR_ADMIN_ONLY',
  'DOCUMENT_RESTORE_ADMIN_ONLY',
  'DOCUMENT_HARD_DELETE_ADMIN_ONLY',
  'DOCUMENT_HARD_DELETE_REQUIRES_SOFT_DELETE',
  'DOCUMENT_OWNED_BY_TRANSACTION',
  'DOCUMENT_DELETE_STORAGE_FAILED',
  'DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN',
  'DOCUMENT_UPLOAD_SELF_ONLY',
  'DOCUMENT_UPLOAD_RECEIPT_SELF_ONLY',
  'DOCUMENT_UPLOAD_CONTRACT_RESTRICTED',
  'DOCUMENT_UPLOAD_AVATAR_SELF_ONLY',
  'DOCUMENT_UPLOAD_INVOICE_FORBIDDEN',
  'DOCUMENT_MULTIPART_REQUIRED',
  'DOCUMENT_FILE_FIELD_MISSING',
  'DOCUMENT_UPLOAD_TOO_MANY_PARTS',
  // contracts
  'CONTRACT_TEMPLATE_INVALID_ROLE',
  'CONTRACT_TEMPLATE_NOT_FOUND',
  'CONTRACT_TEMPLATE_ADMIN_NONE',
  'CONTRACT_TEMPLATE_ADMIN_PUBLISH_FORBIDDEN',
  'CONTRACT_TEMPLATE_DUPLICATE_ACTIVE',
  'CONTRACT_VIEW_SELF_ONLY',
  'SIGNED_CONTRACT_NOT_FOUND',
  'CONTRACT_ADMIN_NOT_ALLOWED',
  'CONTRACT_MANAGER_NOT_ALLOWED',
  'CONTRACT_NOT_EDITABLE',
  'CONTRACT_NOT_DRAFT',
  'CONTRACT_STATUS_CHANGED',
  'CONTRACT_ALREADY_STATUS_CANNOT_REVERT',
  'CONTRACT_NOT_READY',
  'CONTRACT_TEXT_CHANGED',
  'CONTRACT_SIGN_ACCOUNT_CHANGED',
  'CONTRACT_UNKNOWN_CUSTOM_VARIABLE_KEYS',
  'CONTRACT_UNFILLED_PLACEHOLDER',
  'CONTRACT_BODY_UNFILLED_PLACEHOLDER',
  'CONTRACT_COMPANY_DETAILS_MISSING',
  'COMPANY_DETAILS_STALE',
  'EMPLOYEE_CONTRACT_NOT_FOUND',
  'ADMIN_DOES_NOT_SIGN_CONTRACTS',
  'LEGAL_NAME_REQUIRED',
  // teams
  'TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM',
  'TEAM_NOT_FOUND',
  'TEAM_SENIOR_SHARE_OVERRIDE_TEAM_LEVEL_FORBIDDEN',
  'TEAM_ALREADY_ARCHIVED',
  'ARCHIVED_USER_CANNOT_JOIN_TEAM',
  'TEAM_NO_ACTIVE_SENIOR_FOR_ARCHIVE',
  'TEAM_NOT_ARCHIVED',
  'TEAM_RESTORES_ANOTHER_TEAM',
  'TEAM_ADMIN_CANNOT_BE_MEMBER',
  'TEAM_ROLE_CANNOT_BE_MEMBER',
  'TEAM_ADD_SENIOR_ADMIN_ONLY',
  'TEAM_ADD_DROP_ADMIN_ONLY',
  'TEAM_ADD_MANAGER_ADMIN_ONLY',
  'TEAM_REMOVE_MANAGER_ADMIN_ONLY',
  'TEAM_ALREADY_HAS_SENIOR',
  'TEAM_ALREADY_HAS_DROP',
  'TEAM_DROP_ON_OTHER_DROP_TEAM',
  'TEAM_USER_ALREADY_MEMBER',
  'TEAM_MEMBER_NOT_FOUND',
  'TEAM_CANNOT_REMOVE_SENIOR',
  'TEAM_ACCOUNTANT_REQUIRED_MINIMUM_ONE',
  'TEAM_USER_NOT_FOUND_OR_WRONG_ROLE',
  'TEAM_UNEXPECTED_USER_ROLE',
  'TEAM_DROP_TEAMS_ONLY',
  // legends
  'LEGEND_ACCESS_DENIED',
  'LEGEND_EDIT_ACCESS_DENIED',
  'LEGEND_UPSERT_FAILED',
  'LEGEND_NOT_FOUND',
  // approvals
  'APPROVAL_NOT_FOUND_OR_CLOSED',
  'APPROVAL_ALREADY_DECIDED',
  'APPROVAL_PROPOSAL_CHANGED',
  // interviews
  'INTERVIEW_NO_ACTIVE_TEAM',
  'INTERVIEW_SENIOR_ID_REQUIRED',
  'INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS',
  'INTERVIEW_JUNIOR_FORBIDDEN',
  'INTERVIEW_NOT_FOUND',
  'INTERVIEW_PROJECT_ALREADY_EXISTS',
  'INTERVIEW_HIRE_PROJECT_REQUIRED',
  'INTERVIEW_HR_SUMMARY_FORBIDDEN',
  'INTERVIEW_DROP_FORBIDDEN',
  'INTERVIEW_SENIOR_ID_INVALID',
  // notifications
  'NOTIFICATION_NOT_FOUND',
] as const
export type DocumentsContractsNotificationsErrorCode =
  (typeof DOCUMENTS_CONTRACTS_NOTIFICATIONS_ERROR_CODES)[number]

export const DOCUMENTS_CONTRACTS_NOTIFICATIONS_ERROR_PARAMS = {
  DOCUMENT_MIME_NOT_ALLOWED: [],
  DOCUMENT_CONTENT_UNRECOGNIZED: [],
  DOCUMENT_CONTENT_TYPE_MISMATCH: [],
  DOCUMENT_TOO_LARGE: ['maxMb'],
  DOCUMENT_PROJECT_ID_REQUIRED: [],
  DOCUMENT_NOT_FOUND: [],
  DOCUMENT_DELETE_OWNER_OR_ADMIN_ONLY: [],
  DOCUMENT_RESTORE_ADMIN_ONLY: [],
  DOCUMENT_HARD_DELETE_ADMIN_ONLY: [],
  DOCUMENT_HARD_DELETE_REQUIRES_SOFT_DELETE: [],
  DOCUMENT_OWNED_BY_TRANSACTION: [],
  DOCUMENT_DELETE_STORAGE_FAILED: [],
  DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN: ['category'],
  DOCUMENT_UPLOAD_SELF_ONLY: [],
  DOCUMENT_UPLOAD_RECEIPT_SELF_ONLY: [],
  DOCUMENT_UPLOAD_CONTRACT_RESTRICTED: [],
  DOCUMENT_UPLOAD_AVATAR_SELF_ONLY: [],
  DOCUMENT_UPLOAD_INVOICE_FORBIDDEN: [],
  DOCUMENT_MULTIPART_REQUIRED: [],
  DOCUMENT_FILE_FIELD_MISSING: [],
  DOCUMENT_UPLOAD_TOO_MANY_PARTS: [],
  CONTRACT_TEMPLATE_INVALID_ROLE: [],
  CONTRACT_TEMPLATE_NOT_FOUND: [],
  CONTRACT_TEMPLATE_ADMIN_NONE: [],
  CONTRACT_TEMPLATE_ADMIN_PUBLISH_FORBIDDEN: [],
  CONTRACT_TEMPLATE_DUPLICATE_ACTIVE: [],
  CONTRACT_VIEW_SELF_ONLY: [],
  SIGNED_CONTRACT_NOT_FOUND: [],
  CONTRACT_ADMIN_NOT_ALLOWED: [],
  CONTRACT_MANAGER_NOT_ALLOWED: [],
  CONTRACT_NOT_EDITABLE: [],
  CONTRACT_NOT_DRAFT: [],
  CONTRACT_STATUS_CHANGED: [],
  CONTRACT_ALREADY_STATUS_CANNOT_REVERT: ['status'],
  CONTRACT_NOT_READY: [],
  CONTRACT_TEXT_CHANGED: [],
  CONTRACT_SIGN_ACCOUNT_CHANGED: [],
  CONTRACT_UNKNOWN_CUSTOM_VARIABLE_KEYS: ['keys'],
  CONTRACT_UNFILLED_PLACEHOLDER: ['fields', 'more', 'unsaved'],
  CONTRACT_BODY_UNFILLED_PLACEHOLDER: ['source'],
  CONTRACT_COMPANY_DETAILS_MISSING: ['fields'],
  COMPANY_DETAILS_STALE: [],
  EMPLOYEE_CONTRACT_NOT_FOUND: [],
  ADMIN_DOES_NOT_SIGN_CONTRACTS: [],
  LEGAL_NAME_REQUIRED: [],
  TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM: [],
  TEAM_NOT_FOUND: [],
  TEAM_SENIOR_SHARE_OVERRIDE_TEAM_LEVEL_FORBIDDEN: [],
  TEAM_ALREADY_ARCHIVED: [],
  ARCHIVED_USER_CANNOT_JOIN_TEAM: [],
  TEAM_NO_ACTIVE_SENIOR_FOR_ARCHIVE: [],
  TEAM_NOT_ARCHIVED: [],
  TEAM_RESTORES_ANOTHER_TEAM: [],
  TEAM_ADMIN_CANNOT_BE_MEMBER: [],
  TEAM_ROLE_CANNOT_BE_MEMBER: [],
  TEAM_ADD_SENIOR_ADMIN_ONLY: [],
  TEAM_ADD_DROP_ADMIN_ONLY: [],
  TEAM_ADD_MANAGER_ADMIN_ONLY: [],
  TEAM_REMOVE_MANAGER_ADMIN_ONLY: [],
  TEAM_ALREADY_HAS_SENIOR: [],
  TEAM_ALREADY_HAS_DROP: [],
  TEAM_DROP_ON_OTHER_DROP_TEAM: [],
  TEAM_USER_ALREADY_MEMBER: [],
  TEAM_MEMBER_NOT_FOUND: [],
  TEAM_CANNOT_REMOVE_SENIOR: [],
  TEAM_ACCOUNTANT_REQUIRED_MINIMUM_ONE: [],
  TEAM_USER_NOT_FOUND_OR_WRONG_ROLE: [],
  TEAM_UNEXPECTED_USER_ROLE: ['expectedRole', 'actualRole'],
  TEAM_DROP_TEAMS_ONLY: [],
  LEGEND_ACCESS_DENIED: [],
  LEGEND_EDIT_ACCESS_DENIED: [],
  LEGEND_UPSERT_FAILED: [],
  LEGEND_NOT_FOUND: [],
  APPROVAL_NOT_FOUND_OR_CLOSED: [],
  APPROVAL_ALREADY_DECIDED: [],
  APPROVAL_PROPOSAL_CHANGED: [],
  INTERVIEW_NO_ACTIVE_TEAM: [],
  INTERVIEW_SENIOR_ID_REQUIRED: [],
  INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS: [],
  INTERVIEW_JUNIOR_FORBIDDEN: [],
  INTERVIEW_NOT_FOUND: [],
  INTERVIEW_PROJECT_ALREADY_EXISTS: [],
  INTERVIEW_HIRE_PROJECT_REQUIRED: [],
  INTERVIEW_HR_SUMMARY_FORBIDDEN: [],
  INTERVIEW_DROP_FORBIDDEN: [],
  INTERVIEW_SENIOR_ID_INVALID: [],
  NOTIFICATION_NOT_FOUND: [],
} as const satisfies Record<DocumentsContractsNotificationsErrorCode, readonly string[]>

export const DOCUMENTS_CONTRACTS_NOTIFICATIONS_ERROR_MESSAGES: Record<
  DocumentsContractsNotificationsErrorCode,
  MessageDescriptor
> = {
  DOCUMENT_MIME_NOT_ALLOWED: /* i18n */ {
    id: 'api-error.DOCUMENT_MIME_NOT_ALLOWED',
    message: 'Такий тип файлу не підтримується. Дозволені формати: PDF, JPEG, PNG, WEBP, HEIC',
  },
  DOCUMENT_CONTENT_UNRECOGNIZED: /* i18n */ {
    id: 'api-error.DOCUMENT_CONTENT_UNRECOGNIZED',
    message: 'Не вдалося обробити файл — можливо, він пошкоджений. Спробуйте інший',
  },
  DOCUMENT_CONTENT_TYPE_MISMATCH: /* i18n */ {
    id: 'api-error.DOCUMENT_CONTENT_TYPE_MISMATCH',
    message:
      'Вміст файлу не збігається з його розширенням — збережіть його заново й спробуйте ще раз',
  },
  DOCUMENT_TOO_LARGE: /* i18n */ {
    id: 'api-error.DOCUMENT_TOO_LARGE',
    message: 'Файл більший за {maxMb} МБ',
  },
  DOCUMENT_PROJECT_ID_REQUIRED: /* i18n */ {
    id: 'api-error.DOCUMENT_PROJECT_ID_REQUIRED',
    message: 'Виберіть проєкт — без нього контракт завантажити не можна',
  },
  DOCUMENT_NOT_FOUND: /* i18n */ {
    id: 'api-error.DOCUMENT_NOT_FOUND',
    message: 'Документ не знайдено',
  },
  DOCUMENT_DELETE_OWNER_OR_ADMIN_ONLY: /* i18n */ {
    id: 'api-error.DOCUMENT_DELETE_OWNER_OR_ADMIN_ONLY',
    message: 'Видалити документ може лише власник або адміністратор',
  },
  DOCUMENT_RESTORE_ADMIN_ONLY: /* i18n */ {
    id: 'api-error.DOCUMENT_RESTORE_ADMIN_ONLY',
    message: 'Відновити документ може лише адміністратор',
  },
  DOCUMENT_HARD_DELETE_ADMIN_ONLY: /* i18n */ {
    id: 'api-error.DOCUMENT_HARD_DELETE_ADMIN_ONLY',
    message: 'Видалити документ остаточно може лише адміністратор',
  },
  DOCUMENT_HARD_DELETE_REQUIRES_SOFT_DELETE: /* i18n */ {
    id: 'api-error.DOCUMENT_HARD_DELETE_REQUIRES_SOFT_DELETE',
    message: 'Спершу перенесіть документ в архів, а потім видаліть остаточно',
  },
  DOCUMENT_OWNED_BY_TRANSACTION: /* i18n */ {
    id: 'api-error.DOCUMENT_OWNED_BY_TRANSACTION',
    message: 'Цей документ належить до транзакції, тому видалити його не можна',
  },
  DOCUMENT_DELETE_STORAGE_FAILED: /* i18n */ {
    id: 'api-error.DOCUMENT_DELETE_STORAGE_FAILED',
    message:
      'Сховище файлів не відповідає, тому документ не видалено. Спробуйте ще раз за хвилину.',
  },
  DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN: /* i18n */ {
    id: 'api-error.DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN',
    message:
      'Вам недоступне завантаження {category, select, RESUME {резюме} SCAN {сканів} RECEIPT {чеків} LOGO {логотипів} other {таких документів}}',
  },
  DOCUMENT_UPLOAD_SELF_ONLY: /* i18n */ {
    id: 'api-error.DOCUMENT_UPLOAD_SELF_ONLY',
    message: 'Завантажувати можна лише власні документи',
  },
  DOCUMENT_UPLOAD_RECEIPT_SELF_ONLY: /* i18n */ {
    id: 'api-error.DOCUMENT_UPLOAD_RECEIPT_SELF_ONLY',
    message: 'Чек можна завантажити лише для себе',
  },
  DOCUMENT_UPLOAD_CONTRACT_RESTRICTED: /* i18n */ {
    id: 'api-error.DOCUMENT_UPLOAD_CONTRACT_RESTRICTED',
    message: 'Адміністратор завантажує будь-який контракт, а сеньйор і дроп — лише свій',
  },
  DOCUMENT_UPLOAD_AVATAR_SELF_ONLY: /* i18n */ {
    id: 'api-error.DOCUMENT_UPLOAD_AVATAR_SELF_ONLY',
    message: 'Аватар можна завантажити лише для власного профілю',
  },
  DOCUMENT_UPLOAD_INVOICE_FORBIDDEN: /* i18n */ {
    id: 'api-error.DOCUMENT_UPLOAD_INVOICE_FORBIDDEN',
    message: 'Рахунки створює система — завантажити їх вручну не можна',
  },
  DOCUMENT_MULTIPART_REQUIRED: /* i18n */ {
    id: 'api-error.DOCUMENT_MULTIPART_REQUIRED',
    message: 'Файл не передано — виберіть файл і спробуйте ще раз',
  },
  DOCUMENT_FILE_FIELD_MISSING: /* i18n */ {
    id: 'api-error.DOCUMENT_FILE_FIELD_MISSING',
    message: 'Файл не передано — виберіть файл і спробуйте ще раз',
  },
  DOCUMENT_UPLOAD_TOO_MANY_PARTS: /* i18n */ {
    id: 'api-error.DOCUMENT_UPLOAD_TOO_MANY_PARTS',
    message: 'Забагато файлів. Додайте лише один файл і спробуйте ще раз.',
  },
  CONTRACT_TEMPLATE_INVALID_ROLE: /* i18n */ {
    id: 'api-error.CONTRACT_TEMPLATE_INVALID_ROLE',
    message: 'Некоректна роль шаблону договору',
  },
  CONTRACT_TEMPLATE_NOT_FOUND: /* i18n */ {
    id: 'api-error.CONTRACT_TEMPLATE_NOT_FOUND',
    message: 'Шаблон договору не знайдено',
  },
  CONTRACT_TEMPLATE_ADMIN_NONE: /* i18n */ {
    id: 'api-error.CONTRACT_TEMPLATE_ADMIN_NONE',
    message: 'Для адміністратора немає шаблону договору',
  },
  CONTRACT_TEMPLATE_ADMIN_PUBLISH_FORBIDDEN: /* i18n */ {
    id: 'api-error.CONTRACT_TEMPLATE_ADMIN_PUBLISH_FORBIDDEN',
    message: 'Опублікувати шаблон договору адміністратора не можна',
  },
  CONTRACT_TEMPLATE_DUPLICATE_ACTIVE: /* i18n */ {
    id: 'api-error.CONTRACT_TEMPLATE_DUPLICATE_ACTIVE',
    message: 'Активний шаблон договору для цієї ролі вже існує',
  },
  CONTRACT_VIEW_SELF_ONLY: /* i18n */ {
    id: 'api-error.CONTRACT_VIEW_SELF_ONLY',
    message: 'Переглянути можна лише власний контракт',
  },
  SIGNED_CONTRACT_NOT_FOUND: /* i18n */ {
    id: 'api-error.SIGNED_CONTRACT_NOT_FOUND',
    message: 'Підписаний контракт не знайдено',
  },
  CONTRACT_ADMIN_NOT_ALLOWED: /* i18n */ {
    id: 'api-error.CONTRACT_ADMIN_NOT_ALLOWED',
    message: 'Адміністратор не може мати трудовий контракт',
  },
  CONTRACT_MANAGER_NOT_ALLOWED: /* i18n */ {
    id: 'api-error.CONTRACT_MANAGER_NOT_ALLOWED',
    message: 'Менеджеру не потрібен трудовий контракт',
  },
  CONTRACT_NOT_EDITABLE: /* i18n */ {
    id: 'api-error.CONTRACT_NOT_EDITABLE',
    message: 'Контракт більше не можна редагувати',
  },
  CONTRACT_NOT_DRAFT: /* i18n */ {
    id: 'api-error.CONTRACT_NOT_DRAFT',
    message: 'Контракт більше не чернетка — оновіть сторінку',
  },
  CONTRACT_STATUS_CHANGED: /* i18n */ {
    id: 'api-error.CONTRACT_STATUS_CHANGED',
    message: 'Статус контракту щойно змінився — сторінку вже оновлено',
  },
  CONTRACT_ALREADY_STATUS_CANNOT_REVERT: /* i18n */ {
    id: 'api-error.CONTRACT_ALREADY_STATUS_CANNOT_REVERT',
    message:
      'Повернути в чернетку не можна: контракт уже {status, select, DRAFT {є чернеткою} READY_TO_SIGN {очікує підпису} SIGNED {підписано} CANCELLED {скасовано} other {в іншому статусі}}',
  },
  CONTRACT_NOT_READY: /* i18n */ {
    id: 'api-error.CONTRACT_NOT_READY',
    message: 'Контракт не готовий до підпису',
  },
  CONTRACT_TEXT_CHANGED: /* i18n */ {
    id: 'api-error.CONTRACT_TEXT_CHANGED',
    message:
      'Текст контракту змінився, поки сторінка була відкрита. Прочитайте нову версію та підпишіть її.',
  },
  CONTRACT_SIGN_ACCOUNT_CHANGED: /* i18n */ {
    id: 'api-error.CONTRACT_SIGN_ACCOUNT_CHANGED',
    message:
      'У цьому браузері вже інший акаунт, тому контракт не підписано. Оновіть сторінку й перевірте, під ким ви увійшли',
  },
  CONTRACT_UNKNOWN_CUSTOM_VARIABLE_KEYS: /* i18n */ {
    id: 'api-error.CONTRACT_UNKNOWN_CUSTOM_VARIABLE_KEYS',
    message: 'У шаблоні немає таких змінних: {keys}',
  },
  CONTRACT_UNFILLED_PLACEHOLDER: /* i18n */ {
    id: 'api-error.CONTRACT_UNFILLED_PLACEHOLDER',
    message:
      '{unsaved, select, yes {Значення за замовчуванням ще не збережено — натисніть «Готовий до підписання» у формі заповнення. } other {}}Заповніть поля, перш ніж позначати контракт готовим до підписання — вони порожні або ще містять позначку «[ВПИШИ: …]»: {fields}{more, plural, =0 {} one { і ще # поле} few { і ще # поля} many { і ще # полів} other { і ще # поля}}',
  },
  CONTRACT_BODY_UNFILLED_PLACEHOLDER: /* i18n */ {
    id: 'api-error.CONTRACT_BODY_UNFILLED_PLACEHOLDER',
    message:
      '{source, select, profile {У профілі співробітника} other {У тексті контракту}} лишилася позначка «[ВПИШИ: …]» або незаповнена змінна — заповніть її, перш ніж позначати контракт готовим до підписання',
  },
  CONTRACT_COMPANY_DETAILS_MISSING: /* i18n */ {
    id: 'api-error.CONTRACT_COMPANY_DETAILS_MISSING',
    message:
      'У реквізитах компанії не заповнено: {fields}. Без них контракт не можна позначити готовим до підписання. Заповніть їх на сторінці «Реквізити компанії». Вона доступна лише адміністратору.',
  },
  COMPANY_DETAILS_STALE: /* i18n */ {
    id: 'api-error.COMPANY_DETAILS_STALE',
    message:
      'Реквізити компанії щойно змінив інший адміністратор. Завантажте нові значення та повторіть зміни.',
  },
  EMPLOYEE_CONTRACT_NOT_FOUND: /* i18n */ {
    id: 'api-error.EMPLOYEE_CONTRACT_NOT_FOUND',
    message: 'Активний трудовий контракт для цього користувача не знайдено',
  },
  ADMIN_DOES_NOT_SIGN_CONTRACTS: /* i18n */ {
    id: 'api-error.ADMIN_DOES_NOT_SIGN_CONTRACTS',
    message: 'Адміністратор не підписує контракт — підписувати нема чого',
  },
  LEGAL_NAME_REQUIRED: /* i18n */ {
    id: 'api-error.LEGAL_NAME_REQUIRED',
    message: 'Юридичне ПІБ не заповнено. Зверніться до адміністратора',
  },
  TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM: /* i18n */ {
    id: 'api-error.TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM',
    message: 'Сеньйор уже перебуває в іншій активній команді',
  },
  TEAM_NOT_FOUND: /* i18n */ {
    id: 'api-error.TEAM_NOT_FOUND',
    message: 'Команду не знайдено',
  },
  TEAM_SENIOR_SHARE_OVERRIDE_TEAM_LEVEL_FORBIDDEN: /* i18n */ {
    id: 'api-error.TEAM_SENIOR_SHARE_OVERRIDE_TEAM_LEVEL_FORBIDDEN',
    message: 'Змінити частку сеньйора на рівні команди може лише адміністратор',
  },
  TEAM_ALREADY_ARCHIVED: /* i18n */ {
    id: 'api-error.TEAM_ALREADY_ARCHIVED',
    message: 'Команду вже заархівовано',
  },
  ARCHIVED_USER_CANNOT_JOIN_TEAM: /* i18n */ {
    id: 'api-error.ARCHIVED_USER_CANNOT_JOIN_TEAM',
    message: 'Користувача заархівовано — додати до команди не можна',
  },
  TEAM_NO_ACTIVE_SENIOR_FOR_ARCHIVE: /* i18n */ {
    id: 'api-error.TEAM_NO_ACTIVE_SENIOR_FOR_ARCHIVE',
    message: 'У команді немає активного сеньйора — заархівувати її не можна',
  },
  TEAM_NOT_ARCHIVED: /* i18n */ {
    id: 'api-error.TEAM_NOT_ARCHIVED',
    message: 'Команду не заархівовано',
  },
  TEAM_RESTORES_ANOTHER_TEAM: /* i18n */ {
    id: 'api-error.TEAM_RESTORES_ANOTHER_TEAM',
    message:
      'Цю команду відновити не можна: її дроп або сеньйор повертається з архіву з іншою командою. Натомість відновіть ту його команду, яку архівували останньою',
  },
  TEAM_ADMIN_CANNOT_BE_MEMBER: /* i18n */ {
    id: 'api-error.TEAM_ADMIN_CANNOT_BE_MEMBER',
    message: 'Адміністратор не може бути учасником команди',
  },
  TEAM_ROLE_CANNOT_BE_MEMBER: /* i18n */ {
    id: 'api-error.TEAM_ROLE_CANNOT_BE_MEMBER',
    message: 'Користувач із цією роллю не може бути учасником команди',
  },
  TEAM_ADD_SENIOR_ADMIN_ONLY: /* i18n */ {
    id: 'api-error.TEAM_ADD_SENIOR_ADMIN_ONLY',
    message: 'Додати сеньйора до команди може лише адміністратор',
  },
  TEAM_ADD_DROP_ADMIN_ONLY: /* i18n */ {
    id: 'api-error.TEAM_ADD_DROP_ADMIN_ONLY',
    message: 'Додати дропа до команди може лише адміністратор',
  },
  TEAM_ADD_MANAGER_ADMIN_ONLY: /* i18n */ {
    id: 'api-error.TEAM_ADD_MANAGER_ADMIN_ONLY',
    message: 'Додати менеджера до команди може лише адміністратор',
  },
  TEAM_REMOVE_MANAGER_ADMIN_ONLY: /* i18n */ {
    id: 'api-error.TEAM_REMOVE_MANAGER_ADMIN_ONLY',
    message: 'Прибрати менеджера з команди може лише адміністратор',
  },
  TEAM_ALREADY_HAS_SENIOR: /* i18n */ {
    id: 'api-error.TEAM_ALREADY_HAS_SENIOR',
    message: 'У команді вже є сеньйор',
  },
  TEAM_ALREADY_HAS_DROP: /* i18n */ {
    id: 'api-error.TEAM_ALREADY_HAS_DROP',
    message: 'У команді вже є дроп',
  },
  TEAM_DROP_ON_OTHER_DROP_TEAM: /* i18n */ {
    id: 'api-error.TEAM_DROP_ON_OTHER_DROP_TEAM',
    message: 'Цей дроп уже входить до іншої команди дропа',
  },
  TEAM_USER_ALREADY_MEMBER: /* i18n */ {
    id: 'api-error.TEAM_USER_ALREADY_MEMBER',
    message: 'Користувач уже є учасником команди',
  },
  TEAM_MEMBER_NOT_FOUND: /* i18n */ {
    id: 'api-error.TEAM_MEMBER_NOT_FOUND',
    message: 'Учасника команди не знайдено',
  },
  TEAM_CANNOT_REMOVE_SENIOR: /* i18n */ {
    id: 'api-error.TEAM_CANNOT_REMOVE_SENIOR',
    message: 'Прибрати сеньйора з команди не можна — заархівуйте саму команду',
  },
  TEAM_ACCOUNTANT_REQUIRED_MINIMUM_ONE: /* i18n */ {
    id: 'api-error.TEAM_ACCOUNTANT_REQUIRED_MINIMUM_ONE',
    message: 'Цей розділ недоступний для вашої ролі',
  },
  TEAM_USER_NOT_FOUND_OR_WRONG_ROLE: /* i18n */ {
    id: 'api-error.TEAM_USER_NOT_FOUND_OR_WRONG_ROLE',
    message: 'Вказаного користувача не знайдено або він має невідповідну роль',
  },
  TEAM_UNEXPECTED_USER_ROLE: /* i18n */ {
    id: 'api-error.TEAM_UNEXPECTED_USER_ROLE',
    message:
      'Потрібен {expectedRole, select, ADMIN {адміністратор} SENIOR {сеньйор} JUNIOR {джуніор} HR {HR} ACCOUNTANT {бухгалтер} DROP {дроп} MANAGER {менеджер} other {співробітник}}, ' +
      'а вибраний користувач — {actualRole, select, ADMIN {адміністратор} SENIOR {сеньйор} JUNIOR {джуніор} HR {HR} ACCOUNTANT {бухгалтер} DROP {дроп} MANAGER {менеджер} other {співробітник}}',
  },
  TEAM_DROP_TEAMS_ONLY: /* i18n */ {
    id: 'api-error.TEAM_DROP_TEAMS_ONLY',
    message: 'Ця дія доступна лише для команд дропа',
  },
  LEGEND_ACCESS_DENIED: /* i18n */ {
    id: 'api-error.LEGEND_ACCESS_DENIED',
    message: 'Немає доступу до легенди проєкту',
  },
  LEGEND_EDIT_ACCESS_DENIED: /* i18n */ {
    id: 'api-error.LEGEND_EDIT_ACCESS_DENIED',
    message: 'Немає доступу до редагування легенди проєкту',
  },
  LEGEND_UPSERT_FAILED: /* i18n */ {
    id: 'api-error.LEGEND_UPSERT_FAILED',
    message: 'Не вдалося зберегти легенду. Спробуйте ще раз',
  },
  LEGEND_NOT_FOUND: /* i18n */ {
    id: 'api-error.LEGEND_NOT_FOUND',
    message: 'У проєкту ще немає легенди — створіть її',
  },
  APPROVAL_NOT_FOUND_OR_CLOSED: /* i18n */ {
    id: 'api-error.APPROVAL_NOT_FOUND_OR_CLOSED',
    message: 'Підтвердження не знайдено або вже закрито',
  },
  APPROVAL_ALREADY_DECIDED: /* i18n */ {
    id: 'api-error.APPROVAL_ALREADY_DECIDED',
    message: 'Рішення щодо цього підтвердження вже ухвалено',
  },
  APPROVAL_PROPOSAL_CHANGED: /* i18n */ {
    id: 'api-error.APPROVAL_PROPOSAL_CHANGED',
    message: 'Не вдалося зберегти рішення: пропозицію змінено. Перегляньте нову',
  },
  INTERVIEW_NO_ACTIVE_TEAM: /* i18n */ {
    id: 'api-error.INTERVIEW_NO_ACTIVE_TEAM',
    message: 'У вас немає активної команди',
  },
  INTERVIEW_SENIOR_ID_REQUIRED: /* i18n */ {
    id: 'api-error.INTERVIEW_SENIOR_ID_REQUIRED',
    message: 'Виберіть сеньйора',
  },
  INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS: /* i18n */ {
    id: 'api-error.INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS',
    message: 'Цей сеньйор не входить до ваших команд',
  },
  INTERVIEW_JUNIOR_FORBIDDEN: /* i18n */ {
    id: 'api-error.INTERVIEW_JUNIOR_FORBIDDEN',
    message: 'Джуніорам недоступні співбесіди',
  },
  INTERVIEW_NOT_FOUND: /* i18n */ {
    id: 'api-error.INTERVIEW_NOT_FOUND',
    message: 'Співбесіду не знайдено. Оновіть сторінку.',
  },
  INTERVIEW_PROJECT_ALREADY_EXISTS: /* i18n */ {
    id: 'api-error.INTERVIEW_PROJECT_ALREADY_EXISTS',
    message: 'Для цієї співбесіди вже є проєкт. Введені дані не збережено, перевірте їх у проєкті.',
  },
  INTERVIEW_HIRE_PROJECT_REQUIRED: /* i18n */ {
    id: 'api-error.INTERVIEW_HIRE_PROJECT_REQUIRED',
    message:
      'Щоб перемістити картку в «Найнято», заповніть дані проєкту та його ставку. Оновіть сторінку.',
  },
  INTERVIEW_HR_SUMMARY_FORBIDDEN: /* i18n */ {
    id: 'api-error.INTERVIEW_HR_SUMMARY_FORBIDDEN',
    message: 'Зведення для HR бачать лише HR і адміністратор',
  },
  INTERVIEW_DROP_FORBIDDEN: /* i18n */ {
    id: 'api-error.INTERVIEW_DROP_FORBIDDEN',
    message: 'Дропам недоступні співбесіди',
  },
  INTERVIEW_SENIOR_ID_INVALID: /* i18n */ {
    id: 'api-error.INTERVIEW_SENIOR_ID_INVALID',
    message: 'Не вдалося розпізнати вибраного сеньйора — виберіть зі списку',
  },
  NOTIFICATION_NOT_FOUND: /* i18n */ {
    id: 'api-error.NOTIFICATION_NOT_FOUND',
    message: 'Сповіщення не знайдено',
  },
}

export const DOCUMENTS_CONTRACTS_NOTIFICATIONS_ERROR_FALLBACK_EN: Record<
  DocumentsContractsNotificationsErrorCode,
  string
> = {
  DOCUMENT_MIME_NOT_ALLOWED:
    "This file type isn't supported. Allowed formats: PDF, JPEG, PNG, WEBP, HEIC",
  DOCUMENT_CONTENT_UNRECOGNIZED:
    "Couldn't process this file — it may be damaged. Try a different one",
  DOCUMENT_CONTENT_TYPE_MISMATCH:
    "The file's content doesn't match its extension — re-save it and try again",
  DOCUMENT_TOO_LARGE: 'The file is larger than {maxMb} MB',
  DOCUMENT_PROJECT_ID_REQUIRED: "Choose a project — a contract can't be uploaded without one",
  DOCUMENT_NOT_FOUND: 'Document not found',
  DOCUMENT_DELETE_OWNER_OR_ADMIN_ONLY: 'Only the owner or an administrator can delete a document',
  DOCUMENT_RESTORE_ADMIN_ONLY: 'Only an administrator can restore a document',
  DOCUMENT_HARD_DELETE_ADMIN_ONLY: 'Only an administrator can permanently delete a document',
  DOCUMENT_HARD_DELETE_REQUIRES_SOFT_DELETE:
    'Archive the document first, then delete it permanently',
  DOCUMENT_OWNED_BY_TRANSACTION: "This document belongs to a transaction, so it can't be deleted",
  DOCUMENT_DELETE_STORAGE_FAILED:
    'File storage is not responding, so the document was not deleted. Try again in a minute.',
  DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN:
    "You can't upload {category, select, RESUME {resumes} SCAN {scans} RECEIPT {receipts} LOGO {logos} other {documents of this type}}",
  DOCUMENT_UPLOAD_SELF_ONLY: 'You can only upload your own documents',
  DOCUMENT_UPLOAD_RECEIPT_SELF_ONLY: 'You can only upload a receipt for yourself',
  DOCUMENT_UPLOAD_CONTRACT_RESTRICTED:
    'An administrator can upload any contract; a senior or a drop can upload only their own',
  DOCUMENT_UPLOAD_AVATAR_SELF_ONLY: 'You can only upload an avatar to your own profile',
  DOCUMENT_UPLOAD_INVOICE_FORBIDDEN:
    "Invoices are generated by the system and can't be uploaded manually",
  DOCUMENT_MULTIPART_REQUIRED: 'No file was received — choose a file and try again',
  DOCUMENT_FILE_FIELD_MISSING: 'No file was received — choose a file and try again',
  DOCUMENT_UPLOAD_TOO_MANY_PARTS: 'Too many files in one upload. Attach one file and try again.',
  CONTRACT_TEMPLATE_INVALID_ROLE: 'Invalid contract template role',
  CONTRACT_TEMPLATE_NOT_FOUND: 'Contract template not found',
  CONTRACT_TEMPLATE_ADMIN_NONE: 'There is no contract template for an administrator',
  CONTRACT_TEMPLATE_ADMIN_PUBLISH_FORBIDDEN:
    "An administrator's contract template can't be published",
  CONTRACT_TEMPLATE_DUPLICATE_ACTIVE: 'An active contract template for this role already exists',
  CONTRACT_VIEW_SELF_ONLY: 'You can only view your own contract',
  SIGNED_CONTRACT_NOT_FOUND: 'Signed contract not found',
  CONTRACT_ADMIN_NOT_ALLOWED: "An administrator can't have an employee contract",
  CONTRACT_MANAGER_NOT_ALLOWED: "A manager doesn't need an employee contract",
  CONTRACT_NOT_EDITABLE: 'This contract can no longer be edited',
  CONTRACT_NOT_DRAFT: 'This contract is no longer a draft — refresh the page',
  CONTRACT_STATUS_CHANGED:
    "The contract's status just changed — the page now shows the current one",
  CONTRACT_ALREADY_STATUS_CANNOT_REVERT:
    "Can't revert to draft: the contract is already {status, select, DRAFT {a draft} READY_TO_SIGN {awaiting signature} SIGNED {signed} CANCELLED {cancelled} other {in another status}}",
  CONTRACT_NOT_READY: "The contract isn't ready to sign",
  CONTRACT_TEXT_CHANGED:
    'The contract text changed while this page was open. Read the new version and sign it.',
  CONTRACT_SIGN_ACCOUNT_CHANGED:
    'This browser is now signed in to another account, so the contract was not signed. Refresh the page and check who you are signed in as',
  CONTRACT_UNKNOWN_CUSTOM_VARIABLE_KEYS: 'The template has no such variables: {keys}',
  CONTRACT_UNFILLED_PLACEHOLDER:
    "{unsaved, select, yes {Default values aren't saved yet — press “Ready to sign” in the fill form. } other {}}Fill in these fields before marking the contract ready — they are empty or still contain a placeholder mark “[ВПИШИ: …]” (fill-in prompt). Field names as shown in the form: {fields}{more, plural, =0 {} one { and # more} other { and # more}}",
  CONTRACT_BODY_UNFILLED_PLACEHOLDER:
    "{source, select, profile {The employee's profile still contains} other {The contract text still contains}} a placeholder mark “[ВПИШИ: …]” (fill-in prompt) or an unfilled variable. Replace it before marking the contract ready.",
  CONTRACT_COMPANY_DETAILS_MISSING:
    'These company details are not filled in: {fields}. The contract cannot be marked ready to sign without them. Fill them in on the Company details page. Only an administrator can open it.',
  COMPANY_DETAILS_STALE:
    'Another administrator has just changed the company details. Load the new values and make your changes again.',
  EMPLOYEE_CONTRACT_NOT_FOUND: 'No active employee contract found for this user',
  ADMIN_DOES_NOT_SIGN_CONTRACTS:
    "An administrator doesn't sign a contract — there's nothing to sign",
  LEGAL_NAME_REQUIRED: "Legal full name isn't filled in. Contact an administrator",
  TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM: 'The senior is already on another active team',
  TEAM_NOT_FOUND: 'Team not found',
  TEAM_SENIOR_SHARE_OVERRIDE_TEAM_LEVEL_FORBIDDEN:
    "Only an administrator can change the senior's share at the team level",
  TEAM_ALREADY_ARCHIVED: 'The team is already archived',
  ARCHIVED_USER_CANNOT_JOIN_TEAM: "The user is archived — they can't be added to the team",
  TEAM_NO_ACTIVE_SENIOR_FOR_ARCHIVE: "The team has no active senior, so it can't be archived",
  TEAM_NOT_ARCHIVED: "The team isn't archived",
  TEAM_RESTORES_ANOTHER_TEAM:
    "This team can't be restored: its drop or senior comes back from the archive with another team. Restore their most recently archived team instead",
  TEAM_ADMIN_CANNOT_BE_MEMBER: "An administrator can't be a team member",
  TEAM_ROLE_CANNOT_BE_MEMBER: "A user with this role can't be a team member",
  TEAM_ADD_SENIOR_ADMIN_ONLY: 'Only an administrator can add a senior to a team',
  TEAM_ADD_DROP_ADMIN_ONLY: 'Only an administrator can add a drop to a team',
  TEAM_ADD_MANAGER_ADMIN_ONLY: 'Only an administrator can add a manager to a team',
  TEAM_REMOVE_MANAGER_ADMIN_ONLY: 'Only an administrator can remove a manager from a team',
  TEAM_ALREADY_HAS_SENIOR: 'The team already has a senior',
  TEAM_ALREADY_HAS_DROP: 'The team already has a drop',
  TEAM_DROP_ON_OTHER_DROP_TEAM: 'This drop is already on another drop team',
  TEAM_USER_ALREADY_MEMBER: 'The user is already a team member',
  TEAM_MEMBER_NOT_FOUND: 'Team member not found',
  TEAM_CANNOT_REMOVE_SENIOR: "The senior can't be removed from a team — archive the team instead",
  TEAM_ACCOUNTANT_REQUIRED_MINIMUM_ONE: 'This section is not available for your role',
  TEAM_USER_NOT_FOUND_OR_WRONG_ROLE: "The specified user wasn't found or has the wrong role",
  TEAM_UNEXPECTED_USER_ROLE:
    'This action needs {expectedRole, select, ADMIN {an administrator} SENIOR {a senior} JUNIOR {a junior} HR {an HR} ACCOUNTANT {an accountant} DROP {a drop} MANAGER {a manager} other {an employee}}, ' +
    'but the selected user is {actualRole, select, ADMIN {an administrator} SENIOR {a senior} JUNIOR {a junior} HR {an HR} ACCOUNTANT {an accountant} DROP {a drop} MANAGER {a manager} other {an employee}}',
  TEAM_DROP_TEAMS_ONLY: 'This action is only available for drop teams',
  LEGEND_ACCESS_DENIED: "You don't have access to this project's legend",
  LEGEND_EDIT_ACCESS_DENIED: "You can't edit this project's legend",
  LEGEND_UPSERT_FAILED: "Couldn't save the legend. Try again",
  LEGEND_NOT_FOUND: 'This project has no legend yet — create one',
  APPROVAL_NOT_FOUND_OR_CLOSED: 'Approval not found or already closed',
  APPROVAL_ALREADY_DECIDED: 'This approval has already been decided',
  APPROVAL_PROPOSAL_CHANGED:
    'Could not save the decision: the proposal has changed. Review the new one',
  INTERVIEW_NO_ACTIVE_TEAM: "You don't have an active team",
  INTERVIEW_SENIOR_ID_REQUIRED: 'Choose a senior',
  INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS: "This senior isn't in your teams",
  INTERVIEW_JUNIOR_FORBIDDEN: "Juniors can't access interviews",
  INTERVIEW_NOT_FOUND: 'Interview not found. Refresh the page.',
  INTERVIEW_PROJECT_ALREADY_EXISTS:
    'This interview already has a project. Your values were not saved, so check them in the project.',
  INTERVIEW_HIRE_PROJECT_REQUIRED:
    'To move the card to Hired, fill in the project and its rate. Refresh the page.',
  INTERVIEW_HR_SUMMARY_FORBIDDEN: 'Only HR and administrators can see the HR summary',
  INTERVIEW_DROP_FORBIDDEN: "Drops can't access interviews",
  INTERVIEW_SENIOR_ID_INVALID: "Couldn't recognize the selected senior — pick one from the list",
  NOTIFICATION_NOT_FOUND: 'Notification not found',
}
