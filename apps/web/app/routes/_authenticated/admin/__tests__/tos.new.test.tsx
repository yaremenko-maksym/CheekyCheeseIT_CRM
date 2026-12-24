/**
 * A new version of the terms of use. The router, the query client and the draft are real, the server
 * is `tos-harness`, CodeMirror is a text area. What the publish shares with the contract templates
 * is covered in full by `contracts.editor.test.tsx`; here is what this page says and sends, and that
 * each rule is in force on it.
 */
import { useState } from 'react'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setViewport } from '@/components/shell/__tests__/shell-test-utils'
import { loadCatalog } from '@/test/i18n'
import { expectRoutePendingPhases } from '@/test/route-pending'
import { noAnswer, publishButton, refused, renderRoutes, setOnline } from './contracts-harness'
import { accept, api, asked, resetServer, server } from './tos-harness'

vi.mock('@/lib/axios', async () => ({ api: (await import('./tos-harness')).api }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
const auth = vi.hoisted(() => ({ id: 'admin-1', changed: () => {} }))
vi.mock('@/context/auth', () => ({
  useAuth: () => {
    const [, render] = useState(0)
    auth.changed = () => render((n) => n + 1)
    return { user: { id: auth.id, role: 'ADMIN' } }
  },
}))
vi.mock('../components/publish/CodeEditor', () => ({
  default: (props: { value: string; label: string; onChange: (value: string) => void }) => (
    <textarea
      aria-label={props.label}
      value={props.value}
      onChange={(event) => props.onChange(event.target.value)}
    />
  ),
}))

import { toast } from 'sonner'
import { Route } from '../tos.new'

const show = (width = 1024) =>
  renderRoutes(['/admin/tos', '/admin/tos/new'], width, {
    '/admin/tos': () => <p>terms page</p>,
    '/admin/tos/new': Route.options.component!,
  })
const text = () => screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Текст умов' })
const type = async (value: string) => fireEvent.change(await text(), { target: { value } })
const button = (name: string) => screen.getByRole('button', { name })
const openConfirm = async () => {
  fireEvent.click(screen.getByTestId('publish-tos-button'))
  return screen.findByRole('alertdialog')
}
const OLD = '# Terms\n\nText of version 3.\n'

beforeEach(async () => {
  vi.clearAllMocks()
  resetServer()
  auth.id = 'admin-1'
  URL.createObjectURL = vi.fn(() => 'blob:pdf')
  URL.revokeObjectURL = vi.fn()
  await loadCatalog('uk')
})
afterEach(() => setOnline(true))

describe('the page', () => {
  it('starts from the active text and names the version it will get', async () => {
    await show()
    expect(await text()).toHaveValue(OLD)
    expect(screen.getByRole('heading', { level: 2, name: 'Нова версія умов' })).toBeVisible()
    expect(screen.getByTestId('tos-next-version')).toHaveTextContent('Версія 4')
    expect(screen.getByTestId('back-button')).toHaveAttribute('href', '/admin/tos')
    expect(asked('/tos/current')).toBe(1)
    expect(document.body).not.toHaveTextContent(/[·—…]/)
  })

  it('a phone gets the same editor, with the actions under it and the back of the bar', async () => {
    await show(375)
    const editor = await text()
    const publish = screen.getByTestId('publish-tos-button')
    const preview = screen.getByTestId('preview-tos-button')
    const after = Node.DOCUMENT_POSITION_FOLLOWING
    expect(editor.compareDocumentPosition(publish) & after).toBeTruthy()
    expect(publish.compareDocumentPosition(preview) & after).toBeTruthy()
    expect(screen.queryByTestId('back-button')).not.toBeInTheDocument()

    await type('mine')
    act(() => setViewport(1024))
    expect(await text()).toBe(editor)
    expect(editor).toHaveValue('mine')
    expect(
      screen.getByTestId('publish-tos-button').compareDocumentPosition(editor) & after,
    ).toBeTruthy()
    expect(asked('/tos/current')).toBe(1)
  })

  it('shows no skeleton before the pending delay, then the skeleton; nothing to publish yet', async () => {
    api.get.mockReturnValue(new Promise(() => {}))
    await show()
    await expectRoutePendingPhases()
    expect(screen.queryByTestId('publish-tos-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('tos-next-version')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Нова версія умов' })).toBeVisible()
  })

  it('a failed load offers no empty editor over the published terms', async () => {
    api.get.mockRejectedValueOnce(refused(500))
    await show()
    expect(await screen.findByTestId('load-failed')).toHaveTextContent(
      'Не вдалося завантажити умови',
    )
    expect(screen.queryByTestId('publish-tos-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('tos-next-version')).not.toBeInTheDocument()
    fireEvent.click(button('Спробувати ще'))
    expect(await text()).toHaveValue(OLD)
  })

  it('a failed refresh keeps the text and says that the data may be old', async () => {
    const { client } = await show()
    await type('mine')
    api.get.mockRejectedValueOnce(refused(500))
    await act(() => client.refetchQueries({ queryKey: ['tos-current'] }))
    fireEvent.click(await screen.findByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(screen.queryByTestId('stale-notice')).not.toBeInTheDocument())
    expect(await text()).toHaveValue('mine')
  })

  it('previews the text as it is now, drawn by the server', async () => {
    await show()
    await type('  ')
    expect(screen.getByTestId('preview-tos-button')).toBeDisabled()
    expect(screen.getByTestId('publish-tos-button')).toBeDisabled()
    await type('mine')
    fireEvent.click(screen.getByTestId('preview-tos-button'))
    const dialog = await screen.findByRole('dialog', { name: 'Попередній перегляд умов' })
    expect(api.post).toHaveBeenCalledExactlyOnceWith(
      '/tos/preview-pdf',
      { bodyMarkdown: 'mine' },
      expect.objectContaining({ responseType: 'blob' }),
    )
    expect(dialog).toHaveTextContent('Так документ «Умови використання» виглядатиме у PDF.')
    fireEvent.click(within(dialog).getByTestId('preview-dialog-close'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})

describe('publishing', () => {
  it('asks in the agreed words, sends one request for one press, and returns to the terms', async () => {
    const { client, router } = await show()
    client.setQueryData(['tos-versions-all'], server.versions)
    client.setQueryData(['onboarding-status'], {})
    await type('# Terms\n\nNew text.\nAnd more.\n')
    const dialog = await openConfirm()
    expect(
      within(dialog).getByRole('heading', { name: 'Опублікувати нову версію умов (v4)?' }),
    ).toBeVisible()
    expect(dialog).toHaveTextContent(
      'Поточна версія умов буде деактивована (збережеться в історії). Усі користувачі мають прийняти нову версію умов використання заново.',
    )
    expect(dialog).toHaveTextContent('БулоВерсія 3СтанеВерсія 4Зміни+2 рядки, −1 рядок')
    fireEvent.click(button('Показати зміни'))
    expect(screen.getByTestId('markdown-diff')).toBeInTheDocument()
    expect(server.posts).toEqual([])

    act(() => {
      publishButton().click()
      publishButton().click()
    })
    expect(await screen.findByText('terms page')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/admin/tos')
    expect(server.posts).toEqual([{ bodyMarkdown: '# Terms\n\nNew text.\nAnd more.\n' }])
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Нову версію умов опубліковано', {
      description: 'Версія 4',
    })
    // The page it returns to draws the new version at once, and still asks the server.
    const list = client.getQueryData<typeof server.versions>(['tos-versions-all'])!
    expect(list.map(({ version, isActive }) => [version, isActive])).toEqual([
      [4, true],
      [3, false],
      [2, false],
      [1, false],
    ])
    expect(client.getQueryState(['tos-versions-all'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['onboarding-status'])?.isInvalidated).toBe(true)
  })

  it('a history that was never loaded stays unloaded', async () => {
    const { client } = await show()
    await type('new')
    await openConfirm()
    fireEvent.click(publishButton())
    await screen.findByText('terms page')
    expect(client.getQueryData(['tos-versions-all'])).toBeUndefined()
  })

  it('the first version says that there was none', async () => {
    server.versions = []
    await show()
    await text()
    expect(screen.getByTestId('tos-next-version')).toHaveTextContent('Версія 1')
    expect(screen.getByTestId('publish-tos-button')).toBeDisabled()
    await type('first')
    const dialog = await openConfirm()
    expect(dialog).toHaveTextContent('БулоАктивної версії ще немаєСтанеВерсія 1')
  })

  it('while there is no answer leaving says that it is not known', async () => {
    server.answer = () => new Promise(() => {})
    const { router } = await show()
    await type('new')
    await openConfirm()
    fireEvent.click(publishButton())
    await waitFor(() => expect(server.posts).toHaveLength(1))
    act(() => void router.navigate({ to: '/admin/tos' } as never))
    expect(
      await screen.findByText(
        'Ще невідомо, чи умови опубліковано. Якщо перейти, перевірте версію в історії.',
      ),
    ).toBeInTheDocument()
  })

  it('a refusal stays in the question with its reason', async () => {
    server.answer = () => Promise.reject(refused(409))
    await show()
    await type('new')
    const dialog = await openConfirm()
    fireEvent.click(publishButton())
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Не вдалося опублікувати умови. refused',
    )
    expect(toast.error).not.toHaveBeenCalled()
    expect(screen.queryByText('terms page')).not.toBeInTheDocument()
  })

  it('offline nothing is sent', async () => {
    await show()
    await type('new')
    const dialog = await openConfirm()
    setOnline(false)
    fireEvent.click(publishButton())
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Немає з’єднання')
    expect(server.posts).toEqual([])
    expect(asked('/tos/current')).toBe(1)
  })

  it('a version that cannot be checked first is not covered', async () => {
    await show()
    await type('new')
    const dialog = await openConfirm()
    api.get.mockRejectedValueOnce(noAnswer())
    fireEvent.click(publishButton())
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Не вдалося перевірити поточну версію, тож умови не надіслано',
    )
    expect(server.posts).toEqual([])
  })

  it('a text that became blank under the open question is not sent', async () => {
    const { client } = await show()
    await text()
    const dialog = await openConfirm()
    accept({ bodyMarkdown: ' ' })
    await act(() => client.refetchQueries({ queryKey: ['tos-current'] }))
    await waitFor(() => expect(screen.getByLabelText('Текст умов')).toHaveValue(' '))
    fireEvent.click(publishButton())
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Текст порожній, тож його не надіслано',
    )
    expect(server.posts).toEqual([])
  })

  it('a version published meanwhile is said in words and never covered', async () => {
    await show()
    await type('mine')
    accept({ bodyMarkdown: 'theirs' })
    await openConfirm()
    fireEvent.click(publishButton())
    expect(await screen.findByTestId('version-conflict')).toHaveTextContent(
      'Поки ви редагували, опубліковано версію 4. Ваш текст лишився тут.',
    )
    expect(server.posts).toEqual([])
    expect(screen.queryByText('terms page')).not.toBeInTheDocument()
    expect(screen.getByTestId('publish-tos-button')).toBeDisabled()

    fireEvent.click(button('Лишити мій текст'))
    await waitFor(() => expect(screen.queryByTestId('version-conflict')).not.toBeInTheDocument())
    expect(await text()).toHaveValue('mine')
    expect(await openConfirm()).toHaveTextContent('СтанеВерсія 5')
    fireEvent.click(screen.getByTestId('cancel-button'))
    accept({ bodyMarkdown: 'theirs again' })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await openConfirm()
    fireEvent.click(publishButton())
    fireEvent.click(await screen.findByRole('button', { name: 'Взяти нову версію' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Відкинути' }))
    await waitFor(async () => expect(await text()).toHaveValue('theirs again'))
  })

  it('terms withdrawn meanwhile are said in words too', async () => {
    const { client } = await show()
    await type('mine')
    server.versions = []
    await act(() => client.refetchQueries({ queryKey: ['tos-current'] }))
    expect(await screen.findByTestId('version-conflict')).toHaveTextContent(
      'Поки ви редагували, умови змінилися. Ваш текст лишився тут.',
    )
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
      'Невідомо, чи умови опубліковано: сервер цього не підтвердив. Перевірте, перш ніж надсилати ще раз.',
    )
    return shown
  }

  it('is checked, not sent again; found published it is a publish like any other', async () => {
    await sendUnanswered(true)
    expect(screen.queryByTestId('confirm-publish-button')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('check-publish-button'))
    expect(await screen.findByText('terms page')).toBeInTheDocument()
    expect(server.posts).toHaveLength(1)
    expect(toast.success).toHaveBeenCalledOnce()
  })

  it('found absent it can be sent again from here', async () => {
    await sendUnanswered(false)
    server.answer = (sent) => Promise.resolve(accept(sent))
    fireEvent.click(screen.getByTestId('check-publish-button'))
    fireEvent.click(await screen.findByTestId('confirm-publish-button'))
    expect(await screen.findByText('terms page')).toBeInTheDocument()
    expect(server.posts).toHaveLength(2)
  })

  it('text typed after it keeps the page open when the version turns out published', async () => {
    const { client } = await sendUnanswered(true)
    fireEvent.click(screen.getByTestId('cancel-button'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await type('mine and more')
    await act(() => client.refetchQueries({ queryKey: ['tos-current'] }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledOnce())
    expect(await text()).toHaveValue('mine and more')
    expect(screen.getByTestId('tos-next-version')).toHaveTextContent('Версія 5')
    // Undone later, it is still the admin who leaves.
    await type('mine')
    expect(await text()).toBeInTheDocument()
  })

  it('stays open for the check while the published text is not the one that was sent', async () => {
    await sendUnanswered(false)
    accept({ bodyMarkdown: 'theirs' })
    fireEvent.click(screen.getByTestId('check-publish-button'))
    expect(await screen.findByTestId('version-conflict')).toBeInTheDocument()
    expect(server.posts).toHaveLength(1)
  })
})

describe('leaving', () => {
  it('asks about unpublished changes, and only about them', async () => {
    const { router } = await show()
    await type('mine')
    expect(screen.getByText('Є неопубліковані зміни')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('back-button'))
    const question = await screen.findByRole('alertdialog', { name: 'Покинути нову версію?' })
    expect(question).toHaveTextContent('Є неопубліковані зміни. Якщо перейти, їх буде втрачено.')
    fireEvent.click(button('Залишитися'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(router.state.location.pathname).toBe('/admin/tos/new')
    expect(await text()).toHaveValue('mine')
    fireEvent.click(screen.getByTestId('back-button'))
    fireEvent.click(await screen.findByRole('button', { name: 'Покинути' }))
    expect(await screen.findByText('terms page')).toBeInTheDocument()
  })

  it('without changes asks nothing', async () => {
    await show()
    await text()
    expect(screen.queryByText('Є неопубліковані зміни')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('back-button'))
    expect(await screen.findByText('terms page')).toBeInTheDocument()
  })

  it('the draft does not pass to another account in the same tab', async () => {
    await show()
    await type('text of the first admin')
    auth.id = 'admin-2'
    act(() => auth.changed())
    await waitFor(async () => expect(await text()).toHaveValue(OLD))
  })
})

it('speaks English', async () => {
  await loadCatalog('en')
  await show()
  fireEvent.change(await screen.findByRole('textbox', { name: 'Terms text' }), {
    target: { value: 'mine' },
  })
  const dialog = await openConfirm()
  expect(dialog).toHaveTextContent('Publish new Terms version (v4)?')
  expect(dialog).toHaveTextContent(
    'The current Terms version will be deactivated (kept in history). All users will need to accept the new Terms of Service version again.',
  )
  fireEvent.click(publishButton())
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith('New terms version published', {
      description: 'Version 4',
    }),
  )
})
