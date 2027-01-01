import type { Dictionary } from '../dictionary'

/**
 * `ru` — Russian copy, WRITTEN in Russian, not translated from `en.ts`
 * (task-landing-copy-refactor.md §2 / skill `copywriting` §5). Where the
 * English leans on noun phrases, the Russian leans on verbs, because that is
 * how the language actually reads:
 * Techniques, not quotes — a comment that restates the string below it is a
 * second source of truth and drifts on the first edit:
 * - hero: a nominal construction with a dash, where a literal rendering of
 *   the English would give a participial calque.
 * - about: the team-composition claim is stated from the positive side
 *   ("senior only") rather than the English "no juniors" — Russian has no
 *   natural genitive for a Latin `junior`, and a Cyrillic «джуниоров» beside
 *   a Latin `senior` was review round 2's finding.
 * - work: a parallel ellipsis, idiomatic in Russian, where the English uses
 *   "but".
 * - contact: names the staffing pain, as the English now does too.
 *
 * Every heading carries the SAME claim as the English — the registry is
 * `__tests__/heading-claims.ts`, and a test proves no heading escapes it.
 * Address form: lowercase «вы» everywhere, never the capitalised «Вы».
 * Industry terms stay in English where the Russian equivalent reads like a
 * textbook (senior, production, deploy, headless, MLOps, LLM/RAG), and the
 * choice is per TERM, not per occurrence. Key set MUST mirror `en.ts`
 * exactly (enforced by `__tests__/i18n.spec.ts`).
 */
export const ru: Dictionary = {
  hiringStrip: {
    // review round 1 MED-1 — CLDR one/few/many (1 / 2-4 / 0,5-20,25+; ru
    // "teen exception": 11-14 → many, NOT few — see lib/plural.ts).
    text: {
      one: 'Мы нанимаем — {count} открытая вакансия',
      few: 'Мы нанимаем — {count} открытые вакансии',
      many: 'Мы нанимаем — {count} открытых вакансий',
      other: 'Мы нанимаем — {count} открытых вакансий',
    },
    close: 'Закрыть',
  },
  nav: {
    home: 'Главная',
    services: 'Услуги',
    work: 'Кейсы',
    careers: 'Вакансии',
    contact: 'Контакты',
    startProject: 'Начать проект',
    toggleMenu: 'Открыть или закрыть меню',
    primaryNav: 'Основная навигация',
    primaryMobileNav: 'Основная навигация (мобильная)',
    brandHome: 'CheekyCheeseIT — на главную',
  },
  footer: {
    tagline: 'Senior-инженеры для AI, EdTech и E-Commerce',
    studioHeading: 'Студия',
    selectedWork: 'Кейсы',
    howWeWork: 'Как мы работаем',
    companyHeading: 'Компания',
    careers: 'Вакансии',
    aboutUs: 'О нас',
    contact: 'Контакты',
    getInTouch: 'Связаться с нами',
    writeToUs: 'Написать нам',
    rights: '© 2026 CheekyCheeseIT. Все права защищены.',
  },
  languageSwitcher: {
    label: 'Язык',
    names: { en: 'English', uk: 'Українська', ru: 'Русский', es: 'Español', pt: 'Português' },
  },
  home: {
    seoTitle: 'CheekyCheeseIT — senior-команды для AI, EdTech, E-Commerce',
    seoDescription:
      'Senior-only студия разработки для международных продуктовых команд. Аутсорс и аутстаффинг в AI, EdTech и E-Commerce — рабочий результат каждую неделю.',
    heroChip: 'Аутсорс и аутстаффинг · AI · EdTech · E-Commerce',
    heroH1Line1: 'Сложное —',
    heroH1Highlight: 'еженедельно',
    // Review round 2 (HIGH-1): this was "Three domains we know inside out", a
    // limit stated above the fold and before the services section, which now
    // says the opposite. The wording deliberately does NOT repeat the heading
    // ("Any domain"): the same claim, other words.
    heroParagraph:
      'Senior-only студия для международных продуктовых команд. Работаем в любом домене, 4+ часа пересечения с вашим рабочим днём.',
    ctaStartProject: 'Начать проект',
    ctaSeeRoles: 'Открытые вакансии',
    aboutEyebrow: 'О нас',
    aboutH2Line1: 'Малые команды,',
    aboutH2Line2: 'только senior',
    aboutP1:
      'Встраиваемся в вашу продуктовую команду как её часть — или берём задачу целиком. В обоих случаях вы общаетесь с теми, кто пишет код, а не с аккаунт-менеджером посередине.',
    aboutP2:
      'Подход намеренно узкий, и размен честный: меньше людей на проекте, все senior, каждый отвечает за результат, а не за очередь тикетов. Большая часть того, что мы построили, носит чужое имя — нас это устраивает.',
    aboutBullets: [
      'Только senior-инженеры',
      'Рабочий инкремент каждую неделю',
      'Отвечаем за результат, а не за тикет',
      '4+ часа пересечения по времени',
    ],
    stats: [
      { value: '40', suffix: '+', label: 'Реализованных проектов' },
      { value: '15', suffix: '+', label: 'Продуктовых клиентов' },
      { value: '3', suffix: '+', label: 'Года на рынке' },
      { value: '20', suffix: '+', label: 'Senior-инженеров' },
    ],
    workEyebrow: 'Кейсы',
    workH2: 'Имён нет — цифры есть',
    workP:
      'NDA не даёт назвать клиентов. Задачи, решения и цифры — ровно те, что были на самом деле.',
    caseStudies: [
      {
        domain: 'ai',
        domainLabel: 'AI / ML',
        title: 'Real-time инференс для vision SaaS',
        challenge:
          'Под нагрузкой задержка модели уходила за 400 мс, а расходы на инференс росли быстрее выручки.',
        solution:
          'Пересобрали слой обслуживания: батчевый инференс на GPU, тёплый кэш модели и автоскейлинг по запросу.',
        metrics: [
          { value: '80', suffix: 'мс', label: 'p95 задержка' },
          { value: '-64', suffix: '%', label: 'Расходы на инференс' },
          { value: '5', suffix: '×', label: 'Пропускная способность' },
        ],
      },
      {
        domain: 'edtech',
        domainLabel: 'EdTech',
        title: 'Адаптивное обучение для сети K-12',
        challenge:
          'Одна программа на всех: сильным скучно, отстающие не догоняют — завершаемость падала.',
        solution:
          'Собрали движок персональных траекторий: следующий урок подбирается по текущим сигналам усвоения.',
        metrics: [
          { value: '+38', suffix: '%', label: 'Завершаемость' },
          { value: '120', suffix: 'к', label: 'Активных учеников' },
          { value: '+22', suffix: '%', label: 'Удержание' },
        ],
      },
      {
        domain: 'ecommerce',
        domainLabel: 'E-Commerce',
        title: 'Headless-витрина для глобального DTC-бренда',
        challenge:
          'Старый монолит ложился в дни запусков, а брошенных корзин становилось больше с каждым тормозящим экраном.',
        solution:
          'Перевели на headless-витрину с рендерингом на edge и идемпотентным оформлением заказа без простоя.',
        metrics: [
          { value: '1.2', suffix: 'с', label: 'LCP по миру' },
          { value: '+27', suffix: '%', label: 'Конверсия' },
          { value: '99.99', suffix: '%', label: 'Аптайм' },
        ],
      },
    ],
    challengeLabel: 'Задача',
    solutionLabel: 'Решение',
    servicesEyebrow: 'Услуги',
    // task-domains-expansion — both halves of the claim must survive into
    // Russian: any domain AND three already in production. The old heading
    // ("Three domains, learned the hard way") promised exactly three and no more.
    servicesH2Line1: 'Домен любой,',
    servicesH2Line2: 'три уже в проде',
    servicesP:
      'От индустрии к индустрии повторяется одно и то же: задержки, модель данных, платежи, нагрузка. Меняется словарь, и его мы разбираем на discovery. В AI, EdTech и E-Commerce у нас уже есть продакшен — за остальное берёмся так же.',
    services: [
      {
        domain: 'ai',
        domainLabel: 'AI / ML',
        title: 'Прикладной AI & ML',
        description:
          'Обслуживание моделей для vision-SaaS, RAG-пайплайны и рекомендательные системы — быстрые, наблюдаемые и посильные по деньгам в production.',
        bullets: [
          'Обслуживание моделей и MLOps',
          'LLM- и RAG-приложения',
          'Пайплайны данных и признаков',
        ],
      },
      {
        domain: 'edtech',
        domainLabel: 'EdTech',
        title: 'EdTech-платформы',
        description:
          'Адаптивные траектории для сети школ K-12, движки оценивания и инструменты для контента — интересные ученику и измеримые для тех, кто за это платит.',
        bullets: [
          'Адаптивные траектории обучения',
          'Оценивание и аналитика',
          'Авторинг и LMS-инструменты',
        ],
      },
      {
        domain: 'ecommerce',
        domainLabel: 'E-Commerce',
        title: 'E-Commerce системы',
        description:
          'Headless-витрина для глобального DTC-бренда, оформление заказа и склад под нагрузкой — держат дни запусков и остаются быстрыми в любой точке мира.',
        bullets: ['Headless-витрины', 'Edge-оформление заказа и платежи', 'Склад и фулфилмент'],
      },
      // The fourth card is that same "not tied to a domain", said outright. An
      // invented fourth case study would make the promise of the "Work" section
      // a lie: the numbers there are exactly what they really were.
      {
        domain: 'open',
        domainLabel: 'Любой домен',
        title: 'Ваш домен',
        description:
          'Кейса здесь пока нет, и придумывать его мы не станем. Переносится другое — практика: сначала discovery, дальше команда из сеньоров и рабочий инкремент на первой же неделе. Три соседние карточки начинались так же.',
        bullets: ['Discovery до кода', 'Только senior-инженеры', 'Ваш репозиторий, ваш стек'],
      },
    ],
    processEyebrow: 'Как мы работаем',
    processH2Line1: 'Четыре шага,',
    processH2Line2: 'без чёрного ящика',
    processSteps: [
      {
        stepNum: '01 / Discovery',
        title: 'Discovery',
        description:
          'Очерчиваем задачу, снимаем неизвестные риски и согласуем план, за который отвечаем.',
      },
      {
        stepNum: '02 / Разработка',
        title: 'Разработка',
        description:
          'Senior-команды поставляют инкременты еженедельно — в вашем репозитории, в вашем стеке, открыто.',
      },
      {
        stepNum: '03 / Запуск',
        title: 'Запуск',
        description:
          'Выкатываем в production с мониторингом, нагрузочными тестами и откатом, который вам не понадобится.',
      },
      {
        stepNum: '04 / Поддержка',
        title: 'Поддержка',
        description: 'Остаёмся надолго — производительность, надёжность и следующая итерация.',
      },
    ],
    techStackEyebrow: 'Технологии',
    techStackH2: 'Стек по умолчанию',
    careersEyebrow: 'Вакансии',
    careersH2: 'Ответственность с первой недели',
    careersP:
      'Берём тех, за кем уже есть сложные проекты в AI, EdTech или e-commerce. Удалённо, команды небольшие — сделанное вами не тонет в бэклоге. Если это про вас, давайте поговорим.',
    viewAllRoles: 'Все вакансии',
    contactH2: 'Есть задача, которую некому взять?',
    contactP:
      'Расскажите, что вы строите. Ответим в течение одного рабочего дня — инженеры, а не отдел продаж.',
    terminalAriaLabel:
      'Анимированный редактор кода с примерами проектов CheekyCheeseIT в AI, EdTech и E-Commerce',
    contactForm: {
      nameLabel: 'Имя',
      namePlaceholder: 'Ada Lovelace',
      companyLabel: 'Компания',
      companyPlaceholder: 'Acme (необязательно)',
      emailLabel: 'Email',
      emailPlaceholder: 'you@company.com',
      messageLabel: 'Что вы строите?',
      messagePlaceholder: 'Расскажите о задаче, сроках и команде, которая у вас есть сейчас.',
      submit: 'Отправить сообщение',
      submitting: 'Отправляем…',
      protectedBy: 'Защищено невидимой капчей — без головоломок.',
      orEmailUs: 'или напишите нам напрямую на',
      errorName: 'Пожалуйста, введите имя.',
      errorEmail: 'Введите корректный email.',
      errorMessage: 'Сообщение должно содержать от 10 до 2000 символов.',
      successHeading: 'Сообщение получено',
      successBody: 'Спасибо — мы получили его и ответим в течение одного рабочего дня.',
      apiErrorValidation:
        'Не удалось отправить сообщение. Проверьте введённые данные и попробуйте снова.',
      apiErrorTurnstile: 'Проверка «я не робот» не прошла — попробуйте ещё раз.',
      apiErrorTurnstileRepeat:
        'Проверка «я не робот» снова не прошла. Попробуйте ещё раз или напишите нам напрямую на',
      apiErrorRateLimited:
        'Вы недавно уже отправляли сообщения — попробуйте чуть позже или напишите нам напрямую.',
      apiErrorUnavailable: 'Форма временно недоступна — напишите нам напрямую.',
      apiErrorNetwork:
        'Не удалось связаться с сервером, поэтому сообщение могло не отправиться. Проверьте соединение и попробуйте снова.',
    },
  },
  careers: {
    seoTitle: 'Вакансии — CheekyCheeseIT',
    seoDescription:
      'Открытые senior-вакансии в CheekyCheeseIT — удалённо, только senior, реальная ответственность за результат.',
    eyebrow: 'Вакансии',
    h1: 'Сложные задачи и senior-коллеги',
    p1: 'Нанимаем медленно и держим команды небольшими, поэтому каждая вакансия здесь закрывает настоящую потребность. Удалённо, с реальной ответственностью: вы отвечаете за результат, а не за очередь тикетов.',
    p2: 'Ниже — открытые удалённые вакансии. Каждая из них — реальное место в работающей продуктовой команде, а не вакансия «на будущее».',
    emptyTitle: 'Сейчас открытых вакансий нет',
    emptyBody:
      'Мы нанимаем волнами и сейчас между ними. Всё равно пришлите резюме — мы храним каждый сильный профиль и напишем, как только появится подходящая вакансия.',
  },
  vacancyCard: {
    viewRole: 'Смотреть вакансию',
  },
  notFound: {
    seoTitle: 'Страница не найдена — CheekyCheeseIT',
    h1: 'Страница не найдена',
    body: 'Такой страницы нет, или её перенесли.',
    backHome: 'На главную',
  },
  vacancy: {
    notFoundSeoTitle: 'Вакансия не найдена — CheekyCheeseIT Careers',
    notFoundSeoDescription: 'Эта вакансия больше недоступна.',
    notFoundH1: 'Вакансия не найдена',
    notFoundBody: 'Эта вакансия уже закрыта — но, возможно, есть другие.',
    backToCareers: 'Ко всем вакансиям',
    allRoles: 'Все вакансии',
    // Industry jargon is not translated (skill `copywriting` §5: FinTech, SaaS,
    // iGaming live as they are on the Russian-language market); ordinary words
    // that have a normal Russian equivalent are translated.
    domainLabels: {
      AI: 'AI / ML',
      EDTECH: 'EdTech',
      ECOMMERCE: 'E-Commerce',
      FINTECH: 'FinTech',
      IGAMING: 'iGaming',
      // Round 2 (MED-3): the only exception to the rule "ordinary words are
      // translated". Russian-language IT hiring calls this vertical "adult", in
      // Latin letters («adult-индустрия», «adult-трафик»); «Взрослый контент» in a
      // vacancy tag reads as a description, not as an industry.
      // es/pt are translated: the opposite took hold there.
      ADULT: 'Adult',
      SAAS: 'SaaS',
      HEALTHTECH: 'HealthTech',
      ADTECH: 'AdTech',
      LOGISTICS: 'Логистика',
      PROPTECH: 'PropTech',
      TRAVEL: 'Путешествия',
      MEDIA: 'Медиа',
      WEB3: 'Web3',
      HRTECH: 'HR Tech',
      CYBERSEC: 'Кибербезопасность',
      OTHER: 'Другое',
    },
    employmentTypeLabels: {
      FULL_TIME: 'Полная занятость',
      PART_TIME: 'Частичная занятость',
      CONTRACT: 'Контракт',
    },
    salaryPeriodLabels: {
      HOUR: 'в час',
      DAY: 'в день',
      WEEK: 'в неделю',
      MONTH: 'в месяц',
      YEAR: 'в год',
    },
    titleSuffix: 'CheekyCheeseIT Careers',
    relatedHeading: 'Похожие вакансии',
    apply: {
      heading: 'Откликнуться на вакансию',
      subheading: 'Займёт около 3 минут. Поля со * обязательны.',
      fullNameLabel: 'Имя и фамилия',
      emailLabel: 'Email',
      telegramLabel: 'Telegram',
      linkedinLabel: 'Ссылка на LinkedIn',
      githubLabel: 'Ссылка на GitHub',
      coverLetterLabel: 'Сопроводительное письмо',
      namePlaceholder: 'Ada Lovelace',
      emailPlaceholder: 'you@mail.com',
      telegramPlaceholder: '@handle',
      linkedinPlaceholder: 'https://…',
      githubPlaceholder: 'https://github.com/…',
      coverPlaceholder:
        'Расскажите о сложной задаче, которую вы решали, и что хотели бы строить у нас.',
      cvLabel: 'Резюме (CV)',
      cvDropPrefix: 'Перетащите резюме сюда или',
      cvBrowse: 'выберите файл',
      cvHint: 'Только PDF · до 5 МБ',
      cvRemoveAriaLabel: 'Удалить файл',
      errorName: 'Пожалуйста, введите имя.',
      errorEmail: 'Введите корректный email.',
      errorLinkedin: 'Введите корректную ссылку на LinkedIn (https://…).',
      errorGithub: 'Введите корректную ссылку на GitHub (https://…).',
      errorCoverLetter:
        'Сопроводительное письмо может содержать не более 2000 символов. Каждый перенос строки считается за два.',
      errorFile: 'Пожалуйста, прикрепите резюме (PDF).',
      cvInvalidType: 'Резюме должно быть в формате PDF.',
      cvTooLarge: 'Файл больше 5 МБ.',
      submit: 'Отправить отклик',
      submitting: 'Отправляем…',
      processing: 'Обрабатываем…',
      protectedBy: 'Защищено невидимой капчей — без головоломок.',
      successHeading: 'Отклик получен',
      successThanks: 'Спасибо',
      successBodyBefore: '— мы получили ваш отклик на вакансию',
      successBodyAfter:
        '. Рассматриваем каждый отклик и ответим в течение нескольких рабочих дней.',
      successBrowseMore: 'Смотреть другие вакансии',
      emailFallback: 'Резюме также можно отправить на',
      apiErrorValidation:
        'Не удалось отправить отклик. Проверьте введённые данные и попробуйте снова.',
      apiErrorTooLarge: 'Файл резюме больше 5 МБ. Сожмите его и попробуйте снова.',
      apiErrorUnsupportedMedia: 'Резюме должно быть корректным PDF-файлом.',
      apiErrorRateLimited: 'Слишком много попыток за последний час. Попробуйте позже.',
      apiErrorUnavailable:
        'Не удалось сохранить отклик из-за ошибки на нашей стороне. Попробуйте позже.',
      apiErrorNetwork:
        'Не удалось связаться с сервером, поэтому отклик мог не отправиться. Проверьте соединение и попробуйте снова.',
    },
  },
}
