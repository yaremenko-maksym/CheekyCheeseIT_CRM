import type { MessageDescriptor } from '@lingui/core'

/**
 * task-i18n-stage2-task5, moved here verbatim by task-i18n-stage4-task1
 * (api-errors barrel split, SPEC-M-1 — see `./index.ts`'s doc comment).
 * First eight codes of the API-error envelope — frozen: no task in Track A
 * touches this file, only the barrel spreads it into the combined registry.
 *
 * `GENERIC` is reserved as a general fallback (not thrown anywhere yet).
 * The other seven are the first real codepaths migrated from server to
 * client: two `NotFoundException` (`CONTRACT_TEMPLATE_MISSING`) and five
 * `ForbiddenException` under impersonation ("signed in as someone else"),
 * each the exact refusal whose Russian literal already lived in
 * `packages/shared` before this code existed (`*_IMPERSONATION_MESSAGE` —
 * those are not deleted, client banners still read them until stage 3; the
 * envelope only replaced the SERVER HTTP message).
 */
export const BASE_ERROR_CODES = [
  'GENERIC',
  'CONTRACT_TEMPLATE_MISSING',
  'CONTRACT_SIGN_IMPERSONATION',
  'TOS_ACCEPT_IMPERSONATION',
  'INVOICE_SIGN_IMPERSONATION',
  'NOTIFICATION_PREFERENCES_IMPERSONATION',
  'SHARE_DECISION_IMPERSONATION',
  'PROJECT_DECISION_IMPERSONATION',
  'PAYOUT_REQUEST_IMPERSONATION',
] as const
export type BaseErrorCode = (typeof BASE_ERROR_CODES)[number]

export const BASE_ERROR_PARAMS = {
  GENERIC: [],
  CONTRACT_TEMPLATE_MISSING: [],
  CONTRACT_SIGN_IMPERSONATION: [],
  TOS_ACCEPT_IMPERSONATION: [],
  INVOICE_SIGN_IMPERSONATION: [],
  NOTIFICATION_PREFERENCES_IMPERSONATION: [],
  SHARE_DECISION_IMPERSONATION: [],
  PROJECT_DECISION_IMPERSONATION: [],
  PAYOUT_REQUEST_IMPERSONATION: [],
} as const satisfies Record<BaseErrorCode, readonly string[]>

export const BASE_ERROR_MESSAGES: Record<BaseErrorCode, MessageDescriptor> = {
  GENERIC: /* i18n */ {
    id: 'api-error.GENERIC',
    message: 'Не вдалося виконати дію. Спробуйте ще раз',
  },
  CONTRACT_TEMPLATE_MISSING: /* i18n */ {
    id: 'api-error.CONTRACT_TEMPLATE_MISSING',
    message: 'Немає активного шаблону договору для цієї ролі. Додайте шаблон у розділі «Контракти»',
  },
  CONTRACT_SIGN_IMPERSONATION: /* i18n */ {
    id: 'api-error.CONTRACT_SIGN_IMPERSONATION',
    message:
      'Ви увійшли як інший співробітник — підписати його контракт може лише він сам. Щоб діяти від свого імені, натисніть «Повернутися до свого профілю»',
  },
  TOS_ACCEPT_IMPERSONATION: /* i18n */ {
    id: 'api-error.TOS_ACCEPT_IMPERSONATION',
    message:
      'Ви увійшли як інший співробітник — прийняти умови використання може лише він сам. Щоб діяти від свого імені, натисніть «Повернутися до свого профілю»',
  },
  INVOICE_SIGN_IMPERSONATION: /* i18n */ {
    id: 'api-error.INVOICE_SIGN_IMPERSONATION',
    message:
      'Ви увійшли як інший співробітник — підписати його рахунок може лише він сам. Щоб діяти від свого імені, натисніть «Повернутися до свого профілю»',
  },
  NOTIFICATION_PREFERENCES_IMPERSONATION: /* i18n */ {
    id: 'api-error.NOTIFICATION_PREFERENCES_IMPERSONATION',
    message:
      'Ви увійшли як інший співробітник, тому налаштування сповіщень лише для перегляду. Щоб діяти від свого імені, натисніть «Повернутися до свого профілю»',
  },
  SHARE_DECISION_IMPERSONATION: /* i18n */ {
    id: 'api-error.SHARE_DECISION_IMPERSONATION',
    message:
      'Ви увійшли як інший співробітник — підтвердити чи відхилити частку може лише він сам. Щоб діяти від свого імені, натисніть «Повернутися до свого профілю»',
  },
  PROJECT_DECISION_IMPERSONATION: /* i18n */ {
    id: 'api-error.PROJECT_DECISION_IMPERSONATION',
    message:
      'Ви увійшли як інший співробітник — рішення щодо проєкту приймає лише він сам. Щоб діяти від свого імені, натисніть «Повернутися до свого профілю»',
  },
  PAYOUT_REQUEST_IMPERSONATION: /* i18n */ {
    id: 'api-error.PAYOUT_REQUEST_IMPERSONATION',
    message:
      'Ви увійшли як інший співробітник — створити заявку на виплату може лише він сам. Щоб діяти від свого імені, натисніть «Повернутися до свого профілю»',
  },
}

export const BASE_ERROR_FALLBACK_EN: Record<BaseErrorCode, string> = {
  GENERIC: 'Something went wrong. Please try again',
  CONTRACT_TEMPLATE_MISSING: 'No active contract template for this role. Add one under Contracts',
  CONTRACT_SIGN_IMPERSONATION:
    "You're signed in as another employee — only they can sign their contract. To act as yourself, click “Return to your profile”",
  TOS_ACCEPT_IMPERSONATION:
    "You're signed in as another employee — only they can accept the terms. To act as yourself, click “Return to your profile”",
  INVOICE_SIGN_IMPERSONATION:
    "You're signed in as another employee — only they can sign their invoice. To act as yourself, click “Return to your profile”",
  NOTIFICATION_PREFERENCES_IMPERSONATION:
    "You're signed in as another employee, so notification preferences are view-only. To act as yourself, click “Return to your profile”",
  SHARE_DECISION_IMPERSONATION:
    "You're signed in as another employee — only they can decide on their share. To act as yourself, click “Return to your profile”",
  PROJECT_DECISION_IMPERSONATION:
    "You're signed in as another employee — only they can decide on the project. To act as yourself, click “Return to your profile”",
  PAYOUT_REQUEST_IMPERSONATION:
    "You're signed in as another employee — only they can create their payout request. To act as yourself, click “Return to your profile”",
}
