import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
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
  useShortcuts,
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

describe('mutation coverage (#1547)', () => {
  const MOD_CAP = IS_APPLE ? '⌘' : 'Ctrl'
  const option = (dialog: HTMLElement, label: string) =>
    within(dialog)
      .getAllByRole('option')
      .find((o) => o.dataset['label'] === label)!
  // eslint-disable-next-line testing-library/no-node-access -- key caps are <kbd>, which have no role
  const caps = (el: Element) => [...el.querySelectorAll('kbd')].map((k) => k.textContent)

  it('every «G» chord goes to its destination', async () => {
    const { router } = renderPalette(testUser)
    await screen.findByRole('textbox', { name: 'Нотатка' })
    for (const [key, path] of [
      ['s', '/stats'],
      ['u', '/users'],
      ['v', '/vacancies'],
      ['h', '/'],
      ['f', '/finance'],
    ] as const) {
      fireEvent.keyDown(document.body, { key: 'g' })
      fireEvent.keyDown(document.body, { key })
      await vi.waitFor(() => expect(router.state.location.pathname).toBe(path))
    }
  })

  it('matches the trimmed query in any case and bolds the matched part', async () => {
    renderPalette(testUser)
    const dialog = await openPalette()
    const query = within(dialog).getByRole('combobox')
    expect(query).toHaveAttribute('placeholder', 'Пошук дії або розділу')
    fireEvent.change(query, { target: { value: ' ФІН ' } })
    const row = option(dialog, 'Фінанси')
    const bold = within(row).getByText('Фін')
    expect(bold).toHaveClass('font-semibold')
    // eslint-disable-next-line testing-library/no-node-access -- the label is split into text nodes around the bold match
    expect([...bold.parentElement!.childNodes].map((n) => n.textContent)).toEqual(['Фін', 'анси'])
    fireEvent.change(query, { target: { value: 'ін' } })
    const mid = within(option(dialog, 'Фінанси')).getByText('ін')
    // eslint-disable-next-line testing-library/no-node-access -- the label is split into text nodes around the bold match
    expect([...mid.parentElement!.childNodes].map((n) => n.textContent)).toEqual([
      'Ф',
      'ін',
      'анси',
    ])
  })

  it('an empty query bolds nothing', async () => {
    renderPalette(testUser)
    const dialog = await openPalette()
    // eslint-disable-next-line testing-library/no-node-access -- the bold match is a styled span with no role
    expect(dialog.querySelectorAll('.font-semibold.text-foreground')).toHaveLength(0)
  })

  it('a destination row shows its chord, a row without one shows no caps', async () => {
    renderPalette(testUser)
    const dialog = await openPalette()
    const finance = option(dialog, 'Фінанси')
    expect(caps(finance)).toEqual(['G', 'F'])
    expect(within(finance).getByText('потім')).toBeInTheDocument()
    expect(caps(option(dialog, 'Адмін'))).toEqual([])
  })

  it('reopening starts with an empty query', async () => {
    renderPalette(testUser)
    let dialog = await openPalette()
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'фін' } })
    pressMod(dialog, 'k')
    await vi.waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Палітра команд' })).toBeNull(),
    )
    pressMod(document.body, 'k')
    dialog = await screen.findByRole('dialog', { name: 'Палітра команд' })
    expect(within(dialog).getByRole('combobox')).toHaveValue('')
  })

  it('has one «Закрити» control, not the dialog cross as well', async () => {
    renderPalette(testUser)
    const dialog = await openPalette()
    expect(within(dialog).getAllByRole('button', { name: 'Закрити' })).toHaveLength(1)
  })

  it('without page actions there is no «Дії» group', async () => {
    renderPalette(testUser)
    const dialog = await openPalette()
    expect(within(dialog).queryByRole('group', { name: 'Дії' })).toBeNull()
  })

  it('lists a «navigate» page action under «Перейти», keyed by its group and id, and runs it', async () => {
    const run = vi.fn()
    function Page() {
      usePageActions([
        { id: 'report', label: msg`Звіт за місяць`, group: 'navigate', run },
        { id: 'new-txn', label: msg`Нова транзакція`, group: 'page', run: () => {} },
      ])
      return <input aria-label="Нотатка" />
    }
    renderPalette(testUser, () => <Page />)
    const dialog = await openPalette()
    const actions = within(dialog).getByRole('group', { name: 'Дії' })
    expect(
      within(actions)
        .getAllByRole('option')
        .map((o) => o.dataset['label']),
    ).toEqual(['Нова транзакція'])
    expect(option(dialog, 'Нова транзакція')).toHaveAttribute('data-value', 'page:new-txn')
    const go = within(dialog).getByRole('group', { name: 'Перейти' })
    expect(within(go).queryByText('Нова транзакція')).toBeNull()
    expect(within(dialog).getAllByText('Нова транзакція')).toHaveLength(1)
    const report = within(go).getByRole('option', { name: /Звіт за місяць/ })
    expect(report).toHaveAttribute('data-value', 'navigate:report')
    fireEvent.click(report)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('desktop: the search field names itself, shows its label and the platform ⌘K cap', async () => {
    renderPalette(testUser)
    const trigger = await screen.findByRole('button', { name: 'Пошук або команда' })
    expect(trigger).toHaveAttribute('aria-keyshortcuts', IS_APPLE ? 'Meta+K' : 'Control+K')
    expect(within(trigger).getByText('Пошук або команда')).toBeInTheDocument()
    expect(caps(trigger)).toEqual([`${MOD_CAP}K`])
    expect(within(trigger).getByText(`${MOD_CAP}K`)).toHaveClass('rounded', 'border')
  })

  it('tablet: an icon button opens the palette', async () => {
    installMatchMedia(768)
    renderInRouter(
      (outlet) => (
        <>
          <CommandPalette user={testUser} />
          {outlet}
        </>
      ),
      { paths: PATHS, entries: ['/finance'], page: () => <p>page</p> },
    )
    const trigger = await screen.findByRole('button', { name: 'Пошук або команда' })
    expect(trigger).toHaveAttribute('aria-keyshortcuts', IS_APPLE ? 'Meta+K' : 'Control+K')
    expect(trigger).toHaveTextContent(/^$/)
    fireEvent.click(trigger)
    expect(await screen.findByRole('dialog', { name: 'Палітра команд' })).toBeInTheDocument()
  })

  it('the footer closes the palette as it opens the sheet and shows the platform cap', async () => {
    renderPalette(testUser)
    const dialog = await openPalette()
    const footer = within(dialog).getByRole('button', { name: /усі скорочення/ })
    expect(caps(footer)).toEqual([MOD_CAP, '/'])
    expect(footer).toHaveClass('focus-visible:ring-2', 'pointer-coarse:h-11')
    act(() => {
      fireEvent.click(footer)
    })
    await screen.findByRole('dialog', { name: 'Клавіатурні скорочення' })
    // The open sheet marks the rest aria-hidden, so look the palette up by its test id.
    expect(screen.queryByTestId('command-palette')).toBeNull()
  })

  describe('the sheet', () => {
    function ListPage() {
      useShortcuts([
        { key: 'j', label: msg`Наступний рядок`, group: 'list', run: () => {} },
        { key: 'j', mod: true, label: msg`Інший рядок`, group: 'list', run: () => {} },
        { key: 'x', label: msg`Лише адмін`, group: 'list', roles: ['ADMIN'], run: () => {} },
      ])
      return <input aria-label="Нотатка" />
    }

    async function openSheet(user: SessionUser = testUser, page?: () => React.ReactNode) {
      renderPalette(user, page)
      await screen.findByRole('textbox', { name: 'Нотатка' })
      pressMod(document.body, '/')
      return screen.findByRole('dialog', { name: 'Клавіатурні скорочення' })
    }
    const row = (sheet: HTMLElement, list: string, label: string) =>
      within(within(sheet).getByRole('list', { name: list }))
        .getAllByRole('listitem')
        .find((li) => li.dataset['label'] === label)!

    it('«Загальні» lists the palette, the sheet (⌘/ or ?) and Esc', async () => {
      const sheet = await openSheet()
      const general = within(sheet).getByRole('list', { name: 'Загальні' })
      expect(
        within(general)
          .getAllByRole('listitem')
          .map((li) => li.dataset['label']),
      ).toEqual(['Палітра команд', 'Клавіатурні скорочення', 'Закрити панель або діалог'])
      expect(caps(row(sheet, 'Загальні', 'Палітра команд'))).toEqual([MOD_CAP, 'K'])
      const sheetRow = row(sheet, 'Загальні', 'Клавіатурні скорочення')
      expect(caps(sheetRow)).toEqual([MOD_CAP, '/', '?'])
      expect(within(sheetRow).getAllByText('або')).toHaveLength(1)
      expect(within(sheetRow).queryByText('потім')).toBeNull()
      expect(caps(row(sheet, 'Загальні', 'Закрити панель або діалог'))).toEqual(['Esc'])
    })

    it('a chord row reads «G потім F», with «потім» between the caps only', async () => {
      const sheet = await openSheet()
      const finance = row(sheet, 'Перехід', 'Фінанси')
      expect(caps(finance)).toEqual(['G', 'F'])
      expect(finance).toHaveTextContent(/^ФінансиGпотімF$/)
    })

    it('«Списки» shows only when a screen registers one, splits a bare key from its mod twin and filters by role', async () => {
      let sheet = await openSheet()
      expect(within(sheet).queryByRole('heading', { name: 'Списки' })).toBeNull()
      cleanup()
      sheet = await openSheet(testUser, () => <ListPage />)
      const list = within(sheet).getByRole('list', { name: 'Списки' })
      expect(
        within(list)
          .getAllByRole('listitem')
          .map((li) => li.dataset['label']),
      ).toEqual(['Наступний рядок', 'Інший рядок', 'Лише адмін'])
      expect(caps(row(sheet, 'Списки', 'Наступний рядок'))).toEqual(['J'])
      expect(row(sheet, 'Списки', 'Наступний рядок')).toHaveTextContent(/^Наступний рядокJ$/)
      cleanup()
      sheet = await openSheet({ ...testUser, role: 'JUNIOR' }, () => <ListPage />)
      expect(
        within(within(sheet).getByRole('list', { name: 'Списки' }))
          .getAllByRole('listitem')
          .map((li) => li.dataset['label']),
      ).toEqual(['Наступний рядок', 'Інший рядок'])
    })
  })
})
