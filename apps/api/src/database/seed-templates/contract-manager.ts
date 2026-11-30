// MANAGER contract template (bilingual). Source of truth for the seeded role template.
// Body: docs/legal/contract-drafts/contract-manager.md (owner-accepted), without the AI-draft
// banner, the [R#] review markers and the REVIEW NOTES section, as the draft instructs.
// `[ВПИШИ: ...]` defaults are left for ADMIN to fill per contract (no value is invented here).

import type { CustomVariable } from './contract-hr'

export const MANAGER_CONTRACT: {
  bodyMarkdown: string
  customVariables: CustomVariable[]
} = {
  customVariables: [
    {
      key: 'managerSharePercent',
      label:
        'Частка Виконавця у чистому прибутку за замовчуванням, % (п. 5.1; конкретні значення по проєктах і командах задає Замовник у CRM)',
      defaultValue: '[ВПИШИ: число]',
    },
    {
      key: 'statementObjectionDays',
      label:
        'Днів на заперечення проти щомісячної виписки та на зауваження Замовника щодо Послуг (пп. 4.3, 4.4)',
      defaultValue: '10',
    },
    {
      key: 'paymentDays',
      label: 'Кількість днів на виплату за запитом (п. 5.7)',
      defaultValue: '10',
    },
    {
      key: 'incidentNoticeHours',
      label: 'Годин на повідомлення про інцидент безпеки або витік (п. 9.6)',
      defaultValue: '24',
    },
    {
      key: 'fundsReturnDays',
      label: 'Робочих днів на передачу коштів Замовнику за вимогою (п. 6.2)',
      defaultValue: '3',
    },
    {
      key: 'returnDays',
      label: 'Днів на повернення та видалення даних після припинення (п. 11.1)',
      defaultValue: '5',
    },
    {
      key: 'terminationNoticeDays',
      label: 'Днів письмового повідомлення про дострокове розірвання (п. 13.3)',
      defaultValue: '30',
    },
    {
      key: 'handoverDays',
      label: 'Днів передачі справ після повідомлення про розірвання (п. 13.5)',
      defaultValue: '14',
    },
    {
      key: 'finalSettlementDays',
      label: 'Днів на остаточний розрахунок після припинення (п. 13.7)',
      defaultValue: '30',
    },
    {
      key: 'confidentialityTermYears',
      label: 'Років конфіденційності після припинення (п. 8.1)',
      defaultValue: '3',
    },
    {
      key: 'nonSolicitMonths',
      label: 'Місяців заборони переманювання після припинення (п. 8.6)',
      defaultValue: '6',
    },
    {
      key: 'forceMajeureDays',
      label: 'Кількість днів на повідомлення про форс-мажор (п. 12.5)',
      defaultValue: '5',
    },
    {
      key: 'liabilityPeriodMonths',
      label: 'Місяців для загального ліміту відповідальності (п. 12.3)',
      defaultValue: '6',
    },
    { key: 'salaryCurrency', label: 'Валюта визначення винагороди (п. 5.2)', defaultValue: 'USD' },
    {
      key: 'companyEmail',
      label: 'Електронна пошта Замовника для повідомлень (пп. 15.3, 16)',
      defaultValue: '[ВПИШИ: e-mail]',
    },
    {
      key: 'languagePriority',
      label: 'Мовний пріоритет договору (п. 14.3)',
      defaultValue: 'українська',
    },
    { key: 'governingLaw', label: 'Застосовне право (п. 15.1)', defaultValue: 'право України' },
    {
      key: 'disputeForum',
      label: 'Форум вирішення спорів (п. 15.2)',
      defaultValue: 'суд за місцезнаходженням Виконавця',
    },
    {
      key: 'privacyNoticeRef',
      label: 'Посилання на повідомлення про обробку даних / Угоду користувача (п. 9.8)',
      defaultValue: '[ВПИШИ: посилання на повідомлення про приватність / Угоду користувача]',
    },
  ],
  bodyMarkdown: `# ДОГОВІР ПРО НАДАННЯ ПОСЛУГ З УПРАВЛІННЯ КОМАНДАМИ ТА ПРОЄКТАМИ (МЕНЕДЖЕР)<br>SERVICES AGREEMENT (TEAM AND PROJECT MANAGER)

**Дата / Date:** {{onboardingDate}}

| Українська | English |
| --- | --- |
| Цей Договір про надання послуг (надалі — «Договір») укладено між: | This Services Agreement (the "Agreement") is made between: |
| **{{companyLegalName}}**, юридичною особою, що створена та діє відповідно до законодавства {{companyCountry}}, реєстраційний номер {{companyRegNumber}}, місцезнаходження: {{companyAddress}}, що діє на підставі {{companyAuthorityBasis}}, надалі — «**Замовник**», з однієї сторони, | **{{companyLegalName}}**, a legal entity incorporated and existing under the laws of {{companyCountry}}, registration number {{companyRegNumber}}, registered office: {{companyAddress}}, acting on the basis of {{companyAuthorityBasis}}, hereinafter the "**Customer**", of the one part, |
| та **Фізична особа — підприємець {{employeeName}}**, реєстраційний номер облікової картки платника податків (РНОКПП) {{rnokpp}}, є платником єдиного податку 3-ї групи згідно із законодавством України, надалі — «**Виконавець**», з іншої сторони, | and **{{employeeName}}, a private entrepreneur (FOP)**, taxpayer registration number (RNOKPP) {{rnokpp}}, being a single-tax payer of the 3rd group under the laws of Ukraine, hereinafter the "**Contractor**", of the other part, |
| надалі разом — «Сторони», а кожна окремо — «Сторона», уклали цей Договір про таке: | hereinafter jointly the "Parties" and each separately a "Party", have entered into this Agreement as follows: |

| Українська | English |
| --- | --- |
| **1. ПРЕДМЕТ ДОГОВОРУ** | **1. SUBJECT OF THE AGREEMENT** |
| 1.1. Виконавець зобов'язується за завданням Замовника надавати послуги з управління командами, людьми та проєктами Замовника в межах, визначених Замовником у CRM-системі Замовника (надалі — «CRM») та у цьому Договорі (надалі — «Послуги»), а Замовник зобов'язується приймати та оплачувати такі Послуги на умовах цього Договору. | 1.1. The Contractor undertakes, upon the Customer's assignment, to provide management services for the Customer's teams, people and projects within the scope defined by the Customer in the Customer's CRM system (the "CRM") and in this Agreement (the "Services"), and the Customer undertakes to accept and pay for such Services under the terms of this Agreement. |
| 1.2. Послуги включають, зокрема: | 1.2. The Services include, in particular: |
| 1.2.1. керівництво проєктами та командами, закріпленими за Виконавцем у CRM (надалі — «Сфера Виконавця»); | 1.2.1. managing the projects and teams assigned to the Contractor in the CRM (the "Contractor's Scope"); |
| 1.2.2. залучення, супровід та координацію спеціалістів у межах Сфери Виконавця, у тому числі внесення та підтримання їхніх даних у CRM; | 1.2.2. engaging, supporting and coordinating specialists within the Contractor's Scope, including entering and maintaining their data in the CRM; |
| 1.2.3. облік та проведення у CRM фінансових операцій за проєктами Сфери Виконавця (надходження від клієнтів, виплати спеціалістам, витрати проєктів, передачу коштів Замовнику) у порядку Розділу 6; | 1.2.3. recording and carrying out in the CRM the financial operations of the projects in the Contractor's Scope (client receipts, payments to specialists, project expenses, handing funds over to the Customer) as set out in Section 6; |
| 1.2.4. [свідомо пропущено] | 1.2.4. [intentionally omitted] |
| 1.3. Виконавець надає Послуги особисто, на власний ризик, із самостійним визначенням робочого часу, місця та способів їх надання; цей Договір не є трудовим договором і не створює трудових відносин між Сторонами. | 1.3. The Contractor provides the Services personally, at its own risk, independently determining the working time, place and methods of performance; this Agreement is not an employment contract and does not create an employment relationship between the Parties. |
| 1.4. Сфера Виконавця визначається Замовником і може бути змінена Замовником шляхом зміни призначень у CRM з повідомленням Виконавця; зміна не порушує права на винагороду, нараховану до дати зміни (п. 5.4). | 1.4. The Contractor's Scope is determined by the Customer and may be changed by the Customer by changing assignments in the CRM with notice to the Contractor; the change does not affect the right to remuneration accrued before the date of the change (cl. 5.4). |

| Українська | English |
| --- | --- |
| **2. ПРАВА ТА ОБОВ'ЯЗКИ ВИКОНАВЦЯ** | **2. RIGHTS AND OBLIGATIONS OF THE CONTRACTOR** |
| 2.1. Виконавець має право: | 2.1. The Contractor has the right to: |
| 2.1.1. використовувати будь-які законні способи та засоби для надання Послуг; | 2.1.1. use any lawful methods and means to provide the Services; |
| 2.1.2. отримувати доступ до CRM, даних і функцій у межах Сфери Виконавця (Розділ 7); | 2.1.2. receive access to the CRM, data and functions within the Contractor's Scope (Section 7); |
| 2.1.3. отримувати винагороду за Розділом 5 та виписку з обліку своїх розрахунків (п. 4.2). | 2.1.3. receive remuneration under Section 5 and a statement of his accounts (cl. 4.2). |
| 2.2. Виконавець зобов'язується: | 2.2. The Contractor undertakes to: |
| 2.2.1. надавати Послуги своєчасно, сумлінно та на професійному рівні, діючи в інтересах Замовника; | 2.2.1. provide the Services in a timely, diligent and professional manner, acting in the Customer's interests; |
| 2.2.2. вносити в CRM повні та достовірні дані про особи, проєкти та фінансові операції своєчасно, не пізніше ніж у день операції або наступного робочого дня; | 2.2.2. enter complete and accurate data on persons, projects and financial operations into the CRM on time, no later than the day of the operation or the next business day; |
| 2.2.3. не користуватися доступом, даними та коштами поза Сферою Виконавця та не намагатися обійти обмеження доступу; | 2.2.3. not use access, data or funds outside the Contractor's Scope and not attempt to bypass access restrictions; |
| 2.2.4. не встановлювати, не змінювати і не затверджувати самостійно власну частку, власні призначення на проєкти та команди, власні ліміти доступу (за винятком того, що при створенні сеньйора або команди Виконавець має право визначити керівником лише себе); усі інші зміни його частки, призначень та доступу визначаються виключно Замовником; | 2.2.4. not set, change or approve on his own the Contractor's own share, own assignments to projects and teams, or own access limits (except that when creating a senior specialist or a team, the Contractor may name only himself as its manager); every other change of his share, assignments and access is determined by the Customer only; |
| 2.2.5. не укладати від імені або за рахунок Замовника жодних договорів і не брати зобов'язань без попереднього письмового доручення Замовника; | 2.2.5. not conclude any contracts or assume any obligations in the name or at the expense of the Customer without the Customer's prior written authorisation; |
| 2.2.6. негайно повідомляти Замовника про обставини, що перешкоджають належному наданню Послуг, про конфлікт інтересів та про помилки в обліку; | 2.2.6. promptly notify the Customer of circumstances impeding proper performance, of any conflict of interest and of errors in the records; |
| 2.2.7. дотримуватися вимог конфіденційності (Розділ 8), захисту персональних даних (Розділ 9) та правил доступу (Розділ 7); | 2.2.7. comply with the confidentiality (Section 8), personal-data protection (Section 9) and access (Section 7) requirements; |
| 2.2.8. самостійно нести відповідальність за сплату всіх податків і зборів, пов'язаних із його підприємницькою діяльністю в Україні. | 2.2.8. be solely responsible for paying all taxes and duties related to its entrepreneurial activity in Ukraine. |

| Українська | English |
| --- | --- |
| **3. ПРАВА ТА ОБОВ'ЯЗКИ ЗАМОВНИКА** | **3. RIGHTS AND OBLIGATIONS OF THE CUSTOMER** |
| 3.1. Замовник має право: | 3.1. The Customer has the right to: |
| 3.1.1. визначати та змінювати Сферу Виконавця, рівні доступу, частки та інші параметри в CRM; | 3.1.1. determine and change the Contractor's Scope, access levels, shares and other parameters in the CRM; |
| 3.1.2. негайно призупинити або обмежити доступ Виконавця до CRM, даних, коштів та технічних систем у разі підозри на порушення Договору, компрометацію облікових даних або загрозу безпеці, з письмовим повідомленням Виконавця; | 3.1.2. immediately suspend or restrict the Contractor's access to the CRM, data, funds and technical systems in case of suspected breach of the Agreement, compromise of credentials or a security threat, with written notice to the Contractor; |
| 3.1.3. перевіряти дії Виконавця в CRM за журналом дій (аудит) та вимагати пояснень і підтвердних документів щодо операцій; | 3.1.3. review the Contractor's actions in the CRM through the activity log (audit) and require explanations and supporting documents for operations; |
| 3.1.4. виправляти запис у CRM, що містить помилку, з фіксацією причини та повідомленням Виконавця. | 3.1.4. correct a CRM record that contains an error, recording the reason and notifying the Contractor. |
| 3.2. Замовник зобов'язується: | 3.2. The Customer undertakes to: |
| 3.2.1. надати Виконавцю доступ, необхідний для надання Послуг у межах Сфери Виконавця; | 3.2.1. provide the Contractor with the access necessary to provide the Services within the Contractor's Scope; |
| 3.2.2. своєчасно приймати Послуги та виплачувати винагороду за Розділом 5; | 3.2.2. accept the Services on time and pay the remuneration under Section 5; |
| 3.2.3. обмежувати доступ Виконавця до даних інших осіб обсягом, потрібним для Послуг, і не надавати йому доступу до фінансових даних Замовника та інших керівників поза Сферою Виконавця. | 3.2.3. limit the Contractor's access to other persons' data to what the Services require and not give him access to the Customer's financial data or to other managers' data outside the Contractor's Scope. |

| Українська | English |
| --- | --- |
| **4. ЗВІТНІСТЬ ТА ПРИЙМАННЯ ПОСЛУГ** | **4. REPORTING AND ACCEPTANCE OF SERVICES** |
| 4.1. Облік Послуг, нарахувань та розрахунків ведеться в CRM; дані CRM є основним доказом нарахувань і руху коштів між Сторонами, якщо не доведено інше. | 4.1. Records of the Services, accruals and settlements are kept in the CRM; CRM data is the primary evidence of accruals and movement of funds between the Parties unless proven otherwise. |
| 4.2. Виконавець має доступ до виписки зі своїх розрахунків у CRM: нараховано, отримано та виплачено ним, поточний баланс розрахунків (надалі — «Баланс»). Виписка охоплює лише записи його Сфери та його розрахунків. | 4.2. The Contractor has access in the CRM to a statement of his accounts: accrued, received and paid by him, and the current settlement balance (the "Balance"). The statement covers only records of his Scope and his own settlements. |
| 4.3. Виконавець може заперечити проти запису у виписці протягом {{statementObjectionDays}} днів після закінчення місяця, до якого належить запис; за відсутності заперечень запис вважається погодженим, без обмеження права Сторін виправити очевидну помилку. | 4.3. The Contractor may object to a statement entry within {{statementObjectionDays}} days after the end of the month to which the entry relates; absent an objection the entry is deemed agreed, without limiting the Parties' right to correct an obvious error. |
| 4.4. Послуги вважаються наданими щомісяця, якщо Виконавець не отримав письмового зауваження Замовника протягом {{statementObjectionDays}} днів після закінчення місяця; окремі акти приймання підписуються на вимогу будь-якої Сторони. | 4.4. The Services are deemed rendered each month unless the Contractor has received the Customer's written remark within {{statementObjectionDays}} days after the end of the month; separate acceptance certificates are signed upon either Party's request. |

| Українська | English |
| --- | --- |
| **5. ВИНАГОРОДА ТА РОЗРАХУНКИ** | **5. REMUNERATION AND SETTLEMENTS** |
| 5.1. Винагорода Виконавця — частка у чистому прибутку Сфери Виконавця в розмірі {{managerSharePercent}} % за замовчуванням. Для окремих проєктів чи команд Замовник може встановити іншу частку; чинна частка щодо кожного запису відображається в CRM. Фіксованої винагороди, мінімальної гарантованої суми та гарантії прибутку цей Договір не встановлює. | 5.1. The Contractor's remuneration is a share of the net profit of the Contractor's Scope, at {{managerSharePercent}} % by default. The Customer may set a different share for particular projects or teams; the share applied to each record is shown in the CRM. This Agreement establishes no fixed fee, no minimum guaranteed amount and no profit guarantee. |
| 5.2. Винагорода визначається в {{salaryCurrency}} як грошовий еквівалент; спосіб і валюта фактичної виплати визначаються за п. 5.8 з урахуванням валютного законодавства України. Курс перерахунку — офіційний курс НБУ на дату відповідного запису. | 5.2. The remuneration is denominated in {{salaryCurrency}} as a monetary equivalent; the method and currency of actual payment are determined under cl. 5.8 and Ukrainian currency law. The conversion rate is the official NBU rate on the date of the relevant record. |
| 5.3. Базою нарахування винагороди є чистий прибуток Сфери Виконавця за період (записи, віднесені на Виконавця за правилами обліку CRM): підтверджені надходження від клієнтів за вирахуванням часток спеціалістів та третіх осіб, прямих витрат проєктів та заробітних плат молодших спеціалістів, віднесених на Виконавця за правилами обліку CRM (заробітні плати молодших спеціалістів відносяться на керівника, а не на окремий проєкт). На проєкті, де Виконавець особисто є провідним спеціалістом (сеньйором), частка сеньйора не відраховується та окрема винагорода сеньйора не нараховується. Загальні витрати Замовника, виплати персоналу Замовника поза Сферою Виконавця, дивіденди та інші витрати Замовника до розрахунку не включаються. | 5.3. The base for calculating remuneration is the net profit of the Contractor's Scope for the period (records attributed to him under the CRM accounting rules): confirmed receipts from clients less the shares of specialists and third parties, direct project expenses and salaries of junior specialists attributed to the Contractor under the CRM accounting rules (junior salaries are attributed to the manager, not to a project). On a project where the Contractor is himself the senior specialist, no senior share is deducted and no separate senior remuneration is due. The Customer's general expenses, payments to the Customer's personnel outside the Contractor's Scope, dividends and other Customer expenses are not included in the calculation. |
| 5.4. Частка Виконавця фіксується на кожному записі, що формує чистий прибуток, на момент його внесення в CRM. Подальша зміна частки, закріплення проєкту чи команди за іншим керівником не змінює вже зафіксованих записів; для записів після зміни діють нові параметри. Виконавець не має права змінювати свою частку (п. 2.2.4). | 5.4. The Contractor's share is fixed on each record that forms net profit at the moment it is entered in the CRM. A later change of the share or reassignment of a project or team to another manager does not alter records already fixed; the new parameters apply to records made after the change. The Contractor may not change his share (cl. 2.2.4). |
| 5.5. Якщо чистий прибуток за період від'ємний, від'ємна частка Виконавця зменшує його нарахування та відшкодовується за рахунок майбутніх нарахувань; Замовник не вимагає окремого повернення такої суми, окрім випадків припинення Договору (п. 13.7). | 5.5. If net profit for a period is negative, the Contractor's negative share reduces his accrual and is recovered from future accruals; the Customer does not demand separate repayment of such amount except upon termination (cl. 13.7). |
| 5.6. Витрати на конвертацію валюти, комісії за перекази та податки, пов'язані з виплатою винагороди Виконавцю, відносяться на Виконавця за його часткою за замовчуванням, зафіксованою в CRM на дату здійснення витрати, якщо Сторони письмово не погодили інше. Виплата Виконавцю є звичайним переказом винагороди, а не дивідендами. | 5.6. Currency conversion costs, transfer fees and taxes related to paying the remuneration to the Contractor are attributed to the Contractor at the Contractor's default share recorded in the CRM on the date of the cost, unless the Parties agree otherwise in writing. A payment to the Contractor is an ordinary transfer of remuneration, not a dividend. |
| 5.7. Виплата здійснюється за письмовим запитом Виконавця (у тому числі через CRM) протягом {{paymentDays}} календарних днів після отримання запиту Замовником. Якщо Баланс від'ємний, Замовник попереджає про це Виконавця, проте не відмовляє у виплаті. | 5.7. Payment is made upon the Contractor's written request (including via the CRM) within {{paymentDays}} calendar days after the Customer's receipt of the request. If the Balance is negative, the Customer warns the Contractor but does not refuse the payout. |
| 5.8. Переважний метод виплати — {{preferredMethod}}; реквізити Виконавця наведені у {{requisites}} (Розділ 16). Замовник може змінити метод або валюту виплати, якщо цього вимагає закон, банківські обмеження або вимоги комплаєнсу, з повідомленням Виконавця. | 5.8. The preferred payment method is {{preferredMethod}}; the Contractor's details are set out in {{requisites}} (Section 16). The Customer may change the payment method or currency where required by law, bank restrictions or compliance requirements, with notice to the Contractor. |
| 5.9. Виконавець самостійно сплачує всі податки і збори зі своєї винагороди та подає звітність відповідно до законодавства України. | 5.9. The Contractor independently pays all taxes and duties on his remuneration and files reports in accordance with Ukrainian law. |

| Українська | English |
| --- | --- |
| **6. КОШТИ ЗАМОВНИКА ТА РОЗРАХУНКИ З ТРЕТІМИ ОСОБАМИ** | **6. THE CUSTOMER'S FUNDS AND DEALINGS WITH THIRD PARTIES** |
| 6.1. Кошти, які Виконавець отримує від клієнтів або інших осіб у зв'язку з проєктами Сфери Виконавця, а також кошти, довірені йому Замовником, належать Замовнику та обліковуються в Балансі. Виконавець вносить кожне надходження в CRM у день отримання (або наступного робочого дня) і не використовує такі кошти для власних потреб. | 6.1. Funds the Contractor receives from clients or other persons in connection with the projects in the Contractor's Scope, and funds entrusted to him by the Customer, belong to the Customer and are accounted for in the Balance. The Contractor enters each receipt into the CRM on the day of receipt (or the next business day) and does not use such funds for his own needs. |
| 6.2. Кошти, отримані Виконавцем, він може витрачати лише на виплати та витрати проєктів Сфери Виконавця, що відображені в CRM, або передає Замовнику протягом {{fundsReturnDays}} робочих днів після вимоги Замовника. | 6.2. Funds received by the Contractor may be spent only on payments and expenses of the projects in the Contractor's Scope that are shown in the CRM, or are handed over to the Customer within {{fundsReturnDays}} business days of the Customer's request. |
| 6.3. Якщо Виконавець сплатив за проєкт Сфери Виконавця власні кошти, ці витрати зараховуються в Баланс за умови їх внесення в CRM та наявності підтвердних документів (квитанція, виписка або знімок екрана платежу). | 6.3. If the Contractor paid for a project in the Contractor's Scope from his own funds, such expenses are credited to the Balance provided they are entered in the CRM and supported by documents (receipt, statement or payment screenshot). |
| 6.4. Виплати спеціалістам здійснюються лише за реквізитами, внесеними та підтвердженими в CRM; Виконавець зберігає підтвердження кожної виплати та вносить його в CRM. | 6.4. Payments to specialists are made only to details entered and confirmed in the CRM; the Contractor keeps proof of each payment and enters it in the CRM. |
| 6.5. Виконавець приймає та здійснює платежі лише законними простежуваними каналами, дотримується законодавства про валютне регулювання та про фінансовий моніторинг, не приймає кошти від невідомих третіх осіб без повідомлення Замовника та негайно повідомляє Замовника про ознаки підозрілих операцій. | 6.5. The Contractor accepts and makes payments only through lawful traceable channels, complies with currency-control and anti-money-laundering legislation, does not accept funds from unknown third parties without notifying the Customer, and promptly notifies the Customer of signs of suspicious transactions. |
| 6.6. Операції з віртуальними активами (зокрема USDT) Виконавець здійснює лише за прямою письмовою вказівкою Замовника та в межах, дозволених законом на дату операції. | 6.6. The Contractor carries out operations with virtual assets (including USDT) only on the Customer's direct written instruction and within the limits permitted by law on the date of the operation. |
| 6.7. Замовник має право зарахувати від'ємний Баланс Виконавця проти будь-яких сум, що підлягають виплаті Виконавцю за цим Договором. | 6.7. The Customer may set off a negative Balance of the Contractor against any amounts payable to the Contractor under this Agreement. |

| Українська | English |
| --- | --- |
| **7. ДОСТУП ДО CRM ТА ТЕХНІЧНИХ СИСТЕМ** | **7. ACCESS TO THE CRM AND TECHNICAL SYSTEMS** |
| 7.1. Доступ надається Виконавцю особисто, через облікові дані, видані Замовником. Виконавець не передає облікові дані та токени іншим особам, використовує багатофакторну автентифікацію, коли вона доступна, і негайно повідомляє Замовника про втрату чи компрометацію облікових даних. | 7.1. Access is granted to the Contractor personally, through credentials issued by the Customer. The Contractor does not share credentials or tokens with anyone, uses multi-factor authentication where available, and immediately notifies the Customer of the loss or compromise of credentials. |
| 7.2. Доступ обмежений Сферою Виконавця та рівнем, визначеним Замовником. Відсутність технічного блокування не є дозволом на доступ: якщо Виконавець випадково отримав доступ до даних чи коштів поза Сферою, він не використовує їх, не копіює та негайно повідомляє Замовника. | 7.2. Access is limited to the Contractor's Scope and the level set by the Customer. The absence of a technical block is not permission: if the Contractor accidentally gains access to data or funds outside the Scope, he does not use or copy them and immediately notifies the Customer. |
| 7.3. Виконавець не виконує масове вивантаження, копіювання чи зберігання даних CRM поза функціями, наданими системою, не зберігає документи осіб (зокрема скани посвідчень) на особистих пристроях, у особистих хмарах чи месенджерах понад потрібне для виконання завдання і видаляє такі копії одразу після використання. | 7.3. The Contractor does not bulk-export, copy or store CRM data outside the functions provided by the system, and does not keep persons' documents (including identity-document scans) on personal devices, personal clouds or messengers beyond what the task requires, deleting such copies immediately after use. |
| 7.4. [свідомо пропущено] | 7.4. [intentionally omitted] |
| 7.5. Виконавець погоджується, що його дії в CRM та технічних системах журналюються та можуть перевірятися Замовником для безпеки, аудиту та розгляду спорів. | 7.5. The Contractor agrees that his actions in the CRM and technical systems are logged and may be reviewed by the Customer for security, audit and dispute-resolution purposes. |
| 7.6. Замовник може змінити або припинити доступ у будь-який час; доступ припиняється з моменту припинення Договору або раніше за п. 3.1.2. | 7.6. The Customer may change or terminate access at any time; access ends when the Agreement ends, or earlier under cl. 3.1.2. |

| Українська | English |
| --- | --- |
| **8. КОНФІДЕНЦІЙНІСТЬ** | **8. CONFIDENTIALITY** |
| 8.1. Протягом дії Договору та протягом {{confidentialityTermYears}}-річного строку після його припинення Виконавець не розголошує та не використовує поза Послугами Конфіденційну інформацію Замовника без його письмової згоди. Для персональних даних та облікових даних строк необмежений. | 8.1. During the term of the Agreement and for a {{confidentialityTermYears}}-year period after its termination, the Contractor does not disclose or use outside the Services the Customer's Confidential Information without its written consent. For personal data and credentials the term is unlimited. |
| 8.2. Конфіденційною є будь-яка непублічна інформація, отримана у зв'язку з Договором, зокрема: фінансові дані Замовника та проєктів; умови з клієнтами та їх особи; розмір винагород, часток і виплат спеціалістів та інших керівників; реквізити, гаманці, ідентифікаційні номери та документи осіб; бази кандидатів; облікові дані та технічні налаштування систем. | 8.2. Confidential Information means any non-public information obtained in connection with the Agreement, including: the Customer's and the projects' financial data; terms with clients and their identities; the amounts of remuneration, shares and payments of specialists and other managers; persons' payment details, wallets, identification numbers and documents; candidate databases; credentials and technical configuration of systems. |
| 8.3. Виконавець використовує відомості про оплату та фінанси осіб своєї Сфери лише для виконання Послуг і не розкриває їх іншим особам у Сфері Виконавця та поза нею, крім випадків, передбачених законом або письмовим дорученням Замовника. | 8.3. The Contractor uses information on the pay and finances of persons in his Scope only to perform the Services and does not disclose it to other persons within or outside the Scope, except as required by law or the Customer's written instruction. |
| 8.4. Не є порушенням розкриття інформації на вимогу закону, суду чи компетентного органу за умови попереднього письмового повідомлення Замовника (де це дозволено законом) та розкриття лише в необхідному обсязі. | 8.4. Disclosure required by law, court or a competent authority is not a breach, provided the Customer is notified in advance in writing (where permitted by law) and only the necessary scope is disclosed. |
| 8.5. Конфіденційність не обмежує право Виконавця на захист своїх прав, звернення до компетентних органів щодо правопорушень чи отримання інформації про власну винагороду та розрахунки. | 8.5. Confidentiality does not limit the Contractor's right to protect his rights, report violations of law to competent authorities, or obtain information on his own remuneration and settlements. |
| 8.6. Протягом дії Договору та {{nonSolicitMonths}} місяців після його припинення Виконавець не переманює спеціалістів та клієнтів Замовника зі своєї Сфери для роботи в обхід Замовника. | 8.6. During the term of the Agreement and for {{nonSolicitMonths}} months after its termination, the Contractor does not solicit the Customer's specialists and clients from his Scope to work bypassing the Customer. |

| Українська | English |
| --- | --- |
| **9. ЗАХИСТ ПЕРСОНАЛЬНИХ ДАНИХ** | **9. PERSONAL DATA PROTECTION** |
| 9.1. Сторони дотримуються Закону України «Про захист персональних даних» № 2297-VI та, де застосовно, Загального регламенту ЄС про захист даних (GDPR, Regulation (EU) 2016/679). | 9.1. The Parties comply with the Law of Ukraine "On Personal Data Protection" No. 2297-VI and, where applicable, the EU General Data Protection Regulation (GDPR, Regulation (EU) 2016/679). |
| 9.2. Щодо персональних даних осіб Сфери Виконавця (контактні дані, ідентифікатори в месенджерах, ідентифікаційні номери, скани документів, платіжні реквізити та гаманці, дані про оплату та результати роботи) Замовник визначає цілі та засоби обробки, а Виконавець обробляє такі дані лише від імені Замовника та за його задокументованими вказівками, а не як самостійний володілець. | 9.2. As regards personal data of persons in the Contractor's Scope (contact details, messenger identifiers, identification numbers, document scans, payment details and wallets, data on pay and work results) the Customer determines the purposes and means of processing, and the Contractor processes such data only on behalf of the Customer and on its documented instructions, not as an independent controller. |
| 9.3. Виконавець обробляє дані лише в обсязі, необхідному для Послуг; не створює власних баз даних та не використовує дані для інших цілей, зокрема власного бізнесу; не передає дані третім особам та не залучає інших осіб до обробки без письмової згоди Замовника. | 9.3. The Contractor processes data only to the extent necessary for the Services; does not create own databases or use data for other purposes, including his own business; and does not pass data to third parties or engage others in processing without the Customer's written consent. |
| 9.4. Виконавець забезпечує конфіденційність усіх, хто за його дорученням має доступ до даних, і вживає відповідних організаційних і технічних заходів захисту: захищені пристрої та облікові записи, шифрування дисків, оновлення, заборона передавання документів відкритими каналами. | 9.4. The Contractor ensures confidentiality of everyone who accesses data at his direction and applies appropriate organisational and technical safeguards: secured devices and accounts, disk encryption, updates, and no transmission of documents over open channels. |
| 9.5. Виконавець без невиправданої затримки передає Замовнику запити суб'єктів даних (доступ, виправлення, видалення тощо) і не відповідає на них самостійно. | 9.5. The Contractor passes data-subject requests (access, rectification, erasure, etc.) to the Customer without undue delay and does not respond to them on his own. |
| 9.6. Виконавець повідомляє Замовника про будь-який інцидент безпеки або витік даних, а також про підозру на них, протягом {{incidentNoticeHours}} годин після виявлення та сприяє розслідуванню й усуненню наслідків. | 9.6. The Contractor notifies the Customer of any security incident or data breach, and of any suspicion thereof, within {{incidentNoticeHours}} hours of discovery and assists in investigating and remedying it. |
| 9.7. Замовник може перевіряти дотримання цього розділу за допомогою журналів дій у CRM та обґрунтованих запитів про заходи захисту, не вимагаючи доступу до приватних даних Виконавця, не пов'язаних із Послугами. | 9.7. The Customer may verify compliance with this Section through activity logs in the CRM and reasoned requests about safeguards, without requiring access to the Contractor's private data unrelated to the Services. |
| 9.8. Персональні дані самого Виконавця (контактні дані, РНОКПП, реквізити, журнали дій) обробляються Замовником для виконання Договору, обліку, безпеки та виконання вимог закону; детальніше — у повідомленні про обробку даних {{privacyNoticeRef}}. | 9.8. The Contractor's own personal data (contact details, RNOKPP, payment details, activity logs) is processed by the Customer for performance of the Agreement, accounting, security and legal compliance; details are in the privacy notice {{privacyNoticeRef}}. |
| 9.9. Сторони можуть укласти окрему угоду про обробку даних (DPA), що матиме перевагу в частині обробки персональних даних. | 9.9. The Parties may conclude a separate Data Processing Agreement (DPA), which prevails as to processing of personal data. |

| Українська | English |
| --- | --- |
| **10. ІНТЕЛЕКТУАЛЬНА ВЛАСНІСТЬ ТА ДАНІ** | **10. INTELLECTUAL PROPERTY AND DATA** |
| 10.1. Усі дані в CRM, бази, звіти, описи процесів, матеріали та інші результати, створені Виконавцем під час надання Послуг, а також виключні майнові права інтелектуальної власності на них переходять до Замовника з моменту їх створення. | 10.1. All CRM data, databases, reports, process descriptions, materials and other results created by the Contractor in providing the Services, together with the exclusive economic intellectual-property rights therein, transfer to the Customer upon their creation. |
| 10.2. Виконавець гарантує, що такі результати не порушують прав третіх осіб та що він має право передати зазначені права. Попередні знання та інструменти Виконавця, створені до Договору чи незалежно від нього, залишаються за ним. | 10.2. The Contractor warrants that such results do not infringe third-party rights and that he has the right to transfer said rights. The Contractor's pre-existing know-how and tools, created before or independently of the Agreement, remain his. |

| Українська | English |
| --- | --- |
| **11. ПОВЕРНЕННЯ ТА ВИДАЛЕННЯ ДАНИХ ПРИ ПРИПИНЕННІ** | **11. RETURN AND ERASURE OF DATA ON TERMINATION** |
| 11.1. Протягом {{returnDays}} днів після припинення Договору (або раніше на вимогу Замовника) Виконавець повертає Замовнику кошти Замовника в повну суму, усі документи, облікові дані та носії, що належать Замовнику, передає всі дані Замовника в узгодженому форматі та безповоротно видаляє їх копії зі своїх пристроїв, облікових записів, хмар і месенджерів. | 11.1. Within {{returnDays}} days after the Agreement ends (or earlier upon the Customer's request) the Contractor returns to the Customer all of the Customer's funds, all documents, credentials and media belonging to the Customer, hands over all Customer data in an agreed format, and irreversibly deletes copies from his devices, accounts, clouds and messengers. |
| 11.2. Виконавець письмово підтверджує повернення та видалення, а Замовник може обґрунтовано перевірити виконання. | 11.2. The Contractor confirms the return and deletion in writing, and the Customer may reasonably verify performance. |
| 11.3. Виконавець може зберігати лише документи, які він зобов'язаний зберігати за законом для власного обліку та податків щодо своєї винагороди (договір, інвойси, виписки); такі документи не містять персональних даних інших осіб понад необхідне, а їх використання обмежене цією метою. | 11.3. The Contractor may retain only documents he is required by law to keep for his own accounting and tax purposes concerning his remuneration (the Agreement, invoices, statements); such documents contain no personal data of other persons beyond what is necessary and their use is limited to that purpose. |
| 11.4. Резервні копії, що неможливо видалити негайно, не використовуються та видаляються за найближчим циклом; обов'язки конфіденційності зберігаються. | 11.4. Backups that cannot be deleted immediately are not used and are deleted in the next cycle; confidentiality obligations continue. |

| Українська | English |
| --- | --- |
| **12. ВІДПОВІДАЛЬНІСТЬ СТОРІН. ФОРС-МАЖОР** | **12. LIABILITY. FORCE MAJEURE** |
| 12.1. За порушення зобов'язань Сторони несуть відповідальність згідно з цим Договором та застосовним правом (Розділ 15). | 12.1. For breach of obligations the Parties bear liability under this Agreement and the applicable law (Section 15). |
| 12.2. Виконавець відповідає за кошти Замовника, довірені йому або отримані ним (Розділ 6), та за збитки від порушення Розділів 7–9 і 11 за наявності його вини. | 12.2. The Contractor is liable for the Customer's funds entrusted to or received by him (Section 6), and for losses from breach of Sections 7–9 and 11, where he is at fault. |
| 12.3. Загальна відповідальність кожної Сторони обмежується сумою винагороди, фактично виплаченої за {{liabilityPeriodMonths}} місяців, що передують події. Обмеження не застосовується до коштів Замовника (Розділ 6), обов'язку повернення за п. 11.1, порушення конфіденційності та захисту персональних даних (Розділи 8–9) та умисних порушень. | 12.3. Each Party's aggregate liability is limited to the remuneration actually paid for the {{liabilityPeriodMonths}} months preceding the event. The limit does not apply to the Customer's funds (Section 6), the return obligation in cl. 11.1, breach of confidentiality and personal-data protection (Sections 8–9) and wilful breaches. |
| 12.4. Замовник відповідає за несвоєчасну виплату винагороди, належної до виплати за п. 5.7, в межах цього Договору. | 12.4. The Customer is liable for late payment of remuneration payable under cl. 5.7 within this Agreement. |
| 12.5. Сторони не відповідають за невиконання зобов'язань, спричинене обставинами непереборної сили (війна, воєнні дії, мобілізація, блокади, рішення органів влади, перебої електро- та інтернет-зв'язку тощо). Сторона, для якої вони настали, повідомляє іншу Сторону протягом {{forceMajeureDays}} днів; на період їх дії строк виконання відкладається. Форс-мажор не звільняє від обов'язків Розділів 8, 9 і 11. | 12.5. The Parties are not liable for non-performance caused by force-majeure circumstances (war, hostilities, mobilisation, blockades, acts of authorities, power and internet outages, etc.). The affected Party notifies the other within {{forceMajeureDays}} days; for the period of such circumstances the performance deadline is postponed. Force majeure does not release the obligations of Sections 8, 9 and 11. |

| Українська | English |
| --- | --- |
| **13. СТРОК ДІЇ ТА РОЗІРВАННЯ** | **13. TERM AND TERMINATION** |
| 13.1. Договір набирає чинності з {{onboardingDate}} і діє 12 (дванадцять) місяців. | 13.1. The Agreement enters into force on {{onboardingDate}} and is valid for 12 (twelve) months. |
| 13.2. Договір автоматично продовжується на наступні 12-місячні періоди, якщо жодна Сторона не повідомить іншу про непродовження не пізніше ніж за 30 (тридцять) днів до закінчення поточного строку. | 13.2. The Agreement is automatically renewed for successive 12-month periods unless either Party notifies the other of non-renewal at least 30 (thirty) days before the end of the current term. |
| 13.3. Будь-яка Сторона може достроково розірвати Договір, письмово повідомивши іншу Сторону за {{terminationNoticeDays}} днів до дати розірвання. | 13.3. Either Party may terminate the Agreement early by giving the other {{terminationNoticeDays}} days' prior written notice. |
| 13.4. Замовник може розірвати Договір з негайною дією письмовим повідомленням у разі суттєвого порушення Виконавцем: нецільового використання чи нестачі коштів Замовника, порушення Розділів 7–9, обходу обмежень доступу, незаконних дій або втрати Виконавцем статусу, необхідного для виконання Договору. З моменту повідомлення Замовник може припинити доступ Виконавця. | 13.4. The Customer may terminate the Agreement with immediate effect by written notice in case of the Contractor's material breach: misuse or shortage of the Customer's funds, breach of Sections 7–9, circumvention of access restrictions, unlawful acts, or loss of the status the Contractor needs to perform the Agreement. From the notice the Customer may end the Contractor's access. |
| 13.5. Протягом {{handoverDays}} днів після повідомлення про розірвання Виконавець передає справи, проєкти, відкриті операції та облікові дані особі, визначеній Замовником. | 13.5. Within {{handoverDays}} days after notice of termination the Contractor hands over affairs, projects, open operations and credentials to the person designated by the Customer. |
| 13.6. Записи, зафіксовані в CRM до дати припинення, зберігають право Виконавця на частку за п. 5.4 і після припинення; частка в записах, внесених після дати припинення, не нараховується. | 13.6. Records fixed in the CRM before the termination date retain the Contractor's right to the share under cl. 5.4 after termination; no share accrues on records entered after the termination date. |
| 13.7. Протягом {{finalSettlementDays}} днів після припинення Сторони проводять остаточний розрахунок за Балансом на дату припинення, враховуючи кошти, повернуті за п. 11.1 (вони враховуються один раз): додатний Баланс виплачується Виконавцю, від'ємний — Виконавцем Замовнику, із правом Замовника на зарахування за п. 6.7. | 13.7. Within {{finalSettlementDays}} days after termination the Parties carry out the final settlement based on the Balance as of the termination date, taking into account the funds returned under cl. 11.1 (the returned funds are counted once): a positive Balance is paid to the Contractor, a negative one by the Contractor to the Customer, with the Customer's right of set-off under cl. 6.7. |
| 13.8. Припинення Договору не звільняє Сторони від виконання зобов'язань, що виникли до цієї дати, та від положень, які за змістом діють після припинення (п. 13.7, Розділи 6, 8, 9, 10, 11, 12 та 15). | 13.8. Termination does not release the Parties from obligations arisen before that date, or from provisions that by their nature survive termination (cl. 13.7, Sections 6, 8, 9, 10, 11, 12 and 15). |

| Українська | English |
| --- | --- |
| **14. ІНШІ УМОВИ** | **14. MISCELLANEOUS** |
| 14.1. Усі зміни та доповнення до Договору вчиняються письмово та підписуються Сторонами; зміни Сфери Виконавця та часток у CRM за пп. 1.4 і 5.1 не потребують окремого підписання. | 14.1. All amendments and supplements are made in writing and signed by the Parties; changes to the Contractor's Scope and shares in the CRM under cl. 1.4 and 5.1 do not require separate signing. |
| 14.2. Договір може бути підписаний у двох примірниках або шляхом обміну сканованими чи електронними копіями та/або з використанням кваліфікованого електронного підпису. | 14.2. The Agreement may be signed in two counterparts or by exchanging scanned or electronic copies and/or using a qualified electronic signature. |
| 14.3. У разі розбіжностей між українською та англійською версіями переважну силу має {{languagePriority}} версія. | 14.3. In case of discrepancies between the Ukrainian and English versions, the {{languagePriority}} version prevails. |
| 14.4. Виконавець не має права передавати права та обов'язки за Договором третім особам без письмової згоди Замовника. | 14.4. The Contractor may not assign rights and obligations under the Agreement to third parties without the Customer's written consent. |
| 14.5. Якщо будь-яке положення Договору визнано недійсним, решта положень залишаються чинними. | 14.5. If any provision of the Agreement is found invalid, the remaining provisions stay in force. |

| Українська | English |
| --- | --- |
| **15. ЗАСТОСОВНЕ ПРАВО ТА ВИРІШЕННЯ СПОРІВ** | **15. GOVERNING LAW AND DISPUTE RESOLUTION** |
| 15.1. До Договору застосовується {{governingLaw}}. | 15.1. The Agreement is governed by {{governingLaw}}. |
| 15.2. Спори вирішуються шляхом переговорів; у разі недосягнення згоди протягом 30 днів — {{disputeForum}}. | 15.2. Disputes are resolved through negotiations; failing agreement within 30 days — {{disputeForum}}. |
| 15.3. Повідомлення, рахунки та обґрунтовані зауваження, надіслані електронною поштою на адреси Розділу 16 (а для оперативної комунікації — через узгоджені месенджери), вважаються належними. | 15.3. Notices, invoices and reasoned comments sent by email to the addresses in Section 16 (and, for operational communication, via agreed messengers) are deemed valid. |

| Українська | English |
| --- | --- |
| **16. РЕКВІЗИТИ ТА ПІДПИСИ СТОРІН** | **16. DETAILS AND SIGNATURES OF THE PARTIES** |
| **ЗАМОВНИК:** | **CUSTOMER:** |
| {{companyLegalName}} | {{companyLegalName}} |
| Юрисдикція / країна реєстрації: {{companyCountry}} | Jurisdiction / country of incorporation: {{companyCountry}} |
| Адреса: {{companyAddress}} | Address: {{companyAddress}} |
| Реєстраційний номер: {{companyRegNumber}} | Registration number: {{companyRegNumber}} |
| Податковий / VAT номер: {{companyVat}} | Tax / VAT number: {{companyVat}} |
| E-mail: {{companyEmail}} | E-mail: {{companyEmail}} |
| Банківські реквізити (IBAN / SWIFT): {{companyBank}} | Bank details (IBAN / SWIFT): {{companyBank}} |
| Підпис: \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_ | Signature: \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_ |
| **ВИКОНАВЕЦЬ:** | **CONTRACTOR:** |
| Фізична особа — підприємець {{employeeName}} | Private entrepreneur {{employeeName}} |
| Роль / Role: {{role}} | Role: {{role}} |
| E-mail: {{employeeEmail}} | E-mail: {{employeeEmail}} |
| РНОКПП: {{rnokpp}} | RNOKPP (tax number): {{rnokpp}} |
| Адреса реєстрації: {{registrationAddress}} | Registered address: {{registrationAddress}} |
| Телефон: {{phone}} | Phone: {{phone}} |
| Реквізити для оплати: {{requisites}} | Payment details: {{requisites}} |
| Банк (UAH, ФОП): {{bankUahFop}} | Bank account (UAH, FOP): {{bankUahFop}} |
| Гаманець USDT (за потреби): {{walletUsdt}} | USDT wallet (if applicable): {{walletUsdt}} |
| Переважний метод оплати: {{preferredMethod}} | Preferred payment method: {{preferredMethod}} |
| Підпис: \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_ | Signature: \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_ |

---`,
}
