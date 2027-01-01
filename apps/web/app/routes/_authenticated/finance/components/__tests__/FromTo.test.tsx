/**
 * FromTo.test.tsx — pins every arm of the sender -> receiver cell that was
 * lifted out of TransactionRow.tsx into transaction-row/FromTo.tsx.
 *
 * Expected values are hand-written literals (never derived from the component):
 * which side is a clickable profile link vs. a plain alias, and which fallback
 * label each transaction type uses when the backend sends none.
 */
import { describe, expect, it, vi, beforeAll } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeAll(async () => {
  await loadCatalog('uk')
})

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    params,
    ...props
  }: { children: React.ReactNode; to: string; params: unknown } & Record<string, unknown>) => (
    <a data-to={to} data-params={JSON.stringify(params)} {...props}>
      {children}
    </a>
  ),
}))

import { FromTo, Party } from '../transaction-row/FromTo'
import { txParties } from '../transaction-row/tx-parties'

const S_ID = '11111111-1111-4111-8111-111111111111'
const R_ID = '22222222-2222-4222-8222-222222222222'

function makeTx(overrides: Partial<TransactionDto>): TransactionDto {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    type: 'SALARY',
    status: 'PAID',
    amount: '1',
    currency: 'USD',
    senderId: null,
    senderLabel: null,
    senderName: null,
    receiverId: null,
    receiverLabel: null,
    receiverName: null,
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
    recipientId: null,
    createdBy: S_ID,
    createdAt: '2026-07-01T10:00:00.000Z',
    updatedAt: '2026-07-01T10:00:00.000Z',
    ...overrides,
  }
}

type Side = { text: string; link: 'user' | null }

function renderSides(tx: TransactionDto): Side[] | 'dash-only' {
  const { container } = render(<FromTo tx={tx} />, { wrapper: I18nTestProvider })
  // Positional (sender vs receiver) structure is the contract here; the two
  // sides can carry identical text («Не вказано»), so text queries cannot tell them apart.
  // eslint-disable-next-line testing-library/no-node-access
  const root = container.firstElementChild as HTMLElement
  if (root.tagName === 'SPAN') return 'dash-only'
  // eslint-disable-next-line testing-library/no-node-access
  const parts = Array.from(root.querySelectorAll('a, svg, span'))
  expect(parts).toHaveLength(3) // sender, arrow, receiver
  const [left, , right] = parts as [Element, Element, Element]
  return [left, right].map((el) => ({
    text: el.textContent ?? '',
    link: el.tagName === 'A' ? 'user' : null,
  }))
}

const FULL = {
  senderId: S_ID,
  senderName: 'Sender N',
  senderLabel: 'Sender L',
  receiverId: R_ID,
  receiverName: 'Recv N',
  receiverLabel: 'Recv L',
}

const U = (text: string): Side => ({ text, link: 'user' })
const A = (text: string): Side => ({ text, link: null })

describe('FromTo — fully populated row', () => {
  const cases: Array<[TransactionDto['type'], Side, Side]> = [
    ['ADMIN_INCOME', A('Sender L'), U('Recv N')],
    ['SENIOR_INCOME', A('Sender L'), U('Recv N')],
    ['EXPENSE', U('Sender N'), A('Recv L')],
    ['SALARY', U('Sender N'), U('Recv N')],
    ['ADMIN_TRANSFER', U('Sender N'), U('Recv N')],
    ['PAYOUT', U('Sender N'), A('Recv L')],
    ['PAYOUT_ADMIN', U('Sender N'), U('Recv N')],
    ['PAYOUT_CONFIRMED', U('Sender N'), U('Recv N')],
    ['SENIOR_PENDING_PAYOUT', A('Sender L'), U('Recv N')],
    ['DROP_PENDING_PAYOUT', A('Sender L'), U('Recv N')],
    ['MANAGER_PAYOUT', A('Sender L'), U('Recv N')],
    ['DROP_INCOME', U('Sender N'), U('Recv N')],
    ['PAYOUT_DROP', U('Sender N'), U('Recv N')],
    ['COMPANY_DEPOSIT', U('Sender N'), A('Recv L')],
    ['DIVIDEND_TO_ADMIN', A('Sender L'), U('Recv N')],
  ]
  it.each(cases)('%s', (type, left, right) => {
    expect(renderSides(makeTx({ type, ...FULL }))).toEqual([left, right])
  })
})

describe('FromTo — empty row (fallback labels)', () => {
  const D = 'Не вказано'
  const BRAND = 'CheekyCheeseIT'
  const COMPANY = 'Рахунок компанії'
  const cases: Array<[TransactionDto['type'], string, string]> = [
    ['ADMIN_INCOME', D, D],
    ['SENIOR_INCOME', D, D],
    ['EXPENSE', D, D],
    ['SALARY', BRAND, D],
    ['ADMIN_TRANSFER', D, D],
    ['PAYOUT', D, BRAND],
    ['PAYOUT_ADMIN', D, D],
    ['PAYOUT_CONFIRMED', D, D],
    ['SENIOR_PENDING_PAYOUT', BRAND, D],
    ['DROP_PENDING_PAYOUT', BRAND, D],
    ['MANAGER_PAYOUT', BRAND, D],
    ['DROP_INCOME', D, D],
    ['PAYOUT_DROP', BRAND, D],
    ['COMPANY_DEPOSIT', D, COMPANY],
    ['DIVIDEND_TO_ADMIN', COMPANY, D],
  ]
  it.each(cases)('%s', (type, left, right) => {
    expect(renderSides(makeTx({ type }))).toEqual([A(left), A(right)])
  })

  it('ADMIN_INCOME / SENIOR_INCOME fall back to the project name when senderLabel is absent', () => {
    for (const type of ['ADMIN_INCOME', 'SENIOR_INCOME'] as const) {
      const sides = renderSides(makeTx({ type, projectName: 'Acme' }))
      expect(sides).toEqual([A('Acme'), A('Не вказано')])
    }
  })

  it('ADMIN_INCOME prefers senderLabel over the project name', () => {
    expect(
      renderSides(makeTx({ type: 'ADMIN_INCOME', senderLabel: 'Client', projectName: 'Acme' })),
    ).toEqual([A('Client'), A('Не вказано')])
  })

  it('a placeholder type renders a lone dash, no arrow', () => {
    expect(renderSides(makeTx({ type: 'TOV_INCOME' }))).toBe('dash-only')
  })
})

describe('FromTo — company code localization', () => {
  it('maps the raw COMPANY code to the localized alias on both sides', () => {
    expect(
      renderSides(
        makeTx({ type: 'ADMIN_TRANSFER', senderLabel: 'COMPANY', receiverLabel: 'COMPANY' }),
      ),
    ).toEqual([A('Рахунок компанії'), A('Рахунок компанії')])
  })
})

// S2 company-account removal: a new PAYOUT_CONFIRMED credit has no senderId and
// a `PAYOUT_METHOD:<method>` marker as senderLabel; it must read as a localized
// non-clickable label, never the raw marker.
describe('FromTo — PAYOUT_CONFIRMED method marker', () => {
  const cases: Array<[string, string]> = [
    ['PAYOUT_METHOD:CRYPTO', 'Виплата в USDT'],
    ['PAYOUT_METHOD:ADMIN_USDT', 'Виплата в USDT (підтверджено вручну)'],
    ['PAYOUT_METHOD:CASH', 'Виплата готівкою'],
    ['PAYOUT_METHOD:SOMETHING_ELSE', 'Виплата'],
  ]
  it.each(cases)('%s renders as a plain sender label', (senderLabel, expected) => {
    expect(
      renderSides(
        makeTx({ type: 'PAYOUT_CONFIRMED', senderLabel, receiverId: R_ID, receiverName: 'Recv N' }),
      ),
    ).toEqual([A(expected), U('Recv N')])
  })

  // Task criterion 14: next to the receiver the long label had ~100 px and took four lines. jsdom
  // has no layout, so the classes that give it its own line are pinned here.
  it.each(['PAYOUT_CONFIRMED', 'PAYOUT_ADMIN'] as const)(
    '%s: the long label can take its own line, the arrow stays with the receiver',
    (type) => {
      render(
        <FromTo
          tx={makeTx({
            type,
            senderLabel: 'PAYOUT_METHOD:ADMIN_USDT',
            receiverId: R_ID,
            receiverName: 'Recv N',
          })}
        />,
        { wrapper: I18nTestProvider },
      )
      const label = screen.getByText('Виплата в USDT (підтверджено вручну)')
      const receiver = screen.getByText('Recv N')
      /* eslint-disable testing-library/no-node-access */
      expect(label.parentElement).toHaveClass('flex', 'flex-wrap', 'gap-x-1.5', 'min-w-0')
      expect(receiver.parentElement).toHaveClass('flex', 'items-center', 'gap-1.5', 'min-w-0')
      expect(receiver.previousElementSibling?.tagName).toBe('svg')
      expect(receiver.parentElement?.parentElement).toBe(label.parentElement)
      /* eslint-enable testing-library/no-node-access */
    },
  )

  it('the parties of another type stay on one line', () => {
    render(<FromTo tx={makeTx({ type: 'EXPENSE', receiverLabel: 'Shop' })} />, {
      wrapper: I18nTestProvider,
    })
    // eslint-disable-next-line testing-library/no-node-access
    expect(screen.getByText('Shop').parentElement).not.toHaveClass('flex-wrap')
    // eslint-disable-next-line testing-library/no-node-access
    expect(screen.getByText('Shop').parentElement).toContainElement(screen.getByText('Не вказано'))
  })

  it('PAYOUT_ADMIN shares the marker mapping', () => {
    expect(
      renderSides(makeTx({ type: 'PAYOUT_ADMIN', senderLabel: 'PAYOUT_METHOD:CASH' })),
    ).toEqual([A('Виплата готівкою'), A('Не вказано')])
  })

  it('a historical row with a senderId still renders the user party', () => {
    expect(
      renderSides(
        makeTx({
          type: 'PAYOUT_CONFIRMED',
          senderId: S_ID,
          senderName: 'Sender N',
          senderLabel: 'PAYOUT_METHOD:CASH',
          receiverId: R_ID,
          receiverName: 'Recv N',
        }),
      ),
    ).toEqual([U('Sender N'), U('Recv N')])
  })

  it('a historical row with a senderId but no name keeps the raw label', () => {
    expect(
      renderSides(
        makeTx({ type: 'PAYOUT_CONFIRMED', senderId: S_ID, senderLabel: 'PAYOUT_METHOD:CASH' }),
      ),
    ).toEqual([A('PAYOUT_METHOD:CASH'), A('Не вказано')])
  })

  it('a label without the marker prefix passes through unchanged', () => {
    expect(renderSides(makeTx({ type: 'PAYOUT_CONFIRMED', senderLabel: 'Old label' }))).toEqual([
      A('Old label'),
      A('Не вказано'),
    ])
  })
})

describe('Party', () => {
  function renderParty(props: React.ComponentProps<typeof Party>) {
    const onParentClick = vi.fn()
    const { container } = render(
      <div onClick={onParentClick}>
        <Party {...props} />
      </div>,
      { wrapper: I18nTestProvider },
    )
    // Party has no role/text unique to it (label varies per case) — take the node positionally.
    // eslint-disable-next-line testing-library/no-node-access
    const el = container.firstElementChild!.firstElementChild as HTMLElement
    return { el, onParentClick }
  }

  it('user with id + name links to the profile route with the id param', () => {
    const { el } = renderParty({ id: S_ID, name: 'N', label: 'L', type: 'user' })
    expect(el.tagName).toBe('A')
    expect(el.getAttribute('data-to')).toBe('/profile/$userId')
    expect(el.getAttribute('data-params')).toBe(JSON.stringify({ userId: S_ID }))
    expect(el.textContent).toBe('N')
    expect(el.getAttribute('title')).toBe('N')
  })

  it('project with id + name links to the project route with the id param', () => {
    const { el } = renderParty({ id: S_ID, name: 'Proj', label: null, type: 'project' })
    expect(el.tagName).toBe('A')
    expect(el.getAttribute('data-to')).toBe('/projects/$projectId')
    expect(el.getAttribute('data-params')).toBe(JSON.stringify({ projectId: S_ID }))
  })

  it('clicking a link does not bubble to the row', () => {
    for (const type of ['user', 'project'] as const) {
      const { el, onParentClick } = renderParty({ id: S_ID, name: 'N', label: null, type })
      el.click()
      expect(onParentClick).not.toHaveBeenCalled()
    }
  })

  it('id without a name is a plain alias showing the label', () => {
    const { el } = renderParty({ id: S_ID, name: null, label: 'L', type: 'user' })
    expect(el.tagName).toBe('SPAN')
    expect(el.textContent).toBe('L')
    expect(el.getAttribute('title')).toBe('L')
  })

  it('name without an id is a plain alias showing the name', () => {
    const { el } = renderParty({ id: null, name: 'N', label: 'L', type: 'user' })
    expect(el.tagName).toBe('SPAN')
    expect(el.textContent).toBe('N')
  })

  it('nothing at all says so', () => {
    const { el } = renderParty({ id: null, name: null, label: null, type: 'user' })
    expect(el.tagName).toBe('SPAN')
    expect(el.textContent).toBe('Не вказано')
  })
})

describe('FromTo: the kinds that carry a long method label put the receiver on its own line', () => {
  it.each([
    ['PAYOUT_CONFIRMED', true],
    ['PAYOUT_ADMIN', true],
    ['SALARY', false],
  ] as const)('%s: %s', (type, wraps) => {
    const { container } = render(<FromTo tx={makeTx({ type, ...FULL })} />, {
      wrapper: I18nTestProvider,
    })
    // eslint-disable-next-line testing-library/no-node-access
    expect(container.firstElementChild!.classList.contains('flex-wrap')).toBe(wraps)
  })
  it('a kind no flow books has no parties', () => {
    expect(txParties(makeTx({ type: 'TOV_INCOME', ...FULL }), 'Рахунок')).toBeNull()
  })
})
