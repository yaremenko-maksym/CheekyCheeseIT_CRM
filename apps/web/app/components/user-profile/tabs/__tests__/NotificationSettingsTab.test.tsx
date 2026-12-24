/**
 * NotificationSettingsTab: one list for every width, with the rows, groups and switches of the
 * notification types. The query and the mutation have their own tests
 * (`use-notification-preferences.test.tsx`).
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { i18n } from '@lingui/core'
import {
  API_ERROR_MESSAGES,
  CONFIGURABLE_NOTIFICATION_TYPES,
  NOTIFICATION_TITLE_MESSAGES,
} from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { NotificationSettingsTab } from '../NotificationSettingsTab'

let viewerRole: string | null = 'SENIOR'
/** Backlog 205: under «увійти як» `/me` answers `impersonating: true`. */
let viewerImpersonating = false
vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user:
      viewerRole === null
        ? null
        : { id: 'viewer-1', role: viewerRole, impersonating: viewerImpersonating },
  }),
}))

const mutateMock = vi.fn()
let queryState: {
  data: { items: Array<{ type: string; emailEnabled: boolean; locked: boolean }> } | undefined
  isLoading: boolean
  isError: boolean
  refetch: () => void
}

vi.mock('@/hooks/use-notification-preferences', () => ({
  useNotificationPreferences: () => queryState,
  useUpdateNotificationPreference: () => ({ mutate: mutateMock }),
}))

const TEN_TYPES = [
  { type: 'TRANSACTION_ADDED', emailEnabled: true, locked: false },
  { type: 'TRANSACTION_STATUS_CHANGED', emailEnabled: true, locked: false },
  { type: 'TEAM_MEMBER_ADDED', emailEnabled: true, locked: false },
  { type: 'PROJECT_MEMBER_ADDED', emailEnabled: false, locked: false },
  { type: 'TEAM_NEW_MEMBER', emailEnabled: true, locked: false },
  { type: 'PROJECT_CONFIRM_REQUIRED', emailEnabled: true, locked: true },
  { type: 'SHARE_CONFIRM_REQUIRED', emailEnabled: true, locked: true },
  { type: 'DOCUMENT_SIGN_REQUIRED', emailEnabled: true, locked: true },
  { type: 'APPROVAL_CONFIRMED', emailEnabled: true, locked: false },
  { type: 'APPROVAL_REJECTED', emailEnabled: true, locked: false },
]

const refetchMock = vi.fn()

// COPY-H-1 (copy-review круг 1, PR #714): `rowTitle` now renders through
// `useLingui()` — every render in this file needs an activated catalog.
beforeEach(async () => {
  vi.clearAllMocks()
  viewerRole = 'SENIOR'
  viewerImpersonating = false
  queryState = {
    data: { items: TEN_TYPES },
    isLoading: false,
    isError: false,
    refetch: refetchMock,
  }
  await loadCatalog('uk')
})

const LOCKED =
  'Листи про запити на підтвердження та підпис вимкнути не можна, інакше процес зупиниться'
const show = () => render(<NotificationSettingsTab />, { wrapper: I18nTestProvider })
const row = (type: string) => screen.getByTestId(`notification-row-${type}`)
const switchOf = (type: string) => within(row(type)).getByRole('switch')
const withUnknown = () =>
  queryState.data!.items.concat({ type: 'FUTURE_TYPE_XYZ', emailEnabled: true, locked: false })

describe('NotificationSettingsTab: loading and error', () => {
  it('has one placeholder per type while loading', () => {
    queryState = { data: undefined, isLoading: true, isError: false, refetch: refetchMock }
    show()
    const loading = screen.getByTestId('notification-settings-loading')
    expect(within(loading).getAllByRole('listitem')).toHaveLength(
      CONFIGURABLE_NOTIFICATION_TYPES.length,
    )
    expect(screen.queryByTestId('notification-settings')).toBeNull()
  })

  it('an error offers «Повторити»', () => {
    queryState = { data: undefined, isLoading: false, isError: true, refetch: refetchMock }
    show()
    expect(screen.getByText('Не вдалося завантажити налаштування')).toBeInTheDocument()
    expect(screen.queryByTestId('notification-settings')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(refetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('NotificationSettingsTab: groups and titles', () => {
  it('every type once, under its group, with the title of the registry', () => {
    viewerRole = 'ADMIN'
    show()
    const groups = within(screen.getByTestId('notification-settings')).getAllByRole('region')
    expect(
      groups.map((group) => [
        within(group).getByRole('heading', { level: 2 }).textContent,
        within(group).getAllByRole('listitem').length,
      ]),
    ).toEqual([
      ['Потребують відповіді', 3],
      ['Гроші', 2],
      ['Команда та проєкти', 3],
      ['Ваші пропозиції', 2],
    ])
    expect(screen.getAllByRole('switch')).toHaveLength(TEN_TYPES.length)
    for (const { type } of TEN_TYPES) {
      const title =
        NOTIFICATION_TITLE_MESSAGES[type as keyof typeof NOTIFICATION_TITLE_MESSAGES].message!
      // No raw type to surface: it is a known one.
      expect(within(row(type)).getByText(title)).not.toHaveAttribute('title')
    }
  })

  // SR-M-3: HR proposes projects too, so HR gets these letters; nobody else does.
  it.each([
    ['ADMIN', true],
    ['HR', true],
    ['SENIOR', false],
    ['MANAGER', false],
    [null, false],
  ])('the group «Ваші пропозиції» for %s: %s', (role, there) => {
    viewerRole = role
    show()
    expect(screen.queryAllByTestId('notification-group-admin')).toHaveLength(there ? 1 : 0)
    expect(screen.queryAllByTestId('notification-row-APPROVAL_CONFIRMED')).toHaveLength(
      there ? 1 : 0,
    )
  })

  it('an unknown type is a plain row without a group, and says why it cannot be set', () => {
    queryState = { ...queryState, data: { items: withUnknown() } }
    show()
    expect(screen.queryByText('FUTURE_TYPE_XYZ')).toBeNull()
    const unknown = row('FUTURE_TYPE_XYZ')
    expect(within(unknown).getByText('Новий тип сповіщень')).toHaveAttribute(
      'title',
      'FUTURE_TYPE_XYZ',
    )
    expect(screen.getAllByRole('region')).toHaveLength(3)
    expect(switchOf('FUTURE_TYPE_XYZ')).toHaveAccessibleDescription(
      'Налаштування з’явиться після оновлення застосунку',
    )
    expect(switchOf('FUTURE_TYPE_XYZ')).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(switchOf('FUTURE_TYPE_XYZ'))
    expect(mutateMock).not.toHaveBeenCalled()
  })

  it('says once that in the app a notification always comes', () => {
    show()
    expect(
      screen.getByText('Оберіть, які листи отримувати. У застосунку сповіщення приходять завжди'),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('notification-settings-impersonating-banner')).toBeNull()
  })
})

describe('NotificationSettingsTab: the switches', () => {
  it.each([
    ['TRANSACTION_ADDED', 'true', false],
    ['PROJECT_MEMBER_ADDED', 'false', true],
  ])('%s: a press sends that type alone', (type, checked, next) => {
    show()
    const one = switchOf(type)
    expect(one).toBe(screen.getByTestId(`notification-switch-${type}`))
    expect(one).toHaveAttribute('aria-checked', checked)
    expect(one).toHaveAttribute('aria-disabled', 'false')
    expect(one).not.toHaveAttribute('aria-describedby')
    expect(one).not.toHaveClass('cursor-not-allowed')
    fireEvent.click(one)
    expect(mutateMock.mock.calls).toEqual([[{ type, emailEnabled: next }]])
  })

  it('its name leads with the channel', () => {
    show()
    expect(switchOf('TRANSACTION_ADDED')).toHaveAccessibleName('Листи: Вам додали транзакцію')
  })

  it('a locked one is on, takes no press, and the reason is said once for all three', () => {
    show()
    expect(
      within(screen.getByTestId('notification-group-action-required')).getAllByText(LOCKED),
    ).toHaveLength(1)
    expect(screen.getAllByText(LOCKED)).toHaveLength(1)
    for (const type of [
      'PROJECT_CONFIRM_REQUIRED',
      'SHARE_CONFIRM_REQUIRED',
      'DOCUMENT_SIGN_REQUIRED',
    ]) {
      const one = switchOf(type)
      expect(one).toHaveAttribute('aria-checked', 'true')
      expect(one).toHaveAttribute('aria-disabled', 'true')
      expect(one).toHaveClass('cursor-not-allowed')
      expect(one).toHaveAccessibleDescription(LOCKED)
      fireEvent.click(one)
    }
    expect(mutateMock).not.toHaveBeenCalled()
  })
})

describe('NotificationSettingsTab: under «увійти як» (backlog 205)', () => {
  it('shows everything, changes nothing, and one banner is the reason of every switch', () => {
    viewerImpersonating = true
    queryState = { ...queryState, data: { items: withUnknown() } }
    show()
    const reason = i18n._(API_ERROR_MESSAGES.NOTIFICATION_PREFERENCES_IMPERSONATION)
    expect(screen.getByTestId('notification-settings-impersonating-banner')).toHaveTextContent(
      reason,
    )
    expect(
      screen.getByText('Листи, які отримує співробітник. У застосунку сповіщення приходять завжди'),
    ).toBeInTheDocument()
    expect(screen.queryByText(LOCKED)).toBeNull()
    for (const one of screen.getAllByRole('switch')) {
      expect(one).toHaveAttribute('aria-disabled', 'true')
      expect(one).toHaveAccessibleDescription(reason)
      fireEvent.click(one)
    }
    expect(switchOf('PROJECT_MEMBER_ADDED')).toHaveAttribute('aria-checked', 'false')
    expect(mutateMock).not.toHaveBeenCalled()
  })
})
