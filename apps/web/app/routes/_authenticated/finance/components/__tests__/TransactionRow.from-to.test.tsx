/**
 * TransactionRow.from-to.test.tsx — fix/payout-drop-from-to.
 *
 * Guards the `FromTo` switch inside TransactionRow.tsx against the recurring
 * "new transaction type falls through to `default` and renders a bare «—»"
 * class of bug (already fixed once for DROP_PENDING_PAYOUT / DROP_INCOME).
 *
 * This file pins:
 *   - PAYOUT_DROP (settled drop-share, PAID) — company-funded (senderId=null,
 *     senderLabel='COMPANY') shows the localized company alias → the drop, NOT
 *     a bare «—».
 *   - PAYOUT_DROP — ADMIN_PERSONAL-funded (senderId/senderName = the paying
 *     admin) shows the admin AND the drop.
 *   - COMPANY_DEPOSIT and DIVIDEND_TO_ADMIN — the other two LIVE money types
 *     found missing a case during the same audit pass (both insert real rows
 *     via CompanyAccountService and are visible to ADMIN).
 *   - A representative "intentionally empty" placeholder type (TOV_INCOME —
 *     never emitted by any flow) still renders the dash, so the audit's
 *     exclusion list stays honest.
 */
import { describe, expect, it, vi, beforeAll, afterAll } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeAll(async () => {
  await loadCatalog('uk')
})

vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  m: new Proxy(
    {},
    {
      get:
        (_t, tag: string) =>
        ({ children, ...props }: Record<string, unknown>) => {
          const Tag = tag as keyof React.JSX.IntrinsicElements
          const { layout, initial, animate, exit, transition, ...rest } = props as Record<
            string,
            unknown
          >
          void layout
          void initial
          void animate
          void exit
          void transition
          return <Tag {...rest}>{children as React.ReactNode}</Tag>
        },
    },
  ),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) => (
    <a {...(props as Record<string, unknown>)}>{children}</a>
  ),
}))

import { TransactionRow } from '../TransactionRow'

const DROP_ID = '55555555-5555-4555-8555-555555555555'
const DROP_NAME = 'Дарина Дроп'
const ADMIN_ID = '66666666-6666-4666-8666-666666666666'
const ADMIN_NAME = 'Максим Ярёменко'
const TX_ID = '77777777-7777-4777-8777-777777777777'

function makeTx(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: TX_ID,
    type: 'PAYOUT_DROP',
    status: 'PAID',
    amount: '150',
    currency: 'USDT',
    senderId: null,
    senderLabel: 'COMPANY',
    senderName: null,
    receiverId: DROP_ID,
    receiverLabel: null,
    receiverName: DROP_NAME,
    projectId: null,
    projectName: null,
    payoutRequestId: null,
    seniorSharePercent: null,
    seniorSharePercentSource: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    txHash: null,
    txFromAddress: null,
    validatedBy: null,
    validatedAt: null,
    rejectionReason: null,
    notes: null,
    salaryMonth: null,
    txDate: null,
    recipientId: DROP_ID,
    createdBy: DROP_ID,
    createdAt: '2026-07-01T10:00:00.000Z',
    updatedAt: '2026-07-01T10:00:00.000Z',
    ...overrides,
  }
}

function renderRow(tx: TransactionDto, role = 'ADMIN') {
  return render(
    <table>
      <tbody>
        <TransactionRow tx={tx} role={role} rates={undefined} />
      </tbody>
    </table>,
    { wrapper: I18nTestProvider },
  )
}

describe('TransactionRow — FromTo (fix/payout-drop-from-to)', () => {
  it('PAYOUT_DROP (company-funded, PAID) shows «Рахунок компанії → drop», not a bare «—»', () => {
    renderRow(makeTx())

    // The literal 'COMPANY' backend marker is normalized to the localized alias.
    expect(screen.getByText('Рахунок компанії')).toBeInTheDocument()
    expect(screen.getByText(DROP_NAME)).toBeInTheDocument()
    expect(screen.queryByText('Не вказано')).not.toBeInTheDocument()
  })

  it('PAYOUT_DROP (ADMIN_PERSONAL-funded) shows the paying admin AND the drop', () => {
    renderRow(
      makeTx({
        senderId: ADMIN_ID,
        senderLabel: ADMIN_NAME,
        senderName: ADMIN_NAME,
      }),
    )

    expect(screen.getByText(ADMIN_NAME)).toBeInTheDocument()
    expect(screen.getByText(DROP_NAME)).toBeInTheDocument()
    expect(screen.queryByText('Не вказано')).not.toBeInTheDocument()
    // The admin sender renders as a clickable profile link (id + name present)
    // — Party() only emits <Link> when both id and name are truthy.
    expect(screen.getByText(ADMIN_NAME).tagName).toBe('A')
    expect(screen.getByText(DROP_NAME).tagName).toBe('A')
  })

  it('COMPANY_DEPOSIT shows the submitter → «Рахунок компанії», not a bare «—»', () => {
    renderRow(
      makeTx({
        type: 'COMPANY_DEPOSIT',
        senderId: DROP_ID,
        senderLabel: DROP_NAME,
        senderName: DROP_NAME,
        receiverId: null,
        receiverLabel: 'COMPANY',
        receiverName: null,
      }),
    )

    expect(screen.getByText(DROP_NAME)).toBeInTheDocument()
    expect(screen.getByText('Рахунок компанії')).toBeInTheDocument()
    expect(screen.queryByText('Не вказано')).not.toBeInTheDocument()
  })

  it('DIVIDEND_TO_ADMIN shows «Рахунок компанії» → the receiving admin, not a bare «—»', () => {
    renderRow(
      makeTx({
        type: 'DIVIDEND_TO_ADMIN',
        senderId: null,
        senderLabel: 'COMPANY',
        senderName: null,
        receiverId: ADMIN_ID,
        receiverLabel: null,
        receiverName: ADMIN_NAME,
      }),
    )

    expect(screen.getByText('Рахунок компанії')).toBeInTheDocument()
    expect(screen.getByText(ADMIN_NAME)).toBeInTheDocument()
    expect(screen.queryByText('Не вказано')).not.toBeInTheDocument()
  })

  it('company-funded SALARY and EXPENSE render the code as the localized alias, never raw «COMPANY»', () => {
    const salary = renderRow(
      makeTx({ type: 'SALARY', senderId: null, senderLabel: 'COMPANY', senderName: null }),
    )
    expect(screen.getByText('Рахунок компанії')).toBeInTheDocument()
    expect(screen.queryByText('COMPANY')).not.toBeInTheDocument()
    salary.unmount()

    renderRow(
      makeTx({
        type: 'EXPENSE',
        senderId: null,
        senderLabel: 'COMPANY',
        senderName: null,
        receiverId: null,
        receiverLabel: 'Hosting',
        receiverName: null,
      }),
    )
    expect(screen.getByText('Рахунок компанії')).toBeInTheDocument()
    expect(screen.getByText('Hosting')).toBeInTheDocument()
    expect(screen.queryByText('COMPANY')).not.toBeInTheDocument()
  })

  it('an EXPENSE category is free text — it is never rewritten, even if it equals the code', () => {
    renderRow(
      makeTx({
        type: 'EXPENSE',
        senderId: ADMIN_ID,
        senderLabel: null,
        senderName: ADMIN_NAME,
        receiverId: null,
        receiverLabel: 'COMPANY',
        receiverName: null,
      }),
    )
    expect(screen.getByText('COMPANY')).toBeInTheDocument()
    expect(screen.queryByText('Рахунок компанії')).not.toBeInTheDocument()
  })

  it('a genuinely unused placeholder type (TOV_INCOME) still renders the dash (regression guard)', () => {
    renderRow(
      makeTx({
        type: 'TOV_INCOME',
        senderId: null,
        senderLabel: null,
        senderName: null,
        receiverId: null,
        receiverLabel: null,
        receiverName: null,
      }),
    )

    expect(screen.getByText('Не вказано')).toBeInTheDocument()
  })
})

/**
 * task-counterparty-role-masking — frontend composition guard.
 *
 * The identity decision lives on the BACKEND (mapTx): a non-privileged viewer
 * (SENIOR/JUNIOR/DROP/HR) already receives senderLabel='CheekyCheeseIT',
 * senderId=null, senderName=null for an internal company counterparty — the
 * admin's identity never reaches the browser. These tests pin that the row
 * renders that already-masked DTO as the neutral brand (non-clickable, no admin
 * name, not a bare «—»), i.e. the clean back↔front composition holds without
 * re-implementing any masking in the component.
 */
describe('TransactionRow — FromTo masking composition (non-privileged DTO)', () => {
  it('masked company-funded PAYOUT_DROP renders «CheekyCheeseIT», not the admin, not «—»', () => {
    // Shape a DROP receives after backend masking of an admin-personal payout.
    renderRow(
      makeTx({
        senderId: null,
        senderLabel: 'CheekyCheeseIT',
        senderName: null,
      }),
      'DROP',
    )

    const brand = screen.getByText('CheekyCheeseIT')
    expect(brand).toBeInTheDocument()
    // Non-clickable: Party() emits a <span> (not <Link>) when id is null.
    expect(brand.tagName).toBe('SPAN')
    // The recipient (the drop themselves) is unaffected and still shown.
    expect(screen.getByText(DROP_NAME)).toBeInTheDocument()
    // No admin identity leaked into the render, and no bare dash.
    expect(screen.queryByText(ADMIN_NAME)).not.toBeInTheDocument()
    expect(screen.queryByText('Не вказано')).not.toBeInTheDocument()
  })

  it('displaySenderLabel passes «CheekyCheeseIT» through unchanged (only raw «COMPANY» maps to «Рахунок компанії»)', () => {
    // A privileged viewer would get raw 'COMPANY' → «Рахунок компанії» (covered
    // by the suite above); the non-privileged viewer already gets the final
    // brand, so «Рахунок компанії» must NOT appear for them.
    renderRow(
      makeTx({
        senderId: null,
        senderLabel: 'CheekyCheeseIT',
        senderName: null,
      }),
      'SENIOR',
    )

    expect(screen.getByText('CheekyCheeseIT')).toBeInTheDocument()
    expect(screen.queryByText('Рахунок компанії')).not.toBeInTheDocument()
  })
})

describe('TransactionRow — pending-payout sender label (SENIOR/DROP_PENDING_PAYOUT)', () => {
  const pendingBase = {
    status: 'PENDING_PAYMENT',
    senderId: null,
    senderName: null,
    receiverId: DROP_ID,
    receiverName: DROP_NAME,
    receiverLabel: null,
  } as const

  it.each(['SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT'] as const)(
    '%s with the COMPANY code renders «Рахунок компанії», not the brand, raw code or dash',
    (type) => {
      renderRow(makeTx({ ...pendingBase, type, senderLabel: 'COMPANY' }))
      expect(screen.getByText('Рахунок компанії')).toBeInTheDocument()
      expect(screen.queryByText('CheekyCheeseIT')).not.toBeInTheDocument()
      expect(screen.queryByText('COMPANY')).not.toBeInTheDocument()
      expect(screen.queryByText('Не вказано')).not.toBeInTheDocument()
    },
  )

  it.each(['SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT'] as const)(
    '%s with no senderLabel falls back to the «CheekyCheeseIT» brand (not a dash)',
    (type) => {
      renderRow(makeTx({ ...pendingBase, type, senderLabel: null }))
      expect(screen.getByText('CheekyCheeseIT')).toBeInTheDocument()
      expect(screen.queryByText('Не вказано')).not.toBeInTheDocument()
    },
  )

  it.each(['SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT'] as const)(
    '%s keeps an already-masked «CheekyCheeseIT» label as is',
    (type) => {
      renderRow(makeTx({ ...pendingBase, type, senderLabel: 'CheekyCheeseIT' }), 'SENIOR')
      expect(screen.getByText('CheekyCheeseIT')).toBeInTheDocument()
      expect(screen.queryByText('Рахунок компанії')).not.toBeInTheDocument()
    },
  )
})

describe('TransactionRow — company code in the English locale', () => {
  beforeAll(async () => {
    await loadCatalog('en')
  })
  afterAll(async () => {
    await loadCatalog('uk')
  })

  it('renders «Company account» for the COMPANY code (not the uk text, not raw)', () => {
    renderRow(makeTx({ type: 'DIVIDEND_TO_ADMIN', senderLabel: 'COMPANY' }))

    expect(screen.getByText('Company account')).toBeInTheDocument()
    expect(screen.queryByText('Рахунок компанії')).not.toBeInTheDocument()
    expect(screen.queryByText('COMPANY')).not.toBeInTheDocument()
  })
})

describe('TransactionRow — date column (mutation-gate coverage)', () => {
  it('prefers txDate over createdAt when both are set (renders the txDate day, not the createdAt day)', () => {
    renderRow(
      makeTx({
        txDate: '2026-01-15T00:00:00.000Z',
        createdAt: '2026-02-20T00:00:00.000Z',
      }),
    )
    // `formatTxOrCreated` (UTC 'short' style) — exact string so a mutation to the style
    // key AND to the `txDate ?? createdAt` fallback (which would render
    // "20.02.2026" instead) both fail.
    expect(screen.getByText('15.01.2026')).toBeInTheDocument()
    expect(screen.queryByText('20.02.2026')).not.toBeInTheDocument()
  })

  it('falls back to createdAt when txDate is null', () => {
    renderRow(makeTx({ txDate: null, createdAt: '2026-03-05T12:00:00.000Z' }))
    expect(screen.getByText('05.03.2026')).toBeInTheDocument()
  })
})

describe('TransactionRow — MANAGER parties cell (QA-LOW-3)', () => {
  // A MANAGER's income row: every party field stripped by the API, project kept.
  const stripped = makeTx({
    type: 'SENIOR_INCOME',
    senderLabel: null,
    receiverId: null,
    receiverName: null,
    recipientId: null,
    projectId: '88888888-8888-4888-8888-888888888888',
    projectName: 'Acme',
  })

  it('MANAGER: only the project link, no dangling arrow or dash', () => {
    const { container } = renderRow(stripped, 'MANAGER')
    expect(screen.getByText('Acme')).toBeInTheDocument()
    expect(screen.queryByText('Не вказано')).not.toBeInTheDocument()
    // eslint-disable-next-line testing-library/no-container, testing-library/no-node-access
    expect(container.querySelector('.lucide-arrow-right')).toBeNull()
  })

  it('ADMIN on the same row still gets the sender and receiver pair', () => {
    const { container } = renderRow(stripped, 'ADMIN')
    expect(screen.getByText('Не вказано')).toBeInTheDocument()
    // eslint-disable-next-line testing-library/no-container, testing-library/no-node-access
    expect(container.querySelector('.lucide-arrow-right')).not.toBeNull()
  })

  // PR #1601 QA-LOW-1: on ADMIN_INCOME the party pair carries the project for other roles, so the
  // link below is skipped for them; a MANAGER has no party pair, so the link is the only project cue.
  const adminIncome = { ...stripped, type: 'ADMIN_INCOME' as const }

  it('ADMIN: a non-ADMIN_INCOME row keeps the project link under the party pair', () => {
    const { container } = renderRow(stripped, 'ADMIN')
    // eslint-disable-next-line testing-library/no-container, testing-library/no-node-access
    expect(container.querySelector('a[to="/projects/$projectId"]')).toHaveTextContent('Acme')
  })

  it('MANAGER: no project link when the row has a project name but no project id', () => {
    const { container } = renderRow({ ...adminIncome, projectId: null }, 'MANAGER')
    // eslint-disable-next-line testing-library/no-container, testing-library/no-node-access
    expect(container.querySelector('a[to="/projects/$projectId"]')).toBeNull()
  })

  it('MANAGER: an ADMIN_INCOME row shows the project link', () => {
    const { container } = renderRow(adminIncome, 'MANAGER')
    // The mocked router Link renders a bare <a> carrying `to`, not `href`.
    // eslint-disable-next-line testing-library/no-container, testing-library/no-node-access
    expect(container.querySelector('a[to="/projects/$projectId"]')).toHaveTextContent('Acme')
  })

  it('ADMIN: an ADMIN_INCOME row still has no project link under the party pair', () => {
    const { container } = renderRow(adminIncome, 'ADMIN')
    // eslint-disable-next-line testing-library/no-container, testing-library/no-node-access
    expect(container.querySelector('a[to="/projects/$projectId"]')).toBeNull()
  })

  // Owner 2026-12-12 (task AC3): a PROJECT-scoped EXPENSE names its project under the pair. The
  // DTO already carries `projectName`; a MANAGER_SETTLEMENT manager is not on the DTO (follow-up).
  it('a PROJECT-scoped EXPENSE shows its project link under the pair', () => {
    const { container } = renderRow(
      makeTx({
        type: 'EXPENSE',
        senderId: ADMIN_ID,
        senderName: ADMIN_NAME,
        receiverId: null,
        receiverLabel: 'Hosting',
        receiverName: null,
        expenseScope: 'PROJECT',
        projectId: 'proj-1',
        projectName: 'Scoped Project',
      }),
    )
    // eslint-disable-next-line testing-library/no-container, testing-library/no-node-access
    expect(container.querySelector('a[to="/projects/$projectId"]')).toHaveTextContent(
      'Scoped Project',
    )
  })
})
