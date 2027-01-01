import type { MessageDescriptor } from '@lingui/core'

/**
 * task-i18n-stage4-task4. Zod v4 only carries a single `message: string` on
 * an issue — there is no separate "code" field a validator can attach (see
 * the spike note in the plan for why `z.setErrorMap` was rejected: it maps
 * by `issue.code`/`issue.path`, not by business meaning, and would add a
 * SECOND parallel mechanism next to this one). The chosen shape: a schema's
 * `message` becomes a stable key of the form `'zod.<CODE>'` — Zod treats it
 * as an ordinary string, so nothing in the validator itself changes — and
 * the key is resolved to real text in exactly two places, both consuming
 * THIS registry: `ZodExceptionFilter` (server, 400 response envelope) and
 * `translateZodError` (`apps/web/app/lib/axios-utils.ts`, client render).
 *
 * Every code registered here is a COMPILE-TIME-CONSTANT message — no code in
 * this wave (B1: `money.ts`/`finance.ts`/`users.ts`/`payment-requisites.ts`)
 * needs a value only known at request time (a user-typed number, an
 * `issue.path`), so there is no params-interpolation mechanism here yet.
 * `AMOUNT_DECIMAL_PLACES`/`MIN_TRANSACTION_AMOUNT`-shaped numbers ARE baked
 * into the message text below as literal digits, not template
 * interpolation — `zod-errors.spec.ts`'s invariant tests pin the literal
 * against the live constant from `./money`/`./finance` so a future change to
 * either drifts loudly (a failing test), not silently (a stale number in a
 * translated string nobody notices).
 */
export const ZOD_ERROR_CODES = [
  // money.ts — shared floor+precision helpers (scale-6 transaction columns,
  // scale-2 salary columns). Registered together with finance.ts's own
  // `transactionAmountError` codes below — the same task-of-record dedups
  // `transactionAmountError` to DELEGATE to `moneyFloorAndPrecisionError`
  // for the floor+precision branches instead of repeating the literal.
  'TRANSACTION_AMOUNT_TOO_SMALL',
  'TRANSACTION_AMOUNT_TOO_MANY_DECIMALS',
  'SALARY_AMOUNT_TOO_SMALL',
  'SALARY_AMOUNT_TOO_MANY_DECIMALS',
  // finance.ts — transactionAmountError's own branches (not shared with money.ts)
  'AMOUNT_NOT_A_NUMBER',
  'AMOUNT_MUST_BE_POSITIVE',
  'TRANSACTION_AMOUNT_EXCEEDS_MAX',
  // finance.ts — other static messages
  'RECEIPT_REQUIRED',
  // finance.ts — receiptMandatoryError's other three branches (fix-round 1,
  // COPY-H-2: the function used to return raw English literals — a dual-use
  // escape hatch for direct apps/api throw-sites outside this task's Zod
  // boundary; the orchestrator's fix-round decision reverses that call —
  // those throw-sites now translate `ZOD_ERROR_FALLBACK_EN[code]` instead).
  'RECEIPT_BOTH_NOT_ALLOWED',
  'RECEIPT_USDT_LINK_ONLY',
  'RECEIPT_USDT_LINK_REQUIRED',
  'REASON_REQUIRED_DELETE',
  'REASON_REQUIRED_RESTORE',
  'REASON_REQUIRED_RELEASE',
  // finance.ts — selfPayError's default message (fix-round 1, COPY-H-2)
  'SENDER_RECEIVER_SAME',
  'TX_HASH_MIN_LENGTH',
  'TX_HASH_FORMAT',
  'TX_HASH_FORMAT_OR_EMPTY',
  'TX_LINK_TWO_TRANSFERS',
  'DATE_FORMAT_YYYYMMDD',
  'DATE_NOT_IN_FUTURE',
  'DATE_YEAR_OUT_OF_RANGE',
  // shared across users.ts / payment-requisites.ts
  'USDT_ADDRESS_FORMAT',
  // users.ts / payment-requisites.ts — payment requisites
  'TELEGRAM_FORMAT',
  'RECIPIENT_NAME_MIN',
  'RECIPIENT_NAME_REQUIRED',
  'IBAN_FORMAT',
  'IBAN_REQUIRED',
  'RNOKPP_FORMAT',
  'RNOKPP_REQUIRED',
  'USDT_ONLY_FOR_SENIOR_ADMIN',
  'USDT_WALLET_REQUIRED',
  // users.ts — profile / user-creation
  'EMAIL_INVALID',
  'EMAIL_TOO_LONG',
  'LEGAL_FULL_NAME_MIN',
  'LEGAL_FULL_NAME_REQUIRED_FOR_CONTRACT',
  'MONTHLY_SALARY_REQUIRED',
  'MANAGER_SHARE_REQUIRED',
  'MANAGER_SHARE_MANAGER_ONLY',
  'MANAGER_NO_SALARY',
  'PERSONAL_EMAIL_MUST_DIFFER',
  'JOIN_DROP_TEAM_SENIOR_ONLY',
  'SENIOR_MIN_ROLES',
  'DROP_TEAM_ID_REQUIRED',
  'HR_REQUIRED_MIN',
  // UserDialog.tsx / RejoinTeamDialog.tsx — local literal dupes migrated into
  // the registry (fix-round 1, COPY-M-8 / SR-M-1 / SR-M-3)
  'VALIDATION_FAILED_FORM',
  'EMAIL_REQUIRED',
  'DISPLAY_NAME_MIN',
  'PHONE_INVALID',
  // UserDialog.tsx / team/index.tsx hand-rolled share-percent `onBlur`
  // validators (fix-round 3, COPY-M-13) — the last Russian inline-error
  // literals in forms this PR otherwise migrated; two codes because
  // `seniorSharePercent`'s valid range (1–100) differs from
  // `dropSharePercent`'s (0–100).
  'SHARE_PERCENT_RANGE_1_100',
  'SHARE_PERCENT_RANGE_0_100',
  // task-i18n-stage4-task5 (wave B2, remaining 13 schema files).
  // approvals.ts / pending-share.ts / projects.ts — one reason-required pair
  // shared by all three reject-with-reason endpoints (same exact literal
  // text existed in all three before this task).
  'AT_LEAST_ONE_APPROVER',
  'APPROVER_IDS_NO_DUPLICATES',
  'REJECTION_REASON_REQUIRED',
  'REJECTION_REASON_TOO_LONG',
  // projects.ts
  'LOGO_SOURCE_XOR',
  // interviews.ts (QA-M-40)
  'PROJECT_ONLY_WITH_HIRED',
  'PROJECT_RATE_RANGE',
  'NAME_TOO_LONG',
  // credentials.ts
  'CREDENTIAL_LABEL_REQUIRED',
  'CREDENTIAL_PASSWORD_REQUIRED',
  // legends.ts — `legendSchema.fullName` ('ФИО обязательно') and
  // `upsertLegendSchema.fullName` ('Имя обязательно') consolidated to one
  // code/caption (COPY-L-shared-17, plan Task 5 Step 3). `isoDateString`
  // reuses `DATE_FORMAT_YYYYMMDD` (Task 4) instead of a new code — same rule.
  'FULL_NAME_REQUIRED',
  'LEGEND_TEXT_REQUIRED',
  // notification-preferences.ts
  'NOTIFICATION_TYPE_UNKNOWN',
  'AT_LEAST_ONE_PREFERENCE',
  'TOO_MANY_PREFERENCES',
  'PREFERENCE_TYPE_DUPLICATE',
  'PREFERENCE_EMAIL_LOCKED',
  // resume.ts
  'RESUME_LINK_PROTOCOL',
  'RESUME_TEXT_TOO_SHORT',
  // employee-contracts.ts / contracts.ts — shared variable-editing rules
  // (identical literal text in both files before this task) plus one
  // document-body-required code shared by employee-contracts.ts,
  // contracts.ts (×2) and tos.ts (same `// BIZ-14` rule, three near-identical
  // literals differing only in "контракта"/"ToS" before this task).
  'VARIABLE_KEY_FORMAT',
  'VARIABLE_VALUE_TOO_LONG',
  'TOO_MANY_CUSTOM_VARIABLES',
  'VARIABLE_LABEL_REQUIRED',
  'DOCUMENT_BODY_REQUIRED',
  // documents.ts
  'CONTRACT_DOCUMENT_PROJECT_REQUIRED',
  // admin-actions.ts
  'SALARY_OR_SHARE_REQUIRED',
  // job-sourcing.ts — the 90-day ceiling of a triage grant or subscription (backlog 426)
  'TRIAGE_EXPIRY_BEYOND_CEILING',
  // resume-header.ts — HR's override of the resume header
  'RESUME_HEADER_NAME_FORMAT',
  'RESUME_HEADER_NAME_LATIN',
  'RESUME_HEADER_TELEGRAM_FORMAT',
  'LINK_FORMAT',
  'TEXT_TOO_LONG',
  'COMPANY_NAME_REQUIRED',
  'SALARY_MONTH_FORMAT',
  // company-details.ts — ADMIN-editable company details in contracts
  'COMPANY_DETAIL_REQUIRED',
  'COMPANY_DETAIL_MARKUP',
  'COMPANY_DETAIL_SINGLE_LINE',
] as const
export type ZodErrorCode = (typeof ZOD_ERROR_CODES)[number]

/**
 * Украинский исходный текст (source locale). Явные id (`zod-error.<CODE>`) —
 * извлечение стабильно без макроса `t`/`msg` (см. `packages/shared/src/schemas/api-errors/` — тот же
 * приём, уже проверенный `pnpm i18n:extract`).
 *
 * Черновик кодера (task-i18n-stage4-task4) — `copy-reviewer` проверяет оба
 * языка (en — в `en/messages.po` после `pnpm i18n:extract`).
 */
export const ZOD_ERROR_MESSAGES: Record<ZodErrorCode, MessageDescriptor> = {
  TRANSACTION_AMOUNT_TOO_SMALL: /* i18n */ {
    id: 'zod-error.TRANSACTION_AMOUNT_TOO_SMALL',
    message: 'Сума занадто мала. Найменша сума 0,000001',
  },
  TRANSACTION_AMOUNT_TOO_MANY_DECIMALS: /* i18n */ {
    id: 'zod-error.TRANSACTION_AMOUNT_TOO_MANY_DECIMALS',
    message: 'Не більше 6 знаків після коми. Інакше суму буде округлено',
  },
  SALARY_AMOUNT_TOO_SMALL: /* i18n */ {
    id: 'zod-error.SALARY_AMOUNT_TOO_SMALL',
    message: 'Сума занадто мала. Мінімум 0,01',
  },
  SALARY_AMOUNT_TOO_MANY_DECIMALS: /* i18n */ {
    id: 'zod-error.SALARY_AMOUNT_TOO_MANY_DECIMALS',
    message: 'Не більше 2 знаків після коми. Інакше суму буде округлено',
  },
  AMOUNT_NOT_A_NUMBER: /* i18n */ {
    id: 'zod-error.AMOUNT_NOT_A_NUMBER',
    message: 'Введіть суму числом — наприклад 1000.50',
  },
  AMOUNT_MUST_BE_POSITIVE: /* i18n */ {
    id: 'zod-error.AMOUNT_MUST_BE_POSITIVE',
    message: 'Сума має бути більшою за нуль',
  },
  TRANSACTION_AMOUNT_EXCEEDS_MAX: /* i18n */ {
    id: 'zod-error.TRANSACTION_AMOUNT_EXCEEDS_MAX',
    message: 'Сума не може перевищувати 500 000',
  },
  RECEIPT_REQUIRED: /* i18n */ {
    id: 'zod-error.RECEIPT_REQUIRED',
    // fix-round 2 (COPY-L-13, decision A1): «чек» — the term used in the
    // integration specs, and it matches the field label these dialogs
    // render today (`Чек / подтверждение *`, still Russian — not migrated
    // by this task; fix-round 3, COPY-L-14). «квитанція» would introduce a
    // second term for the same object the moment that label migrates, so
    // the label's migration should pick «Чек» as its first word too.
    message: 'Чек обов’язковий: додайте файл або посилання',
  },
  RECEIPT_BOTH_NOT_ALLOWED: /* i18n */ {
    id: 'zod-error.RECEIPT_BOTH_NOT_ALLOWED',
    message: 'Чек — це файл або посилання, не обидва одночасно',
  },
  RECEIPT_USDT_LINK_ONLY: /* i18n */ {
    id: 'zod-error.RECEIPT_USDT_LINK_ONLY',
    // fix-round 2 (COPY-M-11): was 3 lines at both 256px/288px containers and
    // a THIRD name for the same object («посилання на блокчейн-експлорер» —
    // TX_HASH_FORMAT says «Etherscan», RECEIPT_USDT_LINK_REQUIRED spelled out
    // the host list) — re-measured, 2 lines on both widths, no new term.
    message: 'Для USDT додайте посилання на транзакцію, а не файл',
  },
  RECEIPT_USDT_LINK_REQUIRED: /* i18n */ {
    id: 'zod-error.RECEIPT_USDT_LINK_REQUIRED',
    // fix-round 2 (COPY-M-10): the OLD text told a user who already pasted a
    // link that a link was "required" — this branch is reachable ONLY once a
    // link exists and fails `isExplorerUrl` (empty → RECEIPT_REQUIRED, a file
    // → RECEIPT_USDT_LINK_ONLY), so the actual problem is the HOST, not the
    // presence of a link. Was 3 lines at both 256px/288px; re-measured, 2.
    message: 'Посилання має вести на etherscan.io, tronscan.org або інший експлорер',
  },
  REASON_REQUIRED_DELETE: /* i18n */ {
    id: 'zod-error.REASON_REQUIRED_DELETE',
    message: 'Вкажіть причину видалення — вона потрапить до журналу',
  },
  REASON_REQUIRED_RESTORE: /* i18n */ {
    id: 'zod-error.REASON_REQUIRED_RESTORE',
    message: 'Вкажіть причину відновлення — вона потрапить до журналу',
  },
  REASON_REQUIRED_RELEASE: /* i18n */ {
    id: 'zod-error.REASON_REQUIRED_RELEASE',
    message: 'Опишіть причину — вона потрапить до журналу',
  },
  SENDER_RECEIVER_SAME: /* i18n */ {
    id: 'zod-error.SENDER_RECEIVER_SAME',
    message: 'Відправник і отримувач не можуть збігатися',
  },
  TX_HASH_MIN_LENGTH: /* i18n */ {
    id: 'zod-error.TX_HASH_MIN_LENGTH',
    message: 'Хеш транзакції або посилання — щонайменше 10 символів',
  },
  TX_HASH_FORMAT: /* i18n */ {
    id: 'zod-error.TX_HASH_FORMAT',
    message: 'Хеш транзакції: 64 hex з 0x на початку (у Tron без 0x) або посилання на неї',
  },
  TX_HASH_FORMAT_OR_EMPTY: /* i18n */ {
    id: 'zod-error.TX_HASH_FORMAT_OR_EMPTY',
    message: 'Хеш транзакції: 0x + 64 hex — або посилання на Etherscan',
  },
  TX_LINK_TWO_TRANSFERS: /* i18n */ {
    id: 'zod-error.TX_LINK_TWO_TRANSFERS',
    message: 'Посилання вказує на два перекази. Вставте посилання лише на один',
  },
  DATE_FORMAT_YYYYMMDD: /* i18n */ {
    id: 'zod-error.DATE_FORMAT_YYYYMMDD',
    message: 'Дата має бути у форматі YYYY-MM-DD',
  },
  DATE_NOT_IN_FUTURE: /* i18n */ {
    id: 'zod-error.DATE_NOT_IN_FUTURE',
    message: 'Дата транзакції не може бути в майбутньому',
  },
  DATE_YEAR_OUT_OF_RANGE: /* i18n */ {
    id: 'zod-error.DATE_YEAR_OUT_OF_RANGE',
    message: 'Вкажіть рік від 2020 до 2100',
  },
  USDT_ADDRESS_FORMAT: /* i18n */ {
    id: 'zod-error.USDT_ADDRESS_FORMAT',
    message: 'Адреса USDT ERC-20 має починатися з 0x і містити 42 символи',
  },
  TELEGRAM_FORMAT: /* i18n */ {
    id: 'zod-error.TELEGRAM_FORMAT',
    message: 'Нік у Telegram: 5–32 символи — латиниця, цифри або _',
  },
  RECIPIENT_NAME_MIN: /* i18n */ {
    id: 'zod-error.RECIPIENT_NAME_MIN',
    message: 'ПІБ отримувача — мінімум 3 символи',
  },
  RECIPIENT_NAME_REQUIRED: /* i18n */ {
    id: 'zod-error.RECIPIENT_NAME_REQUIRED',
    message: 'ПІБ отримувача обов’язкове',
  },
  IBAN_FORMAT: /* i18n */ {
    id: 'zod-error.IBAN_FORMAT',
    message: 'IBAN має бути у форматі UA + 27 цифр (29 символів)',
  },
  IBAN_REQUIRED: /* i18n */ {
    id: 'zod-error.IBAN_REQUIRED',
    message: 'IBAN обов’язковий',
  },
  RNOKPP_FORMAT: /* i18n */ {
    id: 'zod-error.RNOKPP_FORMAT',
    message: 'Введіть 10 цифр РНОКПП',
  },
  RNOKPP_REQUIRED: /* i18n */ {
    id: 'zod-error.RNOKPP_REQUIRED',
    message: 'РНОКПП обов’язковий',
  },
  USDT_ONLY_FOR_SENIOR_ADMIN: /* i18n */ {
    id: 'zod-error.USDT_ONLY_FOR_SENIOR_ADMIN',
    message: 'Сеньйор і адміністратор отримують виплати лише в USDT ERC-20',
  },
  USDT_WALLET_REQUIRED: /* i18n */ {
    id: 'zod-error.USDT_WALLET_REQUIRED',
    message: 'Вкажіть адресу USDT ERC-20',
  },
  EMAIL_INVALID: /* i18n */ {
    id: 'zod-error.EMAIL_INVALID',
    message: 'Введіть email у форматі name@domain',
  },
  EMAIL_TOO_LONG: /* i18n */ {
    id: 'zod-error.EMAIL_TOO_LONG',
    message: 'Email не довше 255 символів',
  },
  LEGAL_FULL_NAME_MIN: /* i18n */ {
    id: 'zod-error.LEGAL_FULL_NAME_MIN',
    message: 'ПІБ — мінімум 5 символів',
  },
  LEGAL_FULL_NAME_REQUIRED_FOR_CONTRACT: /* i18n */ {
    id: 'zod-error.LEGAL_FULL_NAME_REQUIRED_FOR_CONTRACT',
    message: 'ПІБ обов’язкове для контракту',
  },
  MONTHLY_SALARY_REQUIRED: /* i18n */ {
    id: 'zod-error.MONTHLY_SALARY_REQUIRED',
    message: 'Вкажіть місячну зарплату більше нуля для джуніора та HR',
  },
  MANAGER_SHARE_REQUIRED: /* i18n */ {
    id: 'zod-error.MANAGER_SHARE_REQUIRED',
    message: 'Вкажіть частку менеджера від чистого прибутку: від 1 до 100%',
  },
  MANAGER_SHARE_MANAGER_ONLY: /* i18n */ {
    id: 'zod-error.MANAGER_SHARE_MANAGER_ONLY',
    message: 'Частку чистого прибутку можна задати лише менеджеру',
  },
  MANAGER_NO_SALARY: /* i18n */ {
    id: 'zod-error.MANAGER_NO_SALARY',
    message: 'Менеджер не отримує зарплату — приберіть суму',
  },
  PERSONAL_EMAIL_MUST_DIFFER: /* i18n */ {
    id: 'zod-error.PERSONAL_EMAIL_MUST_DIFFER',
    message: 'Особистий email має відрізнятися від робочого',
  },
  JOIN_DROP_TEAM_SENIOR_ONLY: /* i18n */ {
    id: 'zod-error.JOIN_DROP_TEAM_SENIOR_ONLY',
    message: 'Долучити до команди дропа можна лише сеньйора',
  },
  SENIOR_MIN_ROLES: /* i18n */ {
    id: 'zod-error.SENIOR_MIN_ROLES',
    message: 'Сеньйору потрібна щонайменше одна технічна роль',
  },
  DROP_TEAM_ID_REQUIRED: /* i18n */ {
    id: 'zod-error.DROP_TEAM_ID_REQUIRED',
    message: 'Оберіть команду дропа',
  },
  HR_REQUIRED_MIN: /* i18n */ {
    id: 'zod-error.HR_REQUIRED_MIN',
    message: 'Виберіть щонайменше одного HR',
  },
  VALIDATION_FAILED_FORM: /* i18n */ {
    id: 'zod-error.VALIDATION_FAILED_FORM',
    message: 'Перевірте заповнені поля',
  },
  EMAIL_REQUIRED: /* i18n */ {
    id: 'zod-error.EMAIL_REQUIRED',
    message: 'Введіть email',
  },
  DISPLAY_NAME_MIN: /* i18n */ {
    id: 'zod-error.DISPLAY_NAME_MIN',
    message: 'Ім’я — мінімум 2 символи',
  },
  PHONE_INVALID: /* i18n */ {
    id: 'zod-error.PHONE_INVALID',
    message: 'Введіть номер у міжнародному форматі, напр. +380671234567',
  },
  RESUME_HEADER_NAME_FORMAT: /* i18n */ {
    id: 'zod-error.RESUME_HEADER_NAME_FORMAT',
    message: 'Введіть ім’я та прізвище, напр. Ivan Petrenko',
  },
  RESUME_HEADER_NAME_LATIN: /* i18n */ {
    id: 'zod-error.RESUME_HEADER_NAME_LATIN',
    message: 'Напишіть ім’я латиницею, напр. Ivan Petrenko',
  },
  RESUME_HEADER_TELEGRAM_FORMAT: /* i18n */ {
    id: 'zod-error.RESUME_HEADER_TELEGRAM_FORMAT',
    message:
      'Введіть нік з @ (5–32 символи після нього: латинські літери, цифри або _, першою — літера)',
  },
  LINK_FORMAT: /* i18n */ {
    id: 'zod-error.LINK_FORMAT',
    message: 'Введіть повне посилання, яке починається з https://',
  },
  COMPANY_NAME_REQUIRED: /* i18n */ {
    id: 'zod-error.COMPANY_NAME_REQUIRED',
    message: 'Вкажіть назву компанії',
  },
  TEXT_TOO_LONG: /* i18n */ {
    id: 'zod-error.TEXT_TOO_LONG',
    message: 'Один із текстів задовгий — скоротіть його',
  },
  SALARY_MONTH_FORMAT: /* i18n */ {
    id: 'zod-error.SALARY_MONTH_FORMAT',
    message: 'Місяць має бути у форматі YYYY-MM',
  },
  SHARE_PERCENT_RANGE_1_100: /* i18n */ {
    id: 'zod-error.SHARE_PERCENT_RANGE_1_100',
    message: 'Вкажіть від 1 до 100',
  },
  SHARE_PERCENT_RANGE_0_100: /* i18n */ {
    id: 'zod-error.SHARE_PERCENT_RANGE_0_100',
    message: 'Вкажіть від 0 до 100',
  },
  AT_LEAST_ONE_APPROVER: /* i18n */ {
    id: 'zod-error.AT_LEAST_ONE_APPROVER',
    message: 'Виберіть щонайменше одну людину, яка має підтвердити',
  },
  APPROVER_IDS_NO_DUPLICATES: /* i18n */ {
    id: 'zod-error.APPROVER_IDS_NO_DUPLICATES',
    message: 'Кожну людину можна додати до підтвердження лише один раз',
  },
  REJECTION_REASON_REQUIRED: /* i18n */ {
    id: 'zod-error.REJECTION_REASON_REQUIRED',
    message: 'Вкажіть причину відмови',
  },
  REJECTION_REASON_TOO_LONG: /* i18n */ {
    id: 'zod-error.REJECTION_REASON_TOO_LONG',
    message: 'Причина відмови — не більше 500 символів',
  },
  LOGO_SOURCE_XOR: /* i18n */ {
    id: 'zod-error.LOGO_SOURCE_XOR',
    message: 'Логотип — це файл або посилання, не обидва одночасно',
  },
  PROJECT_ONLY_WITH_HIRED: /* i18n */ {
    id: 'zod-error.PROJECT_ONLY_WITH_HIRED',
    message: 'Дані проєкту можна передати лише під час переходу в «Найнято»',
  },
  PROJECT_RATE_RANGE: /* i18n */ {
    id: 'zod-error.PROJECT_RATE_RANGE',
    message: 'Введіть ціле число від 1 до 2 147 483 647',
  },
  NAME_TOO_LONG: /* i18n */ {
    id: 'zod-error.NAME_TOO_LONG',
    message: 'Не довше 255 символів',
  },
  CREDENTIAL_LABEL_REQUIRED: /* i18n */ {
    id: 'zod-error.CREDENTIAL_LABEL_REQUIRED',
    message: 'Вкажіть назву',
  },
  CREDENTIAL_PASSWORD_REQUIRED: /* i18n */ {
    id: 'zod-error.CREDENTIAL_PASSWORD_REQUIRED',
    message: 'Вкажіть пароль',
  },
  FULL_NAME_REQUIRED: /* i18n */ {
    id: 'zod-error.FULL_NAME_REQUIRED',
    message: 'Вкажіть ПІБ',
  },
  LEGEND_TEXT_REQUIRED: /* i18n */ {
    id: 'zod-error.LEGEND_TEXT_REQUIRED',
    message: 'Введіть текст',
  },
  NOTIFICATION_TYPE_UNKNOWN: /* i18n */ {
    id: 'zod-error.NOTIFICATION_TYPE_UNKNOWN',
    // Not a literal translation on purpose (plan Task 5 Step 3, COPY-M-
    // shared-14): the enum rejects only a STALE cached client bundle sending
    // a type this server build no longer knows — the actionable message for
    // that reader is "reload", not "unknown type".
    message: 'Налаштування застаріли — оновіть сторінку',
  },
  AT_LEAST_ONE_PREFERENCE: /* i18n */ {
    id: 'zod-error.AT_LEAST_ONE_PREFERENCE',
    message: 'Вкажіть щонайменше одне налаштування',
  },
  TOO_MANY_PREFERENCES: /* i18n */ {
    id: 'zod-error.TOO_MANY_PREFERENCES',
    // fix-round 1 (COPY-L-4): the set of types is collected by the client,
    // not by anything the reader chose — the API-terms wording ("in one
    // request") described a request, not a situation a person recognizes.
    // Same reader-facing text as PREFERENCE_TYPE_DUPLICATE below (the only
    // actionable response to either branch is a reload).
    message: 'Не вдалося зберегти налаштування — оновіть сторінку',
  },
  PREFERENCE_TYPE_DUPLICATE: /* i18n */ {
    id: 'zod-error.PREFERENCE_TYPE_DUPLICATE',
    message: 'Не вдалося зберегти налаштування — оновіть сторінку',
  },
  PREFERENCE_EMAIL_LOCKED: /* i18n */ {
    id: 'zod-error.PREFERENCE_EMAIL_LOCKED',
    message: 'Листи про запити на підтвердження та підпис вимкнути не можна',
  },
  RESUME_LINK_PROTOCOL: /* i18n */ {
    id: 'zod-error.RESUME_LINK_PROTOCOL',
    message: 'Посилання має починатися з https:// або mailto:',
  },
  RESUME_TEXT_TOO_SHORT: /* i18n */ {
    id: 'zod-error.RESUME_TEXT_TOO_SHORT',
    // fix-round 1 (COPY-M-5): the threshold (`RESUME_LIMITS.minExtractableChars`)
    // is baked in as a literal digit, pinned by a test in zod-errors.spec.ts —
    // same pattern as the money.ts/finance.ts amounts above.
    message: 'Вставте повний текст резюме — щонайменше 40 символів',
  },
  VARIABLE_KEY_FORMAT: /* i18n */ {
    id: 'zod-error.VARIABLE_KEY_FORMAT',
    message: 'Ключ: до 50 символів — латиниця, цифри або _, на початку літера',
  },
  VARIABLE_VALUE_TOO_LONG: /* i18n */ {
    id: 'zod-error.VARIABLE_VALUE_TOO_LONG',
    message: 'Значення змінної не може перевищувати 2000 символів',
  },
  TOO_MANY_CUSTOM_VARIABLES: /* i18n */ {
    id: 'zod-error.TOO_MANY_CUSTOM_VARIABLES',
    message: 'Можна додати не більше 50 власних змінних',
  },
  VARIABLE_LABEL_REQUIRED: /* i18n */ {
    id: 'zod-error.VARIABLE_LABEL_REQUIRED',
    message: 'Вкажіть назву змінної для форми',
  },
  DOCUMENT_BODY_REQUIRED: /* i18n */ {
    id: 'zod-error.DOCUMENT_BODY_REQUIRED',
    message: 'Текст документа не може бути порожнім',
  },
  CONTRACT_DOCUMENT_PROJECT_REQUIRED: /* i18n */ {
    id: 'zod-error.CONTRACT_DOCUMENT_PROJECT_REQUIRED',
    // fix-round 1 (COPY-M-4): same rule as `api-error.DOCUMENT_PROJECT_ID_-
    // REQUIRED` — one situation, the same text in both locales so the reader
    // never sees two different phrasings depending on which layer refuses
    // first.
    message: 'Виберіть проєкт — без нього контракт завантажити не можна',
  },
  SALARY_OR_SHARE_REQUIRED: /* i18n */ {
    id: 'zod-error.SALARY_OR_SHARE_REQUIRED',
    message: 'Вкажіть зарплату або частку сеньйора — хоча б одне з двох',
  },
  TRIAGE_EXPIRY_BEYOND_CEILING: /* i18n */ {
    id: 'zod-error.TRIAGE_EXPIRY_BEYOND_CEILING',
    message: 'Доступ діє щонайбільше 90 днів — виберіть ранішу дату',
  },
  COMPANY_DETAIL_REQUIRED: /* i18n */ {
    id: 'zod-error.COMPANY_DETAIL_REQUIRED',
    message: 'Заповніть це поле',
  },
  COMPANY_DETAIL_MARKUP: /* i18n */ {
    id: 'zod-error.COMPANY_DETAIL_MARKUP',
    message:
      'Приберіть табуляцію, позначку [ВПИШИ і розмітку: подвійні фігурні дужки, символи | ` < **, а також # > * _ - на початку. Вони зламають текст контракту',
  },
  COMPANY_DETAIL_SINGLE_LINE: /* i18n */ {
    id: 'zod-error.COMPANY_DETAIL_SINGLE_LINE',
    message: 'Поле має бути в один рядок — приберіть перенесення',
  },
}

/**
 * Английский fallback, который едет в САМОМ HTTP-теле (`ZodExceptionFilter`,
 * `apps/api/src/zod-exception.filter.ts`) для мигрированных полей — для
 * логов и клиентов без каталога. Тот же приём и то же обязательство, что
 * `API_ERROR_FALLBACK_EN` (`packages/shared/src/schemas/api-errors/index.ts`): равно `en`-строке каталога
 * дословно (`zod-errors.spec.ts` закрепляет это инвариантным тестом).
 */
export const ZOD_ERROR_FALLBACK_EN: Record<ZodErrorCode, string> = {
  TRANSACTION_AMOUNT_TOO_SMALL: 'Amount is too small. The minimum is 0.000001',
  TRANSACTION_AMOUNT_TOO_MANY_DECIMALS: 'No more than 6 decimals. Otherwise the amount is rounded',
  SALARY_AMOUNT_TOO_SMALL: 'Amount is too small. The minimum is 0.01',
  SALARY_AMOUNT_TOO_MANY_DECIMALS: 'No more than 2 decimals — otherwise the amount is rounded',
  AMOUNT_NOT_A_NUMBER: 'Enter the amount as a number — e.g. 1000.50',
  AMOUNT_MUST_BE_POSITIVE: 'Amount must be greater than zero',
  TRANSACTION_AMOUNT_EXCEEDS_MAX: 'Amount cannot exceed 500,000',
  RECEIPT_REQUIRED: 'A receipt is required: attach a file or a link',
  RECEIPT_BOTH_NOT_ALLOWED: 'The receipt is either an uploaded file or a link, not both',
  RECEIPT_USDT_LINK_ONLY: 'For USDT, attach a transaction link, not a file',
  RECEIPT_USDT_LINK_REQUIRED:
    'The link must point to etherscan.io, tronscan.org or another explorer',
  REASON_REQUIRED_DELETE: 'State a reason for the deletion — it goes into the audit log',
  REASON_REQUIRED_RESTORE: 'State a reason for the restoration — it goes into the audit log',
  REASON_REQUIRED_RELEASE: 'Describe the reason — it goes into the audit log',
  SENDER_RECEIVER_SAME: 'Sender and receiver cannot be the same',
  TX_HASH_MIN_LENGTH: 'Transaction hash or link — at least 10 characters',
  TX_HASH_FORMAT: 'Transaction hash: 64 hex with 0x in front (no 0x on Tron), or a link to it',
  TX_HASH_FORMAT_OR_EMPTY: 'Transaction hash: 0x + 64 hex — or an Etherscan link',
  TX_LINK_TWO_TRANSFERS: 'The link names two transfers. Paste a link that names only one',
  DATE_FORMAT_YYYYMMDD: 'The date must be in YYYY-MM-DD format',
  DATE_NOT_IN_FUTURE: 'The transaction date cannot be in the future',
  DATE_YEAR_OUT_OF_RANGE: 'Enter a year between 2020 and 2100',
  USDT_ADDRESS_FORMAT: 'The USDT ERC-20 address must start with 0x and be 42 characters long',
  TELEGRAM_FORMAT: 'Telegram handle: 5–32 characters — Latin letters, digits or _',
  RECIPIENT_NAME_MIN: 'Recipient full name — at least 3 characters',
  RECIPIENT_NAME_REQUIRED: 'Recipient full name is required',
  IBAN_FORMAT: 'Enter the IBAN: UA + 27 digits (29 characters)',
  IBAN_REQUIRED: 'IBAN is required',
  RNOKPP_FORMAT: 'Enter the 10 digits of the RNOKPP (tax ID)',
  RNOKPP_REQUIRED: 'The tax ID is required',
  USDT_ONLY_FOR_SENIOR_ADMIN: 'Seniors and admins are paid in USDT ERC-20 only',
  USDT_WALLET_REQUIRED: 'Enter the USDT ERC-20 address',
  EMAIL_INVALID: 'Enter an email like name@domain',
  EMAIL_TOO_LONG: 'Email must not exceed 255 characters',
  LEGAL_FULL_NAME_MIN: 'Full name — at least 5 characters',
  LEGAL_FULL_NAME_REQUIRED_FOR_CONTRACT: 'Full name is required for the contract',
  MONTHLY_SALARY_REQUIRED: 'Enter a monthly salary above zero for a junior or HR',
  MANAGER_SHARE_REQUIRED: "Set the manager's share of net profit: 1 to 100%",
  MANAGER_SHARE_MANAGER_ONLY: 'A share of net profit can be set only for a manager',
  MANAGER_NO_SALARY: 'A manager has no salary. Remove the amount',
  PERSONAL_EMAIL_MUST_DIFFER: 'The personal email must differ from the work email',
  JOIN_DROP_TEAM_SENIOR_ONLY: 'Only a senior can be added to a drop team',
  SENIOR_MIN_ROLES: 'A senior needs at least one technical role',
  DROP_TEAM_ID_REQUIRED: 'Select a drop team',
  HR_REQUIRED_MIN: 'Select at least one HR',
  VALIDATION_FAILED_FORM: 'Check the fields you filled in',
  EMAIL_REQUIRED: 'Enter an email',
  DISPLAY_NAME_MIN: 'Name — at least 2 characters',
  PHONE_INVALID: 'Enter the number in international format, e.g. +380671234567',
  RESUME_HEADER_NAME_FORMAT: 'Enter first and last name, e.g. Ivan Petrenko',
  RESUME_HEADER_NAME_LATIN: 'Write the name in Latin letters, e.g. Ivan Petrenko',
  RESUME_HEADER_TELEGRAM_FORMAT:
    'Enter the handle with @ (5–32 characters after it: Latin letters, digits or _, starting with a letter)',
  LINK_FORMAT: 'Enter a full link that starts with https://',
  COMPANY_NAME_REQUIRED: 'Enter the company name',
  TEXT_TOO_LONG: 'One of the texts is too long — shorten it',
  SALARY_MONTH_FORMAT: 'The month must be in YYYY-MM format',
  SHARE_PERCENT_RANGE_1_100: 'Enter a value from 1 to 100',
  SHARE_PERCENT_RANGE_0_100: 'Enter a value from 0 to 100',
  AT_LEAST_ONE_APPROVER: 'Select at least one approver',
  APPROVER_IDS_NO_DUPLICATES: 'Each approver can be added only once',
  REJECTION_REASON_REQUIRED: 'State a reason for the rejection',
  REJECTION_REASON_TOO_LONG: 'Rejection reason — 500 characters max',
  LOGO_SOURCE_XOR: 'The logo is either an uploaded file or a link, not both',
  PROJECT_ONLY_WITH_HIRED: 'Project details can be sent only with a move to Hired',
  PROJECT_RATE_RANGE: 'Enter a whole number from 1 to 2,147,483,647',
  NAME_TOO_LONG: 'No longer than 255 characters',
  CREDENTIAL_LABEL_REQUIRED: 'Enter a name',
  CREDENTIAL_PASSWORD_REQUIRED: 'Enter a password',
  FULL_NAME_REQUIRED: 'Enter the full name',
  LEGEND_TEXT_REQUIRED: 'Enter the text',
  NOTIFICATION_TYPE_UNKNOWN: 'Settings are outdated — refresh the page',
  AT_LEAST_ONE_PREFERENCE: 'Specify at least one setting',
  TOO_MANY_PREFERENCES: "Couldn't save the settings — refresh the page",
  PREFERENCE_TYPE_DUPLICATE: "Couldn't save the settings — refresh the page",
  PREFERENCE_EMAIL_LOCKED: 'Emails about confirmation and signing requests cannot be turned off',
  RESUME_LINK_PROTOCOL: 'The link must start with https:// or mailto:',
  RESUME_TEXT_TOO_SHORT: 'Paste the full resume text — at least 40 characters',
  VARIABLE_KEY_FORMAT:
    'Key: up to 50 characters — Latin letters, digits or _, starting with a letter',
  VARIABLE_VALUE_TOO_LONG: 'Variable value must not exceed 2000 characters',
  TOO_MANY_CUSTOM_VARIABLES: 'You can add up to 50 custom variables',
  VARIABLE_LABEL_REQUIRED: 'Enter a display name for the variable',
  DOCUMENT_BODY_REQUIRED: 'The document text cannot be empty',
  CONTRACT_DOCUMENT_PROJECT_REQUIRED: "Choose a project — a contract can't be uploaded without one",
  SALARY_OR_SHARE_REQUIRED: "Enter the salary or the senior's share — at least one of the two",
  TRIAGE_EXPIRY_BEYOND_CEILING: 'Access lasts no more than 90 days — choose an earlier date',
  COMPANY_DETAIL_REQUIRED: 'Fill in this field',
  COMPANY_DETAIL_MARKUP:
    'Remove tabs, the [ВПИШИ marker and markup: double curly braces, the characters | ` < ** and a leading # > * _ or -. They would break the contract text',
  COMPANY_DETAIL_SINGLE_LINE: 'Keep this field on one line — remove the line break',
}

/**
 * fix-round 3 (SR-L-1). A membership check against `ZOD_ERROR_CODES` — not a
 * bracket-index-then-`??`-fallback — because `ZOD_ERROR_FALLBACK_EN` is an
 * ordinary object literal: `ZOD_ERROR_FALLBACK_EN['__proto__']` resolves to
 * `Object.prototype` (an object), and `['constructor']`/`['toString']`
 * resolve to functions — all three are INHERITED, non-`undefined` values, so
 * `?? message` never fires for them. `.includes()` on the `ZOD_ERROR_CODES`
 * array does a SameValueZero string comparison and cannot be fooled by
 * prototype-chain lookups the way bracket indexing can. Mirrors the same
 * pattern (and the same reasoning) as `axios-utils.ts`'s own `isZodErrorCode`
 * guard.
 */
function isZodErrorCode(value: string): value is ZodErrorCode {
  return (ZOD_ERROR_CODES as readonly string[]).includes(value)
}

/**
 * Resolves a `receiptMandatoryError`/`selfPayError`/`transactionAmountError`-
 * style return value — either a `'zod.<CODE>'` key or an ordinary (non-coded)
 * message — to English. For the handful of server-side callers that `throw`
 * BEFORE ever reaching the Zod boundary (a direct pure-function call from a
 * service method, not a schema `.parse()`), so `ZodExceptionFilter` never
 * gets a chance to translate the issue itself — the raw key would otherwise
 * leak into the exception body verbatim (fix-round 1, COPY-H-2/SPEC-L-1; same
 * pattern `transactions.service.ts`'s `paySalary` already applies to
 * `transactionAmountError`). A non-coded message passes through unchanged.
 */
export function zodErrorFallbackText(message: string): string {
  if (!message.startsWith('zod.')) return message
  const code = message.slice('zod.'.length)
  return isZodErrorCode(code) ? ZOD_ERROR_FALLBACK_EN[code] : message
}

/**
 * The registry code that says what is wrong with a Zod issue, or `null` when there is none. A
 * coded `'zod.<CODE>'` message names it. A text limit has no message of its own in the schemas,
 * so it is recognised by its shape. Both readers of an issue use this: `ZodExceptionFilter` on
 * the API and `translateZodIssue` in the web forms.
 */
export function zodIssueCode(issue: {
  message: string
  code?: string | undefined
  origin?: string | undefined
}): ZodErrorCode | null {
  const code = issue.message.replace(/^zod\./, '')
  if (code !== issue.message && isZodErrorCode(code)) return code
  return issue.code === 'too_big' && issue.origin === 'string' ? 'TEXT_TOO_LONG' : null
}
