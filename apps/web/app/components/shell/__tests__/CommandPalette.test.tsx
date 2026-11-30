import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { msg } from '@lingui/core/macro'
import { ROLES, type SessionUser } from '@crm/shared'
import { i18n } from '@/lib/i18n'
import { loadCatalog } from '@/test/i18n'
import { navItemsFor } from '@/lib/nav-model'
import {
  IS_APPLE,
  SINGLE_KEY_STORAGE_KEY,
  usePageActions,
  useSingleKeyShortcutsEnabled,
} from '@/lib/shortcuts'
import { CommandPalette } from '../CommandPalette'
import { ShortcutsSheet } from '../ShortcutsSheet'
import { installMatchMedia, renderInRouter, testUser } from './shell-test-utils'

let teamless = false
vi.mock('@/hooks/use-active-team', () => ({
  useActiveTeam: () => ({ team: null, isTeamless: teamless, isLoading: false }),
}))
vi.mock('@/hooks/use-pending-items', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-pending-items')>()),
  usePendingItems: () => ({ mine: [] }),
}))

const PATHS = ['/', '/finance', '/users', '/stats', '/admin', '/pending', '/profile', '/vacancies']

function PageWithAction({ onCreate }: { onCreate: () => void }) {
  usePageActions([{ id: 'new-txn', label: msg`Нова транзакція`, group: 'page', run: onCreate }])
  return <input aria-label="Нотатка" />
}

function renderPalette(user: SessionUser, page?: (path: string) => React.ReactNode) {
  installMatchMedia(1440)
  return renderInRouter(
    (outlet) => (
      <>
        <CommandPalette user={user} />
        <ShortcutsSheet user={user} />
        {outlet}
      </>
    ),
    { paths: PATHS, entries: ['/finance'], page: page ?? (() => <input aria-label="Нотатка" />) },
  )
}

function pressMod(target: Element, key: string) {
  fireEvent.keyDown(target, { key, ...(IS_APPLE ? { metaKey: true } : { ctrlKey: true }) })
}

/** Waits for the route to render (the palette mounts with it), then presses Cmd+K. */
async function openPalette() {
  await screen.findByRole('textbox', { name: 'Нотатка' })
  pressMod(document.body, 'k')
  return screen.findByRole('dialog', { name: 'Палітра команд' })
}

beforeAll(async () => {
  await loadCatalog('uk')
})

beforeEach(() => {
  teamless = false
  // The switch is module state: reset it, then clear storage.
  const { result, unmount } = renderHook(() => useSingleKeyShortcutsEnabled())
  act(() => result.current[1](true))
  unmount()
  localStorage.removeItem(SINGLE_KEY_STORAGE_KEY)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('CommandPalette', () => {
  it('mod shortcuts fire inside inputs: Cmd+K in an input opens the palette', async () => {
    renderPalette(testUser)
    const input = await screen.findByRole('textbox', { name: 'Нотатка' })
    input.focus()
    pressMod(input, 'k')
    expect(await screen.findByRole('dialog', { name: 'Палітра команд' })).toBeInTheDocument()
  })

  for (const role of ROLES) {
    for (const isTeamless of [false, true]) {
      it(`palette lists exactly the nav routes for the role (${role}, teamless=${isTeamless})`, async () => {
        teamless = isTeamless
        renderPalette({ ...testUser, role })
        await screen.findByRole('textbox', { name: 'Нотатка' })
        pressMod(document.body, 'k')
        const dialog = await screen.findByRole('dialog', { name: 'Палітра команд' })
        const group = within(dialog).getByRole('group', { name: 'Перейти' })
        const names = within(group)
          .getAllByRole('option')
          .map((o) => o.getAttribute('data-label'))
        const expected = navItemsFor(role, { isTeamless }).map((item) => i18n._(item.label))
        expect(names).toEqual(expected)
      })
    }
  }

  it('JUNIOR never sees /users', async () => {
    renderPalette({ ...testUser, role: 'JUNIOR' })
    const dialog = await openPalette()
    expect(within(dialog).queryByRole('option', { name: /Користувачі/ })).toBeNull()
  })

  it('lists the page actions a screen registered under «Дії» and runs one on Enter', async () => {
    const onCreate = vi.fn()
    renderPalette(testUser, () => <PageWithAction onCreate={onCreate} />)
    const dialog = await openPalette()
    const actions = within(dialog).getByRole('group', { name: 'Дії' })
    fireEvent.click(within(actions).getByRole('option', { name: /Нова транзакція/ }))
    expect(onCreate).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: 'Палітра команд' })).toBeNull()
  })

  it('filters to matching rows and shows the way out when nothing matches', async () => {
    renderPalette(testUser)
    const dialog = await openPalette()
    const query = within(dialog).getByRole('combobox')
    fireEvent.change(query, { target: { value: 'фін' } })
    expect(
      within(dialog)
        .getAllByRole('option')
        .map((o) => o.getAttribute('data-label')),
    ).toEqual(['Фінанси'])
    fireEvent.change(query, { target: { value: 'квартальний звіт' } })
    expect(within(dialog).queryAllByRole('option')).toEqual([])
    expect(
      within(dialog).getByText('За запитом «квартальний звіт» нічого не знайдено'),
    ).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Очистити запит' }))
    expect(query).toHaveValue('')
    expect(query).toHaveFocus()
  })

  it('selecting a destination navigates there', async () => {
    const { router } = renderPalette(testUser)
    const dialog = await openPalette()
    fireEvent.click(within(dialog).getByRole('option', { name: /Статистика/ }))
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/stats'))
  })

  it('the G chord navigates only to a destination the role may open', async () => {
    const { router } = renderPalette({ ...testUser, role: 'JUNIOR' })
    await screen.findByRole('textbox', { name: 'Нотатка' })
    fireEvent.keyDown(document.body, { key: 'g' })
    fireEvent.keyDown(document.body, { key: 'u' })
    expect(router.state.location.pathname).toBe('/finance')

    fireEvent.keyDown(document.body, { key: 'g' })
    fireEvent.keyDown(document.body, { key: 'h' })
    expect(router.state.location.pathname).toBe('/finance')
  })
})

describe('L-c: a mod shortcut never stacks a second dialog', () => {
  it('Cmd+K does not open the palette over the open sheet', async () => {
    renderPalette(testUser)
    await screen.findByRole('textbox', { name: 'Нотатка' })
    pressMod(document.body, '/')
    await screen.findByRole('dialog', { name: 'Клавіатурні скорочення' })
    pressMod(document.body, 'k')
    expect(screen.queryByRole('dialog', { name: 'Палітра команд' })).toBeNull()
  })

  it('Cmd+/ does not open the sheet over the palette; Cmd+K still closes the palette', async () => {
    renderPalette(testUser)
    const dialog = await openPalette()
    pressMod(dialog, '/')
    expect(screen.queryByRole('dialog', { name: 'Клавіатурні скорочення' })).toBeNull()
    pressMod(dialog, 'k')
    await vi.waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Палітра команд' })).toBeNull(),
    )
  })
})

describe('ShortcutsSheet', () => {
  it('`?` opens the sheet with the single-key switch', async () => {
    renderPalette(testUser)
    await screen.findByRole('textbox', { name: 'Нотатка' })
    fireEvent.keyDown(document.body, { key: '?', shiftKey: true })
    const sheet = await screen.findByRole('dialog', { name: 'Клавіатурні скорочення' })
    expect(within(sheet).getByRole('switch', { name: 'Односимвольні скорочення' })).toBeChecked()
  })

  it('`?` never fires from a text field', async () => {
    renderPalette(testUser)
    const input = await screen.findByRole('textbox', { name: 'Нотатка' })
    fireEvent.keyDown(input, { key: '?', shiftKey: true })
    expect(screen.queryByRole('dialog', { name: 'Клавіатурні скорочення' })).toBeNull()
  })

  it('with the switch off `?` does nothing and Cmd+/ still opens the sheet', async () => {
    renderPalette(testUser)
    await screen.findByRole('textbox', { name: 'Нотатка' })
    pressMod(document.body, '/')
    const sheet = await screen.findByRole('dialog', { name: 'Клавіатурні скорочення' })
    fireEvent.click(within(sheet).getByRole('switch', { name: 'Односимвольні скорочення' }))
    expect(localStorage.getItem(SINGLE_KEY_STORAGE_KEY)).toBe('false')
    fireEvent.keyDown(sheet, { key: 'Escape' })
    await vi.waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Клавіатурні скорочення' })).toBeNull(),
    )

    fireEvent.keyDown(document.body, { key: '?', shiftKey: true })
    expect(screen.queryByRole('dialog', { name: 'Клавіатурні скорочення' })).toBeNull()
    pressMod(document.body, '/')
    expect(
      await screen.findByRole('dialog', { name: 'Клавіатурні скорочення' }),
    ).toBeInTheDocument()
  })

  it('lists only the chords to destinations the role may open (teamless SENIOR)', async () => {
    teamless = true
    renderPalette({ ...testUser, role: 'SENIOR' })
    await screen.findByRole('textbox', { name: 'Нотатка' })
    pressMod(document.body, '/')
    const sheet = await screen.findByRole('dialog', { name: 'Клавіатурні скорочення' })
    const go = within(sheet).getByRole('list', { name: 'Перехід' })
    const rows = within(go)
      .getAllByRole('listitem')
      .map((li) => li.getAttribute('data-label'))
    expect(rows).toEqual(['Фінанси', 'Дашборд'])
  })

  it('the palette footer opens the sheet', async () => {
    renderPalette(testUser)
    const dialog = await openPalette()
    act(() => {
      fireEvent.click(within(dialog).getByRole('button', { name: /усі скорочення/ }))
    })
    expect(
      await screen.findByRole('dialog', { name: 'Клавіатурні скорочення' }),
    ).toBeInTheDocument()
  })

  // shell-v2 §6 (QA-MED-1 #1547): the palette returns focus to whatever opened it.
  it('returns focus to the element focused before ⌘K when Esc closes the palette', async () => {
    renderPalette(testUser)
    const input = await screen.findByRole('textbox', { name: 'Нотатка' })
    input.focus()
    pressMod(input, 'k')
    await screen.findByRole('dialog', { name: 'Палітра команд' })
    expect(input).not.toHaveFocus()
    await userEvent.setup().keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Палітра команд' })).toBeNull())
    expect(input).toHaveFocus()
  })

  it('returns focus to the trigger button when the palette it opened closes', async () => {
    const user = userEvent.setup()
    renderPalette(testUser)
    const trigger = await screen.findByTestId('palette-trigger')
    trigger.focus()
    await user.keyboard('{Enter}')
    await screen.findByRole('dialog', { name: 'Палітра команд' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Палітра команд' })).toBeNull())
    expect(trigger).toHaveFocus()
  })
})
