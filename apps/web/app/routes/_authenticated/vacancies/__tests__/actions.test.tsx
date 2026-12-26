/** What the actions of the two screens write, show in the cache at once, and say. */
import { i18n } from '@lingui/core'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Vacancy, VacancyApplication } from '@crm/shared'
import { applicationsQueryKey, VACANCIES_QUERY_KEY } from '@/hooks/use-vacancies'
import { clearWrites } from '@/lib/object-writes'
import { snackbar, undoToast } from '@/lib/undo-toast'
import { loadCatalog } from '@/test/i18n'
import { useApplicationActions } from '../use-application-actions'
import { useResumeDownload } from '../use-resume-download'
import { useVacancyActions } from '../use-vacancy-actions'
import { useVacancyWrites } from '../use-vacancy-writes'
import {
  APP_0,
  APP_1,
  VAC_1,
  VAC_2,
  VAC_9,
  api,
  held,
  makeApplication,
  makeVacancy,
  noAnswer,
  renderWithClient,
  resetServer,
  server,
  silentRefusal,
  viewer,
} from './fake-api'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/axios', async () => ({ api: (await import('./fake-api')).api }))
vi.mock('@/lib/undo-toast', () => ({ snackbar: vi.fn(), undoToast: vi.fn() }))
vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: vi.fn() }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: viewer }) }))

const checked = vi.fn()
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
/** Two presses before the first one can reach the screen. */
const pressTwice = (button: HTMLElement) =>
  act(() => {
    button.click()
    button.click()
  })
const said = (spy: typeof snackbar | typeof undoToast) =>
  vi.mocked(spy).mock.calls.map(([{ message }]) => i18n._(message))
const undoLast = () => act(async () => void (await vi.mocked(undoToast).mock.lastCall![0].undo()))
const words = (role: 'term' | 'definition') =>
  screen.getAllByRole(role).map((node) => node.textContent)

beforeEach(async () => {
  await loadCatalog('uk')
  clearWrites()
  for (const spy of [toast.success, toast.error, snackbar, undoToast, checked]) {
    vi.mocked(spy).mockReset()
  }
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
})

describe('the vacancies', () => {
  /** Closed and first in the list, so that «the first one» is never the one that is meant. */
  const other = makeVacancy({ id: VAC_2, title: 'Other', status: 'CLOSED', applicationsCount: 5 })
  const OTHER_LIST = applicationsQueryKey(VAC_9)

  function Host({ vacancy }: { vacancy: Vacancy }) {
    const writes = useVacancyWrites()
    const actions = useVacancyActions(writes)
    return (
      <>
        <button onClick={() => actions.publish(vacancy)}>publish</button>
        <button onClick={() => actions.close(vacancy)}>close</button>
        <button onClick={() => actions.restore(vacancy)}>restore</button>
        <button onClick={() => actions.remove(vacancy)}>remove</button>
        <button onClick={() => void writes.of(vacancy.id).check().then(checked)}>check</button>
        {actions.dialog}
      </>
    )
  }
  function show(over: Partial<Vacancy> = {}, cached?: (all: Vacancy[]) => Vacancy[]) {
    const vacancy = makeVacancy(over)
    resetServer([other, vacancy])
    const { client } = renderWithClient(<Host vacancy={vacancy} />)
    client.setQueryData(VACANCIES_QUERY_KEY, cached ? cached([other, vacancy]) : [other, vacancy])
    client.setQueryData(OTHER_LIST, [])
    const list = () =>
      client.getQueryData<Vacancy[]>(VACANCIES_QUERY_KEY)!.map((v) => [v.id, v.status, v.updatedAt])
    return { client, list }
  }
  const row = (one: Vacancy, status = one.status) => [one.id, status, one.updatedAt]
  const saved = (status: string) => [VAC_1, status, '2026-01-02T00:00:00.000Z']

  it('a list that was being read before a close does not land over it; another list goes on', async () => {
    const { client, list } = show({ status: 'PUBLISHED' })
    const stale = client.getQueryData<Vacancy[]>(VACANCIES_QUERY_KEY)!
    const reads = [held(async () => stale), held(async () => [])] as const
    const reading = [VACANCIES_QUERY_KEY, OTHER_LIST].map((queryKey, i) =>
      client.fetchQuery({ queryKey, queryFn: reads[i]!.answer }).catch(() => 'stopped'),
    )
    const answer = held(async () => ({ data: { ...makeVacancy(), status: 'CLOSED' } }))
    api.patch.mockImplementationOnce(answer.answer)
    press('close')
    await waitFor(() => expect(api.patch).toHaveBeenCalled())
    for (const read of reads) read.release()
    await act(async () => void (await Promise.all(reading)))
    expect(list()).toEqual([row(other), row(makeVacancy(), 'CLOSED')])
    // never read a moment ago, so its own answer is what it carries now
    expect(client.getQueryState(OTHER_LIST)?.dataUpdateCount).toBe(2)
    answer.release()
    await waitFor(() => expect(undoToast).toHaveBeenCalled())
  })

  it('a close shows at once, then the answer; the way back publishes again', async () => {
    const { client, list } = show({ status: 'PUBLISHED' })
    const asksAgain = vi.spyOn(client, 'invalidateQueries')
    const answer = held(async () => {
      const closed = makeVacancy({ status: 'CLOSED', updatedAt: saved('')[2]! })
      server.vacancies = [other, closed]
      return { data: closed }
    })
    api.patch.mockImplementationOnce(answer.answer)
    press('close')
    await waitFor(() => expect(list()).toEqual([row(other), row(makeVacancy(), 'CLOSED')]))
    answer.release()
    await waitFor(() => expect(list()).toEqual([row(other), saved('CLOSED')]))
    await waitFor(() => expect(said(undoToast)).toEqual(['Вакансію закрито']))
    expect(snackbar).not.toHaveBeenCalled()
    // only the list of vacancies is asked for again, not the applications under it
    expect(asksAgain.mock.calls).toEqual([[{ queryKey: VACANCIES_QUERY_KEY, exact: true }]])
    expect(client.getQueryState(OTHER_LIST)?.isInvalidated).toBe(false)
    await undoLast()
    expect(api.patch).toHaveBeenLastCalledWith(`/vacancies/${VAC_1}`, { status: 'PUBLISHED' })
    expect(list()).toEqual([row(other), saved('PUBLISHED')])
  })

  it.each([
    ['close', 'PUBLISHED'],
    ['restore', 'CLOSED'],
  ] as const)(
    'the way back of a %s during another write says so and sends nothing',
    async (name, status) => {
      show({ status })
      press(name)
      await waitFor(() => expect(undoToast).toHaveBeenCalledTimes(1))
      const slow = held(async () => ({ data: makeVacancy({ status }) }))
      api.patch.mockImplementationOnce(slow.answer)
      press(name)
      await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2))
      expect(toast.error).not.toHaveBeenCalled()
      await undoLast()
      expect(vi.mocked(toast.error).mock.calls).toEqual([
        ['Попередня дія з цим записом ще не завершена. Спробуйте ще раз трохи пізніше.'],
      ])
      expect(api.patch).toHaveBeenCalledTimes(2)
      await act(async () => slow.release())
    },
  )

  describe.each([
    ['close', 'PUBLISHED', 'CLOSED'],
    ['restore', 'CLOSED', 'PUBLISHED'],
  ] as const)('the way back of a %s asks the server first', (name, before, after) => {
    /** The action is done, and the page has not heard of what the server does next. */
    const acted = async () => {
      const { client } = show({ status: before })
      press(name)
      await waitFor(() => expect(undoToast).toHaveBeenCalledTimes(1))
      api.get.mockClear()
      return vi.spyOn(client, 'invalidateQueries')
    }
    const toldAndNotSent = (text: string) => {
      expect(vi.mocked(toast.error).mock.calls).toEqual([[text]])
      expect(api.get.mock.calls).toEqual([['/vacancies']])
      expect(api.patch).toHaveBeenCalledTimes(1)
    }

    it('still the status it left: reads once, sends once', async () => {
      await acted()
      await undoLast()
      expect(api.get.mock.calls).toEqual([['/vacancies']])
      expect(api.patch.mock.calls).toEqual([
        [`/vacancies/${VAC_1}`, { status: after }],
        [`/vacancies/${VAC_1}`, { status: before }],
      ])
      expect(api.get.mock.invocationCallOrder[0]!).toBeLessThan(
        api.patch.mock.invocationCallOrder[1]!,
      )
      expect(toast.error).not.toHaveBeenCalled()
    })

    it('another status set meanwhile is not written over, and the list is read again', async () => {
      const asksAgain = await acted()
      server.vacancies = [other, makeVacancy({ status: before })]
      await undoLast()
      toldAndNotSent('Статус вакансії вже змінили. Нічого не надіслано.')
      expect(asksAgain.mock.calls).toEqual([[{ queryKey: VACANCIES_QUERY_KEY, exact: true }]])
    })

    it('a vacancy deleted meanwhile: says so, and the list is read again', async () => {
      const asksAgain = await acted()
      server.vacancies = [other]
      await undoLast()
      toldAndNotSent('Вакансію вже видалено. Нічого не надіслано.')
      expect(asksAgain.mock.calls).toEqual([[{ queryKey: VACANCIES_QUERY_KEY, exact: true }]])
    })

    it('a read that fails: says so', async () => {
      const asksAgain = await acted()
      api.get.mockRejectedValueOnce(noAnswer())
      await undoLast()
      toldAndNotSent('Не вдалося перевірити вакансію. Нічого не надіслано.')
      expect(asksAgain).not.toHaveBeenCalled()
    })
  })

  it('an answer outside the contract is no answer: nothing is called closed', async () => {
    show({ status: 'PUBLISHED' })
    api.patch.mockResolvedValueOnce({ data: { id: VAC_1, status: 'CLOSED' } })
    press('close')
    await waitFor(() => expect(api.patch).toHaveBeenCalled())
    await act(async () => press('check'))
    await waitFor(() => expect(checked).toHaveBeenCalledWith('running'))
    expect(undoToast).not.toHaveBeenCalled()
    expect(snackbar).not.toHaveBeenCalled()
  })

  it('a vacancy that cannot be published again is closed with no way back', async () => {
    show({ status: 'PUBLISHED', salaryMin: null })
    press('close')
    await waitFor(() => expect(said(snackbar)).toEqual(['Вакансію закрито']))
    expect(undoToast).not.toHaveBeenCalled()
  })

  it('a restore has its own words, and a refused one changes and offers nothing', async () => {
    const { list } = show({ status: 'CLOSED' })
    api.patch.mockRejectedValueOnce(silentRefusal())
    press('restore')
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Не вдалося змінити статус вакансії. Спробуйте ще раз.',
      ),
    )
    expect(list()).toEqual([row(other), row(makeVacancy(), 'CLOSED')])
    expect(undoToast).not.toHaveBeenCalled()
    press('restore')
    await waitFor(() => expect(said(undoToast)).toEqual(['Вакансію відновлено']))
  })

  it.each([
    ['is there', () => ({ status: 'CLOSED' as const }), 'saved'],
    ['is not there yet', () => ({}), 'running'],
    ['has no vacancy any more', () => null, 'running'],
  ])('a close without an answer: the check says that the write %s', async (_, now, result) => {
    show({ status: 'PUBLISHED' })
    api.patch.mockRejectedValueOnce(noAnswer())
    press('close')
    await waitFor(() => expect(api.patch).toHaveBeenCalled())
    const change = now()
    server.vacancies = change ? [other, makeVacancy({ status: 'PUBLISHED', ...change })] : [other]
    await act(async () => press('check'))
    await waitFor(() => expect(checked).toHaveBeenCalledWith(result))
    expect(api.get).toHaveBeenCalledWith('/vacancies')
  })

  it('a publish says what will change, reads the vacancy once and tells the end', async () => {
    const { list } = show({}, (all) => all.slice(0, 1))
    press('publish')
    expect(words('term')).toEqual(['Вакансія', 'Було', 'Стане'])
    expect(words('definition')).toEqual(['Senior React Developer', 'Чернетка', 'Опублікована'])
    const read = held(async () => ({ data: structuredClone(server.vacancies) }))
    api.get.mockImplementationOnce(read.answer)
    const write = held(async () => ({
      data: { ...makeVacancy(), status: 'PUBLISHED', updatedAt: saved('')[2] },
    }))
    api.patch.mockImplementationOnce(write.answer)
    const button = screen.getByTestId('vacancy-publish-confirm-act')
    expect(button).not.toHaveAttribute('aria-busy')
    pressTwice(button)
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(api.get).toHaveBeenCalledTimes(1)
    await act(async () => read.release())
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(button).toHaveAttribute('aria-busy', 'true')
    // it was not in the list; nothing says «published» before the server does
    expect(list()).toEqual([row(makeVacancy()), row(other)])
    await act(async () => write.release())
    await waitFor(() => expect(said(snackbar)).toEqual(['Вакансію опубліковано']))
    expect(list()).toEqual([saved('PUBLISHED'), row(other)])
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('a refused publish is not told as published', async () => {
    show()
    api.patch.mockRejectedValueOnce(silentRefusal())
    press('publish')
    fireEvent.click(screen.getByTestId('vacancy-publish-confirm-act'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(snackbar).not.toHaveBeenCalled()
  })

  it('a removal names what goes, can be thought over, and takes one vacancy out of the list', async () => {
    const { list } = show({ applicationsCount: 3 })
    press('remove')
    expect(words('term')).toEqual(['Вакансія', 'Статус', 'Відгуків'])
    expect(words('definition')).toEqual(['Senior React Developer', 'Чернетка', '3'])
    fireEvent.click(screen.getByTestId('vacancy-delete-dialog-back'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(api.delete).not.toHaveBeenCalled()
    api.delete.mockRejectedValueOnce(silentRefusal())
    press('remove')
    fireEvent.click(screen.getByTestId(`vacancy-delete-confirm-${VAC_1}`))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося видалити вакансію. Спробуйте ще раз.'),
    )
    expect(list()).toHaveLength(2)
    press('remove')
    fireEvent.click(screen.getByTestId(`vacancy-delete-confirm-${VAC_1}`))
    await waitFor(() => expect(said(snackbar)).toEqual(['Вакансію видалено']))
    expect(list()).toEqual([row(other)])
  })

  it('the way back of a publish closes the question', () => {
    show()
    press('publish')
    fireEvent.click(screen.getByTestId('vacancy-publish-confirm-back'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it.each([
    ['gone', true, 'saved'],
    ['still there', false, 'running'],
  ])('a removal without an answer: the vacancy is %s', async (_, gone, result) => {
    show()
    api.delete.mockRejectedValueOnce(noAnswer())
    press('remove')
    fireEvent.click(screen.getByTestId(`vacancy-delete-confirm-${VAC_1}`))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    if (gone) server.vacancies = [other]
    await act(async () => press('check'))
    await waitFor(() => expect(checked).toHaveBeenCalledWith(result))
  })
})

describe('the applications of a vacancy', () => {
  const first = makeApplication({ id: APP_0, fullName: 'First', status: 'REJECTED' })
  const KEY = applicationsQueryKey(VAC_1)
  const PREVIEW = [...KEY, APP_1, 'resume-preview-url']

  function Host({ applications }: { applications: VacancyApplication[] }) {
    const actions = useApplicationActions(VAC_1)
    const elsewhere = useApplicationActions(VAC_2)
    return (
      <>
        {applications.map((one) => (
          <div key={one.id}>
            <span data-testid={one.id}>{actions.statusOf(one)}</span>
            <button onClick={() => actions.setStatus(one, 'VIEWED')}>{`review ${one.id}`}</button>
            <button onClick={() => actions.remove(one)}>{`remove ${one.id}`}</button>
            <button onClick={() => void actions.of(one.id).check().then(checked)}>
              {`check ${one.id}`}
            </button>
          </div>
        ))}
        <span data-testid="here">{actions.unanswered.length}</span>
        <span data-testid="elsewhere">{elsewhere.unanswered.length}</span>
        {actions.dialog}
      </>
    )
  }
  function show(over: Partial<VacancyApplication> = {}) {
    const one = makeApplication(over)
    resetServer([], [first, one])
    const { client } = renderWithClient(<Host applications={[first, one]} />)
    client.setQueryData(KEY, [first, one])
    client.setQueryData(PREVIEW, 'address')
    const list = () => client.getQueryData<VacancyApplication[]>(KEY)!.map((a) => [a.id, a.status])
    return { client, list }
  }

  it('a status goes into its own row, and the way back puts the old one', async () => {
    const { client, list } = show()
    const asksAgain = vi.spyOn(client, 'invalidateQueries')
    press(`review ${APP_1}`)
    await waitFor(() => expect(said(undoToast)).toEqual(['Статус відгуку змінено: Олена Вигадана']))
    expect(vi.mocked(undoToast).mock.lastCall![0].subject).toBe(APP_1)
    expect(list()).toEqual([
      [APP_0, 'REJECTED'],
      [APP_1, 'VIEWED'],
    ])
    expect(asksAgain.mock.calls).toEqual([
      [{ queryKey: KEY, exact: true }],
      [{ queryKey: VACANCIES_QUERY_KEY, exact: true }],
    ])
    // the address of an open preview is not asked for again
    expect(client.getQueryState(PREVIEW)?.isInvalidated).toBe(false)
    await undoLast()
    expect(api.patch).toHaveBeenLastCalledWith(`/vacancies/${VAC_1}/applications/${APP_1}`, {
      status: 'NEW',
    })
    expect(toast.error).not.toHaveBeenCalled()
    expect(list()[1]).toEqual([APP_1, 'NEW'])
  })

  it.each([
    ['its application is gone', [first], 'Відгук уже видалено. Нічого не надіслано.'],
    [
      'somebody else has set another status',
      [first, makeApplication({ status: 'REJECTED' })],
      'Статус відгуку вже змінили. Нічого не надіслано.',
    ],
  ])('the way back when %s says so and sends nothing', async (_, now, words) => {
    const { client } = show()
    press(`review ${APP_1}`)
    await waitFor(() => expect(undoToast).toHaveBeenCalled())
    // the page has not read it yet: its own list still holds the status this user has set
    server.applications = now
    const asksAgain = vi.spyOn(client, 'invalidateQueries')
    await undoLast()
    expect(vi.mocked(toast.error).mock.calls).toEqual([[words]])
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(asksAgain.mock.calls).toEqual([[{ queryKey: KEY, exact: true }]])
  })

  it('the way back that cannot read the status first sends nothing and says so', async () => {
    const { list } = show()
    press(`review ${APP_1}`)
    await waitFor(() => expect(undoToast).toHaveBeenCalled())
    api.get.mockRejectedValueOnce(noAnswer())
    await undoLast()
    expect(vi.mocked(toast.error).mock.calls).toEqual([
      ['Не вдалося перевірити відгук. Нічого не надіслано.'],
    ])
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(list()[1]).toEqual([APP_1, 'VIEWED'])
  })

  it('the way back during another write of the same application says so, and that write stays shown', async () => {
    show()
    press(`review ${APP_1}`)
    await waitFor(() => expect(undoToast).toHaveBeenCalledTimes(1))
    const slow = held(async () => ({ data: makeApplication({ status: 'VIEWED' }) }))
    api.patch.mockImplementationOnce(slow.answer)
    press(`review ${APP_1}`)
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2))
    await undoLast()
    expect(vi.mocked(toast.error).mock.calls).toEqual([
      ['Попередня дія з цим записом ще не завершена. Спробуйте ще раз трохи пізніше.'],
    ])
    expect(api.patch).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId(APP_1)).toHaveTextContent('VIEWED')
    await act(async () => slow.release())
  })

  it('an answer outside the contract is no answer: the write stays in doubt', async () => {
    const { list } = show()
    api.patch.mockResolvedValueOnce({ data: { id: APP_1, status: 'VIEWED' } })
    press(`review ${APP_1}`)
    await waitFor(() => expect(screen.getByTestId('here')).toHaveTextContent('1'))
    expect(undoToast).not.toHaveBeenCalled()
    expect(list()[1]).toEqual([APP_1, 'NEW'])
  })

  it('an answer for one leaves the other on its way as it is shown', async () => {
    show()
    const slow = held(async () => ({ data: { ...first, status: 'VIEWED' } }))
    api.patch.mockImplementationOnce(slow.answer)
    press(`review ${APP_0}`)
    press(`review ${APP_1}`)
    await waitFor(() => expect(undoToast).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId(APP_0)).toHaveTextContent('VIEWED')
    await act(async () => slow.release())
    await waitFor(() => expect(undoToast).toHaveBeenCalledTimes(2))
  })

  it.each<[string, { status?: 'VIEWED' } | null, string]>([
    ['is there', { status: 'VIEWED' }, 'saved'],
    ['is not there yet', {}, 'running'],
    ['has no application any more', null, 'running'],
  ])('a status without an answer: the check says that the write %s', async (_, change, result) => {
    show()
    api.patch.mockRejectedValueOnce(noAnswer())
    press(`review ${APP_1}`)
    await waitFor(() => expect(screen.getByTestId('here')).toHaveTextContent('1'))
    // it is not told on the page of another vacancy
    expect(screen.getByTestId('elsewhere')).toHaveTextContent('0')
    server.applications = change
      ? [{ ...first, status: change.status ? 'REJECTED' : 'VIEWED' }, makeApplication(change)]
      : [first]
    await act(async () => press(`check ${APP_1}`))
    await waitFor(() => expect(checked).toHaveBeenCalledWith(result))
  })

  it('a removal names what goes and takes one application out of the list', async () => {
    const { list } = show({ resumeSizeBytes: null })
    press(`remove ${APP_1}`)
    expect(words('term')).toEqual(['Кандидат', 'Отримано', 'Резюме'])
    expect(words('definition')[0]).toBe('Олена Вигадана')
    expect(words('definition')[2]).toBe('Видалено')
    fireEvent.click(screen.getByTestId(`candidate-delete-confirm-${APP_1}`))
    await waitFor(() => expect(said(snackbar)).toEqual(['Відгук видалено']))
    expect(list()).toEqual([[APP_0, 'REJECTED']])
  })

  it.each([
    ['gone', true, 'saved'],
    ['still there', false, 'running'],
  ])('a removal without an answer: the application is %s', async (_, gone, result) => {
    show()
    api.delete.mockRejectedValueOnce(noAnswer())
    press(`remove ${APP_1}`)
    fireEvent.click(screen.getByTestId(`candidate-delete-confirm-${APP_1}`))
    await waitFor(() => expect(screen.getByTestId('here')).toHaveTextContent('1'))
    if (gone) server.applications = [first]
    await act(async () => press(`check ${APP_1}`))
    await waitFor(() => expect(checked).toHaveBeenCalledWith(result))
  })
})

it('two fast presses ask for one address of a resume', async () => {
  function Host() {
    const { busy, download } = useResumeDownload(VAC_1, APP_1)
    return (
      <button aria-busy={busy} onClick={download}>
        load
      </button>
    )
  }
  resetServer()
  api.get.mockReturnValue(new Promise(() => {}))
  renderWithClient(<Host />)
  const button = screen.getByRole('button', { name: 'load' })
  pressTwice(button)
  await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'))
  expect(api.get).toHaveBeenCalledTimes(1)
})
