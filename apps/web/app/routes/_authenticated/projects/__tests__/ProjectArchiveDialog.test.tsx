/** The question before a project is archived: what it takes along and the typed name. */
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, type AxiosResponse } from 'axios'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), delete: vi.fn() } }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'viewer-1', role: 'ADMIN' } }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import { ProjectArchiveDialog } from '../ProjectArchiveDialog'
import { checkWrite, clearWrites, writeKey } from '../project-writes'

const impact = (activeMembersCount: number) =>
  vi.mocked(api.get).mockResolvedValue({ data: { type: 'project', activeMembersCount } })

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  clearWrites()
  impact(2)
  vi.mocked(api.delete).mockReset().mockResolvedValue({ data: {} })
})

function setup(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const onClose = vi.fn()
  render(
    <QueryClientProvider client={client}>
      <ProjectArchiveDialog projectId="p-1" projectName=" Каталог " onClose={onClose} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return { onClose, submit: screen.getByTestId('archive-confirm-submit') }
}
const typeName = (name = 'Каталог') =>
  userEvent.type(screen.getByTestId('archive-confirm-input'), name)

describe('ProjectArchiveDialog', () => {
  it('says what goes along and what stays, and starts with the name', async () => {
    setup()
    expect(screen.getByRole('alertdialog', { name: 'Архівувати проєкт' })).toBeInTheDocument()
    expect(
      await screen.findByText(
        'Проєкт піде в архів, від нього буде відв’язано 2 активних джуніорів.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Сеньйор і команда в архів не підуть. Фінансова історія (транзакції, рахунки) залишається доступною.',
      ),
    ).toBeInTheDocument()
    expect(api.get).toHaveBeenCalledWith('/projects/p-1/archive-impact')
    expect(
      screen.getByRole('textbox', { name: 'Для підтвердження введіть назву проєкту' }),
    ).toHaveFocus()
  })

  it.each([
    [0, '0 активних джуніорів'],
    [1, '1 активного джуніора'],
  ])('counts %i', async (count, text) => {
    impact(count)
    setup()
    await waitFor(() => expect(screen.getByTestId('archive-impact')).toHaveTextContent(text))
  })

  it('archives only once the name is typed', async () => {
    const { onClose, submit } = setup()
    expect(submit).toHaveAttribute('aria-disabled', 'true')
    await typeName('Катало')
    await userEvent.click(submit)
    expect(api.delete).not.toHaveBeenCalled()
    await typeName('г ')
    expect(submit).not.toHaveAttribute('aria-disabled')
    await userEvent.click(submit)
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(api.delete).toHaveBeenCalledExactlyOnceWith('/projects/p-1')
    expect(toast.success).toHaveBeenCalledWith('Проєкт заархівовано')
  })

  it('nothing can be confirmed until it is known what goes along', async () => {
    let answer: (value: { data: unknown }) => void = () => {}
    vi.mocked(api.get).mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const { submit } = setup()
    await typeName()
    await userEvent.click(submit)
    expect(submit).toHaveAttribute('aria-disabled', 'true')
    expect(api.delete).not.toHaveBeenCalled()
    answer({ data: { type: 'project', activeMembersCount: 1 } })
    await waitFor(() => expect(submit).not.toHaveAttribute('aria-disabled'))
  })

  it('a count that did not load says why, offers no archive and has its own retry', async () => {
    vi.mocked(api.get).mockRejectedValue(
      new AxiosError('refused', 'ERR', undefined, undefined, {
        status: 403,
        data: { statusCode: 403, code: 'MANAGER_PROJECT_OUT_OF_SCOPE', message: 'no' },
      } as AxiosResponse),
    )
    setup()
    const retry = await screen.findByRole('button', { name: 'Спробувати ще раз' })
    expect(screen.getByTestId('archive-impact')).not.toHaveTextContent('Не вдалося порахувати')
    expect(screen.queryByTestId('archive-confirm-submit')).toBeNull()
    await typeName()
    impact(1)
    await userEvent.click(retry)
    await waitFor(() =>
      expect(screen.getByTestId('archive-impact')).toHaveTextContent('1 активного джуніора'),
    )
    expect(screen.getByTestId('archive-confirm-submit')).not.toHaveAttribute('aria-disabled')
  })

  it('a count that did not load without a reason says what is not known', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('Network Error'))
    setup()
    await screen.findByRole('button', { name: 'Спробувати ще раз' })
    expect(screen.getByTestId('archive-impact')).toHaveTextContent(
      'Не вдалося порахувати, скількох джуніорів буде відв’язано.',
    )
  })

  it('a refused reload takes the confirm away, although an old count is still in the cache', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['project', 'archive-impact', 'p-1'], {
      type: 'project',
      activeMembersCount: 2,
    })
    vi.mocked(api.get).mockRejectedValue(new Error('Network Error'))
    setup(client)
    await waitFor(() => expect(screen.queryByTestId('archive-confirm-submit')).toBeNull())
    expect(screen.getByTestId('archive-impact')).not.toHaveTextContent('активних')
  })

  it('two clicks before the next render send one DELETE', async () => {
    const { submit } = setup()
    await typeName()
    await waitFor(() => expect(submit).not.toHaveAttribute('aria-disabled'))
    act(() => {
      submit.click()
      submit.click()
    })
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    expect(api.delete).toHaveBeenCalledOnce()
  })

  it('a refused archive keeps the focus on the button and can be sent again', async () => {
    vi.mocked(api.delete).mockRejectedValue({ response: { status: 409, data: {} } })
    const { submit } = setup()
    await typeName()
    await waitFor(() => expect(submit).not.toHaveAttribute('aria-disabled'))
    await userEvent.click(submit)
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(submit).toHaveFocus()
    await userEvent.click(submit)
    await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(2))
  })

  it('a refusal says why and keeps the question', async () => {
    vi.mocked(api.delete).mockRejectedValue({ response: { status: 400, data: {} } })
    const { onClose, submit } = setup()
    await typeName()
    await userEvent.click(submit)
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося заархівувати. Спробуйте ще раз'),
    )
    expect(onClose).not.toHaveBeenCalled()
  })

  it('waits for the answer: the button is busy and Escape does nothing', async () => {
    vi.mocked(api.delete).mockReturnValue(new Promise(() => {}))
    const { onClose, submit } = setup()
    await typeName()
    await userEvent.click(submit)
    await waitFor(() => expect(submit).toHaveAttribute('aria-busy', 'true'))
    await userEvent.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('without an answer it closes, claims nothing, and a check settles it', async () => {
    vi.mocked(api.delete).mockRejectedValue(new Error('Network Error'))
    const { onClose, submit } = setup()
    await typeName()
    await userEvent.click(submit)
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(toast.success).not.toHaveBeenCalled()
    const key = writeKey('viewer-1', 'p-1')
    vi.mocked(api.get).mockResolvedValue({ data: { archivedAt: null } })
    expect(await checkWrite(key)).toBe('running')
    vi.mocked(api.get).mockResolvedValue({ data: { archivedAt: '2026-01-01T00:00:00.000Z' } })
    expect(await checkWrite(key)).toBe('saved')
    expect(api.get).toHaveBeenCalledWith('/projects/p-1')
  })
})
