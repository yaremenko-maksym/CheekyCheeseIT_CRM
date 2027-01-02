import type { MessageDescriptor } from '@lingui/core'
import type { FinanceInvoicesErrorCode } from './codes'

export const FINANCE_INVOICES_ERROR_MESSAGES: Record<FinanceInvoicesErrorCode, MessageDescriptor> =
  {
    FINANCE_TRANSACTION_NOT_FOUND: /* i18n */ {
      id: 'api-error.FINANCE_TRANSACTION_NOT_FOUND',
      message: 'Транзакцію не знайдено',
    },
    FINANCE_TRANSACTION_DELETED_RESTORE_FIRST: /* i18n */ {
      id: 'api-error.FINANCE_TRANSACTION_DELETED_RESTORE_FIRST',
      message: 'Транзакцію видалено. Відновіть її перед цією дією',
    },
    FINANCE_TRANSACTION_ALREADY_DELETED: /* i18n */ {
      id: 'api-error.FINANCE_TRANSACTION_ALREADY_DELETED',
      message: 'Транзакцію вже видалено',
    },
    FINANCE_TRANSACTION_NOT_DELETED: /* i18n */ {
      id: 'api-error.FINANCE_TRANSACTION_NOT_DELETED',
      message: 'Транзакція не видалена. Відновлювати нічого',
    },
    FINANCE_TRANSACTION_NOT_PENDING: /* i18n */ {
      id: 'api-error.FINANCE_TRANSACTION_NOT_PENDING',
      message: 'Транзакція не в статусі очікування',
    },
    FINANCE_TRANSACTION_DELETE_REASON_REQUIRED: /* i18n */ {
      id: 'api-error.FINANCE_TRANSACTION_DELETE_REASON_REQUIRED',
      message: 'Вкажіть причину видалення транзакції. Вона потрапить до журналу',
    },
    FINANCE_TRANSACTION_RESTORE_REASON_REQUIRED: /* i18n */ {
      id: 'api-error.FINANCE_TRANSACTION_RESTORE_REASON_REQUIRED',
      message: 'Вкажіть причину відновлення транзакції. Вона потрапить до журналу',
    },
    FINANCE_REJECTION_REASON_REQUIRED: /* i18n */ {
      id: 'api-error.FINANCE_REJECTION_REASON_REQUIRED',
      message: 'Вкажіть причину відмови',
    },
    FINANCE_ROW_AMOUNT_MISMATCH: /* i18n */ {
      id: 'api-error.FINANCE_ROW_AMOUNT_MISMATCH',
      message:
        'Сума однієї з часток не збігається з уже виплаченим. Правку заблоковано до ручної звірки',
    },
    FINANCE_ROW_STATE_CHANGED_WHILE_EDITING: /* i18n */ {
      id: 'api-error.FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
      message: 'Запис змінився, поки ви з ним працювали. Оновіть сторінку та спробуйте ще раз',
    },
    FINANCE_PAID_ROW_AMOUNT_EDIT_NEEDS_PREVIEW: /* i18n */ {
      id: 'api-error.FINANCE_PAID_ROW_AMOUNT_EDIT_NEEDS_PREVIEW',
      message:
        'Зміна суми оплаченої транзакції перераховує частки й зобов’язання. Спершу відкрийте попередній перегляд',
    },
    // task-paid-salary-amount-edit — the `PAYMENT_FACT_RECORDED` refusal
    // (`classifyEditedRowLedgerFact`). A paid salary no longer lands here; what
    // does is a converted drop payout — a row genuinely pinned by its payment
    // fact. The old Russian text sent people to a «документ об оплате» the
    // system does not have — this one names the carrier and a remedy that exists.
    FINANCE_PAYMENT_FACT_AMOUNT_LOCKED: /* i18n */ {
      id: 'api-error.FINANCE_PAYMENT_FACT_AMOUNT_LOCKED',
      message:
        'Суму цього платежу зафіксовано разом із курсом переказу. Тут її не змінити, виправте сторнувальною транзакцією',
    },
    // CR-M-1 / COPY-M-5 — the `SALARY_OBLIGATION_OUT_OF_RANGE` refusal. The
    // salary IS editable, just not to this figure: the remedy is a different
    // amount, never a reversing transaction.
    FINANCE_SALARY_OBLIGATION_OUT_OF_RANGE: /* i18n */ {
      id: 'api-error.FINANCE_SALARY_OBLIGATION_OUT_OF_RANGE',
      message:
        'За записаним курсом переказу зобов’язання за зарплатою виходить за допустимі межі. Перевірте суму',
    },
    // The five «this amount/field is pinned» refusals that used to be Russian
    // `@crm/shared` constants (`PAID_ROW_LOCKED_FIELD_MESSAGES`,
    // `CASCADE_LEDGER_FACT_MESSAGES`). Each names the CARRIER of the lock, then
    // the remedy; one sentence, no closing period.
    FINANCE_PAID_ROW_CURRENCY_LOCKED: /* i18n */ {
      id: 'api-error.FINANCE_PAID_ROW_CURRENCY_LOCKED',
      message:
        'Валюту оплаченого рядка не можна змінити. Платіж уже пройшов у цій валюті, виправляйте сторнувальною транзакцією',
    },
    FINANCE_PAID_ROW_SALARY_MONTH_LOCKED: /* i18n */ {
      id: 'api-error.FINANCE_PAID_ROW_SALARY_MONTH_LOCKED',
      message:
        'Місяць зарплати в оплаченому рядку не можна змінити. За ним уже пораховано місячні підсумки, виправляйте сторнувальною транзакцією',
    },
    FINANCE_SETTLED_AMOUNT_LOCKED: /* i18n */ {
      id: 'api-error.FINANCE_SETTLED_AMOUNT_LOCKED',
      message:
        'За цим рядком уже були виплати. Його суму підтверджено фактично переказаним, виправляйте сторнувальною транзакцією',
    },
    FINANCE_CLOSING_ROW_AMOUNT_LOCKED: /* i18n */ {
      id: 'api-error.FINANCE_CLOSING_ROW_AMOUNT_LOCKED',
      message:
        'Цим рядком закрито зобов’язання. Його суму зафіксовано в розрахунку, виправляйте сторнувальною транзакцією',
    },
    FINANCE_ONCHAIN_DEPOSIT_AMOUNT_LOCKED: /* i18n */ {
      id: 'api-error.FINANCE_ONCHAIN_DEPOSIT_AMOUNT_LOCKED',
      message:
        'Суму депозиту звірено з блокчейном. Її не можна змінити, розбіжність оформлюйте окремою транзакцією',
    },
    FINANCE_CASCADE_PREVIEW_STALE: /* i18n */ {
      id: 'api-error.FINANCE_CASCADE_PREVIEW_STALE',
      message: 'Дані змінилися після попереднього перегляду. Оновіть його і збережіть ще раз',
    },
    FINANCE_SHARE_LEFT_PENDING_DURING_SAVE: /* i18n */ {
      id: 'api-error.FINANCE_SHARE_LEFT_PENDING_DURING_SAVE',
      message:
        'Під час збереження одна з часток змінила статус. Нічого не збережено, оновіть сторінку й повторіть',
    },
    FINANCE_TX_HASH_INVALID: /* i18n */ {
      id: 'api-error.FINANCE_TX_HASH_INVALID',
      message: 'Некоректний хеш транзакції. Вставте посилання на транзакцію або її повний хеш',
    },
    FINANCE_ETHEREUM_TX_HASH_INVALID: /* i18n */ {
      id: 'api-error.FINANCE_ETHEREUM_TX_HASH_INVALID',
      message:
        'Некоректний хеш транзакції. Потрібне посилання на Etherscan або 0x і 64 шістнадцяткові символи',
    },
    FINANCE_TX_LINK_TWO_TRANSFERS: /* i18n */ {
      id: 'api-error.FINANCE_TX_LINK_TWO_TRANSFERS',
      message: 'Посилання вказує на два перекази. Вставте посилання лише на один',
    },
    FINANCE_TX_HASH_ALREADY_CONSUMED: /* i18n */ {
      id: 'api-error.FINANCE_TX_HASH_ALREADY_CONSUMED',
      message:
        'Цей хеш транзакції вже записано для іншої виплати чи доходу. Перевірте хеш або вкажіть переказ саме для цієї оплати',
    },
    FINANCE_TX_HASH_RELEASE_REASON_REQUIRED: /* i18n */ {
      id: 'api-error.FINANCE_TX_HASH_RELEASE_REASON_REQUIRED',
      message: 'Вкажіть причину звільнення хешу. Вона потрапить до журналу',
    },
    FINANCE_TX_HASH_NOT_CONSUMED: /* i18n */ {
      id: 'api-error.FINANCE_TX_HASH_NOT_CONSUMED',
      message: 'Цей хеш не позначений як використаний',
    },
    FINANCE_TX_HASH_REQUIRED: /* i18n */ {
      id: 'api-error.FINANCE_TX_HASH_REQUIRED',
      message: 'Вкажіть хеш транзакції',
    },
    FINANCE_TX_HASH_USED_FOR_OTHER_PAYOUT: /* i18n */ {
      id: 'api-error.FINANCE_TX_HASH_USED_FOR_OTHER_PAYOUT',
      message: 'Цей хеш транзакції вже використано для іншої виплати',
    },
    FINANCE_TX_RECIPIENT_MISMATCH_COMPANY_WALLET: /* i18n */ {
      id: 'api-error.FINANCE_TX_RECIPIENT_MISMATCH_COMPANY_WALLET',
      message:
        'Отримувач переказу не збігається з гаманцем адміністратора, вказаним у заявці на виплату',
    },
    FINANCE_TX_NOT_CONFIRMED_ONCHAIN: /* i18n */ {
      id: 'api-error.FINANCE_TX_NOT_CONFIRMED_ONCHAIN',
      message: 'Транзакцію ще не підтверджено в мережі. Спробуйте пізніше',
    },
    FINANCE_ONCHAIN_AMOUNT_MISMATCH: /* i18n */ {
      id: 'api-error.FINANCE_ONCHAIN_AMOUNT_MISMATCH',
      message: 'Сума транзакції в мережі має точно збігатися із сумою виплати',
    },
    FINANCE_CRYPTO_TX_HASH_TOO_SHORT: /* i18n */ {
      id: 'api-error.FINANCE_CRYPTO_TX_HASH_TOO_SHORT',
      message: 'Для виплати криптовалютою вкажіть хеш транзакції. Щонайменше 10 символів',
    },
    FINANCE_SIMULATION_TX_NOT_CONFIRMED: /* i18n */ {
      id: 'api-error.FINANCE_SIMULATION_TX_NOT_CONFIRMED',
      message: 'Симуляція: транзакцію не підтверджено',
    },
    FINANCE_TX_HASH_PARAM_REQUIRED: /* i18n */ {
      id: 'api-error.FINANCE_TX_HASH_PARAM_REQUIRED',
      message: 'Вкажіть одне посилання на Etherscan або один хеш транзакції',
    },
    FINANCE_TX_NOT_FOUND_ONCHAIN: /* i18n */ {
      id: 'api-error.FINANCE_TX_NOT_FOUND_ONCHAIN',
      message:
        'Транзакцію з таким хешем не знайдено в мережі. Перевірте хеш або спробуйте за кілька хвилин',
    },
    FINANCE_TX_PENDING_ONCHAIN: /* i18n */ {
      id: 'api-error.FINANCE_TX_PENDING_ONCHAIN',
      message: 'Транзакція ще не потрапила в блок. Спробуйте за кілька хвилин',
    },
    FINANCE_TX_REVERTED_ONCHAIN: /* i18n */ {
      id: 'api-error.FINANCE_TX_REVERTED_ONCHAIN',
      message: 'Мережа відхилила цю транзакцію, тому кошти не переказано. Потрібен новий переказ',
    },
    FINANCE_TX_VERIFIER_UNAVAILABLE: /* i18n */ {
      id: 'api-error.FINANCE_TX_VERIFIER_UNAVAILABLE',
      message: 'Сервіс перевірки транзакцій тимчасово недоступний. Спробуйте пізніше',
    },
    FINANCE_TX_HASH_HELD_BY_DELETED: /* i18n */ {
      id: 'api-error.FINANCE_TX_HASH_HELD_BY_DELETED',
      message:
        'Цей хеш закріплено за видаленим записом. Його можна звільнити у вікні «Перевірити хеш»',
    },
    FINANCE_RESTORE_TX_HASH_ALREADY_CONSUMED: /* i18n */ {
      id: 'api-error.FINANCE_RESTORE_TX_HASH_ALREADY_CONSUMED',
      message:
        'Відновити запис не можна: хеш його транзакції вже записано для іншої виплати чи доходу',
    },
    FINANCE_RESTORE_DOCUMENT_ARCHIVED: /* i18n */ {
      id: 'api-error.FINANCE_RESTORE_DOCUMENT_ARCHIVED',
      message:
        'Відновити транзакцію не можна: її чек або рахунок в архіві. Спершу відновіть цей документ',
    },
    FINANCE_USDT_CONVERSION_CURRENCY_UNSUPPORTED: /* i18n */ {
      id: 'api-error.FINANCE_USDT_CONVERSION_CURRENCY_UNSUPPORTED',
      message: 'Валюту {currency} не можна конвертувати в USDT',
    },
    FINANCE_SHARES_SUM_EXCEEDS_100: /* i18n */ {
      id: 'api-error.FINANCE_SHARES_SUM_EXCEEDS_100',
      message: 'Сума часток сеньйора і дропа перевищує 100%',
    },
    FINANCE_INCOME_OWN_PROJECTS_ONLY: /* i18n */ {
      id: 'api-error.FINANCE_INCOME_OWN_PROJECTS_ONLY',
      message: 'Заявити дохід можна лише за власним проєктом',
    },
    FINANCE_ADMIN_INCOME_PROJECT_MUST_BE_ADMIN_OWNED: /* i18n */ {
      id: 'api-error.FINANCE_ADMIN_INCOME_PROJECT_MUST_BE_ADMIN_OWNED',
      message: 'Дохід з проєкту можна заявити лише за проєктом адміністратора',
    },
    FINANCE_ADMIN_INCOME_RECEIVER_FIXED_FOR_ACCOUNTANT: /* i18n */ {
      id: 'api-error.FINANCE_ADMIN_INCOME_RECEIVER_FIXED_FOR_ACCOUNTANT',
      message: 'Цей розділ недоступний для вашої ролі',
    },
    FINANCE_INCOME_RECEIVER_MUST_BE_ACTIVE_ADMIN: /* i18n */ {
      id: 'api-error.FINANCE_INCOME_RECEIVER_MUST_BE_ACTIVE_ADMIN',
      message: 'Отримувачем може бути лише активний адміністратор або менеджер цього проєкту',
    },
    FINANCE_INCOME_RECEIVER_NOT_ALLOWED: /* i18n */ {
      id: 'api-error.FINANCE_INCOME_RECEIVER_NOT_ALLOWED',
      message: 'Отримати дохід може лише активний адміністратор або менеджер цього проєкту',
    },
    FINANCE_DROP_PROJECT_ADMIN_INCOME_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_DROP_PROJECT_ADMIN_INCOME_FORBIDDEN',
      message:
        'Дохід на проєкті з дропом заявляє сам дроп, тоді його частка нараховується одразу. Попросіть дропа додати цей дохід',
    },
    FINANCE_PAYOUT_MIXED_SHARE_CURRENCIES: /* i18n */ {
      id: 'api-error.FINANCE_PAYOUT_MIXED_SHARE_CURRENCIES',
      message:
        'Доходи з різними налаштуваннями часток і в різних валютах не можна виплатити разом. Розділіть виплату за валютою',
    },
    FINANCE_PAYOUT_MIXED_CUTOFF_PERIODS: /* i18n */ {
      id: 'api-error.FINANCE_PAYOUT_MIXED_CUTOFF_PERIODS',
      message:
        'Доходи за листопад 2026 року й раніше не можна виплатити разом із доходами за грудень 2026 року й пізніше. Розділіть виплату',
    },
    FINANCE_EDIT_INCOME_CASH_SETTLED: /* i18n */ {
      id: 'api-error.FINANCE_EDIT_INCOME_CASH_SETTLED',
      message:
        'За зобов’язаннями адміністратора з цього доходу вже були розрахунки. Дату доходу не можна перенести через межу листопада й грудня 2026 року',
    },
    FINANCE_MANAGER_CASH_OUT_OF_SCOPE: /* i18n */ {
      id: 'api-error.FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
      message:
        'Цей запис поза межами вашого доступу: проєкт архівний, невідомий або не ваш, період раніший за грудень 2026 року, або ця дія із записом недоступна менеджеру. Як менеджер ви можете вносити лише записи на свої активні проєкти та зарплати активних джуніорів і HR, починаючи з грудня 2026 року.',
    },
    FINANCE_MANAGER_CASH_PARTY_NOT_SELF: /* i18n */ {
      id: 'api-error.FINANCE_MANAGER_CASH_PARTY_NOT_SELF',
      message: 'Як менеджер ви можете вносити лише гроші, які платите або отримуєте самі.',
    },
    FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED: /* i18n */ {
      id: 'api-error.FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED',
      message: 'Платником або отримувачем можете бути лише ви або активний адміністратор-партнер.',
    },
    FINANCE_EXPENSE_PAYER_MUST_BE_SELF: /* i18n */ {
      id: 'api-error.FINANCE_EXPENSE_PAYER_MUST_BE_SELF',
      message: 'Партнер записує лише витрати, оплачені з власного рахунку.',
    },
    FINANCE_MANAGER_PAYOUT_RECIPIENT_NOT_MANAGER: /* i18n */ {
      id: 'api-error.FINANCE_MANAGER_PAYOUT_RECIPIENT_NOT_MANAGER',
      message: 'Отримувач має бути менеджером.',
    },
    FINANCE_MANAGER_PAYOUT_LEGACY_PERIOD: /* i18n */ {
      id: 'api-error.FINANCE_MANAGER_PAYOUT_LEGACY_PERIOD',
      message: 'Розрахунок можна датувати лише з грудня 2026 року.',
    },
    FINANCE_MANAGER_ATTRIBUTION_NOT_EDITABLE: /* i18n */ {
      id: 'api-error.FINANCE_MANAGER_ATTRIBUTION_NOT_EDITABLE',
      message:
        'Змінити менеджера можна лише для невиплаченої зарплати джуніора з грудня 2026 року або для витрати, спільної з менеджером. Прибрати менеджера зі спільної витрати не можна.',
    },
    FINANCE_MANAGER_CASH_ADMIN_ONLY: /* i18n */ {
      id: 'api-error.FINANCE_MANAGER_CASH_ADMIN_ONLY',
      message: 'Такий запис може внести лише адміністратор.',
    },
    FINANCE_MANAGER_RECEIPT_CHANGED: /* i18n */ {
      id: 'api-error.FINANCE_MANAGER_RECEIPT_CHANGED',
      message:
        'Чек у цьому записі не дозволяє виконати цю дію. Оновіть сторінку, щоб побачити поточний стан запису.',
    },
    FINANCE_HANDOVER_NOT_PENDING: /* i18n */ {
      id: 'api-error.FINANCE_HANDOVER_NOT_PENDING',
      message: 'Ця передача не очікує вашого підтвердження.',
    },
    FINANCE_USDT_PROJECT_WRONG_INCOME_ROUTE: /* i18n */ {
      id: 'api-error.FINANCE_USDT_PROJECT_WRONG_INCOME_ROUTE',
      message:
        'Дохід USDT-проєкту заявляється як USDT-дохід. Тоді одразу враховуються частки сеньйора й дропа',
    },
    FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH: /* i18n */ {
      id: 'api-error.FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH',
      message: 'USDT-дохід можна заявити лише за USDT-проєктом',
    },
    FINANCE_USDT_PROJECT_INCOME_ADMIN_ONLY: /* i18n */ {
      id: 'api-error.FINANCE_USDT_PROJECT_INCOME_ADMIN_ONLY',
      message: 'Дохід USDT-проєкту заявляє лише адміністратор',
    },
    FINANCE_INCOME_RECEIVER_ARCHIVED: /* i18n */ {
      id: 'api-error.FINANCE_INCOME_RECEIVER_ARCHIVED',
      message: 'Отримувача заархівовано. Заявити дохід не можна',
    },
    FINANCE_NOT_YOUR_DROP_PROJECT: /* i18n */ {
      id: 'api-error.FINANCE_NOT_YOUR_DROP_PROJECT',
      message: 'Ви не дроп цього проєкту',
    },
    FINANCE_EDIT_SENIOR_INCOME_ONLY: /* i18n */ {
      id: 'api-error.FINANCE_EDIT_SENIOR_INCOME_ONLY',
      message: 'Редагувати можна лише дохід сеньйора',
    },
    FINANCE_EDIT_REJECTED_ONLY: /* i18n */ {
      id: 'api-error.FINANCE_EDIT_REJECTED_ONLY',
      message: 'Редагувати можна лише відхилені транзакції',
    },
    FINANCE_EDIT_DROP_INCOME_ONLY: /* i18n */ {
      id: 'api-error.FINANCE_EDIT_DROP_INCOME_ONLY',
      message: 'Редагувати можна лише дохід дропа',
    },
    FINANCE_VALIDATE_WRONG_TYPE: /* i18n */ {
      id: 'api-error.FINANCE_VALIDATE_WRONG_TYPE',
      message: 'Валідувати можна лише дохід сеньйора або дропа',
    },
    FINANCE_ADMIN_NO_SALARY: /* i18n */ {
      id: 'api-error.FINANCE_ADMIN_NO_SALARY',
      message: 'Адміністратор не отримує зарплату. Його дохід іде через частки',
    },
    FINANCE_RECEIPT_ATTACH_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_RECEIPT_ATTACH_FORBIDDEN',
      message: 'Немає прав прикріпити чек до цієї транзакції',
    },
    FINANCE_RECEIPT_REPLACE_AFTER_PAID_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_RECEIPT_REPLACE_AFTER_PAID_FORBIDDEN',
      message: 'Замінити чек після оплати може лише адміністратор',
    },
    FINANCE_RECEIPT_DOCUMENT_NOT_FOUND: /* i18n */ {
      id: 'api-error.FINANCE_RECEIPT_DOCUMENT_NOT_FOUND',
      message: 'Документ чека не знайдено',
    },
    FINANCE_RECEIPT_DOCUMENT_WRONG_CATEGORY: /* i18n */ {
      id: 'api-error.FINANCE_RECEIPT_DOCUMENT_WRONG_CATEGORY',
      message: 'Прикріпити до транзакції можна лише документ категорії «Чек»',
    },
    FINANCE_RECEIPT_DOCUMENT_NOT_OWNED: /* i18n */ {
      id: 'api-error.FINANCE_RECEIPT_DOCUMENT_NOT_OWNED',
      message: 'Немає прав прикріпити цей документ чека',
    },
    FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND: /* i18n */ {
      id: 'api-error.FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND',
      message:
        'Цей чек уже прикріплено до іншої транзакції. Нічого не збережено. Прикріпіть інший чек.',
    },
    FINANCE_EDIT_PAYOUT_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_EDIT_PAYOUT_FORBIDDEN',
      message: 'Виплату редагувати не можна',
    },
    FINANCE_EDIT_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_EDIT_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN',
      message: 'Редагувати транзакцію, пов’язану із заявкою на виплату, не можна',
    },
    FINANCE_DELETE_PAYOUT_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_DELETE_PAYOUT_FORBIDDEN',
      message: 'Виплату видалити не можна',
    },
    FINANCE_DELETE_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_DELETE_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN',
      message: 'Видаляти транзакцію, пов’язану із заявкою на виплату, не можна',
    },
    FINANCE_DELETE_SOURCE_OF_OBLIGATION_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_DELETE_SOURCE_OF_OBLIGATION_FORBIDDEN',
      message: 'Видаляти транзакцію, яка є джерелом зобов’язання адміністратора, не можна',
    },
    FINANCE_PAY_SALARY_ONLY: /* i18n */ {
      id: 'api-error.FINANCE_PAY_SALARY_ONLY',
      message: 'Оплатити можна лише зарплату',
    },
    FINANCE_DERIVATIVE_ROW_NO_SHARE_SNAPSHOT: /* i18n */ {
      id: 'api-error.FINANCE_DERIVATIVE_ROW_NO_SHARE_SNAPSHOT',
      message: 'В однієї з часток не збережено відсоток. Перерахувати її можна лише вручну',
    },
    FINANCE_DERIVATIVE_ROW_OBLIGATION_CURRENCY_MISMATCH: /* i18n */ {
      id: 'api-error.FINANCE_DERIVATIVE_ROW_OBLIGATION_CURRENCY_MISMATCH',
      message:
        'Зобов’язання за однією з часток записане в іншій валюті. Перерахувати його не можна',
    },
    FINANCE_DERIVATIVE_ROW_SETTLED_AMOUNT_UNKNOWN: /* i18n */ {
      id: 'api-error.FINANCE_DERIVATIVE_ROW_SETTLED_AMOUNT_UNKNOWN',
      message: 'Не записано, скільки вже виплачено за однією з часток. Потрібна ручна звірка',
    },
    FINANCE_DERIVATIVE_ROW_CURRENCY_PAIR_UNRESOLVABLE: /* i18n */ {
      id: 'api-error.FINANCE_DERIVATIVE_ROW_CURRENCY_PAIR_UNRESOLVABLE',
      message:
        'За однією з часток уже виплачено в {settledCurrency}, а нова сума в {currency}. Потрібна ручна звірка',
    },
    FINANCE_DERIVATIVE_ROW_TYPE_MISMATCH_FOR_REOPEN: /* i18n */ {
      id: 'api-error.FINANCE_DERIVATIVE_ROW_TYPE_MISMATCH_FOR_REOPEN',
      message:
        'Одну з часток закрила транзакція нетипового виду. Повернути її до очікування виплати не можна',
    },
    FINANCE_SALARY_ROLE_NOT_ELIGIBLE: /* i18n */ {
      id: 'api-error.FINANCE_SALARY_ROLE_NOT_ELIGIBLE',
      message: 'Зарплату можна створити лише для джуніора, HR, сеньйора або дропа',
    },
    FINANCE_SALARY_RECEIVER_ARCHIVED: /* i18n */ {
      id: 'api-error.FINANCE_SALARY_RECEIVER_ARCHIVED',
      message: 'Отримувача заархівовано. Створити зарплату не можна',
    },
    FINANCE_SALARY_PAYOUT_RECEIVER_ARCHIVED: /* i18n */ {
      id: 'api-error.FINANCE_SALARY_PAYOUT_RECEIVER_ARCHIVED',
      message: 'Отримувача заархівовано. Виплатити зарплату не можна',
    },
    FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN: /* i18n */ {
      id: 'api-error.FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN',
      message: 'Особистий рахунок, з якого йде оплата, має належати адміністратору',
    },
    FINANCE_TRANSFER_SENDER_ID_REQUIRED: /* i18n */ {
      id: 'api-error.FINANCE_TRANSFER_SENDER_ID_REQUIRED',
      message: 'Вкажіть відправника. Переказ можливий лише між двома адміністраторами',
    },
    FINANCE_TRANSFER_SENDER_MUST_BE_ADMIN: /* i18n */ {
      id: 'api-error.FINANCE_TRANSFER_SENDER_MUST_BE_ADMIN',
      message: 'Відправник має бути адміністратором',
    },
    FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN: /* i18n */ {
      id: 'api-error.FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN',
      message:
        'Цій людині переказати кошти не можна. Менеджер переказує адміністратору, а адміністратор іншому адміністратору або менеджеру',
    },
    FINANCE_TRANSFER_RECEIVER_ARCHIVED: /* i18n */ {
      id: 'api-error.FINANCE_TRANSFER_RECEIVER_ARCHIVED',
      message: 'Отримувача заархівовано. Переказати кошти не можна',
    },
    FINANCE_PAYOUT_TRANSACTIONS_UNAVAILABLE: /* i18n */ {
      id: 'api-error.FINANCE_PAYOUT_TRANSACTIONS_UNAVAILABLE',
      message: 'Частину транзакцій уже включено до виплати або вони недоступні. Оновіть список',
    },
    FINANCE_PAYOUT_DATE_BEFORE_INCOME: /* i18n */ {
      id: 'api-error.FINANCE_PAYOUT_DATE_BEFORE_INCOME',
      message: 'Дата виплати не може бути раніше дати вибраного доходу',
    },
    FINANCE_TX_DATE_INVALID: /* i18n */ {
      id: 'api-error.FINANCE_TX_DATE_INVALID',
      message: 'Такої дати не існує. Вкажіть коректну дату транзакції',
    },
    FINANCE_TX_DATE_IN_FUTURE: /* i18n */ {
      id: 'api-error.FINANCE_TX_DATE_IN_FUTURE',
      message: 'Для виконаної операції дата не може бути в майбутньому',
    },
    FINANCE_TX_DATE_TOO_OLD: /* i18n */ {
      id: 'api-error.FINANCE_TX_DATE_TOO_OLD',
      message: 'Дата транзакції надто давня. Таку операцію може внести лише адміністратор',
    },
    FINANCE_TX_DATE_BACKDATE_REASON_REQUIRED: /* i18n */ {
      id: 'api-error.FINANCE_TX_DATE_BACKDATE_REASON_REQUIRED',
      message:
        'Дата надто далеко в минулому, і для неї потрібна причина. Внесіть новішу дату або зверніться до адміністратора',
    },
    FINANCE_TX_DATE_LOCKED_ROW: /* i18n */ {
      id: 'api-error.FINANCE_TX_DATE_LOCKED_ROW',
      message:
        'Дату не можна змінити: оплата прив’язана до переказу в блокчейні, оплачена з колишнього рахунку компанії або вже має розрахунки',
    },
    FINANCE_TX_DATE_EDIT_REASON_REQUIRED: /* i18n */ {
      id: 'api-error.FINANCE_TX_DATE_EDIT_REASON_REQUIRED',
      message: 'Дата надто далеко в минулому. Вкажіть причину в полі «Причина зміни дати»',
    },
    FINANCE_PAYOUT_SINGLE_PROJECT_ONLY: /* i18n */ {
      id: 'api-error.FINANCE_PAYOUT_SINGLE_PROJECT_ONLY',
      message: 'Виплата має охоплювати лише один проєкт',
    },
    FINANCE_NBU_RATE_UNAVAILABLE: /* i18n */ {
      id: 'api-error.FINANCE_NBU_RATE_UNAVAILABLE',
      message: 'Курс НБУ недоступний. Спробуйте пізніше',
    },
    FINANCE_PAYOUT_REQUEST_NOT_FOUND: /* i18n */ {
      id: 'api-error.FINANCE_PAYOUT_REQUEST_NOT_FOUND',
      message: 'Заявку на виплату не знайдено',
    },
    FINANCE_PAYOUT_REQUEST_ALREADY_PAID: /* i18n */ {
      id: 'api-error.FINANCE_PAYOUT_REQUEST_ALREADY_PAID',
      message: 'Заявку на виплату вже оплачено',
    },
    FINANCE_SOLE_ADMIN_REQUIRED: /* i18n */ {
      id: 'api-error.FINANCE_SOLE_ADMIN_REQUIRED',
      message: 'Для цієї операції потрібен рівно один активний адміністратор',
    },
    FINANCE_PAYOUT_WALLET_NOT_CURRENT: /* i18n */ {
      id: 'api-error.FINANCE_PAYOUT_WALLET_NOT_CURRENT',
      message:
        'Заявку видано на гаманець, який більше не є поточним гаманцем адміністратора. Попросіть адміністратора підтвердити виплату вручну',
    },
    FINANCE_PAYOUT_TX_BEFORE_REQUEST: /* i18n */ {
      id: 'api-error.FINANCE_PAYOUT_TX_BEFORE_REQUEST',
      message:
        'Переказ здійснено раніше, ніж створено заявку на виплату. Якщо це правильний переказ, попросіть адміністратора підтвердити виплату вручну; інакше вкажіть хеш переказу, надісланого після створення заявки',
    },
    FINANCE_ADMIN_WALLET_NOT_SET: /* i18n */ {
      id: 'api-error.FINANCE_ADMIN_WALLET_NOT_SET',
      message:
        'Адміністратор не вказав гаманець USDT (ERC-20), тому виплати недоступні, доки його не вказано',
    },
    FINANCE_ADMIN_WALLET_LOCKED_PENDING_PAYOUT: /* i18n */ {
      id: 'api-error.FINANCE_ADMIN_WALLET_LOCKED_PENDING_PAYOUT',
      message:
        'Гаманець USDT адміністратора не можна змінити, доки є заявка на виплату в очікуванні. Спершу оплатіть або підтвердьте всі такі заявки',
    },
    FINANCE_RECIPIENT_ADMIN_NOT_FOUND: /* i18n */ {
      id: 'api-error.FINANCE_RECIPIENT_ADMIN_NOT_FOUND',
      message: 'Адміністратора-отримувача не знайдено',
    },
    FINANCE_RECIPIENT_MUST_BE_ADMIN: /* i18n */ {
      id: 'api-error.FINANCE_RECIPIENT_MUST_BE_ADMIN',
      message: 'Отримувач має бути адміністратором',
    },
    FINANCE_RECIPIENT_ADMIN_ARCHIVED: /* i18n */ {
      id: 'api-error.FINANCE_RECIPIENT_ADMIN_ARCHIVED',
      message: 'Адміністратора-отримувача заархівовано. Виберіть іншого',
    },
    FINANCE_PAYER_ADMIN_ARCHIVED: /* i18n */ {
      id: 'api-error.FINANCE_PAYER_ADMIN_ARCHIVED',
      message: 'Адміністратора-платника заархівовано. Виберіть іншого',
    },
    FINANCE_PAYOUT_NOT_PENDING_PAYMENT: /* i18n */ {
      id: 'api-error.FINANCE_PAYOUT_NOT_PENDING_PAYMENT',
      message: 'Виплата не очікує оплати. Можливо, її вже підтверджено',
    },
    FINANCE_CONFIRM_PAYOUT_ONLY: /* i18n */ {
      id: 'api-error.FINANCE_CONFIRM_PAYOUT_ONLY',
      message: 'Підтвердити можна лише виплату',
    },
    FINANCE_PAYOUT_TRANSACTION_NOT_FOUND_FOR_REQUEST: /* i18n */ {
      id: 'api-error.FINANCE_PAYOUT_TRANSACTION_NOT_FOUND_FOR_REQUEST',
      message: 'Транзакцію виплати за цією заявкою не знайдено',
    },
    FINANCE_SENIOR_NOT_FOUND_ON_DROP_PROJECT: /* i18n */ {
      id: 'api-error.FINANCE_SENIOR_NOT_FOUND_ON_DROP_PROJECT',
      message: 'У цьому проєкті не знайдено сеньйора',
    },
    FINANCE_DROP_SUMMARY_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_DROP_SUMMARY_FORBIDDEN',
      message: 'Зведення дропа бачить лише дроп',
    },
    FINANCE_DROP_INCOMES_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_DROP_INCOMES_FORBIDDEN',
      message: 'Доходи дропа бачить лише дроп',
    },
    FINANCE_DROP_PAYMENTS_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_DROP_PAYMENTS_FORBIDDEN',
      message: 'Виплати дропа бачить лише дроп',
    },
    FINANCE_SUMMARY_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_SUMMARY_FORBIDDEN',
      message: 'Фінансове зведення бачить лише адміністратор',
    },
    PARTNER_ACCOUNT_NOT_FOUND: /* i18n */ {
      id: 'api-error.PARTNER_ACCOUNT_NOT_FOUND',
      message: 'У цього користувача немає партнерського рахунку',
    },
    PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS: /* i18n */ {
      id: 'api-error.PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS',
      message: 'Неможливо обчислити попередній баланс: має бути рівно один інший партнер',
    },
    FINANCE_ACCOUNTANT_SUMMARY_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_ACCOUNTANT_SUMMARY_FORBIDDEN',
      message: 'Цей розділ недоступний для вашої ролі',
    },
    FINANCE_SENIOR_SUMMARY_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_SENIOR_SUMMARY_FORBIDDEN',
      message: 'Зведення сеньйора бачать лише адміністратор і сеньйор',
    },
    FINANCE_INCOME_COMPLIANCE_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_INCOME_COMPLIANCE_FORBIDDEN',
      message: 'Контроль доходів бачить лише адміністратор',
    },
    FINANCE_SALARY_MONTH_GAP_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_SALARY_MONTH_GAP_FORBIDDEN',
      message: 'Звіт про пропущені місяці зарплати бачить лише адміністратор',
    },
    FINANCE_SALARY_MONTH_BACKFILL_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_SALARY_MONTH_BACKFILL_FORBIDDEN',
      message: 'Заповнити пропущені місяці зарплати може лише адміністратор',
    },
    FINANCE_SALARY_MONTH_NOT_FINISHED: /* i18n */ {
      id: 'api-error.FINANCE_SALARY_MONTH_NOT_FINISHED',
      message: 'Нарахувати зарплати можна лише за місяць, який уже завершився',
    },
    FINANCE_ADMIN_BALANCE_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_ADMIN_BALANCE_FORBIDDEN',
      message: 'Баланс адміністратора бачить лише він сам',
    },
    FINANCE_SENIOR_BALANCE_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_SENIOR_BALANCE_FORBIDDEN',
      message: 'Баланс сеньйора бачать лише адміністратор і сам сеньйор',
    },
    FINANCE_TOTAL_EARNED_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_TOTAL_EARNED_FORBIDDEN',
      message: 'Показник «всього зароблено» бачить лише адміністратор',
    },
    FINANCE_PENDING_OBLIGATIONS_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_PENDING_OBLIGATIONS_FORBIDDEN',
      message: 'Зобов’язання, що очікують виплати, бачать лише адміністратор і сеньйор',
    },
    FINANCE_USDT_OBLIGATION_CLOSE_CURRENCY_UNSUPPORTED: /* i18n */ {
      id: 'api-error.FINANCE_USDT_OBLIGATION_CLOSE_CURRENCY_UNSUPPORTED',
      message: 'USDT-зобов’язання не можна закрити в {currency}. Виберіть USD або USDT',
    },
    FINANCE_PENDING_ACCRUALS_LIST_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_PENDING_ACCRUALS_LIST_FORBIDDEN',
      message: 'Зобов’язання, що очікують виплати, бачать лише адміністратор і сеньйор',
    },
    FINANCE_COMPANY_OBLIGATIONS_LIST_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_COMPANY_OBLIGATIONS_LIST_FORBIDDEN',
      message: 'Ці зобов’язання бачить лише адміністратор',
    },
    FINANCE_COMPANY_OBLIGATION_CLOSE_FORBIDDEN: /* i18n */ {
      id: 'api-error.FINANCE_COMPANY_OBLIGATION_CLOSE_FORBIDDEN',
      message: 'Закривати зобов’язання адміністратора може лише адміністратор',
    },
    FINANCE_OBLIGATION_NOT_COMPANY_TYPE: /* i18n */ {
      id: 'api-error.FINANCE_OBLIGATION_NOT_COMPANY_TYPE',
      message: 'Це не зобов’язання адміністратора',
    },
    FINANCE_OBLIGATION_ALREADY_CLOSED: /* i18n */ {
      id: 'api-error.FINANCE_OBLIGATION_ALREADY_CLOSED',
      message: 'Зобов’язання вже закрито або скасовано',
    },
    FINANCE_OBLIGATION_RETAINED_SHARE_NOT_PAYABLE: /* i18n */ {
      id: 'api-error.FINANCE_OBLIGATION_RETAINED_SHARE_NOT_PAYABLE',
      message:
        'Цю частку вже залишив собі дроп або сеньйор, який провів виплату. Платити нічого не потрібно: зобов’язання закрите',
    },
    FINANCE_DROP_OBLIGATION_CORRUPTED_CURRENCY: /* i18n */ {
      id: 'api-error.FINANCE_DROP_OBLIGATION_CORRUPTED_CURRENCY',
      message:
        'Зобов’язання дропа записане не в USDT. Закрити його з конверсією не можна, потрібна ручна звірка',
    },
    FINANCE_SETTLEMENT_CURRENCY_MISMATCH_MANUAL_ONLY: /* i18n */ {
      id: 'api-error.FINANCE_SETTLEMENT_CURRENCY_MISMATCH_MANUAL_ONLY',
      message:
        'Доплатити за цим зобов’язанням можна лише в {obligationCurrency}. Курс зафіксувала попередня виплата',
    },
    FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION: /* i18n */ {
      id: 'api-error.FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION',
      message: 'Дата виплати не може бути раніше дати виникнення зобов’язання',
    },
    FINANCE_SALARY_IDEMPOTENCY_CONFLICT: /* i18n */ {
      id: 'api-error.FINANCE_SALARY_IDEMPOTENCY_CONFLICT',
      message:
        'Зарплату не збережено: для цього співробітника й місяця вже є запис з іншими даними. Наявний запис в обліку залишається без змін.',
    },
    FINANCE_CREATE_IDEMPOTENCY_CONFLICT: /* i18n */ {
      id: 'api-error.FINANCE_CREATE_IDEMPOTENCY_CONFLICT',
      message:
        '{reason, select, DELETED {Попередній запис цієї транзакції видалено. Новий запис не створено. Перевірте список і надішліть форму ще раз, лише якщо транзакцію потрібно записати знову.} other {Цю транзакцію вже записано з іншими даними. Новий запис не створено. Перевірте наявний запис. Якщо дані в ньому неправильні, попросіть адміністратора його переглянути.}}',
    },
    FINANCE_ROUNDED_PAYOUT_AMOUNT_ZERO: /* i18n */ {
      id: 'api-error.FINANCE_ROUNDED_PAYOUT_AMOUNT_ZERO',
      message:
        'Після округлення сума виплати стала нульовою, хоча зобов’язання не нульове. Виберіть іншу валюту виплати',
    },
    FINANCE_OBLIGATION_OVERPAID: /* i18n */ {
      id: 'api-error.FINANCE_OBLIGATION_OVERPAID',
      message:
        'За цим зобов’язанням виплачено більше, ніж належало. Переплату треба розібрати вручну',
    },
    FINANCE_SETTLEMENT_ALREADY_IN_OTHER_CURRENCY: /* i18n */ {
      id: 'api-error.FINANCE_SETTLEMENT_ALREADY_IN_OTHER_CURRENCY',
      message:
        'Доплатити за цим зобов’язанням можна лише в {sourceSettledCurrency}. У цій валюті пройшла попередня виплата',
    },
    FINANCE_SETTLEMENT_FUNDING_SOURCE_MUST_MATCH: /* i18n */ {
      id: 'api-error.FINANCE_SETTLEMENT_FUNDING_SOURCE_MUST_MATCH',
      message: 'Доплатіть з того самого джерела, що й попередню виплату за цим зобов’язанням',
    },
    FINANCE_OBLIGATION_AMOUNT_CHANGED: /* i18n */ {
      id: 'api-error.FINANCE_OBLIGATION_AMOUNT_CHANGED',
      message:
        'Сума зобов’язання змінилася після завантаження. Оновіть сторінку і повторіть закриття',
    },
    FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING: /* i18n */ {
      id: 'api-error.FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING',
      message: 'Транзакція, з якої виникло зобов’язання, вже не очікує виплати. Оновіть сторінку',
    },
    FINANCE_OPEN_OBLIGATION_NOT_FOUND_FOR_TRANSACTION: /* i18n */ {
      id: 'api-error.FINANCE_OPEN_OBLIGATION_NOT_FOUND_FOR_TRANSACTION',
      message: 'Відкрите зобов’язання для цієї транзакції не знайдено',
    },
    FINANCE_OBLIGATION_NOT_FOUND: /* i18n */ {
      id: 'api-error.FINANCE_OBLIGATION_NOT_FOUND',
      message: 'Зобов’язання не знайдено',
    },
    FINANCE_SETTLED_AMOUNT_NOT_NUMBER: /* i18n */ {
      id: 'api-error.FINANCE_SETTLED_AMOUNT_NOT_NUMBER',
      message: 'Сума виплати має бути числом',
    },
    FINANCE_SETTLED_AMOUNT_NEGATIVE: /* i18n */ {
      id: 'api-error.FINANCE_SETTLED_AMOUNT_NEGATIVE',
      message: 'Сума виплати не може бути від’ємною',
    },
    FINANCE_SETTLED_AMOUNT_OVER_LIMIT: /* i18n */ {
      id: 'api-error.FINANCE_SETTLED_AMOUNT_OVER_LIMIT',
      message: 'Сума не може перевищувати {maxAmount, number}',
    },
    INVOICE_NOT_APPLICABLE_FOR_TX_TYPE: /* i18n */ {
      id: 'api-error.INVOICE_NOT_APPLICABLE_FOR_TX_TYPE',
      message: 'Рахунок не передбачений для цього типу транзакції',
    },
    INVOICE_NOT_GENERATED_YET: /* i18n */ {
      id: 'api-error.INVOICE_NOT_GENERATED_YET',
      message: 'Рахунок ще не згенеровано. Спробуйте пізніше',
    },
    INVOICE_NOT_COUNTERPARTY: /* i18n */ {
      id: 'api-error.INVOICE_NOT_COUNTERPARTY',
      message: 'Ви не контрагент цієї транзакції',
    },
    INVOICE_ALREADY_SIGNED: /* i18n */ {
      id: 'api-error.INVOICE_ALREADY_SIGNED',
      message: 'Рахунок уже підписано',
    },
    INVOICE_COMPANY_SIGNATURE_MISSING: /* i18n */ {
      id: 'api-error.INVOICE_COMPANY_SIGNATURE_MISSING',
      message: 'Компанія ще не підписала рахунок. Зверніться до адміністратора',
    },
    INVOICE_DOCUMENT_NOT_FOUND: /* i18n */ {
      id: 'api-error.INVOICE_DOCUMENT_NOT_FOUND',
      message: 'Документ рахунку не знайдено',
    },
    INVOICE_PDF_MODIFIED_AFTER_SIGNATURE: /* i18n */ {
      id: 'api-error.INVOICE_PDF_MODIFIED_AFTER_SIGNATURE',
      message: 'PDF змінено після першого підпису. Зверніться до адміністратора',
    },
    INVOICE_USER_DATA_FETCH_FAILED: /* i18n */ {
      id: 'api-error.INVOICE_USER_DATA_FETCH_FAILED',
      message: 'Не вдалося отримати дані користувачів. Спробуйте ще раз',
    },
    INVOICE_AMOUNT_VERIFICATION_FAILED: /* i18n */ {
      id: 'api-error.INVOICE_AMOUNT_VERIFICATION_FAILED',
      message: 'Не вдалося підтвердити суму цього рахунку. Зверніться до адміністратора',
    },
    INVOICE_VOIDED: /* i18n */ {
      id: 'api-error.INVOICE_VOIDED',
      message: 'Рахунок анульовано. Оновіть сторінку',
    },
    INVOICE_NOT_FOUND: /* i18n */ {
      id: 'api-error.INVOICE_NOT_FOUND',
      message: 'Рахунок не знайдено',
    },
    INVOICE_ACCESS_DENIED: /* i18n */ {
      id: 'api-error.INVOICE_ACCESS_DENIED',
      message: 'Немає доступу до цього рахунку',
    },
    FINANCE_DATE_FORMAT_INVALID: /* i18n */ {
      id: 'api-error.FINANCE_DATE_FORMAT_INVALID',
      message: 'Дата має бути у форматі YYYYMMDD',
    },
  }
