/** The answer to a proposed senior share, with the real mutations and a faked API. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { pendingAnswer, pendingShare } from '@/test/pending-share'

const { get, post, toast } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/axios', () => ({ api: { post, get } }))
vi.mock('sonner', () => ({ toast }))

import { SeniorShareApprovalActions } from '../SeniorShareApprovalActions'

const ID = 'b0000000-0000-4000-8000-000000000001'
const SHOWN = { approvalId: 'c0000000-0000-4000-8000-000000000001', percent: 40 }
const failure = (status: number) =>
  Object.assign(new Error('failed'), { isAxiosError: true, response: { status, data: {} } })
const onActed = vi.fn()
const onRejectStateChange = vi.fn()

function show(props: Partial<React.ComponentProps<typeof SeniorShareApprovalActions>> = {}) {
  const client = new QueryClient()
  const tree = (key: string) => (
    <QueryClientProvider client={client}>
      <SeniorShareApprovalActions
        key={key}
        scope="project"
        id={ID}
        {...SHOWN}
        onActed={onActed}
        onRejectStateChange={onRejectStateChange}
        {...props}
      />
    </QueryClientProvider>
  )
  const view = render(tree('first'), { wrapper: I18nTestProvider })
  return { drawAnew: () => view.rerender(tree('second')) }
}
const approve = () => screen.getByTestId(`senior-share-approve-project-${ID}`)
const reject = () => screen.getByTestId(`senior-share-reject-project-${ID}`)
const submit = () => screen.getByTestId('senior-share-reject-submit')
const reason = () => screen.getByTestId('senior-share-reject-reason')
const formClosed = () =>
  waitFor(() => expect(screen.queryByTestId('senior-share-reject-reason')).toBeNull())

beforeEach(async () => {
  await loadCatalog('uk')
  vi.resetAllMocks()
  get.mockResolvedValue(
    pendingAnswer(
      pendingShare('project', ID, SHOWN.percent, SHOWN.approvalId),
      pendingShare('user', ID, SHOWN.percent, SHOWN.approvalId),
    ),
  )
  post.mockResolvedValue({ data: {} })
})
afterEach(() => vi.restoreAllMocks())

describe('approve', () => {
  it('nothing pressed yet: both answers are free, and nothing is said', () => {
    show()
    const place = screen.getByTestId(`senior-share-approval-actions-project-${ID}`)
    expect(place).toContainElement(approve())
    for (const button of [approve(), reject()]) {
      expect(button).not.toHaveAttribute('aria-disabled')
      expect(button).not.toHaveAttribute('aria-busy')
    }
    expect(screen.queryByRole('paragraph')).toBeNull()
  })

  it('a refusal without words of its own says that it was not confirmed', async () => {
    post.mockRejectedValueOnce({ response: { status: 400, data: {} } })
    show()
    fireEvent.click(approve())
    expect(await screen.findByRole('paragraph')).toHaveTextContent(
      'Не вдалося підтвердити. Спробуйте ще раз трохи пізніше.',
    )
  })

  it('sends one request for two fast presses and tells the page', async () => {
    show()
    act(() => {
      fireEvent.click(approve())
      fireEvent.click(approve())
    })
    await waitFor(() => expect(onActed).toHaveBeenCalledTimes(1))
    expect(post.mock.calls).toEqual([[`/projects/${ID}/senior-share/approve`]])
  })

  it('answers for a person in the scope of a user, without a page to tell', async () => {
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <SeniorShareApprovalActions scope="user" id={ID} {...SHOWN} />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    fireEvent.click(screen.getByTestId(`senior-share-approve-user-${ID}`))
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    expect(post).toHaveBeenCalledWith(`/users/${ID}/senior-share/approve`)
  })

  it('on its way: label and focus stay, and neither button does anything', async () => {
    post.mockReturnValue(new Promise(() => {}))
    const { drawAnew } = show()
    approve().focus()
    fireEvent.click(approve())
    await waitFor(() => expect(approve()).toHaveAttribute('aria-disabled', 'true'))
    expect(approve()).toHaveTextContent(/^Підтвердити$/)
    expect(approve()).toHaveFocus()
    expect(screen.getByTestId(`senior-share-approve-project-${ID}-spinner`)).toBeInTheDocument()
    fireEvent.click(reject())
    expect(screen.queryByTestId('senior-share-reject-reason')).toBeNull()
    // The same proposal drawn anew knows about it too.
    drawAnew()
    expect(approve()).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(approve())
    expect(post).toHaveBeenCalledTimes(1)
  })

  it.each([
    [404, 'Пропозиція недоступна: вона застаріла або адресована не вам. Оновіть сторінку.'],
    [409, 'Рішення щодо цієї пропозиції вже ухвалено. Оновіть сторінку.'],
    [502, 'Сервер не підтвердив запис. Перевірте, чи він зберігся, перш ніж надсилати ще раз.'],
  ])('says beside the buttons what a %s means, and can be pressed again', async (status, text) => {
    post.mockRejectedValueOnce(failure(status))
    show()
    fireEvent.click(approve())
    expect(await screen.findByText(text)).toBeVisible()
    expect(toast.error).toHaveBeenCalledWith(text)
    expect(onActed).not.toHaveBeenCalled()
    expect(approve()).not.toHaveAttribute('aria-disabled')
    fireEvent.click(approve())
    await waitFor(() => expect(onActed).toHaveBeenCalledTimes(1))
  })

  it('offline neither answer can be given: a press sends nothing, now or later', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    show()
    for (const button of [approve(), reject()]) {
      expect(button).toHaveAttribute('aria-disabled', 'true')
      fireEvent.click(button)
    }
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(post).not.toHaveBeenCalled()
  })
})

describe('reject', () => {
  it('opens empty, without an error, and Escape closes it', async () => {
    show()
    await userEvent.click(reject())
    expect(reason()).toHaveValue('')
    expect(reason()).toHaveAttribute('placeholder', 'Наприклад, помилилися з розрахунком')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: 'Скасувати' })).not.toHaveAttribute('aria-disabled')
    await userEvent.keyboard('{Escape}')
    await formClosed()
  })

  it('spaces alone are no text to lose: closes without a question', async () => {
    show()
    await userEvent.click(reject())
    await userEvent.type(reason(), '  ')
    await userEvent.click(submit())
    expect(screen.getByRole('alert')).toHaveTextContent('Вкажіть причину відмови.')
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await formClosed()
    expect(screen.queryByTestId('senior-share-reject-discard')).toBeNull()
    // The error of the last time is not there when it opens again.
    await userEvent.click(reject())
    expect(reason()).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a refusal without words of its own says that it was not rejected', async () => {
    post.mockRejectedValueOnce({ response: { status: 400, data: {} } })
    show()
    await userEvent.click(reject())
    await userEvent.type(reason(), 'Ні')
    await userEvent.click(submit())
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Не вдалося відхилити. Спробуйте ще раз трохи пізніше.',
    )
    expect(onRejectStateChange).toHaveBeenLastCalledWith('typing')
  })

  it('no answer: the page hears that nobody knows whether the reason was stored', async () => {
    post.mockRejectedValueOnce(new Error('lost'))
    show()
    await userEvent.click(reject())
    await userEvent.type(reason(), 'Ні')
    await userEvent.click(submit())
    await waitFor(() => expect(onRejectStateChange).toHaveBeenLastCalledWith('unanswered'))
  })

  it('without a page to tell the answer goes through all the same', async () => {
    const thrown = vi.fn()
    process.on('unhandledRejection', thrown)
    window.addEventListener('error', thrown)
    show({ onActed: undefined })
    await userEvent.click(reject())
    await userEvent.type(reason(), 'Ні')
    await userEvent.click(submit())
    await formClosed()
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    process.off('unhandledRejection', thrown)
    window.removeEventListener('error', thrown)
    expect(thrown).not.toHaveBeenCalled()
  })

  it('wants a reason, sends it trimmed and tells the page', async () => {
    show()
    await userEvent.click(reject())
    expect(onRejectStateChange.mock.calls).toEqual([['closed'], ['typing']])
    const form = within(
      await screen.findByRole('dialog', { name: 'Відхилити пропозицію щодо частки' }),
    )
    expect(form.getByText(/Адміністратор побачить причину/)).toBeInTheDocument()
    await userEvent.type(reason(), '   ')
    await userEvent.click(submit())
    expect(post).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Вкажіть причину відмови.')
    expect(reason()).toHaveFocus()
    await userEvent.type(reason(), 'Не та сума ')
    expect(reason()).toHaveAccessibleName('Причина відмови, обов’язково')
    expect(reason()).toHaveAccessibleDescription('14/500')
    await userEvent.click(submit())
    await waitFor(() => expect(onActed).toHaveBeenCalledTimes(1))
    expect(post.mock.calls).toEqual([
      [`/projects/${ID}/senior-share/reject`, { reason: 'Не та сума' }],
    ])
    await formClosed()
    expect(onRejectStateChange).toHaveBeenLastCalledWith('closed')
    await userEvent.click(reject())
    expect(reason()).toHaveValue('')
  })

  it('holds the reason to the limit', async () => {
    show()
    await userEvent.click(reject())
    expect(reason()).toHaveAttribute('maxlength', '500')
  })

  it('on its way: it cannot be closed, sent twice or approved instead', async () => {
    post.mockReturnValue(new Promise(() => {}))
    show()
    await userEvent.click(reject())
    await userEvent.type(reason(), 'Ні')
    const button = submit()
    act(() => {
      fireEvent.click(button)
      fireEvent.click(button)
    })
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'))
    expect(button).toHaveTextContent(/^Відхилити$/)
    expect(screen.getByTestId(`senior-share-reject-project-${ID}-spinner`)).toBeInTheDocument()
    fireEvent.click(button)
    const back = screen.getByRole('button', { name: 'Скасувати' })
    expect(back).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(back)
    fireEvent.click(approve())
    expect(screen.queryByTestId('senior-share-reject-discard')).toBeNull()
    expect(reason()).toBeInTheDocument()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('keeps the reason after a refusal and says why', async () => {
    post.mockRejectedValueOnce(failure(409))
    show()
    await userEvent.click(reject())
    await userEvent.type(reason(), 'Ні')
    await userEvent.click(submit())
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Рішення щодо цієї пропозиції вже ухвалено. Оновіть сторінку.',
    )
    expect(reason()).toHaveValue('Ні')
    expect(onActed).not.toHaveBeenCalled()
  })

  it('the connection lost over an open form: nothing is sent and the reason stays', async () => {
    show()
    await userEvent.click(reject())
    await userEvent.type(reason(), 'Ні')
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await userEvent.click(submit())
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Немає з’єднання. Нічого не надіслано.',
    )
    expect(reason()).toHaveValue('Ні')
    expect(post).not.toHaveBeenCalled()
    expect(onRejectStateChange).toHaveBeenLastCalledWith('typing')
  })

  it('closes at once without text, and asks before a typed reason is lost', async () => {
    show()
    await userEvent.click(reject())
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await formClosed()
    expect(onRejectStateChange).toHaveBeenLastCalledWith('closed')

    await userEvent.click(reject())
    await userEvent.type(reason(), 'Ні')
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    const window_ = await screen.findByRole('alertdialog', { name: 'Закрити без збереження?' })
    expect(window_).toHaveAccessibleDescription('Введене у формі буде втрачено.')
    const question = within(screen.getByTestId('senior-share-reject-discard'))
    await userEvent.click(question.getByRole('button', { name: 'Повернутися до форми' }))
    expect(reason()).toHaveValue('Ні')
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Закрити' }))
    await formClosed()
    expect(screen.queryByTestId('senior-share-reject-discard')).toBeNull()
    expect(post).not.toHaveBeenCalled()
  })
})
