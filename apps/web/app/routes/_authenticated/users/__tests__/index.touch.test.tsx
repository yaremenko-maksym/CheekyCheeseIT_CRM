/**
 * Users route wiring (Task 2.1 slice 2): the phone and the tablet get the touch list, the desktop
 * keeps the legacy screen; the add control opens the create dialog and retry refetches.
 */
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type ReactNode } from 'react'
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { clearSnackbars, useVisibleFeedback } from '@/lib/undo-toast'

// A stateful address: `navigate` applies the search updater and every `useSearch` reader re-renders,
// so a control that fails to round-trip through the URL state is visible here.
const { address, navigateMock, apiGet, apiDelete, dialog, viewer } = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const address = {
    search: {} as Record<string, unknown>,
    subscribe: (fn: () => void) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    get: () => address.search,
    set: (next: Record<string, unknown>) => {
      address.search = next
      for (const fn of listeners) fn()
    },
  }
  type Update =
    Record<string, unknown> | ((prev: Record<string, unknown>) => Record<string, unknown>)
  const navigateMock = vi.fn(({ search }: { search: Update }) => {
    address.set(typeof search === 'function' ? search(address.search) : search)
  })
  return {
    address,
    viewer: { id: 'viewer-1', role: 'ADMIN' },
    navigateMock,
    apiGet: vi.fn(),
    apiDelete: vi.fn(),
    dialog: {
      /** Mount the real archive confirmation instead of its stub. */
      realArchive: false,
      /** Mount the real edit dialog instead of its stub. */
      realEdit: false,
      /** Mount the real create dialog instead of its stub. */
      realCreate: false,
      /** A user the page's archive handler is called with directly, past the row's own refusal. */
      rawArchive: null as Record<string, unknown> | null,
      /** How a banner asks the page for a closed container again. */
      reopen: {} as Record<string, ((user: never) => void) | undefined>,
    },
  }
})

vi.mock('@/context/auth', () => ({
  isStillSignedInAs: () => Promise.resolve(true),
  useAuth: () => ({
    user: { id: viewer.id, role: viewer.role, displayName: 'Viewer' },
    isLoading: false,
  }),
}))

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  const { useSyncExternalStore } = await import('react')
  return {
    ...real,
    useBlocker: () => ({ status: 'idle' }),
    useNavigate: () => navigateMock,
    Link: (props: { children?: ReactNode; to?: string; params?: { userId?: string } }) => (
      <a data-to={`${props.to} ${props.params?.userId}`}>{props.children}</a>
    ),
    createFileRoute: () => (options: unknown) => ({
      options,
      useSearch: () => useSyncExternalStore(address.subscribe, address.get),
      useNavigate: () => navigateMock,
    }),
  }
})

const unarchive = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }))
const askUnarchive = vi.hoisted(() => vi.fn())
vi.mock('@/lib/axios', () => ({ api: { get: apiGet, delete: apiDelete } }))

vi.mock('@/hooks/use-user-profile', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-user-profile')>()),
  useGuardedUnarchive: (...asked: unknown[]) => {
    askUnarchive(...asked)
    return unarchive
  },
}))

vi.mock('@/components/users/ArchiveUserConfirmDialog', async (orig) => {
  const real = await orig<typeof import('@/components/users/ArchiveUserConfirmDialog')>()
  type Props = Parameters<typeof real.ArchiveUserConfirmDialog>[0]
  return {
    ArchiveUserConfirmDialog: (props: Props) => {
      dialog.reopen.archive = props.onReopen
      if (dialog.realArchive) return <real.ArchiveUserConfirmDialog {...props} />
      return props.user ? (
        <div role="alertdialog" aria-label="archive-stub">
          {props.user.displayName}
        </div>
      ) : null
    },
  }
})

vi.mock('../components/UsersDeskTable', async (orig) => {
  const real = await orig<typeof import('../components/UsersDeskTable')>()
  type Props = Parameters<typeof real.UsersDeskTable>[0]
  return {
    UsersDeskTable: (props: Props) => (
      <>
        <real.UsersDeskTable {...props} />
        {dialog.rawArchive ? (
          <button
            type="button"
            onClick={() => props.onArchive(dialog.rawArchive as never, 'user-row-menu-raw')}
          >
            raw-archive
          </button>
        ) : null}
      </>
    ),
  }
})

vi.mock('@/components/users/UserDialog', async (orig) => {
  const real = await orig<typeof import('@/components/users/UserDialog')>()
  type RealProps = Parameters<typeof real.UserDialog>[0]
  const Stub = ({
    mode,
    open,
    user,
    onClose,
  }: {
    mode: string
    open?: boolean
    user?: { displayName: string } | null
    onClose: () => void
  }) => {
    if (mode === 'edit')
      return user ? (
        <div role="dialog" aria-label="edit-stub">
          {user.displayName}
          <button type="button" onClick={onClose}>
            close-edit-stub
          </button>
        </div>
      ) : null
    return mode === 'create' && open ? (
      <div role="dialog" aria-label="create-stub">
        <button type="button" onClick={onClose}>
          close-stub
        </button>
      </div>
    ) : null
  }
  return {
    UserDialog: (props: RealProps) => {
      dialog.reopen[props.mode] = props.onReopen
      return (props.mode === 'edit' ? dialog.realEdit : dialog.realCreate) ? (
        <real.UserDialog {...props} />
      ) : (
        <Stub {...(props as Parameters<typeof Stub>[0])} />
      )
    },
  }
})

import { dropWrite, findWrite, putWrite, sendRequest, type Write } from '@/lib/user-writes'
import { Route } from '../index'

const LEGACY_SEARCH = 'Пошук за ім’ям, email, Telegram, технологіями…'
const USER = {
  id: 'u-1',
  email: 'olena@example.com',
  displayName: 'Олена Коваль',
  avatarUrl: null,
  avatarDocumentId: null,
  role: 'SENIOR',
  telegram: null,
  techStack: null,
  technicalRoles: [],
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
}

const ARCHIVED = {
  ...USER,
  id: 'a-1',
  displayName: 'Ігор Архів',
  archivedAt: '2026-03-05T10:00:00.000Z',
}
const HR = {
  ...USER,
  id: 'h-1',
  displayName: 'Ганна Кадри',
  email: 'hanna@example.com',
  role: 'HR',
}

const realMatchMedia = window.matchMedia

/** `(min-width: Nrem)` answers from the given viewport width, as `useDeviceClass` reads it. */
function setWidth(px: number) {
  window.matchMedia = ((query: string) => {
    const rem = /min-width:\s*([\d.]+)rem/.exec(query)?.[1]
    return {
      // Any other query (the pointer type) does not match: a fine pointer.
      matches: rem !== undefined && px >= Number(rem) * 16,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }
  }) as unknown as typeof window.matchMedia
}

function renderRoute(px: number) {
  setWidth(px)
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return qc
}

beforeEach(async () => {
  await loadCatalog('uk')
  apiGet.mockReset()
  apiGet.mockResolvedValue({ data: [USER] })
  navigateMock.mockClear()
  address.search = {}
  viewer.id = 'viewer-1'
  viewer.role = 'ADMIN'
  dialog.realArchive = false
  dialog.realEdit = false
  dialog.realCreate = false
  apiDelete.mockReset()
  dialog.rawArchive = null
  onlineManager.setOnline(true)
})

afterEach(() => {
  window.matchMedia = realMatchMedia
  onlineManager.setOnline(true)
})

// SP-M-1 (PR #1857): with a role filter on, «Показати в списку» led to an empty list.
it.each([375, 1280])(
  '«Показати в списку» at %i: every filter off, the row is the chosen one',
  async (px) => {
    apiGet.mockResolvedValue({ data: [USER, { ...USER, id: 'u-2', email: 'ihor@example.com' }] })
    putWrite({
      id: 'create',
      kind: 'create',
      state: 'exists',
      userId: null,
      name: 'Ігор',
      email: 'Ihor@example.com',
      open: false,
      holdsValues: false,
    })
    address.search = { role: 'HR', status: 'archived' }
    renderRoute(px)
    await userEvent.click(await screen.findByRole('button', { name: 'Показати в списку' }))
    expect(address.search).toEqual({ q: 'Ihor@example.com', status: 'all' })
    const row = await screen.findByTestId('user-row-u-2')
    expect(row).toHaveAttribute(px === 375 ? 'data-selected' : 'aria-selected', 'true')
    act(() => address.set({ q: 'example.com', status: 'all' }))
    expect(screen.getByTestId('user-row-u-2')).not.toHaveAttribute('data-selected')
    expect(screen.getByTestId('user-row-u-2')).not.toHaveAttribute('aria-selected', 'true')
    act(() => dropWrite('create'))
  },
)

// What the router hands the page still has the raw value of a dropped one.
it.each([375, 1280])('at %i a mistyped address opens the plain list', async (px) => {
  address.search = { sort: 5, role: 'CEO', status: 'gone', q: 'x'.repeat(201) }
  renderRoute(px)
  expect(await screen.findByTestId('user-row-u-1')).toBeInTheDocument()
})

// SR-L-1 (PR #1857): the open form of one ADMIN could go out as the first save of the next one.
it('another ADMIN signs in under the open page: the form of the first one is gone', async () => {
  renderRoute(375)
  await screen.findByTestId('user-row-u-1')
  await userEvent.click(screen.getByRole('button', { name: 'Додати користувача' }))
  expect(screen.getByRole('dialog', { name: 'create-stub' })).toBeInTheDocument()
  act(() => address.set({ q: 'о' }))
  expect(screen.getByRole('dialog', { name: 'create-stub' })).toBeInTheDocument()
  viewer.id = 'viewer-2'
  act(() => address.set({}))
  expect(await screen.findByTestId('user-row-u-1')).toBeInTheDocument()
  expect(screen.queryByRole('dialog', { name: 'create-stub' })).toBeNull()
})

describe('/users on a phone', () => {
  it('draws the touch list with the phone row, not the legacy table', async () => {
    renderRoute(375)
    expect(await screen.findByTestId('user-row-u-1')).toBeInTheDocument()
    expect(screen.getByTestId('users-list')).not.toHaveAttribute('aria-busy')
    expect(screen.getByTestId('users-touch-search')).toBeInTheDocument()
    expect(screen.queryByPlaceholderText(LEGACY_SEARCH)).not.toBeInTheDocument()
    expect(screen.queryByTestId('user-actions-slot')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Додати користувача' }).textContent).toBe('')
  })

  it('opens the create dialog from the add button, every time', async () => {
    renderRoute(375)
    await screen.findByTestId('user-row-u-1')
    expect(screen.queryByRole('dialog', { name: 'create-stub' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Додати користувача' }))
    expect(screen.getByRole('dialog', { name: 'create-stub' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'close-stub' }))
    expect(screen.queryByRole('dialog', { name: 'create-stub' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Додати користувача' }))
    expect(screen.getByRole('dialog', { name: 'create-stub' })).toBeInTheDocument()
  })

  it('refetches the list from the retry button after a failed load', async () => {
    apiGet.mockRejectedValueOnce(new Error('boom'))
    renderRoute(375)
    await userEvent.click(await screen.findByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId('user-row-u-1')).toBeInTheDocument()
    expect(apiGet).toHaveBeenCalledTimes(2)
  })
})

describe('/users on a tablet', () => {
  it('draws the touch list with the tablet row and the labelled add button', async () => {
    renderRoute(768)
    expect(await screen.findByTestId('user-row-u-1')).toBeInTheDocument()
    expect(screen.getByTestId('user-actions-slot')).toBeInTheDocument()
    expect(screen.queryByPlaceholderText(LEGACY_SEARCH)).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Додати користувача' }))
    expect(screen.getByRole('dialog', { name: 'create-stub' })).toBeInTheDocument()
  })
})

describe.each([1024, 1440])('/users on a desktop at %i px', (width) => {
  it('draws the table, not the touch list or the legacy screen', async () => {
    renderRoute(width)
    expect(await screen.findByTestId('user-row-u-1')).toBeInTheDocument()
    expect(screen.getByTestId('users-desk-table')).toBeInTheDocument()
    expect(screen.queryByTestId('users-touch-list')).not.toBeInTheDocument()
    expect(screen.queryByPlaceholderText(LEGACY_SEARCH)).not.toBeInTheDocument()
    expect(screen.getByTestId('users-count').textContent).toBe('1 користувач')
    // Rows arriving with no dialog behind them take no focus.
    expect(screen.getByTestId('users-desk-search')).not.toHaveFocus()
  })
})

describe('/users on a desktop', () => {
  it('opens the create dialog from the labelled add button', async () => {
    renderRoute(1280)
    await screen.findByTestId('user-row-u-1')
    const add = screen.getByRole('button', { name: 'Додати користувача' })
    // The key is drawn, and not read out.
    expect(add.textContent).toBe('Додати користувачаC')
    await userEvent.click(add)
    expect(screen.getByRole('dialog', { name: 'create-stub' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'close-stub' }))
    expect(screen.queryByRole('dialog', { name: 'create-stub' })).not.toBeInTheDocument()
    await waitFor(() => expect(add).toHaveFocus())
  })

  it('gives its room to the docked form only while the create or the edit form is open', async () => {
    renderRoute(1280)
    await screen.findByTestId('user-row-u-1')
    const page = screen.getByTestId('users-page')
    expect(page).not.toHaveAttribute('data-form-open')
    for (const [opener, close] of [
      ['Додати користувача', 'close-stub'],
      ['Редагувати Олена Коваль', 'close-edit-stub'],
    ] as const) {
      await userEvent.click(screen.getByRole('button', { name: opener }))
      expect(page).toHaveAttribute('data-form-open', 'true')
      await userEvent.click(screen.getByRole('button', { name: close }))
      expect(page).not.toHaveAttribute('data-form-open')
    }
  })

  it('opens the edit dialog for the row and marks that row selected until it closes', async () => {
    apiGet.mockResolvedValue({ data: [USER, HR] })
    renderRoute(1280)
    await screen.findByTestId('user-row-h-1')
    expect(screen.getByTestId('user-row-h-1')).toHaveAttribute('aria-selected', 'false')
    await userEvent.click(screen.getByRole('button', { name: 'Редагувати Ганна Кадри' }))
    expect(screen.getByRole('dialog', { name: 'edit-stub' })).toHaveTextContent(/^Ганна Кадри/)
    // Opening a container moves no focus to the toolbar.
    expect(screen.getByRole('searchbox')).not.toHaveFocus()
    expect(screen.getByTestId('user-row-h-1')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('user-row-u-1')).toHaveAttribute('aria-selected', 'false')
    await userEvent.click(screen.getByRole('button', { name: 'close-edit-stub' }))
    expect(screen.queryByRole('dialog', { name: 'edit-stub' })).not.toBeInTheDocument()
    expect(screen.getByTestId('user-row-h-1')).toHaveAttribute('aria-selected', 'false')
  })

  it('opens the archive confirm for the row from its menu and marks the row selected', async () => {
    renderRoute(1280)
    await screen.findByTestId('user-row-u-1')
    await userEvent.click(screen.getByRole('button', { name: 'Дії: Олена Коваль' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Архівувати' }))
    expect(screen.getByRole('alertdialog', { name: 'archive-stub' })).toHaveTextContent(
      /^Олена Коваль$/,
    )
    expect(screen.getByTestId('user-row-u-1')).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('dialog', { name: 'edit-stub' })).not.toBeInTheDocument()
  })

  it('refetches the list from the retry button after a failed load', async () => {
    apiGet.mockRejectedValueOnce(new Error('boom'))
    renderRoute(1280)
    await userEvent.click(await screen.findByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId('user-row-u-1')).toBeInTheDocument()
    expect(apiGet).toHaveBeenCalledTimes(2)
  })

  // The kept previous data of another status is never drawn as the chosen status.
  it('shows no rows or count of the old status while an uncached status loads', async () => {
    let answer: (value: { data: unknown[] }) => void = () => {}
    apiGet.mockImplementation((url: string) =>
      url.includes('archived=true')
        ? new Promise((resolve) => {
            answer = resolve
          })
        : Promise.resolve({ data: [USER] }),
    )
    renderRoute(1280)
    await screen.findByTestId('user-row-u-1')

    await userEvent.click(screen.getByRole('radio', { name: 'Архів' }))
    expect(screen.getByRole('radio', { name: 'Архів' })).toHaveAttribute('aria-checked', 'true')
    expect(apiGet).toHaveBeenLastCalledWith('/users?archived=true')
    expect(screen.queryByTestId('user-row-u-1')).not.toBeInTheDocument()
    expect(screen.queryByTestId('users-list')).not.toBeInTheDocument()
    expect(screen.getByTestId('users-count')).toBeEmptyDOMElement()
    expect(await screen.findByTestId('users-skeleton')).toBeInTheDocument()
    expect(screen.getByTestId('users-desk-table')).toHaveAttribute('aria-busy', 'true')

    await act(async () => {
      answer({ data: [ARCHIVED] })
    })
    expect(await screen.findByTestId('user-row-a-1')).toHaveAttribute('data-archived', 'true')
    expect(screen.getByTestId('users-count').textContent).toBe('1 в архіві')
    await waitFor(() =>
      expect(screen.getByTestId('users-desk-table')).not.toHaveAttribute('aria-busy'),
    )
  })

  it('says there is no connection instead of showing saved rows of the old status', async () => {
    renderRoute(1280)
    await screen.findByTestId('user-row-u-1')
    act(() => onlineManager.setOnline(false))
    await userEvent.click(screen.getByRole('radio', { name: 'Архів' }))
    expect(screen.getByRole('heading', { name: 'Немає з’єднання' })).toBeInTheDocument()
    expect(screen.queryByTestId('user-row-u-1')).not.toBeInTheDocument()
    expect(screen.queryByTestId('users-offline-line')).not.toBeInTheDocument()
  })

  // SOL-U3-M-9: the focus goes back to the row control that opened the container.
  it('returns the focus to the row pencil when the edit dialog closes', async () => {
    apiGet.mockResolvedValue({ data: [USER, HR] })
    renderRoute(1280)
    await userEvent.click(await screen.findByTestId('user-row-edit-h-1'))
    await userEvent.click(screen.getByRole('button', { name: 'close-edit-stub' }))
    await waitFor(() => expect(screen.getByTestId('user-row-edit-h-1')).toHaveFocus())
  })

  it('returns the focus to the row menu button when the real archive confirmation is dismissed', async () => {
    dialog.realArchive = true
    renderRoute(1280)
    await screen.findByTestId('user-row-u-1')
    await userEvent.click(screen.getByTestId('user-row-menu-u-1'))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Архівувати' }))
    expect(await screen.findByTestId('archive-confirm-dialog')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.queryByTestId('archive-confirm-dialog')).not.toBeInTheDocument(),
    )
    await waitFor(() => expect(screen.getByTestId('user-row-menu-u-1')).toHaveFocus())
    expect(screen.getByTestId('user-row-u-1')).toHaveAttribute('aria-selected', 'false')
  })

  // SOL-U3-M-9: the archive succeeds, the focus goes back to the row's menu button, and then the
  // refetch takes that row away: the focus lands on the toolbar search, never on the page body.
  it('offers «Відновити» after a plain archive, by the gate of the archived row', async () => {
    dialog.realArchive = true
    apiGet.mockImplementation((url: string) =>
      Promise.resolve({
        data: url.includes('archive-impact')
          ? { type: 'user', role: 'HR', teamsCount: 0 }
          : [USER, HR],
      }),
    )
    apiDelete.mockResolvedValue({ data: {} })
    renderRoute(1280)
    const { result } = renderHook(() => useVisibleFeedback())
    await userEvent.click(await screen.findByTestId('user-row-menu-h-1'))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Архівувати' }))
    await screen.findByTestId('archive-plain-confirm')
    await userEvent.click(screen.getByTestId('archive-confirm-submit'))
    await waitFor(() => expect(result.current).toHaveLength(1))
    expect(result.current[0]?.subject).toBe('h-1')
    expect(result.current[0]?.action?.label.message).toBe('Відновити')
    act(() => clearSnackbars())
  })

  it('moves the focus to the search field when the archived row leaves the list after the dialog closed', async () => {
    dialog.realArchive = true
    let answerRefetch: (value: { data: unknown[] }) => void = () => {}
    let lists = 0
    apiGet.mockImplementation((url: string) => {
      if (url.includes('archive-impact'))
        return Promise.resolve({ data: { type: 'user', role: 'ADMIN', noDependencies: true } })
      lists += 1
      return lists === 1
        ? Promise.resolve({ data: [USER, HR] })
        : new Promise((resolve) => {
            answerRefetch = resolve
          })
    })
    apiDelete.mockResolvedValue({ data: {} })
    renderRoute(1280)
    await userEvent.click(await screen.findByTestId('user-row-menu-h-1'))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Архівувати' }))
    await userEvent.type(await screen.findByTestId('archive-confirm-name-input'), 'Ганна Кадри')
    await waitFor(() => expect(screen.getByTestId('archive-confirm-submit')).toBeEnabled())
    await userEvent.click(screen.getByTestId('archive-confirm-submit'))
    expect(apiDelete).toHaveBeenCalledWith('/users/h-1')
    await waitFor(() =>
      expect(screen.queryByTestId('archive-confirm-dialog')).not.toBeInTheDocument(),
    )
    await waitFor(() => expect(screen.getByTestId('user-row-menu-h-1')).toHaveFocus())

    await act(async () => {
      answerRefetch({ data: [USER] })
    })
    await waitFor(() => expect(screen.queryByTestId('user-row-h-1')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('searchbox')).toHaveFocus())
  })

  it('returns the focus to the row pencil when the real edit dialog is dismissed', async () => {
    dialog.realEdit = true
    apiGet.mockImplementation((url: string) =>
      Promise.resolve({ data: url.startsWith('/users?') || url === '/users' ? [USER, HR] : [] }),
    )
    renderRoute(1280)
    await userEvent.click(await screen.findByTestId('user-row-edit-h-1'))
    expect(await screen.findByTestId('user-dialog')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('user-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('user-row-edit-h-1')).toHaveFocus())
  })

  it('leaves the focus alone when the viewer moved it before the row left the list', async () => {
    apiGet.mockResolvedValue({ data: [USER, HR] })
    const qc = renderRoute(1280)
    await userEvent.click(await screen.findByTestId('user-row-edit-h-1'))
    await userEvent.click(screen.getByRole('button', { name: 'close-edit-stub' }))
    await waitFor(() => expect(screen.getByTestId('user-row-edit-h-1')).toHaveFocus())
    const add = screen.getByTestId('users-create-button')
    act(() => add.focus())
    apiGet.mockResolvedValue({ data: [USER] })
    await act(() => qc.invalidateQueries({ queryKey: ['users-admin'] }))
    await waitFor(() => expect(screen.queryByTestId('user-row-h-1')).not.toBeInTheDocument())
    expect(add).toHaveFocus()
  })

  it('moves the focus to the search field when the row is gone by the time the dialog closes', async () => {
    apiGet.mockResolvedValue({ data: [USER, HR] })
    renderRoute(1280)
    await userEvent.click(await screen.findByTestId('user-row-edit-h-1'))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Олена' } })
    expect(screen.queryByTestId('user-row-h-1')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'close-edit-stub' }))
    await waitFor(() => expect(screen.getByRole('searchbox')).toHaveFocus())
  })

  // SOL-U3-L-3: the page's own check, not only the disabled menu item.
  it('never opens the archive confirmation for the viewer, and opens it for anyone else', async () => {
    dialog.rawArchive = { ...USER, id: 'viewer-1', role: 'ADMIN', displayName: 'Viewer' }
    const view = renderRoute(1280)
    await screen.findByTestId('user-row-u-1')
    await userEvent.click(screen.getByRole('button', { name: 'raw-archive' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.getByTestId('user-row-u-1')).toHaveAttribute('aria-selected', 'false')

    dialog.rawArchive = USER
    await act(() => view.invalidateQueries({ queryKey: ['users-admin'] }))
    await userEvent.click(screen.getByRole('button', { name: 'raw-archive' }))
    expect(screen.getByRole('alertdialog', { name: 'archive-stub' })).toHaveTextContent(
      'Олена Коваль',
    )
  })

  // The docked create form leaves the list in view, so both can be pressed while it is open.
  it('editing or archiving a user closes the create form', async () => {
    apiGet.mockResolvedValue({ data: [USER, HR] })
    dialog.rawArchive = USER
    renderRoute(1280)
    await screen.findByTestId('user-row-h-1')
    const create = () => screen.queryByRole('dialog', { name: 'create-stub' })
    const add = screen.getByRole('button', { name: 'Додати користувача' })
    await userEvent.click(add)
    expect(create()).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('user-row-edit-h-1'))
    expect(screen.getByRole('dialog', { name: 'edit-stub' })).toBeInTheDocument()
    expect(create()).toBeNull()
    await userEvent.click(add)
    expect(screen.queryByRole('dialog', { name: 'edit-stub' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'raw-archive' }))
    expect(screen.getByRole('alertdialog', { name: 'archive-stub' })).toBeInTheDocument()
    expect(create()).toBeNull()
  })

  // SOL-U3-L-6: an ordinary background refetch keeps the rows and says the table is busy.
  it('marks the table busy during a background refetch, with the rows kept and no skeleton', async () => {
    const qc = renderRoute(1280)
    await screen.findByTestId('user-row-u-1')
    expect(screen.getByTestId('users-desk-table')).not.toHaveAttribute('aria-busy')
    let answer: (value: { data: unknown[] }) => void = () => {}
    apiGet.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    )
    act(() => void qc.invalidateQueries({ queryKey: ['users-admin'] }))
    await waitFor(() =>
      expect(screen.getByTestId('users-desk-table')).toHaveAttribute('aria-busy', 'true'),
    )
    expect(screen.getByTestId('user-row-u-1')).toBeInTheDocument()
    expect(screen.queryByTestId('users-skeleton')).not.toBeInTheDocument()
    await act(async () => {
      answer({ data: [USER, HR] })
    })
    expect(await screen.findByTestId('user-row-h-1')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByTestId('users-desk-table')).not.toHaveAttribute('aria-busy'),
    )
  })

  // SOL-U3-M-4: the role column orders by the label the viewer reads, not by the enum key.
  it('sorts the role column by the localized label', async () => {
    apiGet.mockResolvedValue({ data: [USER, HR] })
    address.search = { sort: 'role' }
    renderRoute(1280)
    await screen.findByTestId('user-row-h-1')
    // uk: «Сеньйор» before «HR»; the keys would give HR before SENIOR.
    expect(screen.getAllByTestId(/^user-row-[a-z]-\d$/).map((row) => row.dataset.testid)).toEqual([
      'user-row-u-1',
      'user-row-h-1',
    ])
  })

  it('finds a user by the localized name of a technical role', async () => {
    apiGet.mockResolvedValue({ data: [{ ...USER, technicalRoles: ['BACKEND_ENGINEER'] }, HR] })
    renderRoute(1280)
    await screen.findByTestId('user-row-h-1')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Бекенд-розроб' } })
    expect(screen.getByTestId('user-row-u-1')).toBeInTheDocument()
    expect(screen.queryByTestId('user-row-h-1')).not.toBeInTheDocument()
  })

  it('search and a column header round-trip through the address', async () => {
    apiGet.mockResolvedValue({ data: [USER, HR] })
    renderRoute(1280)
    await screen.findByTestId('user-row-h-1')
    const ids = () => screen.getAllByTestId(/^user-row-[a-z]-\d$/).map((row) => row.dataset.testid)
    expect(ids()).toEqual(['user-row-h-1', 'user-row-u-1'])
    const header = screen.getByRole('columnheader', { name: 'Користувач' })
    await userEvent.click(within(header).getByRole('button'))
    expect(address.search).toStrictEqual({ sort: '-name' })
    expect(navigateMock).toHaveBeenLastCalledWith(expect.objectContaining({ replace: false }))
    expect(header).toHaveAttribute('aria-sort', 'descending')
    expect(ids()).toEqual(['user-row-u-1', 'user-row-h-1'])

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Ганна' } })
    expect(address.search).toStrictEqual({ sort: '-name', q: 'Ганна' })
    expect(navigateMock).toHaveBeenLastCalledWith(expect.objectContaining({ replace: true }))
    expect(screen.getByRole('searchbox')).toHaveValue('Ганна')
    expect(ids()).toEqual(['user-row-h-1'])
    expect(screen.getByTestId('users-count').textContent).toBe('1 з 2')
  })
})

// SOL-U2-H-1: the kept previous data of another status is never drawn as the chosen status.
describe('/users on a phone: switching to a status that is not cached', () => {
  it('shows no rows, count or actions of the old status while the new one loads', async () => {
    let answer: (value: { data: unknown[] }) => void = () => {}
    apiGet.mockImplementation((url: string) =>
      url.includes('archived=true')
        ? new Promise((resolve) => {
            answer = resolve
          })
        : Promise.resolve({ data: [USER] }),
    )
    renderRoute(375)
    await screen.findByTestId('user-row-u-1')
    expect(screen.getByTestId('users-count').textContent).toBe('1 користувач')

    await userEvent.click(screen.getByRole('radio', { name: 'Архів' }))
    expect(screen.getByRole('radio', { name: 'Архів' })).toHaveAttribute('aria-checked', 'true')
    expect(apiGet).toHaveBeenLastCalledWith('/users?archived=true')
    expect(screen.queryByTestId('user-row-u-1')).not.toBeInTheDocument()
    expect(screen.queryByTestId('users-list')).not.toBeInTheDocument()
    expect(screen.getByTestId('users-count')).toBeEmptyDOMElement()
    expect(screen.getByTestId('users-subtitle')).toBeEmptyDOMElement()
    expect(await screen.findByTestId('users-skeleton')).toBeInTheDocument()

    await act(async () => {
      answer({ data: [ARCHIVED] })
    })
    expect(await screen.findByTestId('user-row-a-1')).toHaveAttribute('data-archived', 'true')
    expect(screen.getByTestId('users-count').textContent).toBe('1 в архіві')
  })

  it('says there is no connection instead of showing saved rows of the old status', async () => {
    renderRoute(375)
    await screen.findByTestId('user-row-u-1')
    act(() => onlineManager.setOnline(false))
    await userEvent.click(screen.getByRole('radio', { name: 'Архів' }))
    expect(screen.getByRole('heading', { name: 'Немає з’єднання' })).toBeInTheDocument()
    expect(screen.queryByTestId('user-row-u-1')).not.toBeInTheDocument()
    expect(screen.queryByText('Немає з’єднання. Показано збережені дані.')).not.toBeInTheDocument()
  })

  it('goes back to the cached status with its rows at once', async () => {
    renderRoute(375)
    await screen.findByTestId('user-row-u-1')
    await userEvent.click(screen.getByRole('radio', { name: 'Усі' }))
    await screen.findByTestId('user-row-u-1')
    await userEvent.click(screen.getByRole('radio', { name: 'Активні' }))
    expect(screen.getByTestId('user-row-u-1')).toBeInTheDocument()
    expect(address.search).toStrictEqual({})
  })
})

// SOL-U2-L-1: one round-trip through the URL state per control.
describe('/users on a phone: the controls round-trip through the address', () => {
  beforeEach(() => {
    apiGet.mockResolvedValue({ data: [USER, HR] })
  })

  it('search: the typed text comes back into the field and narrows the list', async () => {
    renderRoute(375)
    await screen.findByTestId('user-row-h-1')
    fireEvent.change(screen.getByTestId('users-touch-search'), { target: { value: 'Ганна' } })
    expect(address.search).toStrictEqual({ q: 'Ганна' })
    expect(navigateMock).toHaveBeenLastCalledWith(expect.objectContaining({ replace: true }))
    expect(screen.getByTestId('users-touch-search')).toHaveValue('Ганна')
    expect(screen.queryByTestId('user-row-u-1')).not.toBeInTheDocument()
    expect(screen.getByTestId('users-count').textContent).toBe('1 з 2')
  })

  it('role: the picked role comes back onto the chip and narrows the list', async () => {
    renderRoute(375)
    await screen.findByTestId('user-row-h-1')
    await userEvent.click(screen.getByRole('button', { name: 'Роль' }))
    const sheet = await screen.findByRole('dialog', { name: 'Роль' })
    await userEvent.click(within(sheet).getByRole('option', { name: 'HR' }))
    expect(address.search).toStrictEqual({ role: 'HR' })
    expect(navigateMock).toHaveBeenLastCalledWith(expect.objectContaining({ replace: false }))
    expect(screen.getByTestId('users-role-chip')).toHaveAttribute('data-active', 'true')
    expect(screen.queryByTestId('user-row-u-1')).not.toBeInTheDocument()
    expect(screen.getByTestId('user-row-h-1')).toBeInTheDocument()
  })

  it('sort: the picked order comes back onto the button and reorders the rows', async () => {
    renderRoute(375)
    await screen.findByTestId('user-row-h-1')
    const ids = () => screen.getAllByTestId(/^user-row-/).map((row) => row.dataset.testid)
    expect(ids()).toEqual(['user-row-h-1', 'user-row-u-1'])
    await userEvent.click(screen.getByRole('button', { name: /^Сортування:/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Сортування' })
    await userEvent.click(within(sheet).getByRole('option', { name: 'За ім’ям Я → А' }))
    expect(address.search).toStrictEqual({ sort: '-name' })
    expect(screen.getByRole('button', { name: 'Сортування: Ім’я, Я → А' })).toBeInTheDocument()
    expect(ids()).toEqual(['user-row-u-1', 'user-row-h-1'])
  })

  it('status: the picked status comes back onto its pill', async () => {
    renderRoute(375)
    await screen.findByTestId('user-row-h-1')
    await userEvent.click(screen.getByRole('radio', { name: 'Усі' }))
    expect(address.search).toStrictEqual({ status: 'all' })
    expect(screen.getByRole('radio', { name: 'Усі' })).toHaveAttribute('aria-checked', 'true')
    expect(apiGet).toHaveBeenLastCalledWith('/users?archived=all')
  })
})

// Spec §2.9.1: what a closed container left unsettled stands above the list on every layout.
describe('/users: the way in', () => {
  afterEach(() => window.history.replaceState(null, '', '/'))

  it.each([
    ['?archived=true', [true]],
    ['?status=archived', []],
  ])('the address %s is rewritten without a history entry: %j', async (query, replaced) => {
    window.history.replaceState(null, '', `/users${query}`)
    address.search = { status: 'archived' }
    renderRoute(375)
    await screen.findByTestId('user-row-u-1')
    const calls = navigateMock.mock.calls as unknown as [{ replace?: boolean }][]
    expect(calls.map(([to]) => to.replace)).toEqual(replaced)
    expect(address.search).toEqual({ status: 'archived' })
  })

  it('who is not an admin gets no list', () => {
    viewer.role = 'HR'
    renderRoute(375)
    expect(screen.getByRole('heading', { level: 1, name: 'Користувачі' })).toBeInTheDocument()
    expect(screen.getByText('Доступ лише для адміністратора')).toBeInTheDocument()
    expect(apiGet).not.toHaveBeenCalled()
  })
})

describe('/users: the unsettled writes', () => {
  const put = (over: Partial<Write> = {}) =>
    putWrite({
      id: 'w',
      kind: 'edit',
      state: 'failed',
      userId: 'u-1',
      name: 'Олена',
      open: false,
      holdsValues: false,
      ...over,
    })
  beforeEach(async () => {
    dropWrite('w')
    await sendRequest('u-1', async () => {})
  })
  const press = () => userEvent.click(screen.getByTestId('user-write-act'))
  const edit = () => screen.queryByRole('dialog', { name: 'edit-stub' })
  const create = () => screen.queryByRole('dialog', { name: 'create-stub' })
  const archive = () => screen.queryByRole('alertdialog', { name: 'archive-stub' })

  it.each([375, 768, 1440])('at %i one banner, before the search field', async (width) => {
    put()
    renderRoute(width)
    await screen.findByTestId(width === 1440 ? 'user-row-menu-u-1' : 'user-row-u-1')
    const banner = screen.getByTestId('user-write-banners')
    const search = screen.getByTestId(width === 1440 ? 'users-desk-search' : 'users-touch-search')
    expect(banner.compareDocumentPosition(search)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('on a phone it follows the title of the page', async () => {
    put()
    renderRoute(375)
    const title = await screen.findByRole('heading', { level: 1, name: 'Користувачі' })
    expect(title.compareDocumentPosition(screen.getByTestId('user-write-banners'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
  })

  it.each([
    ['edit', edit],
    ['archive', archive],
  ] as const)('«Відкрити» of a gone %s opens it anew for the row', async (kind, shown) => {
    put({ kind })
    renderRoute(375)
    await screen.findByTestId('user-row-u-1')
    await press()
    expect(shown()).toHaveTextContent('Олена Коваль')
    expect(findWrite('w')).toBeUndefined()
  })

  it('a user who is not in the shown list opens as a profile', async () => {
    put({ userId: 'other' })
    renderRoute(375)
    await screen.findByTestId('user-row-u-1')
    navigateMock.mockImplementationOnce(() => {})
    await press()
    expect(navigateMock).toHaveBeenLastCalledWith({
      to: '/profile/$userId',
      params: { userId: 'other' },
    })
    expect(edit()).toBeNull()
  })

  // M-2: the edit form of an archived person is reached by no other control.
  it.each(['edit', 'contract', 'ready', 'archive'] as const)(
    'a person who is archived now opens as a profile, not in the form: %s',
    async (kind) => {
      apiGet.mockResolvedValue({ data: [USER, ARCHIVED] })
      put({ kind, userId: ARCHIVED.id })
      renderRoute(375)
      await screen.findByTestId('user-row-u-1')
      navigateMock.mockImplementationOnce(() => {})
      await press()
      expect(navigateMock).toHaveBeenLastCalledWith({
        to: '/profile/$userId',
        params: { userId: ARCHIVED.id },
      })
      expect(edit()).toBeNull()
      expect(findWrite('w')).toBeUndefined()
    },
  )

  // H-1: the edit form then leads to that write instead of a second PATCH.
  it.each([
    ['unknown', 0, true],
    ['unknown', 75_000, false],
    ['failed', 0, false],
  ] as const)(
    '«Відкрити» of an edit that is %s, %i ms old, keeps it: %s',
    async (state, age, kept) => {
      await sendRequest('u-1', () =>
        Promise.reject(new Error(state === 'failed' ? 'x' : 'no answer')),
      ).catch(() => {})
      if (state === 'failed') await sendRequest('u-1', async () => {})
      put({ state })
      renderRoute(375)
      await screen.findByTestId('user-row-u-1')
      const now = Date.now()
      vi.spyOn(Date, 'now').mockImplementation(() => now + age)
      await press()
      vi.mocked(Date.now).mockRestore()
      expect(edit()).toBeInTheDocument()
      expect(Boolean(findWrite('w'))).toBe(kept)
    },
  )

  it.each([
    ['edit', true],
    ['archive', false],
  ] as const)('the own row can be edited but not archived: %s', async (kind, opens) => {
    apiGet.mockResolvedValue({ data: [{ ...USER, id: 'viewer-1' }] })
    put({ kind, userId: 'viewer-1' })
    renderRoute(375)
    await screen.findByTestId('user-row-viewer-1')
    if (!opens) navigateMock.mockImplementationOnce(() => {})
    await press()
    expect(edit() !== null).toBe(opens)
    expect(archive()).toBeNull()
    expect(navigateMock).toHaveBeenCalledTimes(opens ? 0 : 1)
  })

  it('an archive is not kept for an edit of the same person that may still run', async () => {
    await sendRequest('u-1', () => Promise.reject(new Error('no answer'))).catch(() => {})
    put({ kind: 'archive' })
    renderRoute(375)
    await screen.findByTestId('user-row-u-1')
    await press()
    expect(archive()).toHaveTextContent('Олена Коваль')
    expect(findWrite('w')).toBeUndefined()
  })

  it('before the list came «Відкрити» leads to the profile', async () => {
    apiGet.mockReturnValue(new Promise(() => {}))
    put()
    renderRoute(375)
    navigateMock.mockImplementationOnce(() => {})
    await press()
    expect(navigateMock).toHaveBeenLastCalledWith({
      to: '/profile/$userId',
      params: { userId: 'u-1' },
    })
  })

  it('«Показати в списку» searches the email among every status', async () => {
    put({ kind: 'create', state: 'exists', userId: null, email: 'new@example.com' })
    renderRoute(375)
    await screen.findByTestId('user-row-u-1')
    await press()
    expect(address.search).toStrictEqual({ q: 'new@example.com', status: 'all' })
  })

  // R4-M-2: a kept form comes back through the same check as an opened one.
  describe('a kept container that asks to come back', () => {
    const reopen = (mode: string, user: object) => act(() => dialog.reopen[mode]?.(user as never))
    it.each([
      ['edit', ARCHIVED],
      ['edit', { ...USER, id: 'boss', role: 'ADMIN' }],
      ['archive', ARCHIVED],
      ['archive', { ...USER, id: 'viewer-1' }],
      ['edit', { ...USER, id: 'gone' }],
    ])('%s of a person who may not have it now: the profile', async (mode, now) => {
      apiGet.mockResolvedValue({ data: [USER, now].filter(({ id }) => id !== 'gone') })
      renderRoute(375)
      await screen.findByTestId('user-row-u-1')
      navigateMock.mockImplementationOnce(() => {})
      // As the form knew the person when it was opened.
      reopen(mode, { ...USER, id: now.id, archivedAt: null })
      expect(navigateMock).toHaveBeenLastCalledWith({
        to: '/profile/$userId',
        params: { userId: now.id },
      })
      expect(edit()).toBeNull()
      expect(archive()).toBeNull()
    })

    it('one the archive list does not show is not archived: the form comes back', async () => {
      address.search = { status: 'archived' }
      apiGet.mockResolvedValue({ data: [ARCHIVED] })
      renderRoute(375)
      await screen.findByTestId(`user-row-${ARCHIVED.id}`)
      reopen('edit', USER)
      expect(edit()).toHaveTextContent('Олена Коваль')
    })
  })

  it('a container that asks to come back replaces whichever is open', async () => {
    renderRoute(375)
    await screen.findByTestId('user-row-u-1')
    const reopen = (mode: string) => act(() => dialog.reopen[mode]?.(USER as never))
    reopen('create')
    expect(create()).toBeInTheDocument()
    reopen('edit')
    expect(edit()).toHaveTextContent('Олена Коваль')
    expect(create()).toBeNull()
    reopen('archive')
    expect(archive()).toBeInTheDocument()
    expect(edit()).toBeNull()
    reopen('edit')
    expect(archive()).toBeNull()
    reopen('archive')
    reopen('create')
    expect(archive()).toBeNull()
    reopen('archive')
    expect(create()).toBeNull()
  })
})

// SP-H-1 (PR #1857): users.md §2.3, the detail beside the tablet list from 900 px.
describe('/users on a wide tablet', () => {
  const PERMISSIONS = { tabs: ['overview', 'requisites'], actions: [], fields: {} }
  const profiles: Record<string, unknown> = {}
  const profileCalls = () =>
    apiGet.mock.calls.map(([url]) => String(url)).filter((url) => /^\/users\/[^?]/.test(url))
  const rows: (Omit<typeof USER, 'archivedAt'> & { archivedAt: string | null })[] = [USER, HR]
  beforeEach(() => {
    for (const key of Object.keys(profiles)) delete profiles[key]
    for (const user of [...rows, ARCHIVED]) profiles[user.id] = { user, permissions: PERMISSIONS }
    apiGet.mockImplementation((url: string) => {
      const id = /^\/users\/([^/?]+)$/.exec(url)?.[1]
      if (!id) return Promise.resolve({ data: rows })
      const answer = profiles[id]
      if (answer === 'on its way') return new Promise(() => {})
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve({ data: answer })
    })
  })
  const pane = () => screen.getByTestId('user-pane')
  const pick = async (id: string) =>
    userEvent.click(
      within(await screen.findByTestId(`user-row-${id}`)).getByRole('button', {
        name: /@|Архівовано/,
      }),
    )

  it.each([
    [899, false],
    [900, true],
    [1023, true],
  ])('%i px: two panes %s', async (px, two) => {
    renderRoute(px)
    await screen.findByTestId('user-row-u-1')
    expect(screen.queryByTestId('user-pane-empty') !== null).toBe(two)
    expect(profileCalls()).toEqual([])
  })

  it('a picked row is shown beside, with one profile request', async () => {
    renderRoute(960)
    expect(await screen.findByText('Оберіть користувача')).toBeInTheDocument()
    await pick('h-1')
    expect(pane()).toHaveAccessibleName('Ганна Кадри')
    expect(within(pane()).getByText('hanna@example.com')).toBeInTheDocument()
    expect(screen.getByTestId('user-row-h-1')).toHaveAttribute('data-selected', 'true')
    expect(await within(pane()).findByText('Відкрити профіль')).toBeInTheDocument()
    expect(profileCalls()).toEqual(['/users/h-1'])
    await pick('u-1')
    expect(pane()).toHaveAccessibleName('Олена Коваль')
    expect(screen.getByTestId('user-row-h-1')).not.toHaveAttribute('data-selected')
    await within(pane()).findByText('Відкрити профіль')
    expect(profileCalls()).toEqual(['/users/h-1', '/users/u-1'])
  })

  it.each([HR, ARCHIVED])('beside the list $id can be edited, archived or not', async (user) => {
    const permissions = { ...PERMISSIONS, actions: ['edit-profile', 'change-requisites'] }
    profiles[user.id] = { user, permissions }
    rows.push(ARCHIVED)
    renderRoute(960)
    await pick(user.id)
    rows.pop()
    expect(await within(pane()).findByText('Реквізити для виплат')).toBeInTheDocument()
    const offered = within(pane()).queryAllByRole('button', { name: /Редагувати|Змінити/ })
    expect(offered.map((one) => one.getAttribute('aria-label') ?? one.textContent)).toEqual([
      'Редагувати',
      'Змінити реквізити',
    ])
    const back = within(pane()).queryByRole('button', { name: 'Відновити з архіву' })
    expect(back !== null).toBe(user === ARCHIVED)
    // «Архівувати» stands behind «⋯».
    expect(within(pane()).queryByTestId('user-pane-more') === null).toBe(user === ARCHIVED)
    await userEvent.click(within(pane()).getByTestId('user-pane-edit'))
    expect(screen.getByRole('dialog', { name: 'edit-stub' })).toHaveTextContent(user.displayName)
  })

  it('a failed profile keeps the contacts and is asked again on request', async () => {
    profiles['h-1'] = new Error('down')
    renderRoute(960)
    await pick('h-1')
    const again = await within(pane()).findByRole('button', { name: /Повторити/ })
    const focused = vi.spyOn(HTMLElement.prototype, 'focus')
    expect(within(pane()).getByText('hanna@example.com')).toBeInTheDocument()
    expect(within(pane()).getByText('Відкрити профіль')).toBeInTheDocument()
    profiles['h-1'] = { user: HR, permissions: PERMISSIONS }
    await userEvent.click(again)
    await waitFor(() =>
      expect(within(pane()).queryByRole('button', { name: /Повторити/ })).toBeNull(),
    )
    expect(profileCalls()).toHaveLength(2)
    // R2-DS-L-1: the pressed button is gone, the focus is not.
    expect(pane()).toHaveFocus()
    expect(focused.mock.lastCall).toEqual([{ preventScroll: true }])
    focused.mockRestore()
  })

  it('a retry that helps leaves a focus that has moved on alone', async () => {
    profiles['h-1'] = new Error('down')
    renderRoute(960)
    await pick('h-1')
    const again = await within(pane()).findByRole('button', { name: /Повторити/ })
    profiles['h-1'] = { user: HR, permissions: PERMISSIONS }
    fireEvent.click(again)
    act(() => again.focus())
    act(() => again.blur())
    const taken = vi.spyOn(pane(), 'focus')
    await waitFor(() =>
      expect(within(pane()).queryByRole('button', { name: /Повторити/ })).toBeNull(),
    )
    expect(taken).not.toHaveBeenCalled()
  })

  it('a pick keeps the focus in the list; only code can focus the pane', async () => {
    renderRoute(960)
    const button = async (id: string) =>
      within(await screen.findByTestId(`user-row-${id}`)).getByRole('button', {
        name: /@|Архівовано/,
      })
    await pick('h-1')
    expect(await button('h-1')).toHaveFocus()
    expect(pane()).toHaveAttribute('tabindex', '-1')
    await within(pane()).findByText('Відкрити профіль')
    expect(await button('h-1')).toHaveFocus()
    await pick('u-1')
    expect(await button('u-1')).toHaveFocus()
    // The search field would bring the keyboard up. Only a call tells it: React gives a focus that
    // was taken during its commit back.
    const taken = vi.spyOn(screen.getByTestId('users-touch-search'), 'focus')
    fireEvent.click(await button('h-1'))
    expect(pane()).toHaveAccessibleName('Ганна Кадри')
    expect(taken).not.toHaveBeenCalled()
  })

  it('a pane that goes away with the search field takes nothing down', async () => {
    renderRoute(960)
    await pick('h-1')
    act(() => address.set({ q: 'Олена' }))
    const clear = await screen.findByRole('button', { name: 'Зняти вибір' })
    screen.getByTestId('users-touch-search').removeAttribute('data-testid')
    await userEvent.click(clear)
    expect(screen.getByTestId('user-pane-empty')).toBeInTheDocument()
  })

  it('says when the user was added and leads to the profile once it has answered', async () => {
    profiles['h-1'] = 'on its way'
    profiles['u-1'] = {
      user: { ...USER, createdAt: new Date().toISOString() },
      permissions: PERMISSIONS,
    }
    renderRoute(960)
    await pick('h-1')
    expect(within(pane()).getByText(/^Додано \S/)).toBeInTheDocument()
    expect(within(pane()).queryByText('Відкрити профіль')).toBeNull()
    await pick('u-1')
    expect(await within(pane()).findByText('Відкрити профіль')).toHaveAttribute(
      'data-to',
      '/profile/$userId u-1',
    )
    expect(within(pane()).getByText('Додано щойно')).toBeInTheDocument()
  })

  it.each([
    ['BANK_UAH', ['requisites'], true],
    ['BANK_UAH', ['overview'], false],
    // «Не вказано», as the profile says it.
    [null, ['requisites'], true],
  ])('paid by %s, tabs %s: payout details %s', async (paymentMethod, tabs, shown) => {
    profiles['h-1'] = { user: { ...HR, paymentMethod }, permissions: { ...PERMISSIONS, tabs } }
    renderRoute(960)
    await pick('h-1')
    await within(pane()).findByText('Відкрити профіль')
    expect(within(pane()).queryByText('Реквізити для виплат') !== null).toBe(shown)
  })

  it('one cannot archive oneself, and the menu says so', async () => {
    const own = { ...HR, id: 'viewer-1', role: 'ADMIN' }
    rows.push(own)
    profiles['viewer-1'] = { user: own, permissions: PERMISSIONS }
    try {
      renderRoute(960)
      await pick('viewer-1')
      await userEvent.click(within(pane()).getByTestId('user-pane-more'))
      expect(await screen.findByRole('menuitem', { name: /Архівувати/ })).toHaveTextContent(
        'Не можна архівувати себе',
      )
    } finally {
      rows.length = 2
    }
  })

  it('a search that hides the picked user leaves the pane; «Зняти вибір» empties it', async () => {
    renderRoute(960)
    await pick('h-1')
    const gone = 'Цього користувача немає в поточних результатах.'
    expect(screen.queryByText(gone)).toBeNull()
    act(() => address.set({ q: 'Олена' }))
    expect(await screen.findByText(gone)).toBeInTheDocument()
    expect(pane()).toHaveAccessibleName('Ганна Кадри')
    await userEvent.click(screen.getByRole('button', { name: 'Зняти вибір' }))
    expect(screen.getByTestId('user-pane-empty')).toBeInTheDocument()
    expect(screen.getByTestId('users-touch-search')).toHaveFocus()
  })

  it('does not call the picked user missing before the other list has come', async () => {
    renderRoute(960)
    await pick('h-1')
    const gone = 'Цього користувача немає в поточних результатах.'
    let land = (_: { data: unknown[] }) => {}
    apiGet.mockImplementation(() => new Promise((resolve) => (land = resolve)))
    const asked = apiGet.mock.calls.length
    act(() => address.set({ status: 'archived' }))
    await waitFor(() => expect(apiGet.mock.calls.length).toBeGreaterThan(asked))
    expect(pane()).toHaveAccessibleName('Ганна Кадри')
    expect(screen.queryByText(gone)).toBeNull()
    await act(async () => land({ data: [] }))
    expect(await screen.findByText(gone)).toBeInTheDocument()
  })

  it('nor when the other list did not load', async () => {
    renderRoute(960)
    await pick('h-1')
    apiGet.mockRejectedValue(new Error('down'))
    act(() => address.set({ status: 'archived' }))
    expect(await screen.findByText('Не вдалося завантажити користувачів')).toBeInTheDocument()
    expect(pane()).toHaveAccessibleName('Ганна Кадри')
    expect(screen.queryByText('Цього користувача немає в поточних результатах.')).toBeNull()
  })

  it('brought back in the pane, the user is named so there', async () => {
    rows.push(ARCHIVED)
    try {
      address.search = { status: 'all' }
      renderRoute(960)
      await pick('a-1')
      expect(within(pane()).queryByText('Відновлено')).toBeNull()
      askUnarchive.mockClear()
      // The search takes the row away, so only the pane is left to ask.
      act(() => address.set({ status: 'all', q: 'Ганна' }))
      await waitFor(() => expect(screen.queryByTestId('user-row-a-1')).toBeNull())
      const [, asked] = askUnarchive.mock.calls.findLast(([id]) => id === 'a-1')!
      act(() => (asked as { onRestored: () => void }).onRestored())
      expect(within(pane()).getByText('Відновлено')).toBeInTheDocument()
      expect(within(pane()).queryByTestId('user-pane-restore')).toBeNull()
    } finally {
      rows.length = 2
    }
  })

  it('edits and archives from the pane', async () => {
    renderRoute(960)
    await pick('h-1')
    // Beside the pane the create button is an icon, and the filters wrap instead of scrolling.
    expect(screen.getByRole('button', { name: 'Додати користувача' })).toHaveClass('h-11', 'w-11')
    expect(screen.getByTestId('users-filter-row')).toHaveClass('flex-wrap')
    expect(within(pane()).getByTestId('user-pane-avatar')).not.toHaveClass('opacity-60')
    const edit = within(pane()).getByRole('button', { name: 'Редагувати' })
    expect(edit).toHaveClass('h-11')
    await userEvent.click(edit)
    expect(screen.getByRole('dialog', { name: 'edit-stub' })).toHaveTextContent('Ганна Кадри')
    await userEvent.click(screen.getByRole('button', { name: 'close-edit-stub' }))
    await waitFor(() => expect(edit).toHaveFocus())
    await userEvent.click(within(pane()).getByRole('button', { name: 'Дії: Ганна Кадри' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Архівувати' }))
    expect(screen.getByRole('alertdialog', { name: 'archive-stub' })).toHaveTextContent(
      'Ганна Кадри',
    )
  })

  // R2-DS-M-1, R2-CR-L-1: the list and the profile answer in any order.
  describe('the user is archived or comes back', () => {
    const listOf = (qc: QueryClient, archived: string | null, id: string) =>
      act(() =>
        qc.setQueriesData<typeof rows>({ queryKey: ['users-admin'] }, (old) =>
          old?.map((row) => (row.id === id ? { ...row, archivedAt: archived } : row)),
        ),
      )
    const askProfile = (qc: QueryClient, id: string) =>
      act(() => qc.refetchQueries({ queryKey: ['user-profile', id] }))
    const open = async (id: string) => {
      rows.push(ARCHIVED)
      address.search = { status: 'all' }
      const qc = renderRoute(960)
      await pick(id)
      await within(pane()).findByText('Відкрити профіль')
      await waitFor(() => expect(within(pane()).queryByTestId('user-pane-avatar')).toBeVisible())
      return qc
    }
    afterEach(() => {
      rows.length = 2
    })

    it.each(['list', 'profile'] as const)(
      'comes back, the %s answers first: the pane has the focus and the new actions',
      async (first) => {
        const qc = await open('a-1')
        profiles['a-1'] = { user: { ...ARCHIVED, archivedAt: null }, permissions: PERMISSIONS }
        act(() => within(pane()).getByTestId('user-pane-restore').focus())
        const answers = [() => listOf(qc, null, 'a-1'), () => askProfile(qc, 'a-1')]
        if (first === 'profile') answers.reverse()
        await answers[0]!()
        await waitFor(() => expect(within(pane()).queryByTestId('user-pane-restore')).toBeNull())
        expect(within(pane()).getByTestId('user-pane-edit')).toBeInTheDocument()
        expect(pane()).toHaveFocus()
        await answers[1]!()
        expect(pane()).toHaveFocus()
        expect(within(pane()).queryByTestId('user-pane-restore')).toBeNull()
      },
    )

    it.each(['list', 'profile'] as const)(
      'is archived, the %s answers first: the pane has the focus and only the way back',
      async (first) => {
        const qc = await open('h-1')
        const archivedAt = ARCHIVED.archivedAt
        profiles['h-1'] = { user: { ...HR, archivedAt }, permissions: PERMISSIONS }
        act(() => within(pane()).getByTestId('user-pane-more').focus())
        const answers = [() => listOf(qc, archivedAt, 'h-1'), () => askProfile(qc, 'h-1')]
        if (first === 'profile') answers.reverse()
        await answers[0]!()
        await within(pane()).findByTestId('user-pane-restore')
        expect(within(pane()).queryByTestId('user-pane-more')).toBeNull()
        expect(pane()).toHaveFocus()
        await answers[1]!()
        expect(pane()).toHaveFocus()
        expect(within(pane()).getByTestId('user-pane-restore')).toBeInTheDocument()
      },
    )

    it('is archived before the dialog closes: the pane has the focus once it is closed', async () => {
      dialog.realArchive = true
      const qc = await open('h-1')
      await userEvent.click(within(pane()).getByTestId('user-pane-more'))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Архівувати' }))
      await screen.findByTestId('archive-confirm-dialog')
      await listOf(qc, ARCHIVED.archivedAt, 'h-1')
      expect(pane()).not.toHaveFocus()
      await userEvent.keyboard('{Escape}')
      await waitFor(() =>
        expect(screen.queryByTestId('archive-confirm-dialog')).not.toBeInTheDocument(),
      )
      await waitFor(() => expect(pane()).toHaveFocus())
    })

    it('a profile that cannot be asked again does not bring the old actions back, and says it is old', async () => {
      const qc = await open('a-1')
      expect(within(pane()).queryByTestId('profile-stale')).toBeNull()
      profiles['a-1'] = new Error('down')
      await listOf(qc, null, 'a-1')
      await askProfile(qc, 'a-1')
      expect(await within(pane()).findByTestId('profile-stale')).toBeInTheDocument()
      expect(within(pane()).queryByTestId('user-pane-restore')).toBeNull()
      expect(within(pane()).getByTestId('user-pane-edit')).toBeInTheDocument()
    })

    it('gone from the list, the user is what the profile says', async () => {
      const qc = await open('h-1')
      profiles['h-1'] = {
        user: { ...HR, archivedAt: ARCHIVED.archivedAt },
        permissions: PERMISSIONS,
      }
      await askProfile(qc, 'h-1')
      await new Promise((later) => setTimeout(later, 5))
      act(() =>
        qc.setQueriesData<typeof rows>({ queryKey: ['users-admin'] }, (old) =>
          old?.filter((row) => row.id !== 'h-1'),
        ),
      )
      expect(await within(pane()).findByTestId('user-pane-restore')).toBeInTheDocument()
    })

    it('told by both in the same moment, the profile stands', async () => {
      const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
      try {
        const qc = await open('h-1')
        await listOf(qc, ARCHIVED.archivedAt, 'h-1')
        // The list row says it by now.
        await waitFor(() => expect(screen.getByTestId('user-row-h-1')).toHaveTextContent(/архів/i))
        expect(within(pane()).getByTestId('user-pane-more')).toBeInTheDocument()
        expect(within(pane()).queryByTestId('user-pane-restore')).toBeNull()
      } finally {
        now.mockRestore()
      }
    })

    it('the focus does not scroll the pane', async () => {
      const qc = await open('a-1')
      act(() => within(pane()).getByTestId('user-pane-restore').focus())
      const focused = vi.spyOn(HTMLElement.prototype, 'focus')
      await listOf(qc, null, 'a-1')
      await waitFor(() => expect(within(pane()).queryByTestId('user-pane-restore')).toBeNull())
      expect(focused.mock.calls).toEqual([[{ preventScroll: true }]])
      focused.mockRestore()
    })

    it('«Відновити» brings this user back, and says so while it waits', async () => {
      const qc = await open('a-1')
      const restore = () => within(pane()).getByTestId('user-pane-restore')
      expect(askUnarchive).toHaveBeenCalledWith('a-1', {
        name: 'Ігор Архів',
        role: 'SENIOR',
        onRestored: expect.any(Function),
      })
      expect(askUnarchive.mock.calls.flat()).not.toContainEqual({})
      expect(restore()).not.toHaveAttribute('aria-disabled')
      expect(restore()).not.toHaveAttribute('aria-busy')
      unarchive.mutate.mockClear()
      await userEvent.click(restore())
      expect(unarchive.mutate).toHaveBeenCalledOnce()
      unarchive.isPending = true
      try {
        await askProfile(qc, 'a-1')
        act(() => address.set({ status: 'all', q: 'Ігор' }))
        await waitFor(() => expect(restore()).toHaveAttribute('aria-disabled', 'true'))
        expect(restore()).toHaveAttribute('aria-busy', 'true')
        unarchive.mutate.mockClear()
        await userEvent.click(restore())
        expect(unarchive.mutate).not.toHaveBeenCalled()
      } finally {
        unarchive.isPending = false
      }
    })

    it('a focus elsewhere is left alone', async () => {
      const qc = await open('a-1')
      act(() => within(pane()).getByTestId('user-pane-restore').focus())
      act(() => screen.getByTestId('users-touch-search').focus())
      await listOf(qc, null, 'a-1')
      await waitFor(() => expect(within(pane()).queryByTestId('user-pane-restore')).toBeNull())
      expect(screen.getByTestId('users-touch-search')).toHaveFocus()
    })
  })

  it('another ADMIN has no actions, an archived user is edited or comes back', async () => {
    const admin = { ...HR, id: 'ad-1', displayName: 'Аліса Друга', role: 'ADMIN' }
    profiles['ad-1'] = { user: admin, permissions: PERMISSIONS }
    rows.push(admin, ARCHIVED)
    try {
      address.search = { status: 'all' }
      renderRoute(960)
      await pick('ad-1')
      expect(within(pane()).queryByTestId('user-pane-edit')).toBeNull()
      expect(within(pane()).queryByTestId('user-pane-more')).toBeNull()
      expect(within(pane()).queryByTestId('user-pane-restore')).toBeNull()
      await pick('a-1')
      expect(within(pane()).getByTestId('user-pane-edit')).toBeInTheDocument()
      expect(within(pane()).queryByTestId('user-pane-more')).toBeNull()
      expect(within(pane()).getByTestId('user-pane-restore')).toHaveTextContent(
        'Відновити з архіву',
      )
      expect(within(pane()).getByText(/^Архівовано /)).toBeInTheDocument()
      expect(within(pane()).getByTestId('user-pane-avatar')).toHaveClass('opacity-60')
      expect(within(pane()).getByTestId('user-pane-restore-icon')).not.toHaveClass('invisible')
      // Waiting, the icon keeps its place and the button takes no second press.
      unarchive.isPending = true
      await pick('ad-1')
      await pick('a-1')
      expect(within(pane()).getByTestId('user-pane-restore-icon')).toHaveClass('invisible')
      await userEvent.click(within(pane()).getByTestId('user-pane-restore'))
      expect(unarchive.mutate).not.toHaveBeenCalled()
    } finally {
      unarchive.isPending = false
      rows.length = 2
    }
  })
})

describe('a person brought back from the archive', () => {
  const archived = ['a', 'b', 'c'].map((id) => ({
    ...USER,
    id,
    displayName: `Архівна ${id}`,
    email: `${id}@example.com`,
    archivedAt: '2026-12-01T10:00:00.000Z',
  }))
  const row = (id: string) => screen.getByTestId(`user-row-${id}`)
  const order = () => screen.getAllByTestId(/^user-row-[abc]$/).map((one) => one.dataset.testid)
  const restoreIn = (id: string) =>
    within(row(id)).queryByRole('button', { name: /^Відновити з архіву/ })

  it.each([375, 768, 1440])('%i px: the row stays in its place and says so', async (px) => {
    apiGet.mockResolvedValue({ data: archived })
    address.search = { status: 'archived' }
    const qc = renderRoute(px)
    await screen.findByTestId('user-row-b')
    const before = order()
    const [, asked] = askUnarchive.mock.calls.findLast(([id]) => id === 'b')!
    act(() => (asked as { onRestored: () => void }).onRestored())

    // The archive that the server answers after it has one person less.
    apiGet.mockResolvedValue({ data: archived.filter(({ id }) => id !== 'b') })
    await act(async () => {
      await qc.invalidateQueries()
      await new Promise((drawn) => setTimeout(drawn))
    })
    expect(order()).toEqual(before)
    expect(row('b')).toHaveTextContent('Відновлено')
    expect(row('b')).not.toHaveTextContent('Архівовано')
    expect(restoreIn('b')).toBeNull()
    expect(row('a')).not.toHaveTextContent('Відновлено')
    expect(restoreIn('a')).not.toBeNull()
    expect(screen.getByTestId('users-count')).toHaveTextContent(/^2 в архіві$/)

    // Somebody archived the same person again.
    apiGet.mockResolvedValue({
      data: archived.map((one) =>
        one.id === 'b' ? { ...one, archivedAt: '2026-12-02T10:00:00.000Z' } : one,
      ),
    })
    await act(async () => {
      await qc.invalidateQueries()
      await new Promise((drawn) => setTimeout(drawn))
    })
    expect(order()).toEqual(before)
    expect(row('b')).not.toHaveTextContent('Відновлено')
    expect(restoreIn('b')).not.toBeNull()
    expect(screen.getByTestId('users-count')).toHaveTextContent(/^3 в архіві$/)
  })

  it('among the active ones the row is an ordinary one as soon as a double press is over', async () => {
    renderRoute(375)
    const user = await screen.findByTestId('user-row-u-1')
    const [, asked] = askUnarchive.mock.calls.findLast(([id]) => id === 'u-1')!
    act(() => (asked as { onRestored: () => void }).onRestored())
    expect(user).toHaveTextContent('Відновлено')
    await waitFor(() => expect(user).not.toHaveTextContent('Відновлено'), { timeout: 3_000 })
    expect(screen.getByTestId('user-row-u-1')).toBeInTheDocument()
  })

  it('a list that is asked for anew has only who belongs to it', async () => {
    apiGet.mockResolvedValue({ data: archived })
    address.search = { status: 'archived' }
    const qc = renderRoute(375)
    await screen.findByTestId('user-row-b')
    const [, asked] = askUnarchive.mock.calls.findLast(([id]) => id === 'b')!
    act(() => (asked as { onRestored: () => void }).onRestored())
    apiGet.mockResolvedValue({ data: archived.filter(({ id }) => id !== 'b') })
    await act(() => qc.invalidateQueries())
    expect(row('b')).toBeInTheDocument()
    act(() => address.set({ status: 'archived', q: 'Архівна' }))
    await waitFor(() => expect(screen.queryByTestId('user-row-b')).toBeNull())
    expect(order()).toEqual(['user-row-a', 'user-row-c'])
  })

  it.each([
    // The actions of a phone row are behind it, under a swipe or a long press.
    [375, 0],
    [768, 1],
    [1440, 2],
  ])('%i px, among all: the row stays and has its %i buttons', async (px, buttons) => {
    apiGet.mockResolvedValue({ data: archived })
    address.search = { status: 'all' }
    const qc = renderRoute(px)
    await screen.findByTestId('user-row-b')
    const before = order()
    const [, asked] = askUnarchive.mock.calls.findLast(([id]) => id === 'b')!
    act(() => (asked as { onRestored: () => void }).onRestored())
    expect(row('b')).toHaveTextContent('Відновлено')

    apiGet.mockResolvedValue({
      data: archived.map((one) => (one.id === 'b' ? { ...one, archivedAt: null } : one)),
    })
    await act(async () => {
      await qc.invalidateQueries()
      await new Promise((drawn) => setTimeout(drawn, 20))
    })
    expect(order()).toEqual(before)
    expect(row('b')).not.toHaveTextContent('Відновлено')
    expect(restoreIn('b')).toBeNull()
    expect(within(row('b')).queryAllByRole('button')).toHaveLength(buttons)
  })
})

// FR-CR-L-1 (PR #1857): the layer over the list takes only the presses of a pointer.
describe('/users: the form beside the list has unsaved values', () => {
  const typed = 'Ганна Інша'
  const name = () => screen.getByTestId('user-dialog-name')
  const question = () => screen.queryByTestId('user-dialog-leave')
  const click = (testId: string) => userEvent.click(screen.getByTestId(testId))

  beforeEach(async () => {
    dropWrite('w')
    dialog.realEdit = true
    apiGet.mockImplementation((url: string) =>
      Promise.resolve({ data: url.startsWith('/users?') || url === '/users' ? [USER, HR] : [] }),
    )
  })
  afterEach(() => act(() => dropWrite('w')))

  async function typeForHr() {
    renderRoute(1440)
    await userEvent.click(await screen.findByTestId('user-row-edit-h-1'))
    fireEvent.change(await screen.findByTestId('user-dialog-name'), { target: { value: typed } })
  }

  it.each([
    [
      '«Редагувати» of another person',
      () => click('user-row-edit-u-1'),
      () => expect(name()).toHaveValue('Олена Коваль'),
    ],
    [
      '«Архівувати» of another person',
      async () => {
        await click('user-row-menu-u-1')
        await userEvent.click(screen.getByRole('menuitem', { name: 'Архівувати' }))
      },
      () =>
        expect(screen.getByRole('alertdialog', { name: 'archive-stub' })).toHaveTextContent(
          'Олена Коваль',
        ),
    ],
    [
      '«Додати користувача»',
      () => click('users-create-button'),
      () => expect(screen.getByRole('dialog', { name: 'create-stub' })).toBeInTheDocument(),
    ],
    [
      '«Відкрити» of a banner',
      () => click('user-write-act'),
      () => expect(name()).toHaveValue('Олена Коваль'),
    ],
    [
      'an archive that asks to come back',
      () => act(async () => dialog.reopen.archive?.(USER as never)),
      () =>
        expect(screen.getByRole('alertdialog', { name: 'archive-stub' })).toHaveTextContent(
          'Олена Коваль',
        ),
    ],
  ])('%s asks first', async (what, ask, opened) => {
    if (what.includes('banner'))
      putWrite({
        id: 'w',
        kind: 'edit',
        state: 'failed',
        userId: 'u-1',
        name: 'Олена',
        open: false,
        holdsValues: false,
      })
    await typeForHr()
    await ask()
    expect(question()).toHaveTextContent('Вийти без збереження?')
    await click('user-dialog-leave-safe')
    expect(question()).toBeNull()
    expect(name()).toHaveValue(typed)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.queryByRole('dialog', { name: 'create-stub' })).toBeNull()

    await ask()
    await click('user-dialog-leave-act')
    await waitFor(opened)
    expect(question()).toBeNull()
    expect(screen.queryByDisplayValue(typed)).toBeNull()
  })

  it('«Редагувати» of the same person: the form is already open, nothing is asked', async () => {
    await typeForHr()
    await click('user-row-edit-h-1')
    expect(question()).toBeNull()
    expect(name()).toHaveValue(typed)
  })

  it('«Додати користувача» over a new person: the form is already open, nothing is asked', async () => {
    dialog.realCreate = true
    renderRoute(1440)
    await screen.findByTestId('user-row-h-1')
    await click('users-create-button')
    fireEvent.change(await screen.findByTestId('user-dialog-name'), { target: { value: typed } })
    await click('users-create-button')
    expect(question()).toBeNull()
    expect(name()).toHaveValue(typed)
  })
})
