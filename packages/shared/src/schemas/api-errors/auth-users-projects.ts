import type { MessageDescriptor } from '@lingui/core'

/**
 * task-i18n-stage4-task1 (Track A). Error codes for `auth`/`users`/`projects`
 * throw-sites that used to carry a literal Russian or English message —
 * `apiError()` call sites now route through these codes instead. Source
 * locale is Ukrainian (spec decision: Russian leaves the product; see
 * `CONTEXT.md`). None of these codes takes a `params` — every original
 * message was either static or the interpolated value was dropped in favor
 * of a generic phrasing (see `CANNOT_REMOVE_LAST_ROLE_MEMBER`'s PR-body note
 * for why the one `${role}` interpolation was not carried through as an ICU
 * `select` — it would have collided with `api-errors.spec.ts`'s naive
 * `{token}` regex, which does not parse nested ICU syntax).
 */
export const AUTH_USERS_PROJECTS_ERROR_CODES = [
  'ACCOUNT_DISABLED',
  'ACTIVE_MEMBER_NOT_FOUND',
  'ADMIN_CANNOT_CHANGE_OWN_ROLE',
  'ADMIN_CREATION_FORBIDDEN',
  'ADMIN_ROLE_ASSIGNMENT_FORBIDDEN',
  'ALREADY_ACTIVE_PROJECT_MEMBER',
  'ALREADY_HAS_ACTIVE_TEAM',
  'ARCHIVED_USER_CANNOT_JOIN_PROJECT',
  'AVATAR_DOCUMENT_DELETED',
  'AVATAR_DOCUMENT_NOT_FOUND',
  'AVATAR_DOCUMENT_WRONG_CATEGORY',
  'AVATAR_DOCUMENT_WRONG_OWNER',
  'CANNOT_ARCHIVE_ANOTHER_ADMIN',
  'CANNOT_ARCHIVE_YOURSELF',
  'CANNOT_EDIT_ANOTHER_ADMIN',
  'CANNOT_REMOVE_LAST_ROLE_MEMBER',
  'CREDENTIALS_CREATE_FAILED',
  'CREDENTIALS_NOT_FOUND',
  'CREDENTIALS_PROJECT_FORBIDDEN',
  'CREDENTIALS_USER_FORBIDDEN',
  'DROP_ARCHIVED',
  'DROP_ARCHIVE_ADMIN_ONLY',
  'DROP_CREATE_ADMIN_ONLY',
  'DROP_CREATE_VIA_DEDICATED_ENDPOINT',
  'DROP_NOT_FOUND',
  'DROP_PROJECT_ACCESS_DENIED',
  'DROP_ROLE_CHANGE_VIA_DEDICATED_ENDPOINT',
  'DROP_SHARE_OVERRIDE_FORBIDDEN',
  'DROP_TEAM_ID_REQUIRED',
  'EMAIL_ALREADY_IN_USE',
  'EMAIL_NOT_AUTHORIZED',
  'EMAIL_TAKEN_BY_ANOTHER_USER',
  'ENTITLEMENT_TARGET_ARCHIVED',
  'FORBIDDEN_INSUFFICIENT_ROLE',
  'GOOGLE_ACCOUNT_MISMATCH',
  'GOOGLE_CREDENTIAL_INVALID',
  'HR_JOIN_OWN_DROP_TEAM_ONLY',
  'HR_MANAGER_ID_NEW_TEAM_ONLY',
  'HR_REQUIRED_MINIMUM_ONE',
  'HR_SENIOR_ONLY_CREATION',
  'HR_TEAM_SELF_ONLY',
  'IMPERSONATION_ALREADY_ACTIVE',
  'IMPERSONATION_NOT_ACTIVE',
  'IMPERSONATION_ORIGIN_UNAVAILABLE',
  'IMPERSONATION_SELF_FORBIDDEN',
  'IMPERSONATION_TARGET_ADMIN_FORBIDDEN',
  'INVITE_ALREADY_USED',
  'INVITE_EXPIRED',
  'INVITE_GOOGLE_ACCOUNT_MISMATCH',
  'INVITE_INVALID',
  'JOIN_DROP_TEAM_SENIOR_ONLY',
  'JUNIOR_ALREADY_ON_ANOTHER_PROJECT',
  'LOGO_DOCUMENT_DELETED',
  'LOGO_DOCUMENT_NOT_FOUND',
  'LOGO_DOCUMENT_WRONG_CATEGORY',
  'LOGO_DOCUMENT_WRONG_PROJECT',
  'MANAGER_ARCHIVE_OUT_OF_SCOPE',
  'MANAGER_ASSIGN_ADMIN_ONLY',
  'MANAGER_ASSIGN_NOT_A_MANAGER',
  'MANAGER_CREATE_ROLE_FORBIDDEN',
  'MANAGER_DROP_ROLE_LIVE_TIES',
  'MANAGER_FIELD_FORBIDDEN',
  'MANAGER_NO_SALARY',
  'MANAGER_OWN_SENIOR_SHARE_FORBIDDEN',
  'PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN',
  'MANAGER_PROJECT_OUT_OF_SCOPE',
  'MANAGER_ROLE_CHANGE_FORBIDDEN',
  'MANAGER_SHARE_MANAGER_ONLY',
  'MANAGER_SHARE_REQUIRED',
  'MANAGER_TEAM_OUT_OF_SCOPE',
  'MANAGER_USER_NOT_EXCLUSIVE',
  'METHOD_DROP_ONLY',
  'MONTHLY_SALARY_REQUIRED',
  'NO_HR_CONTACT_ACCESS',
  'PAYMENT_TYPE_CHANGE_FORBIDDEN',
  'PERSONAL_EMAIL_ALREADY_VERIFIED',
  'PERSONAL_EMAIL_MUST_DIFFER_FROM_WORK',
  'PERSONAL_EMAIL_NOT_SET',
  'PROJECT_ALREADY_ARCHIVED',
  'PROJECT_HAS_ACTIVE_JUNIOR',
  'PROJECT_MEMBER_ROLE_RESTRICTED',
  'PROJECT_NOT_ACTIVE',
  'PROJECT_NOT_ARCHIVED',
  'PROJECT_NOT_FOUND',
  'PROJECT_NOT_IN_YOUR_TEAMS',
  'REJOIN_TEAM_MUST_BE_FORMER_MEMBER',
  'REJOIN_TEAM_SENIOR_ONLY',
  'SENIOR_ADMIN_USDT_ONLY',
  'SENIOR_MIN_ROLES',
  'SENIOR_NOT_FOUND',
  'SENIOR_SHARE_OVERRIDE_FORBIDDEN',
  'SHARE_APPROVE_IMPERSONATION_FORBIDDEN',
  'SHARE_CANCEL_ADMIN_ACCOUNTANT_ONLY',
  'SHARE_CANCEL_ADMIN_ONLY',
  'SHARE_CHANGE_REQUESTER_REQUIRED',
  'SHARE_REJECT_IMPERSONATION_FORBIDDEN',
  'TEAM_ACCOUNTANT_MUST_BE_ACCOUNTANT',
  'TEAM_HR_MEMBER_MUST_BE_HR',
  'TECHNICAL_ROLES_SENIOR_ONLY',
  'TOS_ACCEPT_ACCOUNT_CHANGED',
  'TOS_VERSION_CHANGED',
  'USER_ALREADY_ARCHIVED',
  'USER_EMAIL_EXISTS',
  'USER_NOT_ARCHIVED',
  'USER_NOT_DROP',
  'USER_NOT_FOUND',
  'USER_NOT_SENIOR_OR_ADMIN',
  'USER_SAVED_VIEW_UNAVAILABLE',
  'WORK_EMAIL_MUST_DIFFER_FROM_PERSONAL',
] as const
export type AuthUsersProjectsErrorCode = (typeof AUTH_USERS_PROJECTS_ERROR_CODES)[number]

export const AUTH_USERS_PROJECTS_ERROR_PARAMS = {
  ACCOUNT_DISABLED: [],
  ACTIVE_MEMBER_NOT_FOUND: [],
  ADMIN_CANNOT_CHANGE_OWN_ROLE: [],
  ADMIN_CREATION_FORBIDDEN: [],
  ADMIN_ROLE_ASSIGNMENT_FORBIDDEN: [],
  ALREADY_ACTIVE_PROJECT_MEMBER: [],
  ALREADY_HAS_ACTIVE_TEAM: [],
  ARCHIVED_USER_CANNOT_JOIN_PROJECT: [],
  AVATAR_DOCUMENT_DELETED: [],
  AVATAR_DOCUMENT_NOT_FOUND: [],
  AVATAR_DOCUMENT_WRONG_CATEGORY: [],
  AVATAR_DOCUMENT_WRONG_OWNER: [],
  CANNOT_ARCHIVE_ANOTHER_ADMIN: [],
  CANNOT_ARCHIVE_YOURSELF: [],
  CANNOT_EDIT_ANOTHER_ADMIN: [],
  CANNOT_REMOVE_LAST_ROLE_MEMBER: [],
  CREDENTIALS_CREATE_FAILED: [],
  CREDENTIALS_NOT_FOUND: [],
  CREDENTIALS_PROJECT_FORBIDDEN: [],
  CREDENTIALS_USER_FORBIDDEN: [],
  DROP_ARCHIVED: [],
  DROP_ARCHIVE_ADMIN_ONLY: [],
  DROP_CREATE_ADMIN_ONLY: [],
  DROP_CREATE_VIA_DEDICATED_ENDPOINT: [],
  DROP_NOT_FOUND: [],
  DROP_PROJECT_ACCESS_DENIED: [],
  DROP_ROLE_CHANGE_VIA_DEDICATED_ENDPOINT: [],
  DROP_SHARE_OVERRIDE_FORBIDDEN: [],
  DROP_TEAM_ID_REQUIRED: [],
  EMAIL_ALREADY_IN_USE: [],
  EMAIL_NOT_AUTHORIZED: [],
  EMAIL_TAKEN_BY_ANOTHER_USER: [],
  ENTITLEMENT_TARGET_ARCHIVED: [],
  FORBIDDEN_INSUFFICIENT_ROLE: [],
  GOOGLE_ACCOUNT_MISMATCH: [],
  GOOGLE_CREDENTIAL_INVALID: [],
  HR_JOIN_OWN_DROP_TEAM_ONLY: [],
  HR_MANAGER_ID_NEW_TEAM_ONLY: [],
  HR_REQUIRED_MINIMUM_ONE: [],
  HR_SENIOR_ONLY_CREATION: [],
  HR_TEAM_SELF_ONLY: [],
  IMPERSONATION_ALREADY_ACTIVE: [],
  IMPERSONATION_NOT_ACTIVE: [],
  IMPERSONATION_ORIGIN_UNAVAILABLE: [],
  IMPERSONATION_SELF_FORBIDDEN: [],
  IMPERSONATION_TARGET_ADMIN_FORBIDDEN: [],
  INVITE_ALREADY_USED: [],
  INVITE_EXPIRED: [],
  INVITE_GOOGLE_ACCOUNT_MISMATCH: [],
  INVITE_INVALID: [],
  JOIN_DROP_TEAM_SENIOR_ONLY: [],
  JUNIOR_ALREADY_ON_ANOTHER_PROJECT: [],
  LOGO_DOCUMENT_DELETED: [],
  LOGO_DOCUMENT_NOT_FOUND: [],
  LOGO_DOCUMENT_WRONG_CATEGORY: [],
  LOGO_DOCUMENT_WRONG_PROJECT: [],
  MANAGER_ARCHIVE_OUT_OF_SCOPE: [],
  MANAGER_ASSIGN_ADMIN_ONLY: [],
  MANAGER_ASSIGN_NOT_A_MANAGER: [],
  MANAGER_CREATE_ROLE_FORBIDDEN: [],
  MANAGER_DROP_ROLE_LIVE_TIES: [],
  MANAGER_FIELD_FORBIDDEN: [],
  MANAGER_NO_SALARY: [],
  MANAGER_OWN_SENIOR_SHARE_FORBIDDEN: [],
  PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN: [],
  MANAGER_PROJECT_OUT_OF_SCOPE: [],
  MANAGER_ROLE_CHANGE_FORBIDDEN: [],
  MANAGER_SHARE_MANAGER_ONLY: [],
  MANAGER_SHARE_REQUIRED: [],
  MANAGER_TEAM_OUT_OF_SCOPE: [],
  MANAGER_USER_NOT_EXCLUSIVE: [],
  METHOD_DROP_ONLY: [],
  MONTHLY_SALARY_REQUIRED: [],
  NO_HR_CONTACT_ACCESS: [],
  PAYMENT_TYPE_CHANGE_FORBIDDEN: [],
  PERSONAL_EMAIL_ALREADY_VERIFIED: [],
  PERSONAL_EMAIL_MUST_DIFFER_FROM_WORK: [],
  PERSONAL_EMAIL_NOT_SET: [],
  PROJECT_ALREADY_ARCHIVED: [],
  PROJECT_HAS_ACTIVE_JUNIOR: [],
  PROJECT_MEMBER_ROLE_RESTRICTED: [],
  PROJECT_NOT_ACTIVE: [],
  PROJECT_NOT_ARCHIVED: [],
  PROJECT_NOT_FOUND: [],
  PROJECT_NOT_IN_YOUR_TEAMS: [],
  REJOIN_TEAM_MUST_BE_FORMER_MEMBER: [],
  REJOIN_TEAM_SENIOR_ONLY: [],
  SENIOR_ADMIN_USDT_ONLY: [],
  SENIOR_MIN_ROLES: [],
  SENIOR_NOT_FOUND: [],
  SENIOR_SHARE_OVERRIDE_FORBIDDEN: [],
  SHARE_APPROVE_IMPERSONATION_FORBIDDEN: [],
  SHARE_CANCEL_ADMIN_ACCOUNTANT_ONLY: [],
  SHARE_CANCEL_ADMIN_ONLY: [],
  SHARE_CHANGE_REQUESTER_REQUIRED: [],
  SHARE_REJECT_IMPERSONATION_FORBIDDEN: [],
  TEAM_ACCOUNTANT_MUST_BE_ACCOUNTANT: [],
  TEAM_HR_MEMBER_MUST_BE_HR: [],
  TECHNICAL_ROLES_SENIOR_ONLY: [],
  TOS_ACCEPT_ACCOUNT_CHANGED: [],
  TOS_VERSION_CHANGED: [],
  USER_ALREADY_ARCHIVED: [],
  USER_EMAIL_EXISTS: [],
  USER_NOT_ARCHIVED: [],
  USER_NOT_DROP: [],
  USER_NOT_FOUND: [],
  USER_NOT_SENIOR_OR_ADMIN: [],
  USER_SAVED_VIEW_UNAVAILABLE: [],
  WORK_EMAIL_MUST_DIFFER_FROM_PERSONAL: [],
} as const satisfies Record<AuthUsersProjectsErrorCode, readonly string[]>

export const AUTH_USERS_PROJECTS_ERROR_MESSAGES: Record<
  AuthUsersProjectsErrorCode,
  MessageDescriptor
> = {
  // copy round 1 (COPY-M-2): aligned with `login.tsx`'s `account_disabled`
  // banner — one text for the same refusal on both entry points.
  ACCOUNT_DISABLED: /* i18n */ {
    id: 'api-error.ACCOUNT_DISABLED',
    message: 'Доступ до CRM закрито. Якщо це помилка, напишіть адміністратору',
  },
  ACTIVE_MEMBER_NOT_FOUND: /* i18n */ {
    id: 'api-error.ACTIVE_MEMBER_NOT_FOUND',
    message: 'Цю людину не знайдено в активному складі проєкту',
  },
  ADMIN_CANNOT_CHANGE_OWN_ROLE: /* i18n */ {
    id: 'api-error.ADMIN_CANNOT_CHANGE_OWN_ROLE',
    message: 'Адміністратор не може змінити власну роль',
  },
  ADMIN_CREATION_FORBIDDEN: /* i18n */ {
    id: 'api-error.ADMIN_CREATION_FORBIDDEN',
    message: 'Створити адміністратора не можна: нових адміністраторів у CRM не додають',
  },
  ADMIN_ROLE_ASSIGNMENT_FORBIDDEN: /* i18n */ {
    id: 'api-error.ADMIN_ROLE_ASSIGNMENT_FORBIDDEN',
    message: 'Призначити роль адміністратора не можна: нових адміністраторів у CRM не додають',
  },
  ALREADY_ACTIVE_PROJECT_MEMBER: /* i18n */ {
    id: 'api-error.ALREADY_ACTIVE_PROJECT_MEMBER',
    message: 'Користувач уже в активному складі цього проєкту',
  },
  ALREADY_HAS_ACTIVE_TEAM: /* i18n */ {
    id: 'api-error.ALREADY_HAS_ACTIVE_TEAM',
    message: 'У вас уже є активна команда',
  },
  ARCHIVED_USER_CANNOT_JOIN_PROJECT: /* i18n */ {
    id: 'api-error.ARCHIVED_USER_CANNOT_JOIN_PROJECT',
    message: 'Користувача заархівовано — додати до проєкту не можна',
  },
  AVATAR_DOCUMENT_DELETED: /* i18n */ {
    id: 'api-error.AVATAR_DOCUMENT_DELETED',
    message: 'Документ аватара видалено',
  },
  AVATAR_DOCUMENT_NOT_FOUND: /* i18n */ {
    id: 'api-error.AVATAR_DOCUMENT_NOT_FOUND',
    message: 'Документ аватара не знайдено',
  },
  AVATAR_DOCUMENT_WRONG_CATEGORY: /* i18n */ {
    id: 'api-error.AVATAR_DOCUMENT_WRONG_CATEGORY',
    message: 'Цей документ не аватар',
  },
  AVATAR_DOCUMENT_WRONG_OWNER: /* i18n */ {
    id: 'api-error.AVATAR_DOCUMENT_WRONG_OWNER',
    message: 'Цей документ належить іншому користувачу',
  },
  CANNOT_ARCHIVE_ANOTHER_ADMIN: /* i18n */ {
    id: 'api-error.CANNOT_ARCHIVE_ANOTHER_ADMIN',
    message: 'Не можна заархівувати іншого адміністратора',
  },
  CANNOT_ARCHIVE_YOURSELF: /* i18n */ {
    id: 'api-error.CANNOT_ARCHIVE_YOURSELF',
    message: 'Не можна заархівувати самого себе',
  },
  CANNOT_EDIT_ANOTHER_ADMIN: /* i18n */ {
    id: 'api-error.CANNOT_EDIT_ANOTHER_ADMIN',
    message: 'Не можна редагувати обліковий запис іншого адміністратора',
  },
  CANNOT_REMOVE_LAST_ROLE_MEMBER: /* i18n */ {
    id: 'api-error.CANNOT_REMOVE_LAST_ROLE_MEMBER',
    message: 'У складі проєкту має залишитися хоча б один співробітник цієї ролі',
  },
  CREDENTIALS_CREATE_FAILED: /* i18n */ {
    id: 'api-error.CREDENTIALS_CREATE_FAILED',
    message: 'Не вдалося створити запис. Спробуйте ще раз',
  },
  CREDENTIALS_NOT_FOUND: /* i18n */ {
    id: 'api-error.CREDENTIALS_NOT_FOUND',
    message: 'Запис не знайдено',
  },
  CREDENTIALS_PROJECT_FORBIDDEN: /* i18n */ {
    id: 'api-error.CREDENTIALS_PROJECT_FORBIDDEN',
    message: 'Немає доступу до паролів цього проєкту',
  },
  CREDENTIALS_USER_FORBIDDEN: /* i18n */ {
    id: 'api-error.CREDENTIALS_USER_FORBIDDEN',
    message: 'Немає доступу до паролів цього користувача',
  },
  DROP_ARCHIVED: /* i18n */ {
    id: 'api-error.DROP_ARCHIVED',
    message: 'Дропа вже заархівовано',
  },
  DROP_ARCHIVE_ADMIN_ONLY: /* i18n */ {
    id: 'api-error.DROP_ARCHIVE_ADMIN_ONLY',
    message: 'Архівація дропа доступна лише адміністратору',
  },
  DROP_CREATE_ADMIN_ONLY: /* i18n */ {
    id: 'api-error.DROP_CREATE_ADMIN_ONLY',
    message: 'Створення дропа доступне лише адміністратору',
  },
  DROP_CREATE_VIA_DEDICATED_ENDPOINT: /* i18n */ {
    id: 'api-error.DROP_CREATE_VIA_DEDICATED_ENDPOINT',
    message: 'Дропа створюють окремо, разом із його командою',
  },
  DROP_NOT_FOUND: /* i18n */ {
    id: 'api-error.DROP_NOT_FOUND',
    message: 'Дропа не знайдено',
  },
  DROP_PROJECT_ACCESS_DENIED: /* i18n */ {
    id: 'api-error.DROP_PROJECT_ACCESS_DENIED',
    message: 'Проєкти дропа доступні лише дропам',
  },
  DROP_ROLE_CHANGE_VIA_DEDICATED_ENDPOINT: /* i18n */ {
    id: 'api-error.DROP_ROLE_CHANGE_VIA_DEDICATED_ENDPOINT',
    message: 'Змінити роль на «дроп» не можна: дропа створюють окремо, разом із його командою',
  },
  DROP_SHARE_OVERRIDE_FORBIDDEN: /* i18n */ {
    id: 'api-error.DROP_SHARE_OVERRIDE_FORBIDDEN',
    message: 'Індивідуальну частку дропа за проєктом змінює лише адміністратор',
  },
  DROP_TEAM_ID_REQUIRED: /* i18n */ {
    id: 'api-error.DROP_TEAM_ID_REQUIRED',
    message: 'Виберіть команду дропа, до якої приєднати сеньйора',
  },
  EMAIL_ALREADY_IN_USE: /* i18n */ {
    id: 'api-error.EMAIL_ALREADY_IN_USE',
    message: 'Ця електронна адреса вже зайнята. Введіть іншу',
  },
  EMAIL_NOT_AUTHORIZED: /* i18n */ {
    id: 'api-error.EMAIL_NOT_AUTHORIZED',
    message: 'Ця електронна адреса не має доступу. Зверніться до адміністратора',
  },
  EMAIL_TAKEN_BY_ANOTHER_USER: /* i18n */ {
    id: 'api-error.EMAIL_TAKEN_BY_ANOTHER_USER',
    message: 'Ця електронна адреса вже зайнята. Введіть іншу',
  },
  ENTITLEMENT_TARGET_ARCHIVED: /* i18n */ {
    id: 'api-error.ENTITLEMENT_TARGET_ARCHIVED',
    message:
      'Користувача архівовано: змінити роль і умови оплати не можна. Зароблені виплати закриваються як зазвичай; щоб змінити умови, спершу відновіть користувача з архіву',
  },
  FORBIDDEN_INSUFFICIENT_ROLE: /* i18n */ {
    id: 'api-error.FORBIDDEN_INSUFFICIENT_ROLE',
    message: 'Недостатньо прав для виконання цієї дії',
  },
  GOOGLE_ACCOUNT_MISMATCH: /* i18n */ {
    id: 'api-error.GOOGLE_ACCOUNT_MISMATCH',
    message: 'Ця адреса вже прив’язана до іншого облікового запису Google',
  },
  GOOGLE_CREDENTIAL_INVALID: /* i18n */ {
    id: 'api-error.GOOGLE_CREDENTIAL_INVALID',
    message: 'Не вдалося підтвердити вхід через Google. Спробуйте ще раз',
  },
  HR_JOIN_OWN_DROP_TEAM_ONLY: /* i18n */ {
    id: 'api-error.HR_JOIN_OWN_DROP_TEAM_ONLY',
    message: 'HR може приєднати сеньйора лише до своєї команди дропа',
  },
  HR_MANAGER_ID_NEW_TEAM_ONLY: /* i18n */ {
    id: 'api-error.HR_MANAGER_ID_NEW_TEAM_ONLY',
    message: 'Менеджера можна обрати лише для нової команди',
  },
  HR_REQUIRED_MINIMUM_ONE: /* i18n */ {
    id: 'api-error.HR_REQUIRED_MINIMUM_ONE',
    message: 'Потрібен щонайменше один HR',
  },
  HR_SENIOR_ONLY_CREATION: /* i18n */ {
    id: 'api-error.HR_SENIOR_ONLY_CREATION',
    message: 'HR може створювати лише сеньйорів',
  },
  HR_TEAM_SELF_ONLY: /* i18n */ {
    id: 'api-error.HR_TEAM_SELF_ONLY',
    message: 'HR може додати до нової команди лише себе як HR',
  },
  IMPERSONATION_ALREADY_ACTIVE: /* i18n */ {
    id: 'api-error.IMPERSONATION_ALREADY_ACTIVE',
    message: 'Ви вже увійшли як інший співробітник — спершу поверніться до свого облікового запису',
  },
  IMPERSONATION_NOT_ACTIVE: /* i18n */ {
    id: 'api-error.IMPERSONATION_NOT_ACTIVE',
    message: 'Ви не входили як інший співробітник',
  },
  IMPERSONATION_ORIGIN_UNAVAILABLE: /* i18n */ {
    id: 'api-error.IMPERSONATION_ORIGIN_UNAVAILABLE',
    message: 'Не вдалося повернутися до вашого облікового запису. Увійдіть заново',
  },
  IMPERSONATION_SELF_FORBIDDEN: /* i18n */ {
    id: 'api-error.IMPERSONATION_SELF_FORBIDDEN',
    message: 'Не можна ввійти від імені самого себе: ви вже у своєму обліковому записі',
  },
  IMPERSONATION_TARGET_ADMIN_FORBIDDEN: /* i18n */ {
    id: 'api-error.IMPERSONATION_TARGET_ADMIN_FORBIDDEN',
    message: 'Увійти як інший адміністратор не можна',
  },
  INVITE_ALREADY_USED: /* i18n */ {
    id: 'api-error.INVITE_ALREADY_USED',
    message: 'Запрошення вже використано',
  },
  INVITE_EXPIRED: /* i18n */ {
    id: 'api-error.INVITE_EXPIRED',
    message: 'Термін дії запрошення закінчився',
  },
  INVITE_GOOGLE_ACCOUNT_MISMATCH: /* i18n */ {
    id: 'api-error.INVITE_GOOGLE_ACCOUNT_MISMATCH',
    message: 'Обліковий запис Google не збігається з адресою, на яку надіслано запрошення',
  },
  INVITE_INVALID: /* i18n */ {
    id: 'api-error.INVITE_INVALID',
    message: 'Запрошення недійсне',
  },
  JOIN_DROP_TEAM_SENIOR_ONLY: /* i18n */ {
    id: 'api-error.JOIN_DROP_TEAM_SENIOR_ONLY',
    message: 'Приєднати до команди дропа можна лише сеньйора',
  },
  JUNIOR_ALREADY_ON_ANOTHER_PROJECT: /* i18n */ {
    id: 'api-error.JUNIOR_ALREADY_ON_ANOTHER_PROJECT',
    message: 'Джуніор уже є активним учасником іншого проєкту',
  },
  LOGO_DOCUMENT_DELETED: /* i18n */ {
    id: 'api-error.LOGO_DOCUMENT_DELETED',
    message: 'Документ логотипа видалено',
  },
  LOGO_DOCUMENT_NOT_FOUND: /* i18n */ {
    id: 'api-error.LOGO_DOCUMENT_NOT_FOUND',
    message: 'Документ логотипа не знайдено',
  },
  LOGO_DOCUMENT_WRONG_CATEGORY: /* i18n */ {
    id: 'api-error.LOGO_DOCUMENT_WRONG_CATEGORY',
    message: 'Цей документ не логотип',
  },
  LOGO_DOCUMENT_WRONG_PROJECT: /* i18n */ {
    id: 'api-error.LOGO_DOCUMENT_WRONG_PROJECT',
    message: 'Цей документ належить іншому проєкту',
  },
  MANAGER_ARCHIVE_OUT_OF_SCOPE: /* i18n */ {
    id: 'api-error.MANAGER_ARCHIVE_OUT_OF_SCOPE',
    message:
      'Архівування зачепить проєкти або команди поза вашою зоною. Зверніться до адміністратора',
  },
  MANAGER_ASSIGN_ADMIN_ONLY: /* i18n */ {
    id: 'api-error.MANAGER_ASSIGN_ADMIN_ONLY',
    message: 'Менеджера проєкту чи команди призначає лише адміністратор',
  },
  MANAGER_ASSIGN_NOT_A_MANAGER: /* i18n */ {
    id: 'api-error.MANAGER_ASSIGN_NOT_A_MANAGER',
    message: 'Обрана людина не є активним менеджером',
  },
  MANAGER_DROP_ROLE_LIVE_TIES: /* i18n */ {
    id: 'api-error.MANAGER_DROP_ROLE_LIVE_TIES',
    message: 'Дроп ще прив’язаний до проєкту або команди дропа. Роль змінить адміністратор',
  },
  MANAGER_FIELD_FORBIDDEN: /* i18n */ {
    id: 'api-error.MANAGER_FIELD_FORBIDDEN',
    message: 'Це поле може змінити лише адміністратор',
  },
  MANAGER_CREATE_ROLE_FORBIDDEN: /* i18n */ {
    id: 'api-error.MANAGER_CREATE_ROLE_FORBIDDEN',
    message: 'Менеджер може створити лише сеньйора, джуніора або HR',
  },
  MANAGER_OWN_SENIOR_SHARE_FORBIDDEN: /* i18n */ {
    id: 'api-error.MANAGER_OWN_SENIOR_SHARE_FORBIDDEN',
    message: 'Рішення про запропоновану вам частку ухвалює адміністратор',
  },
  PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN: /* i18n */ {
    id: 'api-error.PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN',
    message: 'На власному проєкті менеджера частка сеньйора завжди 0 — її не можна змінити',
  },
  MANAGER_PROJECT_OUT_OF_SCOPE: /* i18n */ {
    id: 'api-error.MANAGER_PROJECT_OUT_OF_SCOPE',
    message: 'Це не ваш проєкт',
  },
  MANAGER_USER_NOT_EXCLUSIVE: /* i18n */ {
    id: 'api-error.MANAGER_USER_NOT_EXCLUSIVE',
    message:
      'Ця людина працює також поза вашими проєктами й командами. Зверніться до адміністратора',
  },
  MANAGER_ROLE_CHANGE_FORBIDDEN: /* i18n */ {
    id: 'api-error.MANAGER_ROLE_CHANGE_FORBIDDEN',
    message: 'Роль менеджера задають лише під час створення профілю. Змінити її не можна',
  },
  MANAGER_TEAM_OUT_OF_SCOPE: /* i18n */ {
    id: 'api-error.MANAGER_TEAM_OUT_OF_SCOPE',
    message: 'Це не ваша команда',
  },
  MONTHLY_SALARY_REQUIRED: /* i18n */ {
    id: 'api-error.MONTHLY_SALARY_REQUIRED',
    message: 'Вкажіть місячну зарплату більше нуля для джуніора та HR',
  },
  MANAGER_SHARE_REQUIRED: /* i18n */ {
    id: 'api-error.MANAGER_SHARE_REQUIRED',
    message: 'Вкажіть частку менеджера від чистого прибутку: від 1 до 100%',
  },
  MANAGER_SHARE_MANAGER_ONLY: /* i18n */ {
    id: 'api-error.MANAGER_SHARE_MANAGER_ONLY',
    message: 'Частку чистого прибутку можна задати лише менеджеру',
  },
  MANAGER_NO_SALARY: /* i18n */ {
    id: 'api-error.MANAGER_NO_SALARY',
    message: 'Менеджер не отримує зарплату. Приберіть суму',
  },
  METHOD_DROP_ONLY: /* i18n */ {
    id: 'api-error.METHOD_DROP_ONLY',
    message: 'Ця дія доступна лише для дропів',
  },
  NO_HR_CONTACT_ACCESS: /* i18n */ {
    id: 'api-error.NO_HR_CONTACT_ACCESS',
    message: 'Немає доступу до контакту HR',
  },
  PAYMENT_TYPE_CHANGE_FORBIDDEN: /* i18n */ {
    id: 'api-error.PAYMENT_TYPE_CHANGE_FORBIDDEN',
    message: 'Тип оплати проєкту змінює лише адміністратор',
  },
  PERSONAL_EMAIL_ALREADY_VERIFIED: /* i18n */ {
    id: 'api-error.PERSONAL_EMAIL_ALREADY_VERIFIED',
    message: 'Особистий email уже підтверджено. Повторне запрошення не потрібне',
  },
  PERSONAL_EMAIL_MUST_DIFFER_FROM_WORK: /* i18n */ {
    id: 'api-error.PERSONAL_EMAIL_MUST_DIFFER_FROM_WORK',
    message: 'Особистий email має відрізнятися від робочого',
  },
  PERSONAL_EMAIL_NOT_SET: /* i18n */ {
    id: 'api-error.PERSONAL_EMAIL_NOT_SET',
    message: 'У користувача не вказано особистий email',
  },
  PROJECT_ALREADY_ARCHIVED: /* i18n */ {
    id: 'api-error.PROJECT_ALREADY_ARCHIVED',
    message: 'Проєкт уже заархівовано',
  },
  PROJECT_HAS_ACTIVE_JUNIOR: /* i18n */ {
    id: 'api-error.PROJECT_HAS_ACTIVE_JUNIOR',
    message: 'У проєкту вже є активний джуніор',
  },
  PROJECT_MEMBER_ROLE_RESTRICTED: /* i18n */ {
    id: 'api-error.PROJECT_MEMBER_ROLE_RESTRICTED',
    message: 'До складу проєкту можна додати лише джуніора або HR',
  },
  PROJECT_NOT_ACTIVE: /* i18n */ {
    id: 'api-error.PROJECT_NOT_ACTIVE',
    message: 'Заявити дохід можна лише за активним проєктом',
  },
  PROJECT_NOT_ARCHIVED: /* i18n */ {
    id: 'api-error.PROJECT_NOT_ARCHIVED',
    message: 'Проєкт не заархівовано',
  },
  PROJECT_NOT_FOUND: /* i18n */ {
    id: 'api-error.PROJECT_NOT_FOUND',
    message: 'Проєкт не знайдено',
  },
  PROJECT_NOT_IN_YOUR_TEAMS: /* i18n */ {
    id: 'api-error.PROJECT_NOT_IN_YOUR_TEAMS',
    message: 'Немає доступу: проєкт не належить вашим командам',
  },
  REJOIN_TEAM_MUST_BE_FORMER_MEMBER: /* i18n */ {
    id: 'api-error.REJOIN_TEAM_MUST_BE_FORMER_MEMBER',
    message: 'Самостійно приєднатися можна лише до команди, в якій ви вже були',
  },
  REJOIN_TEAM_SENIOR_ONLY: /* i18n */ {
    id: 'api-error.REJOIN_TEAM_SENIOR_ONLY',
    message: 'Повернутися до команди може лише сеньйор',
  },
  SENIOR_ADMIN_USDT_ONLY: /* i18n */ {
    id: 'api-error.SENIOR_ADMIN_USDT_ONLY',
    message: 'Для сеньйора й адміністратора доступний лише один спосіб виплати: USDT ERC-20',
  },
  SENIOR_MIN_ROLES: /* i18n */ {
    id: 'api-error.SENIOR_MIN_ROLES',
    message: 'Сеньйору потрібна щонайменше одна технічна роль',
  },
  SENIOR_NOT_FOUND: /* i18n */ {
    id: 'api-error.SENIOR_NOT_FOUND',
    message: 'Сеньйора не знайдено',
  },
  SENIOR_SHARE_OVERRIDE_FORBIDDEN: /* i18n */ {
    id: 'api-error.SENIOR_SHARE_OVERRIDE_FORBIDDEN',
    message: 'Індивідуальну частку сеньйора за проєктом змінює лише адміністратор',
  },
  SHARE_APPROVE_IMPERSONATION_FORBIDDEN: /* i18n */ {
    id: 'api-error.SHARE_APPROVE_IMPERSONATION_FORBIDDEN',
    message:
      'Ви увійшли як інший співробітник — підтвердити його частку може лише він сам. Щоб діяти від свого імені, натисніть «Повернутися до свого профілю»',
  },
  SHARE_CANCEL_ADMIN_ACCOUNTANT_ONLY: /* i18n */ {
    id: 'api-error.SHARE_CANCEL_ADMIN_ACCOUNTANT_ONLY',
    message: 'Скасувати пропозицію частки може лише адміністратор',
  },
  SHARE_CANCEL_ADMIN_ONLY: /* i18n */ {
    id: 'api-error.SHARE_CANCEL_ADMIN_ONLY',
    message: 'Скасувати пропозицію частки може лише адміністратор',
  },
  SHARE_CHANGE_REQUESTER_REQUIRED: /* i18n */ {
    id: 'api-error.SHARE_CHANGE_REQUESTER_REQUIRED',
    message: 'Не вдалося змінити частку. Спробуйте ще раз',
  },
  SHARE_REJECT_IMPERSONATION_FORBIDDEN: /* i18n */ {
    id: 'api-error.SHARE_REJECT_IMPERSONATION_FORBIDDEN',
    message:
      'Ви увійшли як інший співробітник — відхилити його частку може лише він сам. Щоб діяти від свого імені, натисніть «Повернутися до свого профілю»',
  },
  TEAM_ACCOUNTANT_MUST_BE_ACCOUNTANT: /* i18n */ {
    id: 'api-error.TEAM_ACCOUNTANT_MUST_BE_ACCOUNTANT',
    message: 'Цей розділ недоступний для вашої ролі',
  },
  TEAM_HR_MEMBER_MUST_BE_HR: /* i18n */ {
    id: 'api-error.TEAM_HR_MEMBER_MUST_BE_HR',
    message: 'HR команди може бути лише користувач із роллю HR',
  },
  TECHNICAL_ROLES_SENIOR_ONLY: /* i18n */ {
    id: 'api-error.TECHNICAL_ROLES_SENIOR_ONLY',
    message: 'Технічні ролі можна вказати лише сеньйору',
  },
  TOS_ACCEPT_ACCOUNT_CHANGED: /* i18n */ {
    id: 'api-error.TOS_ACCEPT_ACCOUNT_CHANGED',
    message:
      'У цьому браузері вже інший акаунт, тому умови не прийнято. Оновіть сторінку й перевірте, під ким ви увійшли',
  },
  TOS_VERSION_CHANGED: /* i18n */ {
    id: 'api-error.TOS_VERSION_CHANGED',
    message: 'Умови змінилися, тому їх не прийнято. Прочитайте нову версію й прийміть її',
  },
  USER_ALREADY_ARCHIVED: /* i18n */ {
    id: 'api-error.USER_ALREADY_ARCHIVED',
    message: 'Користувача вже заархівовано',
  },
  USER_EMAIL_EXISTS: /* i18n */ {
    id: 'api-error.USER_EMAIL_EXISTS',
    message: 'Ця електронна адреса вже зайнята. Введіть іншу',
  },
  USER_NOT_ARCHIVED: /* i18n */ {
    id: 'api-error.USER_NOT_ARCHIVED',
    message: 'Користувача не заархівовано',
  },
  USER_NOT_DROP: /* i18n */ {
    id: 'api-error.USER_NOT_DROP',
    message: 'Цей користувач не дроп',
  },
  USER_NOT_FOUND: /* i18n */ {
    id: 'api-error.USER_NOT_FOUND',
    message: 'Користувача не знайдено',
  },
  USER_NOT_SENIOR_OR_ADMIN: /* i18n */ {
    id: 'api-error.USER_NOT_SENIOR_OR_ADMIN',
    message: 'Цей користувач не сеньйор і не адміністратор',
  },
  USER_SAVED_VIEW_UNAVAILABLE: /* i18n */ {
    id: 'api-error.USER_SAVED_VIEW_UNAVAILABLE',
    message: 'Зміни збережено, але оновлені дані не вдалося показати. Оновіть сторінку.',
  },
  WORK_EMAIL_MUST_DIFFER_FROM_PERSONAL: /* i18n */ {
    id: 'api-error.WORK_EMAIL_MUST_DIFFER_FROM_PERSONAL',
    message: 'Робочий email має відрізнятися від особистого',
  },
}

export const AUTH_USERS_PROJECTS_ERROR_FALLBACK_EN: Record<AuthUsersProjectsErrorCode, string> = {
  ACCOUNT_DISABLED:
    'Your access to the CRM has been turned off. If this is a mistake, contact an admin',
  ACTIVE_MEMBER_NOT_FOUND: 'Active member not found in the project',
  ADMIN_CANNOT_CHANGE_OWN_ROLE: "An admin can't change their own role",
  ADMIN_CREATION_FORBIDDEN: "You can't create an admin: new admins are not added in the CRM",
  ADMIN_ROLE_ASSIGNMENT_FORBIDDEN:
    "You can't assign the admin role: new admins are not added in the CRM",
  ALREADY_ACTIVE_PROJECT_MEMBER: 'The user is already an active member of this project',
  ALREADY_HAS_ACTIVE_TEAM: 'You already have an active team',
  ARCHIVED_USER_CANNOT_JOIN_PROJECT: "The user is archived — they can't be added to the project",
  AVATAR_DOCUMENT_DELETED: 'The avatar document was deleted',
  AVATAR_DOCUMENT_NOT_FOUND: 'The avatar document was not found',
  AVATAR_DOCUMENT_WRONG_CATEGORY: 'This document is not an avatar',
  AVATAR_DOCUMENT_WRONG_OWNER: 'This document belongs to another user',
  CANNOT_ARCHIVE_ANOTHER_ADMIN: "You can't archive another admin",
  CANNOT_ARCHIVE_YOURSELF: "You can't archive yourself",
  CANNOT_EDIT_ANOTHER_ADMIN: "You can't edit another admin's account",
  CANNOT_REMOVE_LAST_ROLE_MEMBER: 'The project must keep at least one member with this role',
  CREDENTIALS_CREATE_FAILED: "Couldn't create the entry. Try again",
  CREDENTIALS_NOT_FOUND: 'Entry not found',
  CREDENTIALS_PROJECT_FORBIDDEN: "You don't have access to this project's passwords",
  CREDENTIALS_USER_FORBIDDEN: "You don't have access to this user's passwords",
  DROP_ARCHIVED: 'The drop is already archived',
  DROP_ARCHIVE_ADMIN_ONLY: 'Only an admin can archive a drop',
  DROP_CREATE_ADMIN_ONLY: 'Only an admin can create a drop',
  DROP_CREATE_VIA_DEDICATED_ENDPOINT: 'A drop is created separately, together with its team',
  DROP_NOT_FOUND: 'Drop not found',
  DROP_PROJECT_ACCESS_DENIED: 'Drop projects are only available to drops',
  DROP_ROLE_CHANGE_VIA_DEDICATED_ENDPOINT:
    "The role can't be changed to drop: a drop is created separately, together with its team",
  DROP_SHARE_OVERRIDE_FORBIDDEN: "Only an admin can change the drop's project share",
  DROP_TEAM_ID_REQUIRED: 'Choose the drop team to add the senior to',
  EMAIL_ALREADY_IN_USE: 'This email is already taken. Enter a different one',
  EMAIL_NOT_AUTHORIZED: "This email doesn't have access. Contact an admin",
  EMAIL_TAKEN_BY_ANOTHER_USER: 'This email is already taken. Enter a different one',
  ENTITLEMENT_TARGET_ARCHIVED:
    "The user is archived: their role and payment terms can't be changed. Earned payouts are settled as usual; to change the terms, restore the user from the archive first",
  FORBIDDEN_INSUFFICIENT_ROLE: "You don't have permission to do this",
  GOOGLE_ACCOUNT_MISMATCH: 'This email is already linked to a different Google account',
  GOOGLE_CREDENTIAL_INVALID: "Couldn't verify your Google sign-in. Try again",
  HR_JOIN_OWN_DROP_TEAM_ONLY: 'HR can only add a senior to their own drop team',
  HR_MANAGER_ID_NEW_TEAM_ONLY: 'A manager can only be chosen for a new team',
  HR_REQUIRED_MINIMUM_ONE: 'At least one HR is required',
  HR_SENIOR_ONLY_CREATION: 'HR can only create seniors',
  HR_TEAM_SELF_ONLY: 'HR can only add themselves as the HR of the new team',
  IMPERSONATION_ALREADY_ACTIVE:
    "You're already signed in as another employee — return to your own account first",
  IMPERSONATION_NOT_ACTIVE: "You're not signed in as another employee",
  IMPERSONATION_ORIGIN_UNAVAILABLE: "Couldn't return to your own account. Sign in again",
  IMPERSONATION_SELF_FORBIDDEN:
    "You can't sign in as yourself: you are already in your own account",
  IMPERSONATION_TARGET_ADMIN_FORBIDDEN: "You can't sign in as another admin",
  INVITE_ALREADY_USED: 'The invitation has already been used',
  INVITE_EXPIRED: 'The invitation has expired',
  INVITE_GOOGLE_ACCOUNT_MISMATCH:
    "This Google account doesn't match the email the invitation was sent to",
  INVITE_INVALID: 'The invitation is invalid',
  JOIN_DROP_TEAM_SENIOR_ONLY: 'Only a senior can be added to a drop team',
  JUNIOR_ALREADY_ON_ANOTHER_PROJECT: 'The junior is already an active member of another project',
  LOGO_DOCUMENT_DELETED: 'The logo document was deleted',
  LOGO_DOCUMENT_NOT_FOUND: 'The logo document was not found',
  LOGO_DOCUMENT_WRONG_CATEGORY: 'This document is not a logo',
  LOGO_DOCUMENT_WRONG_PROJECT: 'This document belongs to another project',
  MANAGER_ARCHIVE_OUT_OF_SCOPE:
    'Archiving would also touch projects or teams outside your scope. Ask an administrator',
  MANAGER_ASSIGN_ADMIN_ONLY: 'Only an administrator can assign the manager of a project or team',
  MANAGER_ASSIGN_NOT_A_MANAGER: 'The selected person is not an active manager',
  MANAGER_DROP_ROLE_LIVE_TIES:
    'The drop is still tied to a project or a drop team. An administrator changes the role',
  MANAGER_FIELD_FORBIDDEN: 'Only an administrator can change this field',
  MANAGER_CREATE_ROLE_FORBIDDEN: 'A manager can only create a senior, a junior or HR',
  MANAGER_OWN_SENIOR_SHARE_FORBIDDEN: 'An admin decides on the share proposed for you',
  PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN:
    "On a manager's own project the senior share is always 0 and cannot be changed",
  MANAGER_PROJECT_OUT_OF_SCOPE: "This isn't your project",
  MANAGER_USER_NOT_EXCLUSIVE:
    'This person also works outside your projects and teams. Ask an administrator',
  MANAGER_ROLE_CHANGE_FORBIDDEN:
    "The manager role is set only when the profile is created and can't be changed",
  MANAGER_TEAM_OUT_OF_SCOPE: "This isn't your team",
  METHOD_DROP_ONLY: 'This action is only available for drops',
  MONTHLY_SALARY_REQUIRED: 'Enter a monthly salary above zero for a junior or HR',
  MANAGER_SHARE_REQUIRED: "Set the manager's share of net profit: 1 to 100%",
  MANAGER_SHARE_MANAGER_ONLY: 'A share of net profit can be set only for a manager',
  MANAGER_NO_SALARY: 'A manager has no salary. Remove the amount',
  NO_HR_CONTACT_ACCESS: 'No access to the HR contact',
  PAYMENT_TYPE_CHANGE_FORBIDDEN: "Only an admin can change the project's payment type",
  PERSONAL_EMAIL_ALREADY_VERIFIED:
    "The personal email is already verified. There's no need to send another invitation",
  PERSONAL_EMAIL_MUST_DIFFER_FROM_WORK: 'The personal email must be different from the work email',
  PERSONAL_EMAIL_NOT_SET: 'The user has no personal email set',
  PROJECT_ALREADY_ARCHIVED: 'The project is already archived',
  PROJECT_HAS_ACTIVE_JUNIOR: 'The project already has an active junior member',
  PROJECT_MEMBER_ROLE_RESTRICTED: 'Only a junior or an HR can be added to a project',
  PROJECT_NOT_ACTIVE: 'Income can only be declared for an active project',
  PROJECT_NOT_ARCHIVED: 'The project is not archived',
  PROJECT_NOT_FOUND: 'Project not found',
  PROJECT_NOT_IN_YOUR_TEAMS: "No access: this project isn't in your teams",
  REJOIN_TEAM_MUST_BE_FORMER_MEMBER: 'You can only rejoin a team you were previously a member of',
  REJOIN_TEAM_SENIOR_ONLY: 'Only a senior can rejoin a team',
  SENIOR_ADMIN_USDT_ONLY: 'Seniors and admins can only be paid to USDT ERC-20',
  SENIOR_MIN_ROLES: 'A senior needs at least one technical role',
  SENIOR_NOT_FOUND: 'Senior not found',
  SENIOR_SHARE_OVERRIDE_FORBIDDEN: "Only an admin can change the senior's project share",
  SHARE_APPROVE_IMPERSONATION_FORBIDDEN:
    "You're signed in as another employee — only they can approve their share. To act as yourself, click “Return to your profile”",
  SHARE_CANCEL_ADMIN_ACCOUNTANT_ONLY: 'Only an admin can cancel a share proposal',
  SHARE_CANCEL_ADMIN_ONLY: 'Only an admin can cancel a share proposal',
  SHARE_CHANGE_REQUESTER_REQUIRED: "Couldn't change the share. Try again",
  SHARE_REJECT_IMPERSONATION_FORBIDDEN:
    "You're signed in as another employee — only they can reject their share. To act as yourself, click “Return to your profile”",
  TEAM_ACCOUNTANT_MUST_BE_ACCOUNTANT: 'This section is not available for your role',
  TEAM_HR_MEMBER_MUST_BE_HR: 'A team HR must be a user with the HR role',
  TECHNICAL_ROLES_SENIOR_ONLY: 'Technical roles can only be set for a senior',
  TOS_ACCEPT_ACCOUNT_CHANGED:
    'This browser is now signed in to another account, so the terms were not accepted. Refresh the page and check who you are signed in as',
  TOS_VERSION_CHANGED:
    'The terms have changed, so they were not accepted. Read the new version and accept it',
  USER_ALREADY_ARCHIVED: 'The user is already archived',
  USER_EMAIL_EXISTS: 'This email is already taken. Enter a different one',
  USER_NOT_ARCHIVED: 'The user is not archived',
  USER_NOT_DROP: 'This user is not a drop',
  USER_NOT_FOUND: 'User not found',
  USER_NOT_SENIOR_OR_ADMIN: 'This user is neither a senior nor an admin',
  USER_SAVED_VIEW_UNAVAILABLE:
    'Your changes are saved, but we could not show the updated data. Refresh the page.',
  WORK_EMAIL_MUST_DIFFER_FROM_PERSONAL: 'The work email must be different from the personal email',
}
