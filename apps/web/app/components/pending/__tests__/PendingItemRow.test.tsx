/** One row of `/pending`: what each kind says and which decision it offers in which zone. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PendingItemOrUnknown } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { PendingItemRow, type PendingZone } from '../PendingItemRow'

const navigate = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))
const stub = vi.hoisted(
  () =>
    (testId: string) =>
    ({ onActed, onRejectStateChange, className: _, ...props }: Record<string, unknown>) => (
      <button
        data-testid={testId}
        onClick={onActed as () => void}
        onDoubleClick={() => (onRejectStateChange as (open: boolean) => void)(true)}
      >
        {JSON.stringify(props)}
      </button>
    ),
)
vi.mock('@/components/projects/ProjectApprovalActions', () => ({
  ProjectApprovalActions: stub('project-actions'),
}))
vi.mock('@/components/pending/SeniorShareApprovalActions', () => ({
  SeniorShareApprovalActions: stub('share-actions'),
}))
vi.mock('@/components/pending-share/cancel-pending-share', () => ({
  CancelPendingShareButton: stub('cancel-share'),
}))

const base = {
  subjectId: 'subj-1',
  createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
  link: '/projects/subj-1',
  proposedBy: 'Ihor Demo',
}
const PROJECT = {
  ...base,
  kind: 'PROJECT_APPROVAL',
  subjectType: 'PROJECT',
  approvalId: 'a1',
  titleKind: 'PROJECT_APPROVAL',
  titleParams: { projectName: 'Acme' },
  actions: ['approve', 'reject', 'open'],
  viewerSharePercent: 30,
  seniorName: null,
}
const SHARE = {
  ...base,
  kind: 'SHARE_APPROVAL',
  subjectType: 'PROJECT',
  approvalId: 'a2',
  titleKind: 'SHARE_PROJECT',
  titleParams: { projectName: 'Acme' },
  actions: ['approve', 'reject'],
  currentPercent: 26,
  pendingPercent: 31,
}
const CONTRACT = {
  ...base,
  kind: 'CONTRACT_TO_SIGN',
  subjectType: 'USER',
  titleKind: 'CONTRACT',
  titleParams: {},
  actions: ['open'],
  link: '/documents',
}
const UNKNOWN = {
  ...base,
  kind: 'UNKNOWN',
  subjectType: 'USER',
  actions: ['open'],
  proposedBy: undefined,
}

const onActed = vi.fn()
const onRejectStateChange = vi.fn()
function show(item: object, zone: PendingZone = 'mine') {
  render(
    <PendingItemRow
      item={item as PendingItemOrUnknown}
      zone={zone}
      onActed={onActed}
      onRejectStateChange={onRejectStateChange}
    />,
    { wrapper: I18nTestProvider },
  )
}
const meta = () => screen.getByTestId('pending-item-meta-subj-1')
const actions = () =>
  screen.queryAllByTestId(/^(project-actions|share-actions|cancel-share|pending-item-open-subj-1)$/)

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
})
afterEach(() => vi.unstubAllGlobals())

describe('a project that waits for an approval', () => {
  it('mine: who proposes it, when, the viewer share, and the decision', () => {
    show({ ...PROJECT, seniorName: 'Anna Kit' })
    expect(screen.getByText('Acme')).toBeVisible()
    const pieces = within(meta())
      .getAllByText(/./, { selector: 'span' })
      .map((el) => el.textContent)
    expect(pieces).toEqual([
      'Пропонує Ihor Demo',
      '3 дні тому',
      'Ваша частка: 30%',
      'Сеньйор: Anna Kit',
    ])
    expect(actions()).toHaveLength(1)
    expect(JSON.parse(screen.getByTestId('project-actions').textContent!)).toEqual({
      projectId: 'subj-1',
      companyName: 'Acme',
    })
  })

  it('passes the answer and the reject form on to the page', () => {
    show(PROJECT)
    fireEvent.click(screen.getByTestId('project-actions'))
    expect(onActed).toHaveBeenCalledTimes(1)
    fireEvent.doubleClick(screen.getByTestId('project-actions'))
    expect(onRejectStateChange).toHaveBeenCalledWith(true)
  })

  it('says that the proposer is unknown, and nothing about a senior it was not given', () => {
    show({ ...PROJECT, proposedBy: null })
    expect(meta()).toHaveTextContent(/^Пропонує Невідомо/)
    expect(meta()).not.toHaveTextContent('Сеньйор')
  })

  it('warns when the share of the viewer did not come, zero is a share', () => {
    show({ ...PROJECT, viewerSharePercent: null })
    expect(meta()).toHaveTextContent(
      'Вашої частки тут немає. Поки не підтверджуйте, запитайте адміністратора.',
    )
    document.body.replaceChildren()
    show({ ...PROJECT, viewerSharePercent: 0 })
    expect(meta()).toHaveTextContent('Ваша частка: 0%')
  })

  it('proposed by the viewer: whom it waits for, no share, and only a way to open it', () => {
    show({ ...PROJECT, waitingFor: ['Anna Kit', 'Dmytro Test'] }, 'proposedByMe')
    expect(meta()).toHaveTextContent(/^Чекаємо: Anna Kit, Dmytro Test3 дні тому$/)
    expect(actions().map((el) => el.textContent)).toEqual(['Відкрити'])
  })

  it.each([[[]], [undefined]])(
    'waiting for nobody known (%j) leaves the label out',
    (waitingFor) => {
      show({ ...PROJECT, waitingFor }, 'proposedByMe')
      expect(meta()).toHaveTextContent(/^3 дні тому$/)
    },
  )

  it.each([[['approve', 'open']], [['reject', 'open']]])('half a decision (%j) is none', (some) => {
    show({ ...PROJECT, actions: some })
    expect(actions().map((el) => el.textContent)).toEqual(['Відкрити'])
    expect(actions()[0]).toHaveClass('bg-secondary')
  })

  it('offers nothing the server does not', () => {
    show({ ...PROJECT, actions: ['cancel'] })
    expect(actions()).toEqual([])
  })
})

describe('a senior share that waits for an answer', () => {
  it('mine: the share before and after, and the decision for the project', () => {
    show({ ...SHARE, waitingFor: ['Anna Kit'] })
    expect(meta()).toHaveTextContent(/^Пропонує Ihor Demo3 дні тому/)
    expect(screen.getByTestId('pending-share-change-subj-1')).toHaveTextContent(
      /^ЧасткаБуло26%Стане31%$/,
    )
    expect(actions()).toHaveLength(1)
    expect(JSON.parse(screen.getByTestId('share-actions').textContent!)).toEqual({
      scope: 'project',
      id: 'subj-1',
      approvalId: SHARE.approvalId,
      percent: 31,
    })
    fireEvent.doubleClick(screen.getByTestId('share-actions'))
    expect(onRejectStateChange).toHaveBeenCalledWith(true)
  })

  it('a usual share is answered for the person', () => {
    show({ ...SHARE, subjectType: 'USER', titleKind: 'SHARE_BASE_MINE', titleParams: {} })
    expect(screen.getByText('Частка за замовчуванням')).toBeVisible()
    expect(screen.getByTestId('share-actions')).toHaveTextContent('"scope":"user"')
  })

  it('proposed by the viewer: whom it waits for and a way to take it back', () => {
    show({ ...SHARE, actions: ['cancel'], waitingFor: ['Anna Kit'] }, 'proposedByMe')
    expect(meta()).toHaveTextContent(/^Чекаємо: Anna Kit3 дні тому/)
    expect(JSON.parse(screen.getByTestId('cancel-share').textContent!)).toEqual({
      scope: 'project',
      id: 'subj-1',
      subject: 'Acme',
      currentPercent: 26,
      pendingPercent: 31,
    })
    fireEvent.click(screen.getByTestId('cancel-share'))
    expect(onActed).toHaveBeenCalledTimes(1)
  })

  it('names the person of a usual share once, in the title', () => {
    show(
      {
        ...SHARE,
        subjectType: 'USER',
        titleKind: 'SHARE_BASE_OTHER',
        titleParams: { seniorName: 'Anna Kit' },
        actions: ['cancel'],
        waitingFor: ['Anna Kit'],
      },
      'proposedByMe',
    )
    expect(screen.getByText('Частка за замовчуванням, Anna Kit')).toBeVisible()
    expect(JSON.parse(screen.getByTestId('cancel-share').textContent!)).toMatchObject({
      subject: 'Anna Kit',
    })
    expect(meta()).not.toHaveTextContent('Anna Kit')
  })

  it.each<[string[], PendingZone]>([
    [['approve', 'open'], 'mine'],
    [['reject', 'open'], 'mine'],
    [['cancel', 'open'], 'mine'],
    [['approve', 'reject', 'open'], 'proposedByMe'],
  ])('%j in the zone %s is only opened', (some, zone) => {
    show({ ...SHARE, actions: some }, zone)
    expect(actions().map((el) => el.textContent)).toEqual(['Відкрити'])
  })
})

describe('a contract and an unknown kind', () => {
  it('a contract says that it is ready to sign and opens as the main action', () => {
    show(CONTRACT)
    expect(screen.getByText('Ваш контракт')).toBeVisible()
    expect(screen.getByText('Готовий до підпису')).toBeVisible()
    expect(meta()).toHaveTextContent(/^3 дні тому$/)
    expect(screen.getByTestId('pending-item-open-subj-1')).toHaveClass('bg-primary')
  })

  it.each([
    ['a contract', CONTRACT],
    ['an unknown kind', UNKNOWN],
  ])('%s is never answered here, whatever actions it carries', (_what, row) => {
    const all = { ...row, actions: ['approve', 'reject', 'cancel', 'open'], waitingFor: ['Ihor'] }
    show(all)
    expect(actions().map((el) => el.textContent)).toEqual(['Відкрити'])
    cleanup()
    show(all, 'proposedByMe')
    expect(actions().map((el) => el.textContent)).toEqual(['Відкрити'])
    // Only the title of a usual share names the one who has to answer.
    expect(meta()).toHaveTextContent('Чекаємо: Ihor')
  })

  it('an unknown kind asks for a reload and guesses nothing', () => {
    show(UNKNOWN)
    expect(screen.getByText('Запит на дію')).toBeVisible()
    expect(meta()).toHaveTextContent(/^3 дні томуОновіть сторінку, щоб побачити подробиці\.$/)
    expect(screen.queryByText('Готовий до підпису')).toBeNull()
    expect(screen.getByTestId('pending-item-open-subj-1')).not.toHaveClass('bg-primary')
  })

  it('a known kind does not ask for a reload', () => {
    show(PROJECT)
    expect(meta()).not.toHaveTextContent('Оновіть сторінку')
  })

  it('shows a date it cannot read as it came', () => {
    show({ ...CONTRACT, createdAt: 'not a date' })
    expect(meta()).toHaveTextContent('not a date')
  })
})

describe('«Відкрити» and the focus', () => {
  it('goes to the link of the server', () => {
    show(CONTRACT)
    fireEvent.click(screen.getByTestId('pending-item-open-subj-1'))
    expect(navigate).toHaveBeenCalledWith({ to: '/documents' })
  })

  it('loads the page anew when the router refuses the link', () => {
    navigate.mockImplementationOnce(() => {
      throw new Error('no such route')
    })
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, assign })
    show(CONTRACT)
    fireEvent.click(screen.getByTestId('pending-item-open-subj-1'))
    expect(assign).toHaveBeenCalledWith('/documents')
  })

  it('can be focused by the page and stays out of the Tab order', () => {
    show(PROJECT)
    expect(screen.getByTestId('pending-item-row-PROJECT_APPROVAL-subj-1')).toHaveAttribute(
      'tabindex',
      '-1',
    )
  })
})

it('reads as English too', async () => {
  await loadCatalog('en')
  show({ ...SHARE, waitingFor: ['Anna Kit'] })
  expect(meta()).toHaveTextContent(/^Proposed by Ihor Demo3 days agoShareBefore26%After31%$/)
})
