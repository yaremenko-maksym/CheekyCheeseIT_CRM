/**
 * notification-types.spec.ts — task-notification-types-producers (позиция 6).
 *
 * Попап колокольчика выводит заголовок, подробности и подпись кнопки ПО ТИПУ
 * (спека §7.1), а не читает готовый текст из базы. Спека проверяет ровно то,
 * что нельзя проверить в jsdom:
 *
 *   N1 — известный тип рисуется выведенными строками, сохранённый заголовок
 *        не используется;
 *   N2 — неизвестный тип не роняет попап (AC2);
 *   N3 — исчезнувший объект честно говорит об этом и никуда не ведёт (AC6);
 *   N4 — ни на одной из семи ширин нет горизонтального переполнения (AC7 —
 *        регресс #620 закреплён здесь, потому что переполнение — свойство
 *        РАСКЛАДКИ, и никакой unit-тест его не увидит).
 *
 * Список уведомлений замокан поверх `mockAuthAs` (та отдаёт пустой список) —
 * последний зарегистрированный `page.route` выигрывает.
 */
import { test, expect, API_RE } from './fixtures'
import type { Page } from '@playwright/test'

const KNOWN_ID = '11111111-2222-4333-8444-555555555501'
const MISSING_ID = '11111111-2222-4333-8444-555555555502'
const UNKNOWN_ID = '11111111-2222-4333-8444-555555555503'
const ARCHIVED_ID = '11111111-2222-4333-8444-555555555504'
const REJECTED_ID = '11111111-2222-4333-8444-555555555505'
const PROJECT_ID = '99999999-2222-4333-8444-555555555599'
const ARCHIVED_PROJECT_ID = '99999999-2222-4333-8444-55555555559a'

const ITEMS = [
  {
    id: KNOWN_ID,
    type: 'PROJECT_CONFIRM_REQUIRED',
    title: 'Сохранённый заголовок, который клиент не должен показывать',
    body: null,
    link: null,
    readAt: null,
    createdAt: '2026-09-07T10:00:00.000Z',
    subjectType: 'PROJECT',
    subjectId: PROJECT_ID,
    secondaryId: null,
    // QA-H-1 (manual-qa круг 3, #664): данные этого типа несут идентификатор
    // СТРОКИ согласования — по нему сервер и решает, актуально ли ещё
    // уведомление. Без него форма данных не разбирается, и попап показал бы
    // общий вид по сохранённому заголовку.
    data: { projectName: 'Acme', approvalId: '99999999-2222-4333-8444-5555555555b1' },
    subjectMissing: false,
    subjectArchived: false,
  },
  {
    id: MISSING_ID,
    type: 'TEAM_NEW_MEMBER',
    title: 'В команде новый участник',
    body: null,
    link: null,
    readAt: null,
    createdAt: '2026-09-07T09:00:00.000Z',
    subjectType: 'TEAM',
    subjectId: '99999999-2222-4333-8444-5555555555aa',
    secondaryId: null,
    data: { teamName: 'Alpha', memberName: 'Иван Петров' },
    subjectMissing: true,
    subjectArchived: false,
  },
  {
    // QA-M-3 / QA-L-2 (manual-qa круг 2, #664): архив — третий ответ, а не
    // разновидность удаления. На живом прогоне архивный проект оставлял
    // кнопку активной, и джун приезжал на «Вас ещё не добавили в проект».
    id: ARCHIVED_ID,
    type: 'PROJECT_MEMBER_ADDED',
    title: 'Вас добавили в проект',
    body: null,
    link: null,
    readAt: null,
    createdAt: '2026-09-07T08:30:00.000Z',
    subjectType: 'PROJECT',
    subjectId: ARCHIVED_PROJECT_ID,
    secondaryId: null,
    data: { projectName: 'Проект в архиве' },
    subjectMissing: false,
    subjectArchived: true,
  },
  {
    // COPY-M-7 / UX-M-2 (copy + design круг 2): причина отказа идёт ПЕРВОЙ
    // строкой, иначе её не видит никто — «кто — по какому объекту» съедает
    // оба ряда `line-clamp-2`.
    id: REJECTED_ID,
    type: 'APPROVAL_REJECTED',
    title: 'Предложение отклонено',
    body: null,
    link: null,
    readAt: null,
    createdAt: '2026-09-07T08:15:00.000Z',
    subjectType: 'PROJECT',
    subjectId: PROJECT_ID,
    secondaryId: null,
    data: {
      approverName: 'Дмитро Марченко',
      subjectKind: 'PROJECT_SHARE',
      subjectTitle: 'Ferm E-Commerce',
      reasonPreview: 'дублирует существующий проект того же клиента, обсудим в четверг',
    },
    subjectMissing: false,
    subjectArchived: false,
  },
  {
    id: UNKNOWN_ID,
    // Тип из будущего: клиент этой сборки о нём не знает. Заголовок нарочно
    // длинный — на 320 px именно он раньше растягивал строку и обрезался.
    type: 'SOMETHING_FROM_THE_FUTURE',
    title:
      'Событие, которого клиент ещё не знает, с очень длинным заголовком без пробелов-подсказок',
    body: null,
    link: '/finance',
    readAt: null,
    createdAt: '2026-09-07T08:00:00.000Z',
    subjectType: null,
    subjectId: null,
    secondaryId: null,
    data: null,
    subjectMissing: false,
    subjectArchived: false,
  },
]

async function mockNotifications(page: Page) {
  await page.route(new RegExp(`${API_RE}/notifications(\\?.*)?$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: ITEMS, unreadCount: ITEMS.length }),
    }),
  )
}

async function openBell(page: Page) {
  await page.getByTestId('notifications-bell-trigger').click()
  await expect(page.getByTestId('notifications-bell-dropdown')).toBeVisible()
}

test.describe('N1–N3 — попап выводит строку по типу', () => {
  test('известный тип: заголовок, подробности и подпись кнопки выведены', async ({ asAdmin }) => {
    await mockNotifications(asAdmin)
    await asAdmin.goto('/')
    await openBell(asAdmin)

    // SR-H-1 (fix-раунд 1, PR #714): canon uk-текст из `NOTIFICATION_TITLE_
    // MESSAGES`/`DETAIL_MESSAGES`/`ACTION_LABELS` (`notification-registry.ts`)
    // — не легаси-русский. COPY-L-2: «чекає», не «очікує».
    await expect(asAdmin.getByTestId(`notification-item-${KNOWN_ID}-title`)).toHaveText(
      'Проєкт чекає рішення',
    )
    await expect(asAdmin.getByTestId(`notification-item-${KNOWN_ID}-detail`)).toHaveText(
      'Проєкт Acme',
    )
    await expect(asAdmin.getByTestId(`notification-item-${KNOWN_ID}-action`)).toHaveText(
      'Відкрити проєкт',
    )
    // Сохранённый заголовок не показан — именно это и означает «подписи
    // выводит клиент», а не «читает из базы».
    await expect(
      asAdmin.getByText('Сохранённый заголовок, который клиент не должен показывать'),
    ).toHaveCount(0)
  })

  test('клик ведёт по адресу, выведенному из вида объекта', async ({ asAdmin }) => {
    await mockNotifications(asAdmin)
    await asAdmin.goto('/')
    await openBell(asAdmin)

    await asAdmin.getByTestId(`notification-item-${KNOWN_ID}-open`).click()
    await expect(asAdmin).toHaveURL(new RegExp(`/projects/${PROJECT_ID}$`))
  })

  test('N2 — неизвестный тип не роняет попап', async ({ asAdmin }) => {
    await mockNotifications(asAdmin)
    await asAdmin.goto('/')
    await openBell(asAdmin)

    // Строка на месте, показана сохранённым заголовком, а список цел.
    // SR-H-1: canon uk `MISC_MESSAGES.open`.
    await expect(asAdmin.getByTestId(`notification-item-${UNKNOWN_ID}-title`)).toBeVisible()
    await expect(asAdmin.getByTestId(`notification-item-${UNKNOWN_ID}-action`)).toHaveText(
      'Відкрити',
    )
    await expect(asAdmin.getByTestId('notifications-list')).toBeVisible()
  })

  test('N3 — исчезнувший объект: честная подпись и никакого перехода', async ({ asAdmin }) => {
    await mockNotifications(asAdmin)
    await asAdmin.goto('/')
    await openBell(asAdmin)

    // COPY-M-4: MISSING_ID — TEAM_NEW_MEMBER/subjectType TEAM → «Команду
    // видалено», не общее «Цього більше немає в CRM». SR-H-1: canon uk
    // `SUBJECT_MISSING_LABELS.TEAM`.
    await expect(asAdmin.getByTestId(`notification-item-${MISSING_ID}-action`)).toHaveText(
      'Команду видалено',
    )
    const row = asAdmin.getByTestId(`notification-item-${MISSING_ID}-open`)
    await expect(row).toHaveAttribute('aria-disabled', 'true')
    // `force`: an aria-disabled row can still be pressed, but Playwright waits for it to be enabled.
    await row.click({ force: true })
    // Остались там же, где были: белого экрана и 404 не случилось.
    await expect(asAdmin).toHaveURL(/\/$/)
  })
})

test.describe('N4 — адаптив попапа: ни одной ширины с переполнением', () => {
  const WIDTHS = [320, 375, 768, 1024, 1280, 1440, 1920]

  for (const width of WIDTHS) {
    test(`${width}px — список не переполняется по горизонтали`, async ({ asAdmin }) => {
      await mockNotifications(asAdmin)
      await asAdmin.goto('/')
      await asAdmin.setViewportSize({ width, height: 900 })
      await openBell(asAdmin)

      // Две меры, и обе нужны. Страница: `scrollWidth > clientWidth` — это
      // горизонтальная прокрутка всего экрана. Список: то же самое ВНУТРИ
      // попапа, где `overflow-x-hidden` прокрутку прячет, но текст всё равно
      // срезан — переполнение, которое видно только измерением (#620).
      const pageOverflow = await asAdmin.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(pageOverflow, `страница на ${width}px`).toBeLessThanOrEqual(0)

      const listOverflow = await asAdmin.evaluate(() => {
        const list = document.querySelector('[data-testid="notifications-list"]')
        if (!list) throw new Error('notifications-list не найден')
        return list.scrollWidth - list.clientWidth
      })
      expect(listOverflow, `список на ${width}px`).toBeLessThanOrEqual(0)
    })
  }
})

test.describe('N5 — архив и причина отказа (круг 2: QA-M-3/QA-L-2, COPY-M-7/UX-M-2)', () => {
  test('архивный объект: «Проект в архиве», кнопка не ведёт никуда', async ({ asAdmin }) => {
    await mockNotifications(asAdmin)
    await asAdmin.goto('/')
    await openBell(asAdmin)

    // QA-M-3: архив — не удаление. «Проєкт видалено» на архивном проекте было
    // бы второй ложью после активной кнопки. SR-H-1: canon uk
    // `SUBJECT_ARCHIVED_LABELS.PROJECT`.
    await expect(asAdmin.getByTestId(`notification-item-${ARCHIVED_ID}-action`)).toHaveText(
      'Проєкт в архіві',
    )
    const row = asAdmin.getByTestId(`notification-item-${ARCHIVED_ID}-open`)
    await expect(row).toHaveAttribute('aria-disabled', 'true')
    // `force`: an aria-disabled row can still be pressed, but Playwright waits for it to be enabled.
    await row.click({ force: true })
    await expect(asAdmin).toHaveURL(/\/$/)
  })

  test('причина отказа видна первой строкой и закрыта кавычкой', async ({ asAdmin }) => {
    await mockNotifications(asAdmin)
    await asAdmin.goto('/')
    await asAdmin.setViewportSize({ width: 320, height: 900 })
    await openBell(asAdmin)

    const detail = asAdmin.getByTestId(`notification-item-${REJECTED_ID}-detail`)
    const text = (await detail.textContent()) ?? ''
    // COPY-M-7: причина ПЕРВОЙ строкой — кругом раньше её не видел никто.
    expect(text.startsWith('«')).toBe(true)
    const firstLine = text.split('\n')[0] ?? ''
    expect(firstLine.endsWith('»')).toBe(true)
    expect(text).toContain('Дмитро Марченко')

    // UX-M-2, и это главная мера файла: закрывающая «ёлочка» должна быть
    // видна НА ЭКРАНЕ. Арифметика знаков этого не доказывает — ширину знает
    // браузер. Первая редакция круга 5 считала бюджет строки равным 30
    // знакам, и на реальном рендере 320 px цитата всё равно переносилась на
    // второй ряд, унося «»» за границу `line-clamp-2`. Поэтому меряется
    // число ВИЗУАЛЬНЫХ рядов, которые занимает цитата: `Range.getClientRects`
    // даёт по прямоугольнику на ряд.
    const quoteRows = await asAdmin.evaluate((id) => {
      const p = document.querySelector(`[data-testid="notification-item-${id}-detail"]`)
      if (!p) throw new Error('строка подробностей не найдена')
      const node = p.firstChild
      if (!node || node.nodeType !== Node.TEXT_NODE) throw new Error('ожидался текстовый узел')
      const value = node.nodeValue ?? ''
      const end = value.indexOf('»') + 1
      const range = document.createRange()
      range.setStart(node, 0)
      range.setEnd(node, end)
      return range.getClientRects().length
    }, REJECTED_ID)
    expect(quoteRows, 'цитата занимает больше одного ряда — «»» уедет за клип').toBe(1)

    // Та же мера, что и в N4: строка не должна вылезать за попап на 320.
    const overflow = await asAdmin.evaluate(() => {
      const list = document.querySelector('[data-testid="notifications-list"]')
      if (!list) throw new Error('notifications-list не найден')
      return list.scrollWidth - list.clientWidth
    })
    expect(overflow).toBeLessThanOrEqual(0)
  })
})
