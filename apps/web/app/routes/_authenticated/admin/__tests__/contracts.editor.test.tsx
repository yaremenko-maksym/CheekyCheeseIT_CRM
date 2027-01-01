/**
 * One contract template: reading, editing and the publish. The router, the query client and the
 * draft are real; the server is `contracts-harness`, CodeMirror is a text area.
 */
import { useState } from 'react'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { QueryClient } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setViewport } from '@/components/shell/__tests__/shell-test-utils'
import { loadCatalog } from '@/test/i18n'
import { expectRoutePendingPhases } from '@/test/route-pending'
import { QUIET_MS } from '@/hooks/use-quiet-start'
import {
  accept,
  api,
  noAnswer,
  publishButton,
  refused,
  renderAt,
  resetServer,
  row,
  server,
  setOnline,
} from './contracts-harness'

vi.mock('@/lib/axios', async () => ({ api: (await import('./contracts-harness')).api }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
const auth = vi.hoisted(() => ({
  user: { id: 'admin-1', role: 'ADMIN' } as { id: string; role: string } | null,
  changed: () => {},
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => {
    const [, render] = useState(0)
    auth.changed = () => render((n) => n + 1)
    return { user: auth.user }
  },
}))
vi.mock('@/hooks/use-company-details', () => ({
  useCompanyDetails: () => ({ data: { companyName: 'Test Company' } }),
}))
const view = vi.hoisted(() => ({
  dispatch: vi.fn(),
  focus: vi.fn(),
  tokens: undefined as unknown,
  /** `false`: the editor is still on its way. */
  drawn: true,
  state: { replaceSelection: (text: string) => ({ insert: text }) },
}))
vi.mock('../components/publish/CodeEditor', () => ({
  default: function Editor(props: {
    value: string
    label: string
    onChange: (value: string) => void
    viewRef: { current: unknown }
    tokens: unknown
  }) {
    props.viewRef.current = view.drawn ? view : null
    view.tokens = props.tokens
    return (
      <textarea
        aria-label={props.label}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
    )
  },
}))

import { toast } from 'sonner'
import { Route } from '../contracts.$role'
import { Route as AdminRoute } from '../route'

const show = (width = 1024, role = 'senior') =>
  renderAt(`/admin/contracts/${role}`, width, {
    list: () => <p>list page</p>,
    editor: Route.options.component!,
  })
const text = () => screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Текст шаблону' })
const type = async (value: string) => fireEvent.change(await text(), { target: { value } })
const openConfirm = async () => {
  fireEvent.click(screen.getByTestId('publish-template-button'))
  return screen.findByRole('alertdialog')
}
const shownVersion = (label: string) =>
  waitFor(() => expect(screen.getByTestId('template-version')).toHaveTextContent(label))
const button = (name: string) => screen.getByRole('button', { name })
const OFFLINE = 'Немає з’єднання, тож нічого не надіслано. Спробуйте ще раз, коли воно з’явиться'
/** The app's client asks a failed read once more; here a moment later. */
const retryReads = (client: QueryClient) =>
  client.setDefaultOptions({ queries: { retry: 1, retryDelay: 20 } })
const later = () => act(() => new Promise((done) => setTimeout(done, 60)))
const current = () =>
  api.get.mock.calls.filter(([url]) => url === '/contracts/templates/current/SENIOR').length

beforeEach(async () => {
  vi.clearAllMocks()
  resetServer()
  auth.user = { id: 'admin-1', role: 'ADMIN' }
  URL.createObjectURL = vi.fn(() => 'blob:pdf')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(Route, 'useParams').mockImplementation(
    () => useParams({ strict: false } as never) as { role: string },
  )
  await loadCatalog('uk')
})

afterEach(() => setOnline(true))

describe('opening', () => {
  it('shows the published text with its version, and asks for it once', async () => {
    await show()

    expect(await text()).toHaveValue('line one\nline two {{employeeName}}\n')
    expect(screen.getByTestId('contract-editor-wrapper')).toHaveClass('border-input-border')
    expect(screen.getByRole('heading', { level: 2, name: 'Сеньйор' })).toBeInTheDocument()
    expect(screen.getByText('Версія 3')).toBeInTheDocument()
    expect(screen.queryByText('Є неопубліковані зміни')).not.toBeInTheDocument()
    expect(screen.getByTestId('back-button')).toHaveAttribute('href', '/admin/contracts')
    expect(current()).toBe(1)
  })

  // `manager` is a real role that signs no contract: its template would have no reader.
  it.each(['bogus', 'admin', 'manager'])(
    '/%s is no template: back to the list, nothing asked',
    async (role) => {
      const { router } = await show(1024, role)

      expect(await screen.findByText('list page')).toBeInTheDocument()
      expect(api.get).not.toHaveBeenCalled()
      // In place of the bad address: «back» does not lead to it again.
      expect(router.history.length).toBe(2)
    },
  )

  it('shows no skeleton before the pending delay, then the skeleton', async () => {
    api.get.mockReturnValue(new Promise(() => {}))
    await show()
    await expectRoutePendingPhases()
    expect(screen.queryByTestId('publish-template-button')).not.toBeInTheDocument()
  })

  it('a failed load offers no empty editor to publish, only another try', async () => {
    api.get.mockRejectedValueOnce(refused(500))
    await show()

    expect(await screen.findByTestId('load-failed')).toBeInTheDocument()
    expect(screen.queryByTestId('publish-template-button')).not.toBeInTheDocument()
    await userEvent.setup().click(button('Повторити'))
    expect(await text()).toHaveValue('line one\nline two {{employeeName}}\n')
  })

  it('from inside Admin the focus goes to the role and stays there while the template loads', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    let finish = () => {}
    api.get.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ data: server.current })
      }),
    )
    const { router } = await renderAt('/admin/contracts', 1024, {
      layout: AdminRoute.options.component!,
      list: () => <p>list page</p>,
      editor: Route.options.component!,
    })
    await screen.findByText('list page')
    act(() => void router.navigate({ to: '/admin/contracts/senior' } as never))

    const heading = await screen.findByRole('heading', { level: 2, name: 'Сеньйор' })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(await screen.findByTestId('contract-editor-loading')).toBeInTheDocument()
    expect(heading).toHaveFocus()
    await act(async () => finish())
    await text()
    expect(heading).toHaveFocus()
  })

  it('a failed load keeps the name of the role and the way back', async () => {
    api.get.mockRejectedValueOnce(refused(500))
    await show()
    await screen.findByTestId('load-failed')
    expect(screen.getByRole('heading', { level: 2, name: 'Сеньйор' })).toBeInTheDocument()
    expect(screen.getByTestId('back-button')).toBeInTheDocument()
  })

  it('another try keeps the failure on the screen until there is an answer', async () => {
    api.get.mockRejectedValueOnce(refused(500))
    await show()
    await screen.findByTestId('load-failed')
    let answer = (_: unknown) => {}
    api.get.mockReturnValue(new Promise((done) => (answer = done)))
    fireEvent.click(button('Повторити'))
    await waitFor(() => expect(button('Повторити')).toHaveAttribute('aria-busy', 'true'))
    expect(screen.getByTestId('load-failed')).toBeInTheDocument()
    await act(async () => answer({ data: server.current }))
    expect(await text()).toHaveValue('line one\nline two {{employeeName}}\n')
  })

  it('opened offline shows no empty editor, and loads when the connection returns', async () => {
    setOnline(false)
    api.get.mockRejectedValue(noAnswer())
    await show()
    expect(await screen.findByTestId('load-failed')).toBeInTheDocument()
    expect(screen.queryByTestId('publish-template-button')).not.toBeInTheDocument()

    api.get.mockResolvedValue({ data: server.current })
    act(() => setOnline(true))
    expect(await text()).toHaveValue('line one\nline two {{employeeName}}\n')
  })

  it('a failed refresh keeps the draft, says that the data is old, and offers another try', async () => {
    const { client } = await show()
    await type('mine')
    api.get.mockRejectedValueOnce(refused(500))
    await act(() => client.refetchQueries({ queryKey: ['contract-template', 'SENIOR'] }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Не вдалося оновити. Показано дані, завантажені раніше.',
    )
    expect(await text()).toHaveValue('mine')
    fireEvent.click(button('Повторити'))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(await text()).toHaveValue('mine')
  })

  it('a role without a template starts empty: nothing to preview or publish until there is text', async () => {
    server.current = null
    await show()

    await text()
    expect(screen.queryByText(/^Версія/)).not.toBeInTheDocument()
    expect(screen.getByTestId('publish-template-button')).toBeDisabled()
    expect(screen.getByTestId('preview-template-button')).toBeDisabled()
    await type('  ')
    expect(screen.getByTestId('publish-template-button')).toBeDisabled()
    await type('first')
    const dialog = await openConfirm()
    expect(dialog).toHaveTextContent('БулоНе налаштовано')
    expect(dialog).toHaveTextContent('СтанеВерсія 1')
    fireEvent.click(publishButton())
    await shownVersion('Версія 1')
    expect(server.posts).toEqual([
      { targetRole: 'SENIOR', bodyMarkdown: 'first', customVariables: [] },
    ])
  })
})

describe('the draft', () => {
  it('says there are changes, and takes it back when they are undone', async () => {
    await show()
    await type('other')
    expect(screen.getByText('Є неопубліковані зміни')).toBeInTheDocument()
    await type('line one\nline two {{employeeName}}\n')
    expect(screen.queryByText('Є неопубліковані зміни')).not.toBeInTheDocument()
  })

  it('an undone change does not hold the page back from a newer version', async () => {
    const { client } = await show()
    await type('other')
    await type('line one\nline two {{employeeName}}\n')
    act(() => {
      client.setQueryData(
        ['contract-template', 'SENIOR'],
        row({ id: 'theirs', version: 4, bodyMarkdown: 'theirs' }),
      )
    })
    await waitFor(async () => expect(await text()).toHaveValue('theirs'))
    expect(screen.queryByTestId('version-conflict')).not.toBeInTheDocument()
  })

  it('closing the tab with changes asks too', async () => {
    await show()
    const close = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event
    }
    await text()
    expect(close().defaultPrevented).toBe(false)
    await type('other')
    const event = close()
    expect(event.defaultPrevented).toBe(true)
    expect(event.returnValue).toBe('')
  })

  it('leaving with changes asks first: staying keeps the text, leaving drops it', async () => {
    const { router } = await show()
    await type('other')

    fireEvent.click(screen.getByTestId('back-button'))
    const question = await screen.findByRole('alertdialog', { name: 'Покинути шаблон?' })
    expect(question).toHaveTextContent('Є неопубліковані зміни. Якщо перейти, їх буде втрачено.')
    for (const name of ['Залишитися', 'Покинути']) expect(button(name)).toHaveClass('h-11')
    fireEvent.click(button('Залишитися'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(router.state.location.pathname).toBe('/admin/contracts/senior')
    expect(await text()).toHaveValue('other')

    fireEvent.click(screen.getByTestId('back-button'))
    fireEvent.click(await screen.findByRole('button', { name: 'Покинути' }))
    expect(await screen.findByText('list page')).toBeInTheDocument()
  })

  it('leaving without changes asks nothing', async () => {
    await show()
    await text()
    fireEvent.click(screen.getByTestId('back-button'))
    expect(await screen.findByText('list page')).toBeInTheDocument()
  })

  it('survives a width change, and nothing is asked again', async () => {
    await show(1024)
    await type('other {{city}}')
    act(() => setViewport(375))
    expect(await screen.findByTestId('contract-template-text')).toHaveTextContent('other {{city}}')
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    act(() => setViewport(768))
    expect(await text()).toHaveValue('other {{city}}')
    expect(current()).toBe(1)
  })

  it('does not pass to another account in the same tab', async () => {
    await show()
    await type('text of the first admin')
    auth.user = { id: 'admin-2', role: 'ADMIN' }
    act(() => auth.changed())
    await waitFor(async () =>
      expect(await text()).toHaveValue('line one\nline two {{employeeName}}\n'),
    )
  })

  it('a session that ends under the page does not break it', async () => {
    await show()
    await text()
    auth.user = null
    act(() => auth.changed())
    expect(await text()).toBeInTheDocument()
  })
})

describe('publishing', () => {
  it('asks first, says what changes, and sends one request for one press', async () => {
    await show()
    await type('line one\nnew two\nnew three\nnew four\n')
    const dialog = await openConfirm()

    expect(within(dialog).getByRole('heading', { name: 'Опублікувати нову версію?' })).toBeVisible()
    expect(dialog).toHaveTextContent(
      'наступного онбордингу. Уже підготовлені контракти не зміняться.',
    )
    expect(dialog).toHaveTextContent('РольСеньйор')
    expect(dialog).toHaveTextContent('БулоВерсія 3')
    expect(dialog).toHaveTextContent('СтанеВерсія 4')
    expect(dialog).toHaveTextContent('Зміни+3 рядки, −1 рядок')
    expect(server.posts).toEqual([])

    act(() => {
      publishButton().click()
      publishButton().click()
    })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(server.posts).toEqual([
      {
        targetRole: 'SENIOR',
        bodyMarkdown: 'line one\nnew two\nnew three\nnew four\n',
        customVariables: [{ key: 'city', label: 'Місто', defaultValue: 'Київ' }],
      },
    ])
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Шаблон опубліковано')
    await shownVersion('Версія 4')
    expect(screen.queryByText('Є неопубліковані зміни')).not.toBeInTheDocument()
  })

  it('marks the list, and nothing else, as out of date; the next question starts closed', async () => {
    const { client } = await show()
    client.setQueryData(['contract-templates-all'], [])
    client.setQueryData(['other'], [])
    // A write somewhere else in the CRM is not this publish.
    void client
      .getMutationCache()
      .build(client, { mutationKey: ['other'], mutationFn: () => new Promise(() => {}) })
      .execute(undefined)
    await type('new')
    await openConfirm()
    fireEvent.click(button('Показати зміни'))
    fireEvent.click(publishButton())
    await waitFor(() =>
      expect(client.getQueryState(['contract-templates-all'])?.isInvalidated).toBe(true),
    )
    expect(client.getQueryState(['other'])?.isInvalidated).toBe(false)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await openConfirm()
    expect(button('Показати зміни')).toHaveAttribute('aria-expanded', 'false')
  })

  it('shows the lines on request, and says when nothing has changed', async () => {
    await show()
    await text()
    const dialog = await openConfirm()
    expect(dialog).toHaveTextContent('ЗміниБез змін')
    expect(screen.queryByTestId(/^markdown-diff/)).not.toBeInTheDocument()

    const toggle = button('Показати зміни')
    // under a finger both the button of the page and this one are 44 px
    expect(toggle).toHaveClass('h-11')
    expect(screen.getByTestId('publish-template-button')).toHaveClass('h-11')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).not.toHaveAttribute('aria-controls')
    expect(toggle).toHaveClass('text-primary')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-controls', 'publish-changes')
    expect(screen.getByTestId('markdown-diff-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('publish-variable-changes')).not.toBeInTheDocument()
    fireEvent.click(button('Сховати зміни'))
    expect(screen.queryByTestId(/^markdown-diff/)).not.toBeInTheDocument()
  })

  it.each([
    [
      'an indent, which makes a clause a code block',
      '    line one\nline two {{employeeName}}\n',
      '+1 рядок, −1 рядок',
      ['- line one', '+     line one', '  line two {{employeeName}}'],
    ],
    [
      'spaces after the last word',
      'line one\nline two {{employeeName}}  \n',
      '+1 рядок, −1 рядок',
      ['  line one', '- line two {{employeeName}}', '+ line two {{employeeName}}  '],
    ],
    [
      'an empty line at the start',
      '\nline one\nline two {{employeeName}}\n',
      '+1 рядок',
      ['+ ', '  line one\n  line two {{employeeName}}'],
    ],
    ['a removed line', 'line one\n', '−1 рядок', ['  line one', '- line two {{employeeName}}']],
  ])('counts and shows %s', async (_what, body, count, lines) => {
    await show()
    await type(body)
    const dialog = await openConfirm()
    expect(within(dialog).getByText(count)).toBeInTheDocument()
    fireEvent.click(button('Показати зміни'))
    expect(screen.getByTestId('markdown-diff').textContent).toBe(lines.join(''))
  })

  it('a change of line endings only is named, not counted line by line', async () => {
    server.current = row({ bodyMarkdown: 'line one\r\nline two' })
    await show()
    await type('line one\nline two\n')
    const dialog = await openConfirm()
    expect(within(dialog).getByText('Кінці рядків')).toBeInTheDocument()
    fireEvent.click(button('Показати зміни'))
    expect(screen.getByTestId('markdown-diff-endings')).toBeInTheDocument()
  })

  it('a text that became blank under the open question is not sent', async () => {
    const { client } = await show()
    await text()
    const dialog = await openConfirm()
    server.current = row({ bodyMarkdown: ' \n ' })
    act(() => void client.setQueryData(['contract-template', 'SENIOR'], server.current))
    await waitFor(() => expect(screen.getByLabelText('Текст шаблону')).toHaveValue(' \n '))
    fireEvent.click(publishButton())
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Шаблон порожній, тож його не надіслано',
    )
    expect(server.posts).toEqual([])
    expect(screen.queryByTestId('check-publish-button')).not.toBeInTheDocument()
  })

  it('offline nothing is sent, now or on the reconnect; the text waits for another press', async () => {
    const { client } = await show()
    retryReads(client)
    await type('mine')
    const dialog = await openConfirm()
    setOnline(false)
    api.get.mockRejectedValue(noAnswer())
    fireEvent.click(publishButton())
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(OFFLINE)
    expect(current()).toBe(1)
    expect(screen.getByTestId('cancel-button')).toBeEnabled()
    expect(screen.getByLabelText('Текст шаблону')).toHaveValue('mine')

    api.get.mockImplementation(() => Promise.resolve({ data: server.current }))
    act(() => setOnline(true))
    await later()
    expect(server.posts).toEqual([])
    fireEvent.click(publishButton())
    await shownVersion('Версія 4')
    expect(server.posts).toHaveLength(1)
  })

  it('the look before a publish is asked once: a late answer must not send it', async () => {
    const { client } = await show()
    retryReads(client)
    await type('mine')
    const dialog = await openConfirm()
    api.get.mockRejectedValueOnce(noAnswer())
    fireEvent.click(publishButton())
    await later()
    expect(server.posts).toEqual([])
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Не вдалося перевірити поточну версію, тож шаблон не надіслано',
    )
  })

  it('a connection lost during that look stops the publish', async () => {
    await show()
    await type('mine')
    const dialog = await openConfirm()
    api.get.mockImplementationOnce(() => {
      setOnline(false)
      return Promise.resolve({ data: server.current })
    })
    fireEvent.click(publishButton())
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(OFFLINE)
    expect(server.posts).toEqual([])
  })

  it('a refresh that is still running does not stand in for that look', async () => {
    const { client } = await show()
    await type('mine')
    await openConfirm()
    api.get.mockReturnValueOnce(new Promise(() => {}))
    act(() => void client.refetchQueries({ queryKey: ['contract-template', 'SENIOR'] }))
    // A read of another screen goes on.
    void client.fetchQuery({ queryKey: ['other'], queryFn: () => new Promise(() => {}) })
    fireEvent.click(publishButton())
    await shownVersion('Версія 4')
    expect(server.posts).toHaveLength(1)
    expect(client.getQueryState(['other'])?.fetchStatus).toBe('fetching')
  })

  it('cancel sends nothing and keeps the text', async () => {
    await show()
    await type('new')
    await openConfirm()
    fireEvent.click(button('Показати зміни'))
    fireEvent.click(screen.getByTestId('cancel-button'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(server.posts).toEqual([])
    expect(await text()).toHaveValue('new')
    await openConfirm()
    expect(screen.queryByTestId('markdown-diff')).not.toBeInTheDocument()
  })

  it('while there is no answer the button is busy, and neither Escape nor cancel hides it', async () => {
    let finish = () => {}
    server.answer = (sent) =>
      new Promise((resolve) => {
        finish = () => resolve(accept(sent))
      })
    const { client, router } = await show()
    await type('new')
    const dialog = await openConfirm()
    expect(publishButton()).not.toHaveAttribute('aria-busy')
    act(() => {
      publishButton().click()
      publishButton().click()
    })
    await waitFor(() => expect(server.posts).toHaveLength(1))
    // the name by which a second publish finds this one
    expect(client.isMutating({ mutationKey: ['publish-contract-template'] })).toBe(1)
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true')
    expect(publishButton()).toHaveAttribute('aria-busy', 'true')
    expect(publishButton()).toHaveTextContent('Опублікувати')
    expect(screen.getByTestId('cancel-button')).toBeDisabled()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()

    act(() => void router.navigate({ to: '/admin/contracts' } as never))
    expect(await screen.findByText('Покинути шаблон?')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Ще невідомо, чи шаблон опубліковано. Якщо перейти, перевірте версію у списку.',
      ),
    ).toBeInTheDocument()
    await act(async () => finish())
    // Published under the open question: nothing is left to lose, so the page goes on.
    expect(await screen.findByText('list page')).toBeInTheDocument()
  })

  it('a refusal stays in the question with its reason, and the text is kept', async () => {
    server.answer = () => Promise.reject(refused(400))
    await show()
    await type('new')
    const dialog = await openConfirm()
    fireEvent.click(publishButton())

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Не вдалося опублікувати шаблон. refused',
    )
    expect(toast.success).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('cancel-button'))
    await openConfirm()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(await screen.findByTestId('confirm-publish-button')).toBeEnabled()
  })
})

describe('a version published meanwhile', () => {
  it('is never covered: the publish stops before it is sent and the page says so', async () => {
    await show()
    await type('mine')
    server.current = row({ id: 'theirs', version: 4, bodyMarkdown: 'theirs' })
    await openConfirm()
    fireEvent.click(publishButton())

    expect(await screen.findByTestId('version-conflict')).toHaveTextContent(
      'Поки ви редагували, опубліковано версію 4. Ваш текст лишився тут.',
    )
    expect(server.posts).toEqual([])
    expect(screen.queryByTestId('publish-confirm-dialog')).not.toBeInTheDocument()
    expect(screen.getByTestId('publish-template-button')).toBeDisabled()
    expect(await text()).toHaveValue('mine')
    // The page itself says it, once.
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('a template that is gone meanwhile is said in words too', async () => {
    const { client } = await show()
    await type('mine')
    server.current = null
    await act(() => client.refetchQueries({ queryKey: ['contract-template', 'SENIOR'] }))
    expect(await screen.findByTestId('version-conflict')).toHaveTextContent(
      'Поки ви редагували, шаблон змінився. Ваш текст лишився тут.',
    )
    expect(await text()).toHaveValue('mine')
  })

  it('keeping the own text compares it with the new version from then on', async () => {
    const { client } = await show()
    await type('mine')
    act(() => {
      server.current = row({ id: 'theirs', version: 4, bodyMarkdown: 'theirs' })
      client.setQueryData(['contract-template', 'SENIOR'], server.current)
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Лишити мій текст' }))
    await waitFor(() => expect(screen.queryByTestId('version-conflict')).not.toBeInTheDocument())

    const dialog = await openConfirm()
    expect(dialog).toHaveTextContent('СтанеВерсія 5')
    fireEvent.click(button('Показати зміни'))
    expect(screen.getByTestId('markdown-diff')).toHaveTextContent('- theirs+ mine')
    fireEvent.click(publishButton())
    await waitFor(() => expect(server.posts).toHaveLength(1))
    expect(await text()).toHaveValue('mine')
  })

  it('taking the new version drops the own text only after a question', async () => {
    const { client } = await show()
    await type('mine')
    act(() => {
      client.setQueryData(
        ['contract-template', 'SENIOR'],
        row({ id: 'theirs', version: 4, bodyMarkdown: 'theirs' }),
      )
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Взяти нову версію' }))
    const question = await screen.findByRole('alertdialog', { name: 'Відкинути ваші зміни?' })
    fireEvent.click(within(question).getByRole('button', { name: 'Лишити мій текст' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(await text()).toHaveValue('mine')

    fireEvent.click(button('Взяти нову версію'))
    fireEvent.click(await screen.findByRole('button', { name: 'Відкинути' }))
    await waitFor(async () => expect(await text()).toHaveValue('theirs'))
    expect(screen.queryByTestId('version-conflict')).not.toBeInTheDocument()
  })

  it('without own changes the page follows the new version', async () => {
    await show()
    await text()
    server.current = row({ id: 'theirs', version: 4, bodyMarkdown: 'theirs' })
    await openConfirm()
    fireEvent.click(publishButton())
    await waitFor(async () => expect(await text()).toHaveValue('theirs'))
    expect(server.posts).toEqual([])
    expect(toast.info).toHaveBeenCalledWith('Уже опубліковано новішу версію')
    expect(screen.queryByTestId('version-conflict')).not.toBeInTheDocument()
  })

  it('the check before the publish that fails sends nothing and is a plain failure', async () => {
    await show()
    await type('mine')
    const dialog = await openConfirm()
    api.get.mockRejectedValueOnce(noAnswer())
    fireEvent.click(publishButton())
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Не вдалося перевірити поточну версію, тож шаблон не надіслано',
    )
    expect(server.posts).toEqual([])
    expect(screen.queryByTestId('check-publish-button')).not.toBeInTheDocument()
  })
})

describe('a publish without an answer', () => {
  const sendUnanswered = async (landed: boolean) => {
    server.answer = (sent) => {
      if (landed) accept(sent)
      return Promise.reject(noAnswer())
    }
    const shown = await show()
    await type('mine')
    const dialog = await openConfirm()
    fireEvent.click(publishButton())
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Невідомо, чи шаблон опубліковано: сервер цього не підтвердив. Перевірте, перш ніж надсилати ще раз.',
    )
    return shown
  }

  it('is neither a success nor a failure, and cannot be sent again unchecked', async () => {
    await sendUnanswered(false)
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    expect(screen.queryByTestId('confirm-publish-button')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('cancel-button'))
    await openConfirm()
    expect(screen.getByTestId('check-publish-button')).toBeInTheDocument()
    expect(server.posts).toHaveLength(1)
  })

  it('the check finds the new version: published', async () => {
    await sendUnanswered(true)
    fireEvent.click(screen.getByTestId('check-publish-button'))
    await shownVersion('Версія 4')
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Шаблон опубліковано')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(screen.queryByText('Є неопубліковані зміни')).not.toBeInTheDocument()
    expect(server.posts).toHaveLength(1)
  })

  it('a server that failed is told in the same words', async () => {
    server.answer = () => Promise.reject(refused(500))
    await show()
    await type('mine')
    const dialog = await openConfirm()
    fireEvent.click(publishButton())
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Невідомо, чи шаблон опубліковано: сервер цього не підтвердив.',
    )
  })

  it('an unchanged template that landed is not offered again when a refresh finds it first', async () => {
    server.answer = (sent) => {
      accept(sent)
      return Promise.reject(noAnswer())
    }
    const { client } = await show()
    await text()
    const dialog = await openConfirm()
    fireEvent.click(publishButton())
    await screen.findByTestId('check-publish-button')
    await act(() => client.refetchQueries({ queryKey: ['contract-template', 'SENIOR'] }))
    await waitFor(() => expect(dialog).toHaveTextContent('БулоВерсія 4'))
    expect(screen.queryByTestId('confirm-publish-button')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('check-publish-button'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Шаблон опубліковано')
    expect(server.posts).toHaveLength(1)
  })

  it.each(['before', 'after'])(
    'a refresh finds it published, new text typed %s: settled once, and the text is a change of it',
    async (typed) => {
      const { client } = await sendUnanswered(true)
      fireEvent.click(screen.getByTestId('cancel-button'))
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
      if (typed === 'before') await type('mine and more')
      await act(() => client.refetchQueries({ queryKey: ['contract-template', 'SENIOR'] }))
      await shownVersion('Версія 4')
      if (typed === 'after') await type('mine and more')

      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledExactlyOnceWith('Шаблон опубліковано'),
      )
      expect(screen.queryByTestId('version-conflict')).not.toBeInTheDocument()
      expect(await text()).toHaveValue('mine and more')
      expect(screen.getByText('Є неопубліковані зміни')).toBeInTheDocument()

      server.answer = (sent) => Promise.resolve(accept(sent))
      expect(await openConfirm()).toHaveTextContent('СтанеВерсія 5')
      fireEvent.click(publishButton())
      await shownVersion('Версія 5')
      expect(server.posts.map((sent) => sent.bodyMarkdown)).toEqual(['mine', 'mine and more'])
    },
  )

  it('after a check that finds it published the next question starts clean', async () => {
    await sendUnanswered(true)
    fireEvent.click(screen.getByTestId('check-publish-button'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    const dialog = await openConfirm()
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('a check that fails is not repeated by itself', async () => {
    const { client } = await sendUnanswered(false)
    retryReads(client)
    // Opened again, so the page has read the setting above.
    fireEvent.click(screen.getByTestId('cancel-button'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await openConfirm()
    api.get.mockRejectedValueOnce(noAnswer())
    fireEvent.click(screen.getByTestId('check-publish-button'))
    await later()
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Не вдалося перевірити. Спробуйте ще раз')
    expect(screen.getByTestId('check-publish-button')).toBeEnabled()
  })

  it('text typed after an unanswered publish outlives the check that finds it published', async () => {
    await sendUnanswered(true)
    fireEvent.click(screen.getByTestId('cancel-button'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await type('mine and more')
    await openConfirm()
    fireEvent.click(screen.getByTestId('check-publish-button'))
    await shownVersion('Версія 4')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(await text()).toHaveValue('mine and more')
    expect(screen.getByText('Є неопубліковані зміни')).toBeInTheDocument()
    expect(screen.queryByTestId('version-conflict')).not.toBeInTheDocument()
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Шаблон опубліковано')
  })

  it('a check without a connection fails at once and keeps the doubt', async () => {
    await sendUnanswered(false)
    setOnline(false)
    api.get.mockRejectedValueOnce(noAnswer())
    fireEvent.click(screen.getByTestId('check-publish-button'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося перевірити. Спробуйте ще раз'),
    )
    expect(screen.getByTestId('check-publish-button')).toBeEnabled()
    expect(server.posts).toHaveLength(1)
  })

  it('the check finds none: the text is kept and can be sent again', async () => {
    await sendUnanswered(false)
    server.answer = (sent) => Promise.resolve(accept(sent))
    fireEvent.click(screen.getByTestId('check-publish-button'))
    expect(await screen.findByTestId('confirm-publish-button')).toBeEnabled()
    expect(toast.info).toHaveBeenCalledWith('Нова версія не з’явилася. Можна опублікувати ще раз')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.click(publishButton())
    await shownVersion('Версія 4')
    expect(server.posts).toHaveLength(2)
  })

  it('a check that fails keeps the doubt', async () => {
    await sendUnanswered(false)
    api.get.mockRejectedValueOnce(noAnswer())
    fireEvent.click(screen.getByTestId('check-publish-button'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося перевірити. Спробуйте ще раз'),
    )
    expect(screen.getByTestId('check-publish-button')).toBeEnabled()
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('the check is busy while it runs', async () => {
    await sendUnanswered(false)
    const check = screen.getByTestId('check-publish-button')
    expect(check).not.toHaveAttribute('aria-busy')
    let finish = () => {}
    api.get.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ data: server.current })
      }),
    )
    fireEvent.click(check)
    await waitFor(() => expect(check).toHaveAttribute('aria-busy', 'true'))
    expect(check).toHaveAttribute('aria-disabled', 'true')
    act(() => check.focus())
    await act(async () => finish())
    expect(await screen.findByTestId('confirm-publish-button')).not.toHaveAttribute('aria-disabled')
    // One button for both, so the focus is still on it.
    expect(screen.getByTestId('confirm-publish-button')).toHaveFocus()
  })

  it.each([
    [false, 'Нова версія не з’явилася. Можна опублікувати ще раз'],
    [true, 'Шаблон опубліковано'],
  ])('works the same for the first template of a role (landed: %s)', async (landed, said) => {
    server.current = null
    await sendUnanswered(landed)
    fireEvent.click(screen.getByTestId('check-publish-button'))
    await waitFor(() =>
      expect(landed ? toast.success : toast.info).toHaveBeenCalledExactlyOnceWith(said),
    )
    expect(landed ? toast.info : toast.success).not.toHaveBeenCalled()
    // The question may still be open over it.
    expect(screen.getByLabelText('Текст шаблону')).toHaveValue('mine')
  })

  it('the first template of a role published by someone else is a conflict', async () => {
    server.current = null
    await sendUnanswered(false)
    server.current = row({ id: 'theirs', version: 1, bodyMarkdown: 'theirs' })
    fireEvent.click(screen.getByTestId('check-publish-button'))
    expect(await screen.findByTestId('version-conflict')).toBeInTheDocument()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('the same text sent again is not taken for the old version', async () => {
    server.answer = () => Promise.reject(noAnswer())
    await show()
    await text()
    await openConfirm()
    fireEvent.click(publishButton())
    fireEvent.click(await screen.findByTestId('check-publish-button'))
    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith(
        'Нова версія не з’явилася. Можна опублікувати ще раз',
      ),
    )
    expect(toast.success).not.toHaveBeenCalled()
    expect(server.posts).toEqual([
      {
        targetRole: 'SENIOR',
        bodyMarkdown: 'line one\nline two {{employeeName}}\n',
        customVariables: [{ key: 'city', label: 'Місто', defaultValue: 'Київ' }],
      },
    ])
  })

  it('the check finds a version of someone else: a conflict, not a success', async () => {
    await sendUnanswered(false)
    server.current = row({ id: 'theirs', version: 4, bodyMarkdown: 'theirs' })
    fireEvent.click(screen.getByTestId('check-publish-button'))
    expect(await screen.findByTestId('version-conflict')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('a text emptied in doubt can still be checked, and then not be sent', async () => {
    await sendUnanswered(false)
    fireEvent.click(screen.getByTestId('cancel-button'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await type('')
    const dialog = await openConfirm()
    fireEvent.click(screen.getByTestId('check-publish-button'))
    fireEvent.click(await screen.findByTestId('confirm-publish-button'))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Шаблон порожній')
    expect(server.posts).toHaveLength(1)
  })

  it('leaving in doubt asks, with the doubt in the question', async () => {
    await sendUnanswered(false)
    fireEvent.click(screen.getByTestId('cancel-button'))
    fireEvent.click(screen.getByTestId('back-button'))
    expect(await screen.findByText(/^Ще невідомо, чи шаблон опубліковано/)).toBeInTheDocument()
  })

  it('an answer after the page was left shows and keeps nothing', async () => {
    let finish = () => {}
    server.answer = (sent) =>
      new Promise((resolve) => {
        finish = () => resolve(accept(sent))
      })
    const { client, router } = await show()
    client.setQueryData(['other'], [])
    await type('mine')
    await openConfirm()
    fireEvent.click(publishButton())
    await waitFor(() => expect(server.posts).toHaveLength(1))
    act(() => void router.navigate({ to: '/admin/contracts' } as never))
    fireEvent.click(await screen.findByRole('button', { name: 'Покинути' }))
    await screen.findByText('list page')
    await act(async () => finish())
    expect(toast.success).not.toHaveBeenCalled()
    expect(client.getQueryData(['contract-template', 'SENIOR'])).toMatchObject({ version: 3 })
    expect(client.getQueryState(['contract-template', 'SENIOR'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['other'])?.isInvalidated).toBe(false)
  })
})

describe('the preview', () => {
  const LOADING = /^Завантаження PDF/
  const FAILED = /^Не вдалося завантажити PDF/

  it('prints the text as it is now, and a new one on request', async () => {
    await show()
    await type('draft text')
    fireEvent.click(screen.getByTestId('preview-template-button'))

    const dialog = await screen.findByRole('dialog', { name: 'Попередній перегляд PDF: Сеньйор' })
    const frame = await within(dialog).findByTitle(/contract-preview-SENIOR/)
    expect(frame).toHaveAttribute('src', 'blob:pdf')
    fireEvent.load(frame)
    expect(screen.queryByText(LOADING)).not.toBeInTheDocument()
    const calls = () =>
      api.post.mock.calls.filter(([url]) => url === '/contracts/templates/preview-pdf')
    expect(calls()).toHaveLength(1)
    expect(calls()[0]![1]).toEqual({ bodyMarkdown: 'draft text', role: 'SENIOR' })
    expect(calls()[0]![2]).toMatchObject({ responseType: 'blob' })

    fireEvent.click(screen.getByTestId('preview-dialog-refresh'))
    await waitFor(() => expect(calls()).toHaveLength(2))
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:pdf')
    fireEvent.click(screen.getByTestId('preview-dialog-refresh'))
    await waitFor(() => expect(calls()).toHaveLength(3))
    fireEvent.click(screen.getByTestId('preview-dialog-close'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('a failure is shown; an answer after the close makes no file', async () => {
    api.post.mockRejectedValueOnce(refused(500))
    await show()
    await text()
    fireEvent.click(screen.getByTestId('preview-template-button'))
    expect(await screen.findByText(FAILED)).toBeInTheDocument()
    expect(screen.queryByText(LOADING)).not.toBeInTheDocument()

    let finish = () => {}
    api.post.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ data: new Blob([]) })
      }),
    )
    fireEvent.click(screen.getByTestId('preview-dialog-refresh'))
    expect(await screen.findByText(LOADING)).toBeInTheDocument()
    expect(screen.queryByTitle(/contract-preview/)).not.toBeInTheDocument()
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('preview-dialog-close'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await act(async () => finish())
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  })
})

describe('the variables', () => {
  it('stand beside the text on a desktop; a press inserts at the cursor and returns to the text', async () => {
    await show(1024)
    await text()
    const panel = screen.getByRole('region', { name: 'Змінні шаблону' })
    expect(screen.queryByTestId('open-variables-button')).not.toBeInTheDocument()
    expect(screen.getByText('Попередній перегляд')).toBeInTheDocument()
    fireEvent.click(within(panel).getByTestId('insert-custom-var-city'))
    expect(view.dispatch).toHaveBeenCalledExactlyOnceWith({ insert: '{{city}}' })
    expect(view.focus).toHaveBeenCalledOnce()
    fireEvent.click(within(panel).getByTestId('system-vars-toggle'))
    expect(within(panel).getByTestId('system-var-value-companyName')).toHaveTextContent(
      'Test Company',
    )
  })

  it('a new one with a key that is already there is refused', async () => {
    await show(1024)
    await text()
    fireEvent.click(screen.getByTestId('add-custom-variable-button'))
    const dialog = await screen.findByRole('dialog', { name: 'Нова змінна' })
    fireEvent.change(screen.getByTestId('cv-key-input'), { target: { value: 'city' } })
    fireEvent.change(screen.getByTestId('cv-label-input'), { target: { value: 'Місто' } })
    fireEvent.click(screen.getByTestId('cv-add-button'))
    expect(within(dialog).getByText('Змінна з таким ключем уже існує')).toBeInTheDocument()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('a new one that is being typed survives a width change, and can be added after it', async () => {
    await show(1024)
    await text()
    fireEvent.click(screen.getByTestId('add-custom-variable-button'))
    const key = await screen.findByTestId('cv-key-input')
    expect(screen.getByRole('dialog', { name: 'Нова змінна' })).toHaveClass('quiet-start')
    await new Promise((later) => setTimeout(later, QUIET_MS))
    await userEvent.type(key, 'start')
    const name = screen.getByTestId('cv-label-input')
    await userEvent.type(name, 'Початок')
    for (const width of [768, 1024, 375, 1024]) {
      act(() => setViewport(width))
      expect(screen.getByRole('dialog', { name: 'Нова змінна' })).toBeInTheDocument()
      expect(screen.getByTestId('cv-key-input')).toHaveValue('start')
      expect(screen.getByTestId('cv-label-input')).toHaveValue('Початок')
      expect(name).toHaveFocus()
    }
    fireEvent.click(screen.getByTestId('cv-add-button'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const panel = await screen.findByRole('region', { name: 'Змінні шаблону' })
    expect(within(panel).getByTestId('insert-custom-var-start')).toBeInTheDocument()
    expect(within(panel).getByTestId('insert-custom-var-city')).toBeInTheDocument()
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Змінну {{start}} додано')
  })

  it('an unknown one of the text opens the dialog with its key; the next new one starts empty', async () => {
    await show(1024)
    await type('hello {{start}}')
    fireEvent.click(await screen.findByTestId('register-unknown-start'))
    expect(await screen.findByTestId('cv-key-input')).toHaveValue('start')
    fireEvent.click(screen.getByTestId('cv-cancel-button'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    fireEvent.click(screen.getByTestId('add-custom-variable-button'))
    expect(await screen.findByTestId('cv-key-input')).toHaveValue('')
  })

  it.each([768, 375])(
    'a name that is being changed is kept when the width becomes %i',
    async (to) => {
      await show(1024)
      await text()
      fireEvent.click(screen.getByTestId('edit-cv-label-city'))
      fireEvent.change(screen.getByTestId('cv-label-edit-city'), {
        target: { value: 'Місто підписання' },
      })
      act(() => setViewport(to))
      await waitFor(() =>
        expect(screen.queryByTestId('cv-label-edit-city')).not.toBeInTheDocument(),
      )
      act(() => setViewport(1024))
      expect(await screen.findByRole('region', { name: 'Змінні шаблону' })).toHaveTextContent(
        'Місто підписання',
      )
    },
  )

  it('the preview opens from its icon on a tablet', async () => {
    await show(768)
    await text()
    fireEvent.click(button('Попередній перегляд'))
    expect(await screen.findByTestId('preview-dialog')).toBeInTheDocument()
  })

  it('open in a panel on a tablet, which closes after an insert', async () => {
    await show(768)
    await text()
    expect(screen.queryByTestId('variables-panel-wrapper')).not.toBeInTheDocument()
    // Its text would push the buttons under the name of a longer role.
    expect(screen.queryByText('Попередній перегляд')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Попередній перегляд' })).toBeEnabled()
    fireEvent.click(screen.getByTestId('open-variables-button'))
    const panel = await screen.findByRole('dialog', { name: 'Змінні шаблону' })
    expect(panel).toHaveClass('quiet-start')
    fireEvent.click(within(panel).getByTestId('insert-custom-var-city'))
    expect(view.dispatch).toHaveBeenCalledExactlyOnceWith({ insert: '{{city}}' })
    expect(view.focus).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('its panel does not open again by itself after a stay at the desktop width', async () => {
    await show(1000)
    await text()
    fireEvent.click(screen.getByTestId('open-variables-button'))
    await screen.findByRole('dialog', { name: 'Змінні шаблону' })
    act(() => setViewport(1200))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    act(() => setViewport(1000))
    expect(await screen.findByTestId('open-variables-button')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('a variable pressed before the editor is there is not lost in an error', async () => {
    view.drawn = false
    const failed = vi.fn()
    window.addEventListener('error', failed)
    try {
      await show()
      await text()
      fireEvent.click(screen.getByTestId('insert-custom-var-city'))
      expect(failed).not.toHaveBeenCalled()
      expect(view.dispatch).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('error', failed)
      view.drawn = true
    }
  })

  it('a text too long to compare is named beside the changed variables', async () => {
    await show()
    await type(Array.from({ length: 2100 }, (_, n) => `clause ${n}`).join('\n'))
    fireEvent.click(screen.getByTestId('delete-cv-city'))
    fireEvent.click(await screen.findByTestId('delete-cv-confirm-button'))
    expect(await openConfirm()).toHaveTextContent('ЗміниТекст змінено, 1 змінна')
  })

  it('a removed variable is a change, listed in the question', async () => {
    await show()
    await text()
    const marked = view.tokens
    expect(marked).toBeDefined()
    fireEvent.click(screen.getByTestId('delete-cv-city'))
    fireEvent.click(await screen.findByTestId('delete-cv-confirm-button'))
    expect(await screen.findByText('Є неопубліковані зміни')).toBeInTheDocument()
    // The text marks what is left, so its marks are made again.
    expect(view.tokens).not.toBe(marked)
    const dialog = await openConfirm()
    expect(dialog).toHaveTextContent('Зміни1 змінна')
    fireEvent.click(button('Показати зміни'))
    expect(screen.getByTestId('publish-variable-changes')).toHaveTextContent('{{city}}Місто: Київ')
    fireEvent.click(publishButton())
    await waitFor(() => expect(server.posts).toHaveLength(1))
    expect(server.posts[0]).toMatchObject({ customVariables: [] })
  })

  it('names the variables that the text and the list do not share', async () => {
    await show()
    await type('{{foo}}')
    const banner = screen.getByTestId('sync-warning-banner')
    expect(banner).toHaveTextContent('{{city}} додана, але не використовується в тексті')
    // The text is read a moment after the last key.
    await waitFor(() =>
      expect(banner).toHaveTextContent('{{foo}} використовується, але не зареєстрована'),
    )
  })
})

describe('on the phone', () => {
  it('is a reading view: formatted text with every variable marked, no source', async () => {
    server.current = row({
      bodyMarkdown:
        '# Title {{role}}\n\n## Part {{part}}\n\n### Point {{point}}\n\nHi **{{employeeName}}** of {{city}}\n\n| A {{a}} |\n| - |\n| {{salary}} |\n\n- _{{phone}}_\n- {{x}}',
    })
    await show(375)

    const article = await screen.findByRole('article', { name: 'Текст шаблону' })
    expect(
      within(article)
        .getAllByRole('mark')
        .map((mark) => mark.textContent),
    ).toEqual([
      '{{role}}',
      '{{part}}',
      '{{point}}',
      '{{employeeName}}',
      '{{city}}',
      '{{a}}',
      '{{salary}}',
      '{{phone}}',
      '{{x}}',
    ])
    expect(within(article).getByRole('heading', { level: 3 })).toHaveTextContent('Title {{role}}')
    expect(within(article).getByRole('heading', { level: 4 })).toHaveTextContent('Part {{part}}')
    expect(within(article).getByRole('heading', { level: 5 })).toHaveTextContent('Point {{point}}')
    expect(within(article).getByRole('table')).toBeInTheDocument()
    expect(article).not.toHaveTextContent('**')
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByTestId('back-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('publish-template-button')).not.toBeInTheDocument()
    expect(
      screen.getByText(
        'Текст редагується на планшеті або комп’ютері. Тут можна змінити власні змінні.',
      ),
    ).toBeInTheDocument()
    fireEvent.click(button('Попередній перегляд'))
    expect(await screen.findByTestId('preview-dialog')).toHaveClass('quiet-start')
  })

  it('a template of spaces only cannot be published from the variables either', async () => {
    server.current = row({ bodyMarkdown: ' \n ' })
    await show(375)
    fireEvent.click(await screen.findByTestId('open-variables-button'))
    fireEvent.change(await screen.findByRole('textbox', { name: /^Значення/ }), {
      target: { value: 'Львів' },
    })
    expect(screen.getByTestId('phone-publish-button')).toBeDisabled()
  })

  it('changes one variable of several, and only while every one is valid', async () => {
    server.current = row({
      customVariables: [
        { key: 'city', label: 'Місто', defaultValue: 'Київ' },
        { key: 'office', label: 'Офіс' },
      ],
    })
    await show(375)
    fireEvent.click(await screen.findByTestId('open-variables-button'))
    const office = within(await screen.findByRole('group', { name: '{{office}}' }))
    const value = office.getByRole('textbox', { name: /^Значення/ })
    const send = screen.getByTestId('phone-publish-button')
    expect(value).toHaveValue('')

    fireEvent.change(value, { target: { value: 'Центр' } })
    expect(send).toBeEnabled()
    // An empty value and no value are the same template.
    fireEvent.change(value, { target: { value: '' } })
    expect(send).toBeDisabled()

    fireEvent.change(value, { target: { value: 'Центр' } })
    const name = office.getByRole('textbox', { name: 'Назва' })
    fireEvent.change(name, { target: { value: '' } })
    expect(name).toHaveAccessibleDescription(/\S/)
    expect(send).toBeDisabled()
    fireEvent.change(name, { target: { value: 'Офіс' } })

    fireEvent.click(send)
    const question = await screen.findByRole('alertdialog')
    expect(question).toHaveTextContent('Уже підготовлені контракти не зміняться.')
    expect(
      within(question)
        .getAllByRole('button')
        .map(({ textContent }) => textContent),
    ).toEqual(['Опублікувати', 'Показати зміни', 'Скасувати'])
    fireEvent.click(button('Показати зміни'))
    expect(screen.getByTestId('publish-variable-changes')).toHaveTextContent(
      /^{{office}}ОфісОфіс: Центр$/,
    )
    fireEvent.click(publishButton())
    await waitFor(() => expect(server.posts).toHaveLength(1))
    expect(server.posts[0]).toMatchObject({
      customVariables: [
        { key: 'city', label: 'Місто', defaultValue: 'Київ' },
        { key: 'office', label: 'Офіс', defaultValue: 'Центр' },
      ],
    })
  })

  it('changes the name and the default value of a custom variable, through the same question', async () => {
    await show(375)
    fireEvent.click(await screen.findByTestId('open-variables-button'))
    const sheet = await screen.findByRole('dialog', { name: 'Власні змінні' })
    expect(sheet).toHaveClass('quiet-start')
    const send = within(sheet).getByTestId('phone-publish-button')
    expect(send).toBeDisabled()

    const name = within(sheet).getByRole('textbox', { name: 'Назва' })
    fireEvent.change(name, { target: { value: '' } })
    expect(name).toBeInvalid()
    expect(send).toBeDisabled()
    fireEvent.change(name, { target: { value: 'Місто підписання' } })
    expect(name).toBeValid()
    fireEvent.change(
      within(sheet).getByRole('textbox', { name: 'Значення за замовчуванням (необов’язково)' }),
      { target: { value: 'Львів' } },
    )
    fireEvent.click(send)

    const dialog = await screen.findByRole('alertdialog')
    expect(server.posts).toEqual([])
    expect(dialog).toHaveTextContent('Зміни1 змінна')
    // first in the column of a phone, so it must not look like the main button
    expect(button('Показати зміни')).not.toHaveClass('text-primary')
    fireEvent.click(button('Показати зміни'))
    expect(screen.getByTestId('publish-variable-changes')).toHaveTextContent(
      '{{city}}Місто: КиївМісто підписання: Львів',
    )
    fireEvent.click(publishButton())
    await shownVersion('Версія 4')
    expect(server.posts).toEqual([
      {
        targetRole: 'SENIOR',
        bodyMarkdown: 'line one\nline two {{employeeName}}\n',
        customVariables: [{ key: 'city', label: 'Місто підписання', defaultValue: 'Львів' }],
      },
    ])
  })

  it('closing the sheet keeps what was typed, and leaving asks', async () => {
    const { router } = await show(375)
    fireEvent.click(await screen.findByTestId('open-variables-button'))
    const sheet = await screen.findByRole('dialog')
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Назва' }), {
      target: { value: 'Інше' },
    })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Закрити' }))
    expect(await screen.findByText('Є неопубліковані зміни')).toBeInTheDocument()
    act(() => void router.navigate({ to: '/admin/contracts' } as never))
    expect(await screen.findByText('Покинути шаблон?')).toBeInTheDocument()
  })

  it('a template without custom variables says so', async () => {
    server.current = row({ customVariables: [] })
    await show(375)
    fireEvent.click(await screen.findByTestId('open-variables-button'))
    expect(await screen.findByText('Власних змінних ще немає')).toBeInTheDocument()
    expect(screen.getByTestId('phone-publish-button')).toBeDisabled()
  })
})
