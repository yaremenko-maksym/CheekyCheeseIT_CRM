import {
  test,
  expect,
  USERS,
  PROJECTS,
  dismissDialog,
  mockAuthAs,
  API_RE,
  uniqueExplorerTxUrl,
} from './fixtures'
import { jsonValid } from './fixtures/route-helpers'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { openRowDetail, openRowMenu } from './fixtures/row-menu'
import { openKindPicker, pickKind } from '../fixtures/pick-kind'
import { cashPartiesResponseSchema } from '../../../packages/shared/src/schemas/finance/cash-parties'

const PROJECT = PROJECTS[0]!
const PROJECT_ID = PROJECT.id
const PROJECT_NAME = PROJECT.name
// Origin-agnostic API path prefix — matches any host/port. See fixtures.ts
// comment (API_GLOB / API_RE) for the rationale: vite dev proxies /api/*
// through localhost:3000, so the browser URL is http://localhost:3000/api/*.
// A hardcoded 'http://localhost:3001/api' prefix would NOT match and the
// mockAuthAs route (which returns []) would win instead.

// ── Shared transaction fixtures ────────────────────────────────────────────────

const TX_PENDING_SENIOR: object = {
  id: 'tx-pending-senior',
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '5000.00',
  currency: 'USDT',
  senderId: USERS.senior.id,
  senderName: USERS.senior.displayName,
  senderLabel: null,
  receiverId: USERS.senior.id,
  receiverName: USERS.senior.displayName,
  receiverLabel: null,
  seniorSharePercent: 26,
  projectId: PROJECT_ID,
  projectName: PROJECT_NAME,
  receiptUrl: null,
  notes: null,
  salaryMonth: null,
  txHash: null,
  rejectionReason: null,
  payoutRequestId: null,
  validatedBy: null,
  validatedAt: null,
  createdAt: '2026-05-01T10:00:00.000Z',
  updatedAt: '2026-05-01T10:00:00.000Z',
}

const TX_REJECTED_SENIOR: object = {
  ...TX_PENDING_SENIOR,
  id: 'tx-rejected-senior',
  status: 'REJECTED',
  rejectionReason: 'Чек недействителен',
}

const TX_VALIDATED_SENIOR: object = {
  ...TX_PENDING_SENIOR,
  id: 'tx-validated-senior',
  status: 'VALIDATED',
  validatedBy: USERS.admin.id,
  validatedAt: '2026-05-02T10:00:00.000Z',
}

const TX_PENDING_PAYMENT_SENIOR: object = {
  ...TX_VALIDATED_SENIOR,
  id: 'tx-pending-payment-senior',
  status: 'PENDING_PAYMENT',
  payoutRequestId: 'payout-req-1',
}

const TX_SALARY_PENDING: object = {
  id: 'tx-salary-pending',
  type: 'SALARY',
  status: 'PENDING',
  amount: '1000.00',
  currency: 'UAH',
  senderId: USERS.admin.id,
  senderName: USERS.admin.displayName,
  senderLabel: null,
  receiverId: USERS.hr.id,
  receiverName: USERS.hr.displayName,
  receiverLabel: null,
  projectId: null,
  projectName: null,
  receiptUrl: null,
  notes: null,
  salaryMonth: '2026-05',
  txHash: null,
  rejectionReason: null,
  payoutRequestId: null,
  validatedBy: null,
  validatedAt: null,
  createdAt: '2026-05-01T09:00:00.000Z',
  updatedAt: '2026-05-01T09:00:00.000Z',
}

const TX_EXPENSE: object = {
  id: 'tx-expense',
  type: 'EXPENSE',
  status: 'PAID',
  amount: '200.00',
  currency: 'USD',
  senderId: USERS.admin.id,
  senderName: USERS.admin.displayName,
  senderLabel: null,
  receiverId: null,
  receiverName: null,
  receiverLabel: 'Прочее',
  projectId: null,
  projectName: null,
  receiptUrl: null,
  notes: 'AWS monthly',
  salaryMonth: null,
  txHash: null,
  rejectionReason: null,
  payoutRequestId: null,
  validatedBy: null,
  validatedAt: null,
  createdAt: '2026-05-03T08:00:00.000Z',
  updatedAt: '2026-05-03T08:00:00.000Z',
}

const TX_SALARY_HR: object = {
  ...TX_SALARY_PENDING,
  id: 'tx-salary-hr',
  status: 'PAID',
  receiverId: USERS.hr.id,
  receiverName: USERS.hr.displayName,
}

// JUNIOR salary fixture — backend returns only the junior's own SALARY rows
// (filtered by receiverId === junior.id via RBAC guard in TransactionsService).
// PR #167 added JUNIOR to useRoleGuard + backend enforcement.
const TX_SALARY_JUNIOR: object = {
  ...TX_SALARY_PENDING,
  id: 'tx-salary-junior',
  type: 'SALARY',
  status: 'PAID',
  amount: '800.00',
  currency: 'USD',
  receiverId: USERS.junior.id,
  receiverName: USERS.junior.displayName,
  txHash: '0xabc123def456789',
}

// A SALARY belonging to a different user — used to verify JUNIOR cannot see
// another user's row (backend guards it; UI simply won't receive it).
const TX_SALARY_OTHER: object = {
  ...TX_SALARY_PENDING,
  id: 'tx-salary-other',
  type: 'SALARY',
  status: 'PAID',
  receiverId: USERS.hr.id,
  receiverName: USERS.hr.displayName,
}

// ── Helper: mock transactions endpoint ────────────────────────────────────────

async function mockTransactions(page: import('@playwright/test').Page, rows: object[]) {
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) => {
    if (r.request().method() === 'POST') {
      return r.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ ...TX_PENDING_SENIOR, id: 'tx-new' }),
      })
    }
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) })
  })
  await page.route(new RegExp(`${API_RE}/transactions/([^/?]+)$`), (r) => {
    const id = r.request().url().split('/').at(-1)!
    const found = rows.find((t) => (t as { id: string }).id === id) ?? rows[0]
    if (r.request().method() === 'DELETE') {
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ deleted: true }),
      })
    }
    return r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ...(found as object),
        ...(JSON.parse(r.request().postData() ?? '{}') as object),
      }),
    })
  })
  await page.route(new RegExp(`${API_RE}/transactions/([^/?]+)/(validate|pay|admin-edit)`), (r) => {
    const id = r.request().url().split('/').at(-2)!
    const found = rows.find((t) => (t as { id: string }).id === id) ?? rows[0]
    return r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...(found as object) }),
    })
  })
  await page.route(new RegExp(`${API_RE}/transactions/senior-income/([^/?]+)$`), (r) => {
    const id = r.request().url().split('/').at(-1)!
    const found = rows.find((t) => (t as { id: string }).id === id) ?? rows[0]
    return r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...(found as object), status: 'PENDING' }),
    })
  })
}

// ═══════════════════════════════════════════════════════════════════════════════
// 1. PAGE LOAD — роли
// ═══════════════════════════════════════════════════════════════════════════════

test.describe('Finance — page load', () => {
  test('ADMIN: отображает заголовок и кнопку создания', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [])
    await asAdmin.goto('/finance')
    await expect(asAdmin.getByTestId('finance-page')).toBeVisible()
    await expect(
      asAdmin.getByRole('button', { name: assertInCatalog(uk, 'Нова транзакція') }),
    ).toBeVisible()
  })

  test('SENIOR: видит кнопку создания, нет batch-кнопки Выплатить (удалена в task-payout-auto-on-validate)', async ({
    asSenior,
  }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asSenior, [])
    await asSenior.goto('/finance')
    await expect(
      asSenior.getByRole('button', { name: assertInCatalog(uk, 'Нова транзакція') }),
    ).toBeVisible()
    // batch-button «Выплатить (N)» в шапке удалена — auto-create flow создаёт PAYOUT row при validate.
    await expect(asSenior.getByRole('button', { name: /Выплатить \(/i })).not.toBeVisible()
  })

  // Покрытие auto-create PAYOUT flow → см. finance-senior-flow.spec.ts +
  // finance-senior-payment-flow.spec.ts. Старая batch-кнопка «Выплатить (N)»
  // полностью удалена (task-payout-auto-on-validate).

  test('HR: видит только заголовок "История ваших выплат", нет кнопки создания', async ({
    asHr,
  }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asHr, [TX_SALARY_HR])
    await asHr.goto('/finance')
    await expect(asHr.getByTestId('finance-page')).toBeVisible()
    await expect(
      asHr.getByRole('button', { name: assertInCatalog(uk, 'Нова транзакція') }),
    ).not.toBeVisible()
  })

  // PR #167: JUNIOR добавлен в useRoleGuard(['...', 'JUNIOR']) +
  // backend TransactionsService возвращает только его собственные SALARY строки.
  test('JUNIOR: видит заголовок "Финансы" и блок "Ваши зарплатные выплаты", нет кнопки создания', async ({
    asJunior,
  }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asJunior, [])
    await asJunior.goto('/finance')
    await expect(asJunior.getByTestId('finance-page')).toBeVisible()
    await expect(
      asJunior.getByRole('button', { name: assertInCatalog(uk, 'Нова транзакція') }),
    ).not.toBeVisible()
  })

  test('JUNIOR: видит свою SALARY строку с колонкой TX Hash', async ({ asJunior }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asJunior, [TX_SALARY_JUNIOR])
    await asJunior.goto('/finance')
    // Сумма — форматируется как «800,00 USD»
    await expect(asJunior.getByText(/800/).first()).toBeVisible()
    // Месяц — fmtMonth('2026-05') → 'май 2026 г.' (ru-RU)
    await expect(asJunior.getByText(/2026|май/i).first()).toBeVisible()
    // TX Hash колонка — заголовок
    await expect(
      asJunior.getByRole('columnheader', { name: assertInCatalog(uk, 'Хеш транзакції') }),
    ).toBeVisible()
    // Значение хэша — обрезан до 14 символов
    await expect(asJunior.getByText(/0xabc123def456/).first()).toBeVisible()
  })

  test('JUNIOR: пустое состояние показывает "Выплат пока нет"', async ({ asJunior }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asJunior, [])
    await asJunior.goto('/finance')
    await expect(asJunior.getByText(assertInCatalog(uk, 'Зарплат ще немає'))).toBeVisible()
  })

  test('пустое состояние: "Нет данных"', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [])
    await asAdmin.goto('/finance')
    await expect(
      asAdmin.getByText(
        assertInCatalog(uk, 'Транзакцій ще немає. Створіть першу кнопкою «Нова транзакція»'),
      ),
    ).toBeVisible()
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// 2. ТАБЛИЦА — рендер строк, статусы, типы
// ═══════════════════════════════════════════════════════════════════════════════

test.describe('Finance — таблица транзакций', () => {
  test('ADMIN: отображает строки для всех типов транзакций', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_SENIOR, TX_EXPENSE, TX_SALARY_PENDING])
    await asAdmin.goto('/finance')
    await expect(asAdmin.getByText(assertInCatalog(uk, 'Дохід сеньйора')).first()).toBeVisible()
    await expect(asAdmin.getByText(assertInCatalog(uk, 'Витрата')).first()).toBeVisible()
    await expect(asAdmin.getByText(assertInCatalog(uk, 'Зарплата')).first()).toBeVisible()
  })

  test('ADMIN: статус-бейдж "Ожидает" виден на PENDING транзакции', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_SENIOR])
    await asAdmin.goto('/finance')
    await expect(asAdmin.getByText(assertInCatalog(uk, 'Очікує валідації')).first()).toBeVisible()
  })

  test('ADMIN: статус-бейдж "Отклонено" и причина на REJECTED транзакции', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_REJECTED_SENIOR])
    await asAdmin.goto('/finance')
    await expect(asAdmin.getByText(assertInCatalog(uk, 'Відхилено')).first()).toBeVisible()
    // The redesigned row keeps the reason out of the row (§3.5); the detail shows it.
    const detail = await openRowDetail(asAdmin, 'tx-rejected-senior')
    await expect(detail.getByText('Чек недействителен').first()).toBeVisible()
  })

  test('SENIOR: видит только свою REJECTED транзакцию с кнопкой "Исправить"', async ({
    asSenior,
  }) => {
    const uk = await loadMessages('uk')
    const myRejected = {
      ...TX_REJECTED_SENIOR,
      senderId: USERS.senior.id,
      receiverId: USERS.senior.id,
    }
    await mockTransactions(asSenior, [myRejected])
    await asSenior.goto('/finance')
    // Row actions live in the row's «…» menu (§6.3).
    await openRowMenu(asSenior, 'tx-rejected-senior')
    await expect(
      asSenior.getByRole('menuitem', { name: assertInCatalog(uk, 'Виправити') }),
    ).toBeVisible()
  })

  test('ADMIN: кнопка "Проверить" видна на PENDING SENIOR_INCOME', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_SENIOR])
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-pending-senior')
    await expect(
      asAdmin.getByRole('menuitem', { name: assertInCatalog(uk, 'Валідувати') }),
    ).toBeVisible()
  })

  test('ADMIN: кнопки редактирования и удаления видны на не-PAYOUT транзакциях', async ({
    asAdmin,
  }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_SENIOR, TX_EXPENSE])
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-expense')
    await expect(asAdmin.getByTestId('tx-row-admin-edit-tx-expense')).toBeVisible()
    await expect(asAdmin.getByTestId('tx-row-delete-tx-expense')).toBeVisible()
  })

  test('ADMIN: кнопка "Розрахуватися" видна на SALARY PENDING', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_SALARY_PENDING])
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-salary-pending')
    await expect(
      asAdmin.getByRole('menuitem', { name: assertInCatalog(uk, 'Розрахуватися') }),
    ).toBeVisible()
  })

  test('HR: видит свои выплаты в упрощённой таблице', async ({ asHr }) => {
    await mockTransactions(asHr, [TX_SALARY_HR])
    await asHr.goto('/finance')
    // AC3: amounts in the personal salary table use the shared ru-RU
    // formatter → «1 000,00 UAH» (currency suffix, comma decimal,
    // non-breaking-space thousands separator). The char classes tolerate
    // space/comma/dot for the separator and comma/dot for the decimal.
    await expect(asHr.getByText(/1[\s,.]?000[,.]00/).first()).toBeVisible()
    // Месяц выплаты — fmtMonth конвертирует "2026-05" в "май 2026 г." (ru-RU)
    await expect(asHr.getByText(/2026|май/i).first()).toBeVisible()
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// 3. ФИЛЬТРЫ И ПОИСК
// ═══════════════════════════════════════════════════════════════════════════════

test.describe('Finance — фильтры и поиск', () => {
  test('поиск фильтрует строки по имени', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_SENIOR, TX_EXPENSE])
    await asAdmin.goto('/finance')
    await expect(asAdmin.getByText(assertInCatalog(uk, 'Дохід сеньйора')).first()).toBeVisible()
    await expect(asAdmin.getByText(assertInCatalog(uk, 'Витрата')).first()).toBeVisible()
    await asAdmin.getByLabel(assertInCatalog(uk, 'Пошук транзакцій')).fill(USERS.senior.displayName)
    await expect(asAdmin.getByText(assertInCatalog(uk, 'Дохід сеньйора')).first()).toBeVisible()
    await expect(asAdmin.getByText(assertInCatalog(uk, 'Витрата'))).not.toBeVisible()
  })

  test('поиск без результатов показывает "Ничего не найдено"', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_SENIOR])
    await asAdmin.goto('/finance')
    await asAdmin.getByLabel(assertInCatalog(uk, 'Пошук транзакцій')).fill('zzznomatch')
    await expect(asAdmin.getByText(assertInCatalog(uk, 'Нічого не знайдено'))).toBeVisible()
    // Only the search is active, so the way out is to clear it, not to reset filters.
    await expect(
      asAdmin.getByRole('button', { name: assertInCatalog(uk, 'Очистити пошук') }),
    ).toBeVisible()
  })

  // One «Скинути» rule (finance-list spec §6.1, P6): it clears the filters held in the URL
  // and keeps the search; a search alone does not offer it.
  test('«Скинути» clears the URL filters and keeps the search', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_SENIOR])
    await asAdmin.goto('/finance?q=something&status=PAID')
    const search = asAdmin.getByLabel(assertInCatalog(uk, 'Пошук транзакцій'))
    await expect(search).toHaveValue('something')
    // Exact: the empty list below offers «Скинути фільтри» as well.
    const reset = asAdmin.getByRole('button', {
      name: assertInCatalog(uk, 'Скинути'),
      exact: true,
    })
    await expect(reset).toBeVisible()
    await reset.click()
    await expect(asAdmin).toHaveURL(/\/finance\?q=something$/)
    await expect(search).toHaveValue('something')
    await expect(reset).toBeHidden()
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// 4. СОЗДАНИЕ ТРАНЗАКЦИИ — CreateTransactionDialog
// ═══════════════════════════════════════════════════════════════════════════════

test.describe('Finance — создание транзакции', () => {
  test('ADMIN: открывает диалог создания', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [])
    await asAdmin.goto('/finance')
    await asAdmin.getByRole('button', { name: assertInCatalog(uk, 'Нова транзакція') }).click()
    await expect(asAdmin.getByRole('dialog')).toBeVisible()
    // i18n-3d-pr3: CreateTransactionDialog's own heading is now migrated too —
    // asserted through the catalog like the toolbar button above.
    await expect(
      asAdmin.getByRole('heading', { name: assertInCatalog(uk, 'Нова транзакція') }),
    ).toBeVisible()
  })

  test('ADMIN: закрывает диалог по кнопке Отмена', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [])
    await asAdmin.goto('/finance')
    await asAdmin.getByRole('button', { name: assertInCatalog(uk, 'Нова транзакція') }).click()
    await dismissDialog(asAdmin)
    await expect(asAdmin.getByRole('dialog')).not.toBeVisible()
  })

  test('SENIOR: открывает диалог, видит только тип SENIOR_INCOME', async ({ asSenior }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asSenior, [])
    await asSenior.goto('/finance')
    await asSenior.getByRole('button', { name: assertInCatalog(uk, 'Нова транзакція') }).click()
    await expect(asSenior.getByRole('dialog')).toBeVisible()
    const dialog = asSenior.getByRole('dialog')
    await expect(
      dialog.getByRole('heading', { name: assertInCatalog(uk, 'Новий дохід') }),
    ).toBeVisible()
    await expect(dialog.getByTestId('create-transaction-kind-trigger')).toHaveCount(0)
  })

  test('ADMIN: открывает диалог EXPENSE с категорией', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [])
    await asAdmin.route('**/api/projects', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ id: PROJECT_ID, name: PROJECT_NAME, seniorId: USERS.senior.id }]),
      }),
    )
    await asAdmin.route('**/api/users', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([USERS.senior, USERS.junior]),
      }),
    )
    await asAdmin.goto('/finance')
    await asAdmin.getByRole('button', { name: assertInCatalog(uk, 'Нова транзакція') }).click()
    await expect(asAdmin.getByRole('dialog')).toBeVisible()

    await pickKind(asAdmin, 'expense')
    // Категория «Інше» — suggestion chip повинен бути видимий
    await expect(
      asAdmin.getByRole('dialog').getByRole('button', { name: assertInCatalog(uk, 'Інше') }),
    ).toBeVisible()
  })

  // Owner 2026-12-12 addendum: "pick a manager here, not a project".
  test('ADMIN: a shared expense picks a manager and posts MANAGER_SETTLEMENT', async ({
    asAdmin,
  }) => {
    const uk = await loadMessages('uk')
    const manager = {
      id: 'a0000000-0000-4000-8000-0000000000f1',
      displayName: 'Manager Kostya',
      role: 'MANAGER',
    }
    await mockTransactions(asAdmin, [])
    await asAdmin.route('**/api/users', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([USERS.senior, manager]),
      }),
    )
    // Registered after `mockTransactions`, so it wins over its `/transactions/:id` route.
    let posted: Record<string, unknown> | undefined
    await asAdmin.route(new RegExp(`${API_RE}/transactions/expense$`), (r) => {
      posted = r.request().postDataJSON() as Record<string, unknown>
      return r.fulfill({ status: 201, contentType: 'application/json', body: '{}' })
    })
    await asAdmin.goto('/finance')
    await asAdmin.getByRole('button', { name: assertInCatalog(uk, 'Нова транзакція') }).click()
    const dialog = asAdmin.getByRole('dialog')
    await pickKind(dialog, 'expense')

    await dialog.getByTestId('create-transaction-expense-scope-trigger').click()
    await expect(asAdmin.getByRole('option')).toHaveText([
      assertInCatalog(uk, 'Компанія (лише власник)'),
      assertInCatalog(uk, 'Спільно з менеджером'),
    ])
    await asAdmin.getByRole('option', { name: assertInCatalog(uk, 'Спільно з менеджером') }).click()
    await expect(dialog.getByTestId('create-transaction-project-trigger')).toHaveCount(0)

    await dialog.getByTestId('manager-payout-receiver-trigger').click()
    await asAdmin.getByRole('option', { name: manager.displayName }).click()
    await dialog.getByTestId('create-transaction-expense-kind-trigger').click()
    await asAdmin.getByRole('option', { name: assertInCatalog(uk, 'Податок') }).click()
    const amount = dialog.getByTestId('amount-currency-amount-input')
    await amount.pressSequentially('1,000')
    await dialog.getByTestId('create-transaction-expense-category-input').fill('Bank fee')
    await dialog.getByTestId('receipt-input-mode-url').click()
    await dialog.getByTestId('receipt-input-url-field').fill('https://drive.google.com/receipt.pdf')
    await dialog.getByTestId('create-transaction-submit').click()

    // 1000 or 1: the form asks instead of posting one of them.
    await expect(amount).toHaveAccessibleDescription(/«1,000».* 1000 .* 1\./)
    await expect(amount).toHaveValue('1,000')
    expect(posted).toBeUndefined()

    await amount.fill('1,000.50')
    await expect(amount).not.toHaveAttribute('aria-invalid')
    await dialog.getByTestId('create-transaction-submit').click()

    await expect
      .poll(() => posted)
      .toMatchObject({
        amount: 1000.5,
        expenseScope: 'MANAGER_SETTLEMENT',
        managerId: manager.id,
        expenseCategory: 'TAX',
      })
    expect(posted).not.toHaveProperty('projectId')
  })

  // Owner request 2026-12-12: a partner transfer is no longer created from this dialog.
  test('ADMIN: the create picker offers no partner transfer', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [])
    await asAdmin.goto('/finance')
    await asAdmin.getByRole('button', { name: assertInCatalog(uk, 'Нова транзакція') }).click()

    await openKindPicker(asAdmin)
    await expect(asAdmin.getByTestId('create-transaction-type-expense')).toBeVisible()
    await expect(asAdmin.getByTestId('create-transaction-type-admin_transfer')).toHaveCount(0)
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// 5. ВАЛИДАЦИЯ / ОТКЛОНЕНИЕ — ValidateDialog
// ═══════════════════════════════════════════════════════════════════════════════

test.describe('Finance — валидация транзакции', () => {
  test('ADMIN: открывает диалог валидации по "Проверить"', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_SENIOR])
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-pending-senior')
    await asAdmin.getByTestId('tx-row-validate-tx-pending-senior').click()
    await expect(asAdmin.getByRole('dialog')).toBeVisible()
    await expect(
      asAdmin.getByRole('heading', { name: assertInCatalog(uk, 'Валідація транзакції') }),
    ).toBeVisible()
  })

  test('ADMIN: валидирует транзакцию кнопкой Подтвердить (AC2: confirm popup)', async ({
    asAdmin,
  }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_SENIOR])
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-pending-senior')
    await asAdmin.getByTestId('tx-row-validate-tx-pending-senior').click()
    // AC2: кнопка «Подтвердить» открывает AlertDialog confirm
    await asAdmin.getByTestId('validate-transaction-confirm').click()
    await expect(asAdmin.getByTestId('validate-confirm-alert')).toBeVisible()
    // Подтверждаем в AlertDialog → диалог закрывается (очередь из 1 исчерпана)
    await asAdmin.getByTestId('validate-confirm-ok').click()
    await expect(asAdmin.getByTestId('validate-transaction-dialog')).not.toBeVisible()
  })

  test('ADMIN: отклоняет транзакцию — требует причину', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_SENIOR])
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-pending-senior')
    await asAdmin.getByTestId('tx-row-validate-tx-pending-senior').click()

    // Без причины — кнопка "Отклонить" disabled
    const rejectBtn = asAdmin.getByTestId('validate-transaction-reject')
    await expect(rejectBtn).toBeDisabled()

    await asAdmin
      .getByPlaceholder(assertInCatalog(uk, 'Вкажіть причину у разі відмови'))
      .fill('Чек не подходит')
    await expect(rejectBtn).not.toBeDisabled()
    await rejectBtn.click()
    await expect(asAdmin.getByTestId('validate-transaction-dialog')).not.toBeVisible()
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// 6. ИСПРАВЛЕНИЕ ОТКЛОНЁННОЙ ТРАНЗАКЦИИ — EditSeniorIncomeDialog
// ═══════════════════════════════════════════════════════════════════════════════

test.describe('Finance — исправление REJECTED транзакции (SENIOR)', () => {
  test('SENIOR: открывает диалог исправления', async ({ asSenior }) => {
    const uk = await loadMessages('uk')
    const myRejected = {
      ...TX_REJECTED_SENIOR,
      senderId: USERS.senior.id,
      receiverId: USERS.senior.id,
    }
    await mockTransactions(asSenior, [myRejected])
    await asSenior.goto('/finance')
    await openRowMenu(asSenior, 'tx-rejected-senior')
    await asSenior.getByTestId('tx-row-edit-tx-rejected-senior').click()
    await expect(asSenior.getByRole('dialog')).toBeVisible()
    await expect(
      asSenior.getByRole('heading', { name: assertInCatalog(uk, 'Виправити дохід') }),
    ).toBeVisible()
  })

  test('SENIOR: показывает причину отклонения в диалоге', async ({ asSenior }) => {
    const uk = await loadMessages('uk')
    const myRejected = {
      ...TX_REJECTED_SENIOR,
      senderId: USERS.senior.id,
      receiverId: USERS.senior.id,
    }
    await mockTransactions(asSenior, [myRejected])
    await asSenior.goto('/finance')
    await openRowMenu(asSenior, 'tx-rejected-senior')
    await asSenior.getByTestId('tx-row-edit-tx-rejected-senior').click()
    await expect(asSenior.getByText(assertInCatalog(uk, 'Причина відмови:'))).toBeVisible()
    await expect(asSenior.getByRole('dialog').getByText('Чек недействителен')).toBeVisible()
  })

  test('SENIOR: не видит кнопку Исправить на PENDING транзакции', async ({ asSenior }) => {
    const uk = await loadMessages('uk')
    const myPending = {
      ...TX_PENDING_SENIOR,
      senderId: USERS.senior.id,
      receiverId: USERS.senior.id,
    }
    await mockTransactions(asSenior, [myPending])
    await asSenior.goto('/finance')
    await openRowMenu(asSenior, 'tx-pending-senior')
    await expect(asSenior.getByTestId('tx-row-edit-tx-pending-senior')).toHaveCount(0)
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// 7. ADMIN EDIT — AdminEditTransactionDialog
// ═══════════════════════════════════════════════════════════════════════════════

test.describe('Finance — редактирование транзакции (ADMIN)', () => {
  test('ADMIN: открывает диалог редактирования', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_SENIOR])
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-pending-senior')
    await asAdmin.getByTestId('tx-row-admin-edit-tx-pending-senior').click()
    await expect(asAdmin.getByRole('dialog')).toBeVisible()
    await expect(
      asAdmin.getByRole('heading', { name: assertInCatalog(uk, 'Редагування') }),
    ).toBeVisible()
  })

  test('ADMIN: отменяет редактирование', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_SENIOR])
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-pending-senior')
    await asAdmin.getByTestId('tx-row-admin-edit-tx-pending-senior').click()
    await dismissDialog(asAdmin)
    await expect(asAdmin.getByRole('dialog')).not.toBeVisible()
  })

  test('SENIOR: не видит кнопку Редактировать (иконка без title)', async ({ asSenior }) => {
    const uk = await loadMessages('uk')
    const myPending = {
      ...TX_PENDING_SENIOR,
      senderId: USERS.senior.id,
      receiverId: USERS.senior.id,
    }
    await mockTransactions(asSenior, [myPending])
    await asSenior.goto('/finance')
    await openRowMenu(asSenior, 'tx-pending-senior')
    await expect(asSenior.getByTestId('tx-row-admin-edit-tx-pending-senior')).toHaveCount(0)
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// 8. УДАЛЕНИЕ ТРАНЗАКЦИИ
// ═══════════════════════════════════════════════════════════════════════════════

test.describe('Finance — удаление транзакции (ADMIN)', () => {
  test('ADMIN: открывает диалог подтверждения удаления', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_EXPENSE])
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-expense')
    await asAdmin.getByTestId('tx-row-delete-tx-expense').click()
    await expect(asAdmin.getByRole('dialog')).toBeVisible()
    await expect(asAdmin.getByText(/видалити транзакцію/i).first()).toBeVisible()
  })

  test('ADMIN: отменяет удаление', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_EXPENSE])
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-expense')
    await asAdmin.getByTestId('tx-row-delete-tx-expense').click()
    await asAdmin.getByRole('button', { name: assertInCatalog(uk, 'Скасувати') }).click()
    await expect(asAdmin.getByRole('dialog')).not.toBeVisible()
  })

  // task-soft-delete-and-money-audit: delete is now soft (row marked, not
  // physically removed) and the reason is MANDATORY — the confirm button
  // stays disabled until a reason of at least 3 characters is entered.
  // FIX-SPEC-M-1 (fix-round, PR #730 / COPY-M-fin-5): the disablement is
  // no longer silent — a visible hint appears while the trimmed reason is
  // shorter than 3 characters.
  test('ADMIN: причина обязательна — кнопка удаления неактивна без неё, с видимой подсказкой', async ({
    asAdmin,
  }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_EXPENSE])
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-expense')
    await asAdmin.getByTestId('tx-row-delete-tx-expense').click()
    await expect(asAdmin.getByTestId('delete-tx-confirm-button')).toBeDisabled()
    await expect(asAdmin.getByTestId('delete-tx-reason-hint')).not.toBeVisible()
    await asAdmin.getByTestId('delete-tx-reason-input').fill('ош')
    await expect(asAdmin.getByTestId('delete-tx-confirm-button')).toBeDisabled()
    await expect(asAdmin.getByTestId('delete-tx-reason-hint')).toBeVisible()
    await expect(asAdmin.getByTestId('delete-tx-reason-hint')).toHaveText(
      assertInCatalog(uk, 'Вкажіть щонайменше 3 символи причини'),
    )
  })

  test('ADMIN: подтверждает удаление, указав причину', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_EXPENSE])
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-expense')
    await asAdmin.getByTestId('tx-row-delete-tx-expense').click()
    await asAdmin.getByTestId('delete-tx-reason-input').fill('Ошибочно созданная транзакция')
    await expect(asAdmin.getByTestId('delete-tx-confirm-button')).toBeEnabled()
    await expect(asAdmin.getByTestId('delete-tx-reason-hint')).not.toBeVisible()
    await asAdmin.getByTestId('delete-tx-confirm-button').click()
    await expect(asAdmin.getByRole('dialog')).not.toBeVisible()
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// 9. ВЫПЛАТА ЗАРПЛАТЫ — PaySalaryDialog
// ═══════════════════════════════════════════════════════════════════════════════

test.describe('Finance — выплата зарплаты (ADMIN)', () => {
  test('ADMIN: открывает диалог выплаты зарплаты', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_SALARY_PENDING])
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-salary-pending')
    await asAdmin.getByTestId('tx-row-pay-salary-tx-salary-pending').click()
    await expect(asAdmin.getByRole('dialog')).toBeVisible()
    await expect(
      asAdmin.getByRole('heading', { name: assertInCatalog(uk, 'Виплатити зарплату') }),
    ).toBeVisible()
  })

  // task-receipts-frontend: PaySalaryDialog defaults an ADMIN to himself as payer
  // (S1 removed the company account); the admin account is still picked explicitly.
  // Currency defaults to USDT → ReceiptInput renders explorer-only
  // (no file tab, see ReceiptInput.tsx explorerOnly). The old free-text "TX Hash"
  // input is gone — proof of payment is now the mandatory receipt field, and for
  // USDT it must be a blockchain-explorer link (not a raw hash string).
  test('ADMIN: выплачивает зарплату с чеком (explorer-ссылка)', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_SALARY_PENDING])
    // The payer list is `/finance/cash-parties`; its default mock does not hold this viewer.
    await asAdmin.route('**/api/finance/cash-parties', (r) =>
      jsonValid(r, cashPartiesResponseSchema, [
        { id: USERS.admin.id, displayName: USERS.admin.displayName },
      ]),
    )
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-salary-pending')
    await asAdmin.getByTestId('tx-row-pay-salary-tx-salary-pending').click()
    await expect(asAdmin.getByRole('dialog')).toBeVisible()
    await asAdmin.getByTestId(`pay-salary-account-admin-${USERS.admin.id}`).click()

    const receiptUrlInput = asAdmin.getByTestId('receipt-input-url-field')
    await expect(receiptUrlInput).toBeVisible()
    await receiptUrlInput.fill(uniqueExplorerTxUrl())

    await asAdmin
      .getByRole('button', { name: assertInCatalog(uk, 'Позначити як оплачено') })
      .click()
    await expect(asAdmin.getByRole('dialog')).not.toBeVisible()
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// 10. ЗАПРОС ВЫПЛАТЫ — auto-create при validate (SENIOR)
// ═══════════════════════════════════════════════════════════════════════════════
// Старый batch PayoutDialog удалён в task-payout-auto-on-validate. Теперь
// ADMIN validate атомарно создаёт PAYOUT row + payout_request, SENIOR
// видит inline pill «Оплатить» на PAYOUT row и попадает в PayoutDetailDialog.
//
// Полное покрытие нового flow:
//   • finance-senior-flow.spec.ts          — sezione «ШАГ 4 + 5» auto-create
//   • finance-senior-payment-flow.spec.ts  — inline pill + PayoutDetailDialog

// ═══════════════════════════════════════════════════════════════════════════════
// 11. ДЕТАЛИ ТРАНЗАКЦИИ — TransactionDetailDialog
// ═══════════════════════════════════════════════════════════════════════════════

test.describe('Finance — детали транзакции', () => {
  test('ADMIN: клик по строке открывает диалог деталей', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_SENIOR])
    await asAdmin.goto('/finance')
    await asAdmin.getByText(assertInCatalog(uk, 'Дохід сеньйора')).first().click()
    await expect(asAdmin.getByRole('dialog')).toBeVisible()
    await expect(
      asAdmin.getByRole('heading', { name: assertInCatalog(uk, 'Деталі транзакції') }),
    ).toBeVisible()
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// 12. RBAC — видимость кнопок по ролям
// ═══════════════════════════════════════════════════════════════════════════════

test.describe('Finance — RBAC', () => {
  // SOL5-M-1: every absence check first proves the page rendered the row, and desktop row
  // actions are only reachable through the row's «…» menu, so the menu is opened (or its
  // absence asserted) before an action's test id is looked up.
  test('HR: не видит кнопки действий (validate/edit/delete)', async ({ asHr }) => {
    await mockTransactions(asHr, [TX_SALARY_HR])
    await asHr.goto('/finance')
    await expect(asHr.getByText(/1[\s,.]?000[,.]00/).first()).toBeVisible()
    // HR gets the salary list: no row menu at all, so no row action of any kind.
    await expect(asHr.getByTestId('tx-row-menu-tx-salary-hr')).toHaveCount(0)
    await expect(asHr.locator('[data-testid^="tx-row-validate-"]')).toHaveCount(0)
    await expect(asHr.locator('[data-testid^="tx-row-admin-edit-"]')).toHaveCount(0)
    await expect(asHr.locator('[data-testid^="tx-row-delete-"]')).toHaveCount(0)
  })

  test('SENIOR: не видит кнопку Проверить', async ({ asSenior }) => {
    const myPending = {
      ...TX_PENDING_SENIOR,
      senderId: USERS.senior.id,
      receiverId: USERS.senior.id,
    }
    await mockTransactions(asSenior, [myPending])
    await asSenior.goto('/finance')
    await openRowMenu(asSenior, 'tx-pending-senior')
    await expect(asSenior.getByTestId('tx-row-validate-tx-pending-senior')).toHaveCount(0)
  })

  test('SENIOR: не видит кнопку удаления', async ({ asSenior }) => {
    const myPending = {
      ...TX_PENDING_SENIOR,
      senderId: USERS.senior.id,
      receiverId: USERS.senior.id,
    }
    await mockTransactions(asSenior, [myPending])
    await asSenior.goto('/finance')
    await openRowMenu(asSenior, 'tx-pending-senior')
    await expect(asSenior.getByTestId('tx-row-delete-tx-pending-senior')).toHaveCount(0)
  })

  test('SENIOR: видит кнопку Исправить только на своей REJECTED транзакции', async ({
    asSenior,
  }) => {
    const uk = await loadMessages('uk')
    // The fix endpoint answers 403 to anyone but the receiver, and the row gate
    // (`getRowActions.editRejected`) follows it: the SENIOR who only sent the income gets no
    // «Виправити», the SENIOR who received it does.
    // `sentByMe` is synthetic: the real API always writes `senderId: null` for a senior income.
    // It proves the row gate reads the receiver, not a scenario a user can reach.
    const sentByMe = {
      ...TX_REJECTED_SENIOR,
      id: 'tx-rejected-sent',
      senderId: USERS.senior.id,
      receiverId: 'other-id',
    }
    const receivedByMe = {
      ...TX_REJECTED_SENIOR,
      senderId: 'other-id',
      receiverId: USERS.senior.id,
    }
    await mockTransactions(asSenior, [sentByMe, receivedByMe])
    await asSenior.goto('/finance')
    const fix = asSenior.getByRole('menuitem', { name: assertInCatalog(uk, 'Виправити') })
    await openRowMenu(asSenior, 'tx-rejected-senior')
    await expect(fix).toBeVisible()
    await asSenior.keyboard.press('Escape')
    await expect(asSenior.getByRole('menu')).toHaveCount(0)
    await openRowMenu(asSenior, 'tx-rejected-sent')
    await expect(asSenior.getByRole('menu')).toBeVisible()
    await expect(fix).toHaveCount(0)
  })

  // PR #167: JUNIOR RBAC — видит только свои выплаты, не видит чужих сумм и полной таблицы.
  test('JUNIOR: не видит кнопки validate/edit/delete (нет полной таблицы)', async ({
    asJunior,
  }) => {
    await mockTransactions(asJunior, [TX_SALARY_JUNIOR])
    await asJunior.goto('/finance')
    await expect(asJunior.getByText(/800[,.]00/).first()).toBeVisible()
    await expect(asJunior.getByTestId('tx-row-menu-tx-salary-junior')).toHaveCount(0)
    await expect(asJunior.locator('[data-testid^="tx-row-validate-"]')).toHaveCount(0)
    await expect(asJunior.locator('[data-testid^="tx-row-admin-edit-"]')).toHaveCount(0)
    await expect(asJunior.locator('[data-testid^="tx-row-delete-"]')).toHaveCount(0)
  })

  test('JUNIOR: не видит чужих SALARY строк (мок бэкенда фильтрует по receiverId)', async ({
    page,
  }) => {
    // Бэкенд при PR #167 возвращает JUNIOR только его строки.
    // Мокаем ответ как если бы сервер уже отфильтровал — только своя строка.
    await mockAuthAs(page, USERS.junior)
    await mockTransactions(page, [TX_SALARY_JUNIOR])
    await page.goto('/finance')
    // Ждём рендер страницы финансов
    await expect(page.getByTestId('finance-page')).toBeVisible()
    // Чужая сумма (HR row) — не видна в JUNIOR-view (бэкенд не вернул её)
    await expect(page.getByText(USERS.hr.displayName)).not.toBeVisible()
    // Нет общей таблицы транзакций — нет других сумм/распределений
    await expect(page.getByText('Все транзакции')).not.toBeVisible()
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// 13. PENDING_PAYMENT STATUS — новый статус после валидации
// ═══════════════════════════════════════════════════════════════════════════════

test.describe('Finance — PENDING_PAYMENT status', () => {
  test('ADMIN: отображает статус-бейдж "Ожидает выплаты" на PENDING_PAYMENT транзакции', async ({
    asAdmin,
  }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_PAYMENT_SENIOR])
    await asAdmin.goto('/finance')
    await expect(asAdmin.getByText(assertInCatalog(uk, 'Очікує виплати')).first()).toBeVisible()
  })

  test('SENIOR: не видит кнопку Выплатить при наличии только PENDING_PAYMENT транзакций', async ({
    asSenior,
  }) => {
    const myPendingPayment = { ...TX_PENDING_PAYMENT_SENIOR, senderId: USERS.senior.id }
    await mockTransactions(asSenior, [myPendingPayment])
    await asSenior.goto('/finance')
    await expect(asSenior.getByRole('button', { name: /Выплатить \(/i })).not.toBeVisible()
  })

  test('SENIOR: batch-кнопка «Выплатить (N)» удалена даже при mix VALIDATED + PENDING_PAYMENT', async ({
    asSenior,
  }) => {
    // Regression: после task-payout-auto-on-validate batch-flow убран.
    // Inline «Оплатить» теперь живёт на PAYOUT row — покрыто в
    // finance-senior-payment-flow.spec.ts.
    const myValidated = { ...TX_VALIDATED_SENIOR, senderId: USERS.senior.id }
    const myPendingPayment = { ...TX_PENDING_PAYMENT_SENIOR, senderId: USERS.senior.id }
    await mockTransactions(asSenior, [myValidated, myPendingPayment])
    await asSenior.goto('/finance')
    await expect(asSenior.getByRole('button', { name: /Выплатить \(/i })).not.toBeVisible()
    await expect(asSenior.getByTestId('header-payout-button')).not.toBeVisible()
  })

  test('ADMIN: видит PENDING_PAYMENT статус без кнопки «Проверить»', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_PAYMENT_SENIOR])
    await asAdmin.goto('/finance')
    await expect(asAdmin.getByText(assertInCatalog(uk, 'Очікує виплати')).first()).toBeVisible()
    // Нет кнопки "Проверить" для PENDING_PAYMENT статуса (menu open, so the absence is real)
    await openRowMenu(asAdmin, 'tx-pending-payment-senior')
    await expect(asAdmin.getByTestId('tx-row-validate-tx-pending-payment-senior')).toHaveCount(0)
  })

  test('ADMIN: может редактировать PENDING_PAYMENT транзакцию', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [TX_PENDING_PAYMENT_SENIOR])
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-pending-payment-senior')
    await expect(asAdmin.getByTestId('tx-row-admin-edit-tx-pending-payment-senior')).toBeVisible()
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// 7b. ADMIN EDIT — сумма оплаченной зарплаты (task-paid-salary-amount-edit)
// ═══════════════════════════════════════════════════════════════════════════════

// The owner's screenshot: «Редактировать транзакцию», Зарплата 48 867 UAH,
// месяц 2026-08. Owed 1180 USD, paid 48 675 UAH ⇒ recorded rate 41.25.
const TX_SALARY_PAID: object = {
  ...TX_SALARY_PENDING,
  id: 'tx-salary-paid',
  status: 'PAID',
  amount: '48675.000000',
  currency: 'UAH',
  originalAmount: '1180.000000',
  originalCurrency: 'USD',
  exchangeRate: '41.25000000',
  settledAmount: null,
  salaryMonth: '2026-08',
}

test.describe('Finance — правка суммы оплаченной зарплаты (ADMIN)', () => {
  test('ADMIN: сумма открыта, предпросмотр пересчитывает зарплату по курсу и предупреждает о перевыпуске счёта', async ({
    asAdmin,
  }) => {
    await mockTransactions(asAdmin, [TX_SALARY_PAID])
    await asAdmin.route(new RegExp(`${API_RE}/transactions/tx-salary-paid/edit-preview`), (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          editable: true,
          blockedReason: null,
          plan: {
            sourceId: '66666666-0000-4000-8f00-000000000001',
            sourceAmountChanged: true,
            oldSourceAmount: 48675,
            newSourceAmount: 48867,
            sourceCurrency: 'UAH',
            derivatives: [],
            sourceWarnings: [],
            sourcePaymentFact: {
              originalCurrency: 'USD',
              exchangeRate: '41.25000000',
              oldOriginalAmount: 1180,
              newOriginalAmount: 1184.654545,
              recomputed: true,
            },
          },
          version: 'src:tx-salary-paid:v1',
        }),
      }),
    )

    const uk = await loadMessages('uk')
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-salary-paid')
    await asAdmin.getByTestId('tx-row-admin-edit-tx-salary-paid').click()
    const dialog = asAdmin.getByRole('dialog')
    await expect(dialog).toBeVisible()

    const amount = dialog.getByTestId('amount-currency-amount-input')
    await expect(amount).toBeEnabled()
    await expect(dialog.getByTestId('admin-edit-locked-amount-note')).toHaveCount(0)

    await amount.fill('48867')
    await expect(dialog.getByTestId('cascade-salary-obligation')).toContainText(/41[.,]25/)
    await expect(dialog.getByTestId('cascade-salary-invoice-reissue')).toBeVisible()

    const saved = asAdmin.waitForRequest(
      (req) =>
        req.method() === 'PATCH' && /\/transactions\/tx-salary-paid\/admin-edit/.test(req.url()),
    )
    await expect(dialog.getByTestId('admin-edit-save')).toBeEnabled()
    await dialog.getByTestId('admin-edit-save').click()
    await asAdmin.getByTestId('edit-confirm-money-save').click()
    const body = (await saved).postDataJSON() as {
      amount: number
      currency: string
      cascadeVersion?: string
    }
    expect(body.amount).toBe(48867)
    expect(body.currency).toBe('UAH')
    expect(body.cascadeVersion).toBe('src:tx-salary-paid:v1')
  })

  test('ADMIN: у оплаченной строки с зафиксированным курсом (не зарплата) сумма заблокирована сразу', async ({
    asAdmin,
  }) => {
    const uk = await loadMessages('uk')
    await mockTransactions(asAdmin, [
      { ...TX_SALARY_PAID, id: 'tx-senior-converted', type: 'SENIOR_INCOME', salaryMonth: null },
    ])
    await asAdmin.goto('/finance')
    await openRowMenu(asAdmin, 'tx-senior-converted')
    await asAdmin.getByTestId('tx-row-admin-edit-tx-senior-converted').click()
    const dialog = asAdmin.getByRole('dialog')
    await expect(dialog.getByTestId('amount-currency-amount-input')).toBeDisabled()
    await expect(dialog.getByTestId('admin-edit-locked-amount-note')).toBeVisible()
  })
})
