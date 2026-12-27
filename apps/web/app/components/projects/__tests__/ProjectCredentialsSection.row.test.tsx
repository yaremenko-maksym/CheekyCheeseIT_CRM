/**
 * One password of the project: the mask, the password and the wait share one line, a copy says so
 * without the password in the words, and the questions and forms keep their buttons while they wait.
 */
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { useLingui } from '@lingui/react'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { pressAt } from '@/test/press-at'

const { api } = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/lib/axios', () => ({ api }))

import { PRESS_GUARD } from '@/lib/press-guard'
import { clearSnackbars, useVisibleFeedback } from '@/lib/undo-toast'
import { ProjectCredentialsSection } from '../ProjectCredentialsSection'

const PROJECT = '22222222-2222-4222-8222-222222222222'
const ID = '33333333-3333-4333-8333-333333333333'
const SECRET = 'correct horse battery'
const LONG_LOGIN = 'first.second.third.name-of-a-very-long-account@mail.example.com'
const MASK = '••••••••'
const PASSWORD = {
  id: ID,
  projectId: PROJECT,
  label: 'Mail of the client',
  login: LONG_LOGIN,
  url: 'https://mail.example.com/a/long/way/to/the/inbox',
  notes: null,
  createdAt: '2026-02-03T10:00:00.000Z',
  updatedAt: '2026-02-03T10:00:00.000Z',
}
const refused = (status: number) => Object.assign(new Error('refused'), { response: { status } })

function Feedback() {
  const { i18n } = useLingui()
  return (
    <ul data-testid="feedback">
      {useVisibleFeedback().map(({ id, message }) => (
        <li key={id}>{i18n._(message)}</li>
      ))}
    </ul>
  )
}
async function show(canEdit = false) {
  const client = new QueryClient()
  render(
    <QueryClientProvider client={client}>
      <ProjectCredentialsSection projectId={PROJECT} canEdit={canEdit} />
      <Feedback />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  await screen.findByTestId(`credentials-item-${ID}`)
  return client
}
const reveal = vi.fn()
const eye = () => screen.getByTestId(`credentials-reveal-btn-${ID}`)
const password = () => screen.queryByTestId(`credentials-password-display-${ID}`)

beforeEach(async () => {
  await loadCatalog('uk')
  vi.resetAllMocks()
  reveal.mockResolvedValue({ data: { password: SECRET } })
  api.get.mockImplementation((url: string) =>
    url.endsWith('/reveal') ? reveal(url) : Promise.resolve({ data: [PASSWORD] }),
  )
})
afterEach(() => {
  act(clearSnackbars)
  cleanup()
  vi.restoreAllMocks()
})

describe('a password of the project', () => {
  it('takes no press right after the row above it has left', async () => {
    const above = { ...PASSWORD, id: '33333333-3333-4333-8333-333333333334' }
    let rows = [above, PASSWORD]
    api.get.mockImplementation(async () => ({ data: rows }))
    const client = await show()
    // As many rows as before, and not the same ones.
    rows = [PASSWORD, { ...PASSWORD, id: '33333333-3333-4333-8333-333333333335' }]
    PRESS_GUARD.ms = 60_000
    onTestFinished(() => {
      PRESS_GUARD.ms = 0
    })
    await act(() => client.invalidateQueries())
    await waitFor(() =>
      expect(screen.queryByTestId(`credentials-item-${above.id}`)).not.toBeInTheDocument(),
    )
    expect(pressAt(eye(), performance.now())).toBe(false)
  })

  it('shows the whole login and address, not the start of them', async () => {
    await show()
    // A long login gives way to the line instead of widening it.
    expect(screen.getByText(LONG_LOGIN)).toHaveClass('min-w-0')
    const link = screen.getByRole('link', { name: 'mail.example.com/a/long/way/to/the/inbox' })
    expect(link).toHaveAttribute('href', PASSWORD.url)
  })

  it('takes the place of its mask and gives it back', async () => {
    await show()
    expect(screen.getByText(MASK)).toBeInTheDocument()
    expect(password()).toBeNull()
    expect(eye()).toHaveAccessibleName('Показати пароль')

    await userEvent.click(eye())
    expect(await screen.findByText(SECRET)).toBeInTheDocument()
    expect(screen.getByTestId(`credentials-timer-bar-${ID}`)).toBeInTheDocument()
    expect(screen.getByTestId(`credentials-copy-btn-${ID}`)).toHaveAccessibleName(
      'Копіювати пароль',
    )
    expect(reveal).toHaveBeenCalledWith(`/projects/${PROJECT}/credentials/${ID}/reveal`)
    expect(screen.queryByText(MASK)).toBeNull()
    expect(eye()).toHaveAccessibleName('Приховати пароль')

    await userEvent.click(eye())
    expect(password()).toBeNull()
    expect(screen.getByText(MASK)).toBeInTheDocument()
    expect(reveal).toHaveBeenCalledOnce()
  })

  it('a copy says it is copied, and the words carry no password', async () => {
    const user = userEvent.setup()
    await show()
    await user.click(eye())
    await user.click(await screen.findByRole('button', { name: 'Копіювати пароль' }))
    expect(await navigator.clipboard.readText()).toBe(SECRET)
    const feedback = screen.getByTestId('feedback')
    await waitFor(() => expect(feedback).toHaveTextContent('Пароль скопійовано'))
    expect(feedback).not.toHaveTextContent(SECRET)
    expect(screen.getByRole('button', { name: 'Скопійовано' })).toBeInTheDocument()
  })

  it('says nothing was copied when the browser has no clipboard', async () => {
    const user = userEvent.setup()
    await show()
    await user.click(eye())
    const copy = await screen.findByRole('button', { name: 'Копіювати пароль' })
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue(undefined as unknown as Clipboard)
    await user.click(copy)
    expect(await screen.findByText('Не вдалося скопіювати. Скопіюйте вручну.')).toBeInTheDocument()
    expect(screen.getByTestId('feedback')).toHaveTextContent(/^$/)
    expect(password()).toHaveTextContent(SECRET)
  })

  it.each([
    [refused(403), 'Немає доступу до цього пароля. Зверніться до адміністратора.'],
    [refused(500), 'Не вдалося отримати пароль. Спробуйте ще раз.'],
  ])('says why it did not come: %o', async (error, text) => {
    reveal.mockRejectedValue(error)
    await show()
    await userEvent.click(eye())
    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(screen.getByText(MASK)).toBeInTheDocument()
  })

  it('offline asks for nothing and says that the passwords are out of reach', async () => {
    await show()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await userEvent.click(eye())
    expect(await screen.findByText('Немає з’єднання. Паролі зараз недоступні.')).toBeInTheDocument()
    expect(reveal).not.toHaveBeenCalled()
  })
})

describe('who works with the passwords', () => {
  it('opens the form of the row that was pressed', async () => {
    await show(true)
    const edit = screen.getByTestId(`credentials-edit-btn-${ID}`)
    expect(edit).toHaveAccessibleName('Редагувати')
    expect(screen.getByTestId(`credentials-delete-btn-${ID}`)).toHaveAccessibleName('Видалити')
    await userEvent.click(edit)
    expect(await screen.findByDisplayValue('Mail of the client')).toBeInTheDocument()
  })

  it('sees no section at all when the server refuses them', async () => {
    api.get.mockRejectedValue(refused(403))
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <p>the rest of the page</p>
        <ProjectCredentialsSection projectId={PROJECT} canEdit />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByRole('heading')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('heading')).toBeNull())
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('the rest of the page')).toBeInTheDocument()
  })
})

describe('the question before a password is deleted', () => {
  const ask = async () => {
    await userEvent.click(screen.getByTestId(`credentials-delete-btn-${ID}`))
    return screen.findByRole('alertdialog', { name: 'Видалити акаунт?' })
  }

  it('names the password, waits with the same button and leaves with the answer', async () => {
    let answer!: (value: unknown) => void
    api.delete.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    await show(true)
    const question = await ask()
    expect(question).toHaveTextContent('Запис «Mail of the client» буде видалено безповоротно.')
    const act_ = within(question).getByRole('button', { name: 'Видалити' })
    await userEvent.click(act_)
    expect(act_).toHaveAttribute('aria-busy', 'true')
    expect(act_).toHaveFocus()
    await userEvent.click(act_)
    expect(api.delete.mock.calls).toEqual([[`/projects/${PROJECT}/credentials/${ID}`]])
    await act(async () => answer({ data: null }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('stays after a refusal, and the way back sends nothing', async () => {
    api.delete.mockRejectedValueOnce(refused(400))
    await show(true)
    const question = await ask()
    await userEvent.click(within(question).getByRole('button', { name: 'Видалити' }))
    await waitFor(() =>
      expect(within(question).getByRole('button', { name: 'Видалити' })).not.toHaveAttribute(
        'aria-busy',
      ),
    )
    await userEvent.click(within(question).getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(api.delete).toHaveBeenCalledOnce()
  })
})

describe('the form of a password', () => {
  it('its eye is on the way of the keyboard, right after the field', async () => {
    await show(true)
    await userEvent.click(screen.getByTestId('credentials-add-btn'))
    const field = await screen.findByLabelText('Пароль *')
    expect(field).toHaveAttribute('type', 'password')
    await userEvent.type(field, SECRET)
    await userEvent.tab()
    await userEvent.keyboard('{Enter}')
    expect(field).toHaveAttribute('type', 'text')
  })

  it('its eye is named by what a press does', async () => {
    await show(true)
    await userEvent.click(screen.getByTestId('credentials-add-btn'))
    const form = within(await screen.findByRole('dialog'))
    await userEvent.click(form.getByRole('button', { name: 'Показати пароль' }))
    expect(form.queryByRole('button', { name: 'Показати пароль' })).toBeNull()
    await userEvent.click(form.getByRole('button', { name: 'Приховати пароль' }))
    expect(form.getByRole('button', { name: 'Показати пароль' })).toBeInTheDocument()
    expect(form.queryByRole('button', { name: 'Приховати пароль' })).toBeNull()
  })

  it('«Зберегти» keeps its words and focus while the answer is on its way', async () => {
    api.post.mockReturnValue(new Promise(() => {}))
    await show(true)
    await userEvent.click(screen.getByTestId('credentials-add-btn'))
    await userEvent.type(await screen.findByLabelText('Назва *'), 'Jira')
    await userEvent.type(screen.getByLabelText('Пароль *'), SECRET)
    const save = screen.getByRole('button', { name: 'Зберегти' })
    await userEvent.click(save)
    await waitFor(() => expect(save).toHaveAttribute('aria-busy', 'true'))
    expect(save).toHaveTextContent(/^Зберегти$/)
    expect(save).toHaveFocus()
    await userEvent.click(save)
    expect(api.post).toHaveBeenCalledOnce()
  })
})
