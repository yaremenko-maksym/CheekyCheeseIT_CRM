/** Every write of the team page: what is sent, how often, and what is said about its end. */
import { onlineManager } from '@tanstack/react-query'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_ERROR_MESSAGES } from '@crm/shared'
import { feedback } from '@/test/feedback'
import { loadCatalog } from '@/test/i18n'

const { viewer, toast, sameUser } = vi.hoisted(() => ({
  sameUser: vi.fn(),
  viewer: { id: 'admin', role: 'ADMIN' },
  toast: { success: vi.fn(), error: vi.fn() },
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: viewer.id ? { ...viewer } : null, isLoading: false }),
  isStillSignedInAs: sameUser,
}))
vi.mock('@/lib/axios', async () => ({
  api: (await import('@/__tests__/support/team-server')).http,
}))
vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

import {
  ALPHA,
  httpError,
  noAnswer,
  person,
  reads,
  renderTeams,
  resetServer,
  server,
  setWidth,
  writes,
} from '@/__tests__/support/team-screen'
import { clearSnackbars } from '@/lib/undo-toast'
import { restoreWrites } from '@/lib/user-writes'

const as = (role: string, id: string) => Object.assign(viewer, { role, id })
const said = () => feedback().map(({ message }) => message.message)
const undo = () => act(async () => feedback()[0]!.action!.run())
const settle = () => act(() => new Promise((done) => setTimeout(done, 20)))

async function open(at: string, button: string) {
  const view = renderTeams(at)
  const user = userEvent.setup()
  if (!/edit|add/.test(button)) await user.click(await screen.findByTestId('team-actions'))
  await user.click(await screen.findByTestId(button))
  return { ...view, user }
}
async function openMember(id: string) {
  const view = renderTeams('/team/alpha')
  const user = userEvent.setup()
  const row = await screen.findByTestId(`team-member-${id}`)
  await user.click(within(row).getByRole('button'))
  await user.click(await screen.findByTestId('team-remove-member'))
  return { ...view, user }
}

let run = 0
beforeEach(async () => {
  resetServer()
  sessionStorage.clear()
  // Another account: a request that one test left without an answer does not hold the next one.
  restoreWrites(`viewer-${++run}`)
  as('ADMIN', 'admin')
  sameUser.mockReset().mockResolvedValue(true)
  toast.error.mockClear()
  toast.success.mockClear()
  act(() => clearSnackbars())
  await loadCatalog('uk')
  await setWidth(1440)
})
afterEach(() => onlineManager.setOnline(true))

describe('«Редагувати команду»', () => {
  const save = () => screen.getByTestId('team-edit-dialog-submit')

  it('a new name goes out once, without the share, and «Скасувати» brings the old one back', async () => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    const name = await screen.findByLabelText(/^Назва/)
    await user.clear(name)
    await user.type(name, '  Омега ')
    await user.dblClick(save())
    await waitFor(() => expect(screen.queryByTestId('team-edit-dialog')).toBeNull())
    expect(writes()).toEqual([
      {
        method: 'PATCH',
        url: '/teams/alpha',
        // The notes were not touched: another person may have written them meanwhile.
        body: { name: 'Омега' },
      },
    ])
    expect(said()).toEqual(['Зміни збережено'])
    // The team and the list beside it are asked again, and both say the new name.
    expect(await screen.findByRole('heading', { name: 'Омега' })).toBeTruthy()
    await waitFor(() =>
      expect(
        within(screen.getByTestId('team-card-alpha')).getByTestId('team-name').textContent,
      ).toBe('Омега'),
    )
    await undo()
    await waitFor(() => expect(writes()[1]?.body).toEqual({ name: 'Альфа' }))
    expect(await screen.findByRole('heading', { name: 'Альфа' })).toBeTruthy()
  })

  it('the form and its fields are named; what is not stored is empty', async () => {
    server.teams = [{ ...ALPHA, notes: null, seniorSharePercentOverride: null }]
    await open('/team/alpha', 'team-edit-button')
    expect(await screen.findByRole('dialog', { name: 'Редагувати команду' })).toBeInTheDocument()
    expect(screen.getByLabelText(/^Назва/)).toHaveAttribute('placeholder', 'Назва команди')
    expect(screen.getByLabelText('Нотатки')).toHaveValue('')
    const share = screen.getByLabelText('Частка сеньйора в команді, %')
    expect(share).toHaveValue('')
    expect(share).toHaveAccessibleDescription('Порожньо: діє частка з профілю сеньйора')
  })

  it('a save asks again for the team and the list, and for nothing else', async () => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    const before = reads('/projects')
    await user.type(await screen.findByLabelText(/^Назва/), 'а')
    await user.click(save())
    await waitFor(() => expect(said()).toEqual(['Зміни збережено']))
    await settle()
    expect(before).toBeGreaterThan(0)
    expect(reads('/projects')).toBe(before)
  })

  it('a save without an answer holds the next one of this team, not of another', async () => {
    server.answers['PATCH /teams/alpha'] = () => {
      throw noAnswer()
    }
    const { user } = await open('/team/alpha', 'team-edit-button')
    await user.type(await screen.findByLabelText(/^Назва/), 'а')
    await user.click(save())
    await screen.findByTestId('section-edit-unknown')
    await user.click(screen.getByTestId('user-dialog-cancel'))
    await user.click(await screen.findByTestId('user-dialog-leave-act'))
    await user.click(await screen.findByTestId('team-card-beta'))
    await screen.findByRole('heading', { name: 'Бета' })
    await user.click(screen.getByTestId('team-edit-button'))
    await user.type(await screen.findByLabelText(/^Назва/), 'а')
    await user.click(save())
    await waitFor(() =>
      expect(writes().map(({ url }) => url)).toEqual(['/teams/alpha', '/teams/beta']),
    )
  })

  it.each([
    ['the name', /^Назва/, { name: 'Сигма' }],
    ['the notes', /^Нотатки/, { notes: 'Щосереди' }],
  ])('%s was saved anew since: the undo sends nothing and says so', async (_, label, since) => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    await user.type(await screen.findByLabelText(label), '!')
    await user.click(save())
    await waitFor(() => expect(said()).toEqual(['Зміни збережено']))
    server.teams = [{ ...server.teams[0]!, ...since }]
    await undo()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        'Нічого не змінено: відтоді тут уже зберегли інше значення',
      ),
    )
    expect(writes()).toHaveLength(1)
    // The page shows what is there now; a name stands in the list and above the team.
    expect(await screen.findAllByText(Object.values(since)[0]!)).not.toHaveLength(0)
  })

  it('an undo that cannot read the team sends nothing', async () => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    await user.type(await screen.findByLabelText(/^Назва/), '!')
    await user.click(save())
    await waitFor(() => expect(said()).toEqual(['Зміни збережено']))
    await settle()
    server.answers['GET /teams/alpha'] = () => Promise.reject(new Error(''))
    await undo()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        'Не вдалося скасувати, зміни залишилися',
        expect.anything(),
      ),
    )
    expect(writes()).toHaveLength(1)
  })

  it('nothing changed: the form closes and nothing is sent', async () => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    await user.click(save())
    await waitFor(() => expect(screen.queryByTestId('team-edit-dialog')).toBeNull())
    expect(writes()).toEqual([])
  })

  it('only the notes were changed: a name given meanwhile by another person stays, there and back', async () => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    await user.type(await screen.findByLabelText(/^Нотатки/), '!')
    server.teams = [{ ...ALPHA, name: 'Омега' }]
    await user.click(save())
    await waitFor(() => expect(said()).toEqual(['Зміни збережено']))
    server.teams = [{ ...server.teams[0]!, name: 'Сигма' }]
    await undo()
    await waitFor(() => expect(writes()).toHaveLength(2))
    const notes = ALPHA.notes ?? ''
    expect(writes().map(({ body }) => body)).toEqual([
      { name: 'Омега', notes: `${notes}!` },
      { name: 'Сигма', notes },
    ])
  })

  it('the team could not be read before the send: nothing goes, and the text stays', async () => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    const notes = await screen.findByLabelText(/^Нотатки/)
    await user.type(notes, '!')
    server.answers['GET /teams/alpha'] = () => {
      throw httpError(500)
    }
    await user.click(save())
    expect(await screen.findByTestId('section-edit-error')).toHaveTextContent(
      'Дані залишилися у формі, спробуйте ще раз.',
    )
    expect(writes()).toEqual([])
    expect(notes).toHaveValue(`${ALPHA.notes ?? ''}!`)
  })

  it('the right to the team is gone before the send: the reason, and no advice to try again', async () => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    await user.type(await screen.findByLabelText(/^Нотатки/), '!')
    server.answers['GET /teams/alpha'] = () => {
      throw httpError(403, { code: 'FORBIDDEN_INSUFFICIENT_ROLE', message: 'no', statusCode: 403 })
    }
    await user.click(save())
    const failure = await screen.findByTestId('section-edit-error')
    expect(failure).toHaveTextContent('Недостатньо прав для виконання цієї дії')
    expect(failure).not.toHaveTextContent('спробуйте ще раз')
    expect(writes()).toEqual([])
  })

  it('what another person changed meanwhile is shown, with the typed value under it', async () => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    const name = await screen.findByLabelText(/^Назва/)
    const share = screen.getByTestId('team-edit-senior-share-override-input')
    await user.clear(name)
    await user.type(name, 'Омега')
    await user.clear(share)
    server.teams = [{ ...ALPHA, name: 'Сигма', seniorSharePercentOverride: 41 }]
    await user.click(save())
    await user.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    const notice = await screen.findByTestId('team-moved')
    expect(notice).toHaveTextContent('Команду змінили, поки форма була відкрита')
    expect(notice).toHaveTextContent('Нічого не надіслано.')
    expect(writes()).toEqual([])
    expect(name).toHaveValue('Сигма')
    expect(share).toHaveValue('41')
    expect(screen.getByTestId('field-note-name')).toHaveTextContent('Ваше: Омега')
    expect(screen.getByTestId('field-note-share')).toHaveTextContent('Ваше: Частка з профілю')

    // The person decides again: now it goes out over the newer name.
    await user.clear(name)
    await user.type(name, 'Омега')
    await user.click(save())
    await waitFor(() => expect(writes().map(({ body }) => body)).toEqual([{ name: 'Омега' }]))
  })

  it('a change that is left as it stands now closes the form only after a question', async () => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    await user.type(await screen.findByLabelText(/^Нотатки/), '!')
    server.teams = [{ ...ALPHA, notes: 'Нові' }]
    await user.click(save())
    await screen.findByTestId('team-moved')
    expect(screen.getByTestId('field-note-notes')).toHaveTextContent('!')
    await user.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(await screen.findByTestId('user-dialog-leave')).toBeInTheDocument()
    expect(writes()).toEqual([])
  })

  it('another person made the same change: it is no conflict', async () => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    const name = await screen.findByLabelText(/^Назва/)
    await user.clear(name)
    await user.type(name, 'Омега')
    server.teams = [{ ...ALPHA, name: 'Омега', notes: 'Нові' }]
    await user.click(save())
    await waitFor(() => expect(writes().map(({ body }) => body)).toEqual([{ name: 'Омега' }]))
  })

  it('an empty name is refused in the form', async () => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    const name = await screen.findByLabelText(/^Назва/)
    await user.clear(name)
    await user.type(name, '  ')
    await user.click(save())
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(writes()).toEqual([])
    // The first character takes the message away.
    await user.type(name, 'О')
    expect(name.getAttribute('aria-invalid')).toBeNull()
    await user.clear(name)
    // A cancelled empty name is not there at the next opening, and blocks nothing.
    await user.click(screen.getByTestId('user-dialog-cancel'))
    await user.click(await screen.findByTestId('user-dialog-leave-act'))
    await waitFor(() => expect(screen.queryByTestId('team-edit-dialog')).toBeNull())
    await user.click(screen.getByTestId('team-edit-button'))
    const again = await screen.findByLabelText(/^Назва/)
    expect((again as HTMLInputElement).value).toBe('Альфа')
    await user.type(again, 'а')
    await user.click(save())
    await waitFor(() => expect(writes()).toHaveLength(1))
  })

  it.each([
    ['45', '45%', 45],
    ['', 'Частка з профілю', null],
    [' 45 ', '45%', 45],
    ['0', '0%', 0],
    ['100', '100%', 100],
  ])('the share «%s» asks with «Було» and «Стане» before it goes', async (typed, now, sent) => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    const share = await screen.findByTestId('team-edit-senior-share-override-input')
    expect((share as HTMLInputElement).value).toBe('30')
    await user.clear(share)
    if (typed) await user.type(share, typed)
    await user.click(save())
    const question = await screen.findByTestId('user-dialog-money-confirm')
    expect(screen.getByTestId('money-change-seniorSharePercentOverride')).toHaveTextContent(
      'Частка сеньйора в команді',
    )
    const [was, next] = within(question).getAllByRole('definition')
    expect([was!.textContent, next!.textContent]).toEqual(['30%', now])
    expect(writes()).toEqual([])
    await user.click(screen.getByTestId('user-dialog-money-confirm-act'))
    await waitFor(() => expect(said()).toEqual(['Зміни збережено']))
    expect(writes()[0]!.body).toMatchObject({ seniorSharePercentOverride: sent })
    await undo()
    await waitFor(() => expect(writes()[1]?.body).toMatchObject({ seniorSharePercentOverride: 30 }))
  })

  it.each(['101', '12.5', '-1', 'сто', '1e1'])('the share «%s» is refused', async (typed) => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    const share = await screen.findByTestId('team-edit-senior-share-override-input')
    await user.clear(share)
    await user.type(share, typed)
    await user.click(save())
    expect(await screen.findByText('Вкажіть ціле число від 0 до 100')).toBeTruthy()
    expect(screen.queryByTestId('user-dialog-money-confirm')).toBeNull()
    expect(writes()).toEqual([])
  })

  it('an HR of the team edits the name and the notes, and reads the share', async () => {
    as('HR', 'oksana')
    const { user } = await open('/team/alpha', 'team-edit-button')
    expect((await screen.findByTestId('team-edit-senior-share')).textContent).toContain('30%')
    expect(screen.queryByTestId('team-edit-senior-share-override-input')).toBeNull()
    await user.clear(screen.getByLabelText('Нотатки'))
    await user.click(save())
    await waitFor(() => expect(writes()).toHaveLength(1))
    expect(writes()[0]!.body).toEqual({ name: 'Альфа', notes: '' })
    await waitFor(() => expect(said()).toEqual(['Зміни збережено']))
    await undo()
    await waitFor(() =>
      expect(writes()[1]?.body).toEqual({ name: 'Альфа', notes: 'Щопонеділка о 10:00' }),
    )
  })

  it('an HR reads that the team has no share of its own', async () => {
    as('HR', 'oksana')
    server.teams = [{ ...server.teams[0]!, seniorSharePercentOverride: null }]
    await open('/team/alpha', 'team-edit-button')
    const share = await screen.findByTestId('team-edit-senior-share')
    expect(share.textContent).toContain('Частка з профілю')
  })

  it('an untouched form closes without a question', async () => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    await user.click(await screen.findByTestId('user-dialog-cancel'))
    await waitFor(() => expect(screen.queryByTestId('team-edit-dialog')).toBeNull())
    expect(screen.queryByTestId('user-dialog-leave-act')).toBeNull()
  })

  it('a share that another person took away meanwhile leaves an empty field', async () => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    await user.type(await screen.findByLabelText(/^Назва/), '!')
    server.teams = [{ ...ALPHA, name: 'Сигма', seniorSharePercentOverride: null }]
    await user.click(save())
    await screen.findByTestId('team-moved')
    expect(screen.getByTestId('team-edit-senior-share-override-input')).toHaveValue('')
  })

  it('the page stands while the account signs out', async () => {
    as('', '')
    renderTeams('/team/alpha')
    expect(await screen.findByTestId('team-detail-page')).toBeTruthy()
  })

  it('typed text asks before it is lost', async () => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    await user.type(await screen.findByLabelText(/^Назва/), 'а')
    await user.keyboard('{Escape}')
    await user.click(await screen.findByTestId('user-dialog-leave-safe'))
    expect((screen.getByLabelText(/^Назва/) as HTMLInputElement).value).toBe('Альфаа')
    await user.click(screen.getByTestId('user-dialog-cancel'))
    await user.click(await screen.findByTestId('user-dialog-leave-act'))
    await waitFor(() => expect(screen.queryByTestId('team-edit-dialog')).toBeNull())
    expect(writes()).toEqual([])
  })

  it('without a connection it is refused at once, and nothing is sent after it is back', async () => {
    const { user } = await open('/team/alpha', 'team-edit-button')
    await user.type(await screen.findByLabelText(/^Назва/), 'а')
    act(() => onlineManager.setOnline(false))
    await user.click(save())
    expect(
      await screen.findByText(
        'Немає з’єднання, нічого не надіслано. Спробуйте ще раз, коли воно з’явиться.',
      ),
    ).toBeTruthy()
    act(() => onlineManager.setOnline(true))
    await settle()
    expect(writes()).toEqual([])
  })

  it('a save without an answer is told as not known, the server is asked, nothing is repeated', async () => {
    server.answers['PATCH /teams/alpha'] = () => {
      throw noAnswer()
    }
    const { user } = await open('/team/alpha', 'team-edit-button')
    await user.type(await screen.findByLabelText(/^Назва/), 'а')
    const before = reads('/teams/alpha')
    await user.click(save())
    expect(await screen.findByTestId('section-edit-unknown')).toBeTruthy()
    // Read before the send and again after it.
    await waitFor(() => expect(reads('/teams/alpha')).toBe(before + 2))
    await user.click(save())
    await settle()
    expect(writes()).toHaveLength(1)
    expect(said()).toEqual([])
  })

  it('a refusal stays in the form with its reason and the typed text', async () => {
    server.answers['PATCH /teams/alpha'] = () => {
      throw httpError(400)
    }
    const { user } = await open('/team/alpha', 'team-edit-button')
    await user.type(await screen.findByLabelText(/^Назва/), 'а')
    await user.click(save())
    expect(await screen.findByTestId('section-edit-error')).toBeTruthy()
    expect((screen.getByLabelText(/^Назва/) as HTMLInputElement).value).toBe('Альфаа')
  })
})

describe('«Додати учасника»', () => {
  const submit = () => screen.getByTestId('team-add-member-dialog-submit')
  const box = async (id: string) =>
    within(await screen.findByTestId(`add-member-${id}`)).getByRole('checkbox')

  it('people are asked for on opening; the picked go one by one, once each', async () => {
    const { user } = await open('/team/alpha', 'team-add-member-button')
    expect(screen.getByRole('dialog', { name: 'Додати учасника' })).toBeTruthy()
    expect(submit().textContent).toBe('Додати')
    await user.click(await box('marta'))
    await user.click(await box('sofiia'))
    expect(submit().textContent).toBe('Додати: 2')
    await user.dblClick(submit())
    await waitFor(() => expect(said()).toEqual(['Учасників додано']))
    expect(writes()).toEqual([
      { method: 'POST', url: '/teams/alpha/members', body: { userId: 'marta' } },
      { method: 'POST', url: '/teams/alpha/members', body: { userId: 'sofiia' } },
    ])
    expect(reads('/users')).toBe(1)
    expect(await screen.findByTestId('team-member-marta')).toBeTruthy()
    // The list beside the team counts them too.
    await waitFor(() => expect(reads('/teams')).toBe(2))
  })

  it.each([
    ['ADMIN', 'admin', true],
    ['HR', 'oksana', false],
  ])('%s: a senior may be picked for a team without one: %s', async (role, id, may) => {
    as(role, id)
    const members = ALPHA.members.filter((m) => m.role !== 'SENIOR')
    server.teams = [{ ...ALPHA, members }]
    await open('/team/alpha', 'team-add-member-button')
    const row = await screen.findByTestId('add-member-roman')
    expect(row.textContent.includes('Додає лише адміністратор')).toBe(!may)
  })

  it('while the people are on their way the rows are grey', async () => {
    server.answers['GET /users'] = () => new Promise(() => {})
    await open('/team/alpha', 'team-add-member-button')
    expect(await screen.findAllByTestId('add-member-skeleton')).toHaveLength(3)
  })

  it('one of two is unpicked: the other one stays', async () => {
    const { user } = await open('/team/alpha', 'team-add-member-button')
    await user.click(await box('marta'))
    await user.click(await box('sofiia'))
    await user.click(await box('marta'))
    expect(submit().textContent).toBe('Додати: 1')
    expect(await box('sofiia')).toBeChecked()
    expect(await box('marta')).not.toBeChecked()
  })

  it('the form goes away with the access to the team', async () => {
    const { client } = await open('/team/alpha', 'team-add-member-button')
    await box('marta')
    server.answers['GET /teams/alpha'] = () => {
      throw httpError(403)
    }
    await act(() => client.invalidateQueries({ queryKey: ['team', 'alpha'] }))
    expect(await screen.findByTestId('team-not-found')).toBeTruthy()
    expect(screen.queryByTestId('team-add-member-dialog')).toBeNull()
  })

  it('no answer from one team does not hold the form of another one', async () => {
    server.answers['POST /teams/alpha/members'] = () => {
      throw noAnswer()
    }
    const { user, router } = await open('/team/alpha', 'team-add-member-button')
    await user.click(await box('marta'))
    await user.click(submit())
    await screen.findByTestId('section-edit-unknown')
    await user.click(submit())
    await settle()
    expect(writes()).toHaveLength(1)
    await user.click(screen.getByTestId('user-dialog-cancel'))
    await user.click(await screen.findByTestId('user-dialog-leave-act'))
    await act(() => router.navigate({ to: '/team/$teamId', params: { teamId: 'beta' } }))
    await user.click(await screen.findByTestId('team-add-member-button'))
    await user.click(await box('marta'))
    await user.click(submit())
    await waitFor(() => expect(writes()).toHaveLength(2))
    expect(writes()[1]!.url).toBe('/teams/beta/members')
  })

  it('who cannot be added says why and cannot be picked', async () => {
    await open('/team/alpha', 'team-add-member-button')
    const roman = await screen.findByTestId('add-member-roman')
    expect(within(roman).getByText('У команді вже є сеньйор')).toBeTruthy()
    expect(((await box('roman')) as HTMLInputElement).disabled).toBe(true)
    expect(
      within(await screen.findByTestId('add-member-oksana')).getByText('Уже в команді'),
    ).toBeTruthy()
  })

  it('the search takes a name or an email', async () => {
    const { user } = await open('/team/alpha', 'team-add-member-button')
    await box('marta')
    const search = screen.getByRole('searchbox', { name: 'Пошук людей' })
    expect(search).toHaveAttribute('placeholder', 'Ім’я або email')
    // A pasted name often comes with a space after it.
    await user.type(search, ' СОФ ')
    expect(screen.queryByTestId('add-member-marta')).toBeNull()
    expect(screen.getByTestId('add-member-sofiia')).toBeTruthy()
    await user.clear(search)
    await user.type(search, 'marta@')
    expect(screen.getByTestId('add-member-marta')).toBeTruthy()
    expect(screen.queryByTestId('add-member-sofiia')).toBeNull()
    await user.type(search, 'zzz')
    expect(screen.getByText('Нічого не знайдено')).toBeTruthy()
  })

  it('nobody picked: it says so and sends nothing; a second press unpicks', async () => {
    const { user } = await open('/team/alpha', 'team-add-member-button')
    await user.click(await box('marta'))
    await user.click(await box('marta'))
    await user.click(submit())
    expect(await screen.findByText('Оберіть хоча б одну людину')).toBeTruthy()
    expect(writes()).toEqual([])
  })

  it('after a refusal in the middle only the rest is sent again', async () => {
    let refuse = true
    server.answers['POST /teams/alpha/members'] = () => {
      if (writes().length === 2 && refuse) throw httpError(400)
      return {}
    }
    const { user } = await open('/team/alpha', 'team-add-member-button')
    await user.click(await box('marta'))
    await user.click(await box('sofiia'))
    await user.click(submit())
    const failed = await screen.findByTestId('section-edit-error')
    expect(within(failed).getByText('Додано не всіх')).toBeTruthy()
    refuse = false
    await user.click(submit())
    await waitFor(() => expect(said()).toEqual(['Учасника додано']))
    expect(writes().map(({ body }) => (body as { userId: string }).userId)).toEqual([
      'marta',
      'sofiia',
      'sofiia',
    ])
  })

  it('a picked person whom somebody else added is neither counted nor sent again', async () => {
    let refuse = true
    server.answers['POST /teams/alpha/members'] = () => {
      if (!refuse) return {}
      refuse = false
      // Marta is a member by now, and the refusal reads the team again.
      server.teams = [{ ...ALPHA, members: [...ALPHA.members, person('marta', 'HR', 'Марта Гай')] }]
      throw httpError(400)
    }
    const { user } = await open('/team/alpha', 'team-add-member-button')
    await user.click(await box('marta'))
    await user.click(await box('sofiia'))
    await user.click(submit())
    await waitFor(() => expect(submit().textContent).toBe('Додати: 1'))
    await user.click(submit())
    await waitFor(() => expect(said()).toEqual(['Учасника додано']))
    expect(writes().map(({ body }) => (body as { userId: string }).userId)).toEqual([
      'marta',
      'sofiia',
    ])
  })

  it('an answer after the form was closed changes nothing in the form opened again', async () => {
    let done = () => {}
    server.answers['POST /teams/alpha/members'] = () =>
      new Promise<void>((resolve) => (done = resolve))
    const { user } = await open('/team/alpha', 'team-add-member-button')
    await user.click(await box('marta'))
    await user.click(submit())
    await waitFor(() => expect(writes()).toHaveLength(1))
    await user.keyboard('{Escape}')
    await user.click(await screen.findByTestId('user-dialog-leave-act'))
    await waitFor(() => expect(screen.queryByTestId('team-add-member-dialog')).toBeNull())
    await user.click(screen.getByTestId('team-add-member-button'))
    await user.click(await box('sofiia'))
    delete server.answers['POST /teams/alpha/members']
    await act(async () => done())
    await waitFor(() => expect(said()).toEqual(['Учасника додано']))
    await settle()
    expect(submit().textContent).toBe('Додати: 1')
    await user.click(submit())
    await waitFor(() => expect(screen.queryByTestId('team-add-member-dialog')).toBeNull())
    expect(writes().map(({ body }) => (body as { userId: string }).userId)).toEqual([
      'marta',
      'sofiia',
    ])
  })

  it('nobody was added: the failure does not say that some were', async () => {
    server.answers['POST /teams/alpha/members'] = () => {
      throw httpError(400)
    }
    const { user } = await open('/team/alpha', 'team-add-member-button')
    await user.click(await box('marta'))
    await user.click(submit())
    const failed = await screen.findByTestId('section-edit-error')
    expect(within(failed).getByText('Не вдалося зберегти зміни')).toBeTruthy()
  })

  it('no answer: the way on is another try, not a save', async () => {
    server.answers['POST /teams/alpha/members'] = () => {
      throw noAnswer()
    }
    const { user } = await open('/team/alpha', 'team-add-member-button')
    await user.click(await box('marta'))
    await user.click(submit())
    expect((await screen.findByTestId('section-edit-unknown')).textContent).toContain(
      'Зачекайте хвилину і спробуйте ще раз.',
    )
  })

  it('the loop stops when the session changed', async () => {
    sameUser.mockResolvedValueOnce(true).mockResolvedValue(false)
    const { user } = await open('/team/alpha', 'team-add-member-button')
    await user.click(await box('marta'))
    await user.click(await box('sofiia'))
    await user.click(submit())
    expect(await screen.findByTestId('section-edit-error')).toBeTruthy()
    expect(writes()).toHaveLength(1)
    expect(sameUser).toHaveBeenLastCalledWith(expect.anything(), 'admin')
  })

  it('nobody is sent when it is not known who is signed in', async () => {
    sameUser.mockRejectedValue(new Error('no answer'))
    const { user } = await open('/team/alpha', 'team-add-member-button')
    await user.click(await box('marta'))
    await user.click(submit())
    expect(await screen.findByTestId('section-edit-error')).toBeTruthy()
    expect(writes()).toEqual([])
  })

  it('«Скасувати» with somebody picked asks first and sends nothing', async () => {
    const { user } = await open('/team/alpha', 'team-add-member-button')
    await user.click(await box('marta'))
    await user.click(screen.getByTestId('user-dialog-cancel'))
    await user.click(await screen.findByTestId('user-dialog-leave-act'))
    await waitFor(() => expect(screen.queryByTestId('team-add-member-dialog')).toBeNull())
    expect(writes()).toEqual([])
  })

  it('closed while it runs: the way to look is the team', async () => {
    server.answers['POST /teams/alpha/members'] = () => new Promise(() => {})
    const { user } = await open('/team/alpha', 'team-add-member-button')
    await user.click(await box('marta'))
    await user.click(submit())
    await waitFor(() => expect(writes()).toHaveLength(1))
    await user.keyboard('{Escape}')
    expect((await screen.findByTestId('user-dialog-leave')).textContent).toContain(
      'Згодом перевірте команду.',
    )
  })

  it('people that did not come can be asked for again', async () => {
    server.answers['GET /users'] = () => {
      throw httpError(500)
    }
    const { user } = await open('/team/alpha', 'team-add-member-button')
    const dialog = await screen.findByTestId('team-add-member-dialog')
    const retry = await within(dialog).findByRole('button', { name: 'Повторити' })
    server.answers = {}
    await user.click(retry)
    expect(await box('marta')).toBeTruthy()
    expect(reads('/users')).toBe(2)
    expect(reads('/projects')).toBe(1)
  })

  it('everybody is in: there is nobody to add', async () => {
    server.users = []
    await open('/team/alpha', 'team-add-member-button')
    expect(await screen.findByText('Немає кого додати')).toBeTruthy()
  })
})

describe('«Прибрати з команди»', () => {
  it('ADMIN: at once, and «Скасувати» adds the same person again', async () => {
    await openMember('taras')
    await waitFor(() => expect(said()).toEqual(['Учасника прибрано']))
    expect(writes()).toEqual([{ method: 'DELETE', url: '/teams/alpha/members/taras' }])
    await waitFor(() => expect(screen.queryByTestId('team-member-taras')).toBeNull())
    // The team and the list beside it are asked again, nothing else is.
    await waitFor(() => expect([reads('/teams/alpha'), reads('/teams')]).toEqual([2, 2]))
    expect(reads('/projects')).toBe(1)
    // The row is gone with the button that was pressed: the team keeps the focus.
    expect(document.body).not.toHaveFocus()
    server.answers['POST /teams/alpha/members'] = () => ({})
    await undo()
    expect(writes()[1]).toEqual({
      method: 'POST',
      url: '/teams/alpha/members',
      body: { userId: 'taras' },
    })
    await waitFor(() => expect(said().at(-1)).toBe('Учасника повернуто'))
  })

  it('an HR who leaves is asked first, has no way back, and lands on the list', async () => {
    as('HR', 'oksana')
    const { user, address, router } = await openMember('oksana')
    expect(writes()).toEqual([])
    const question = await screen.findByTestId('team-leave')
    expect(question.textContent).toContain('Ви втратите доступ до команди Альфа')
    await user.click(screen.getByTestId('team-leave-act'))
    await waitFor(() => expect(address()).toBe('/team'))
    // Back does not come to the team that is closed to them now.
    expect(router.history.length).toBe(1)
    expect(writes()).toEqual([{ method: 'DELETE', url: '/teams/alpha/members/oksana' }])
    expect(said()).toEqual(['Ви вийшли з команди'])
    expect(feedback()[0]!.action).toBeUndefined()
  })

  it('an HR who went on to another team before the answer stays there', async () => {
    as('HR', 'oksana')
    let done = () => {}
    server.answers['DELETE /teams/alpha/members/oksana'] = () =>
      new Promise<void>((resolve) => (done = resolve))
    const { user, address, router } = await openMember('oksana')
    await user.click(await screen.findByTestId('team-leave-act'))
    await waitFor(() => expect(writes()).toHaveLength(1))
    await act(() => router.navigate({ to: '/team/$teamId', params: { teamId: 'beta' } }))
    await act(async () => done())
    await waitFor(() => expect(said()).toEqual(['Ви вийшли з команди']))
    await settle()
    expect(address()).toBe('/team/beta')
  })

  it('a leave that is on its way is said as a leave; another account is not taken to the list', async () => {
    as('HR', 'oksana')
    let done = () => {}
    server.answers['DELETE /teams/alpha/members/oksana'] = () =>
      new Promise<void>((resolve) => (done = resolve))
    const { user, address } = await openMember('oksana')
    await user.click(await screen.findByTestId('team-leave-act'))
    const status = screen.getByTestId('team-members-status')
    await waitFor(() => expect(status).toHaveTextContent('Виходимо з команди'))
    await waitFor(() => expect(writes()).toHaveLength(1))
    act(() => clearSnackbars())
    await act(async () => done())
    await settle()
    expect(address()).toBe('/team/alpha')
  })

  it('a return without an answer is not known, and can be asked for again', async () => {
    await openMember('taras')
    await waitFor(() => expect(said()).toEqual(['Учасника прибрано']))
    server.answers['POST /teams/alpha/members'] = () => {
      throw noAnswer()
    }
    await undo()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith('Невідомо, чи зміни скасовано', {
        description: 'Запит ще може виконуватися. Зачекайте хвилину і спробуйте ще раз.',
      }),
    )
    server.answers['POST /teams/alpha/members'] = () => ({})
    // The undo that is offered again is on the screen.
    await settle()
    await undo()
    await waitFor(() => expect(said()).toContain('Учасника повернуто'))
  })

  it('two removals at once: the refusal of one says nothing of the other', async () => {
    let refuse!: (why: unknown) => void
    server.answers['DELETE /teams/alpha/members/taras'] = () =>
      new Promise((_done, fail) => (refuse = fail))
    server.answers['DELETE /teams/alpha/members/oksana'] = () => new Promise(() => {})
    const { user } = await openMember('taras')
    const row = (id: string) => within(screen.getByTestId(`team-member-${id}`))
    await user.click(row('oksana').getByRole('button'))
    await user.click(await screen.findByTestId('team-remove-member'))
    await waitFor(() => expect(writes()).toHaveLength(2))
    expect(row('taras').getByRole('button', { name: /^Прибираємо: / })).toBeVisible()
    await act(async () => refuse(httpError(400)))
    expect(await row('taras').findByRole('button', { name: /^Інші дії: / })).toBeVisible()
    expect(row('oksana').getByRole('button', { name: /^Прибираємо: / })).toBeVisible()
  })

  it('a member whom somebody else added again is not on the way out', async () => {
    const { client } = await openMember('taras')
    await waitFor(() => expect(screen.queryByTestId('team-member-taras')).toBeNull())
    server.teams = [ALPHA]
    await act(() => client.invalidateQueries({ queryKey: ['team', 'alpha'] }))
    const row = await screen.findByTestId('team-member-taras')
    expect(within(row).getByRole('button', { name: /^Інші дії: / })).toBeVisible()
  })

  it('another account in this tab takes the loaded team away: the page stands', async () => {
    server.answers['DELETE /teams/alpha/members/taras'] = () => new Promise(() => {})
    const { client } = await openMember('taras')
    await waitFor(() => expect(writes()).toHaveLength(1))
    let come!: (team: unknown) => void
    server.answers['GET /teams/alpha'] = () => new Promise((resolve) => (come = resolve))
    act(() => void client.resetQueries({ queryKey: ['team', 'alpha'] }))
    await waitFor(() => expect(screen.queryByTestId('team-member-oksana')).toBeNull())
    expect(screen.getByTestId('team-detail-page')).toBeTruthy()
    await act(async () => come(ALPHA))
    expect(await screen.findByTestId('team-member-oksana')).toBeTruthy()
  })

  it('a leave without an answer speaks of the leave', async () => {
    as('HR', 'oksana')
    server.answers['DELETE /teams/alpha/members/oksana'] = () => {
      throw noAnswer()
    }
    const { user } = await openMember('oksana')
    await user.click(await screen.findByTestId('team-leave-act'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Невідомо, чи ви вийшли з команди', {
        description: 'Запит ще може виконуватися. Зачекайте хвилину і оновіть сторінку.',
      }),
    )
  })

  it('the question goes away with the access to the team', async () => {
    as('HR', 'oksana')
    const { client } = await openMember('oksana')
    await screen.findByTestId('team-leave')
    server.answers['GET /teams/alpha'] = () => {
      throw httpError(403)
    }
    await act(() => client.invalidateQueries({ queryKey: ['team', 'alpha'] }))
    expect(await screen.findByTestId('team-not-found')).toBeTruthy()
    expect(screen.queryByTestId('team-leave')).toBeNull()
  })

  it('the item of the own row is the same action as the question', async () => {
    as('HR', 'oksana')
    renderTeams('/team/alpha')
    const user = userEvent.setup()
    await user.click(within(await screen.findByTestId('team-member-oksana')).getByRole('button'))
    expect((await screen.findByTestId('team-remove-member')).textContent).toBe('Вийти з команди')
  })

  it.each([
    [404, 'TEAM_MEMBER_NOT_FOUND'],
    [400, 'HR_REQUIRED_MINIMUM_ONE'],
  ] as const)('a refusal %i %s is told once, and the row stays', async (status, code) => {
    server.answers['DELETE /teams/alpha/members/taras'] = () => {
      throw httpError(status, { code, message: 'refused', statusCode: status })
    }
    await openMember('taras')
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(API_ERROR_MESSAGES[code].message),
    )
    expect(screen.getByTestId('team-member-taras')).toBeTruthy()
    expect(said()).toEqual([])
  })

  it('a member who is gone already leaves the page after the refusal', async () => {
    server.answers['DELETE /teams/alpha/members/taras'] = () => {
      server.teams = [
        { ...ALPHA, members: ALPHA.members.filter(({ userId }) => userId !== 'taras') },
      ]
      throw httpError(404, { code: 'TEAM_MEMBER_NOT_FOUND', message: 'gone', statusCode: 404 })
    }
    await openMember('taras')
    await waitFor(() => expect(screen.queryByTestId('team-member-taras')).toBeNull())
    expect(screen.getByTestId('team-member-oksana')).toBeTruthy()
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it('«Залишитися» sends nothing', async () => {
    as('HR', 'oksana')
    const { user, address } = await openMember('oksana')
    await user.click(await screen.findByTestId('team-leave-safe'))
    await settle()
    expect(writes()).toEqual([])
    expect(address()).toBe('/team/alpha')
  })

  it('without a connection it is refused, and nothing is sent after it is back', async () => {
    renderTeams('/team/alpha')
    const user = userEvent.setup()
    const row = await screen.findByTestId('team-member-taras')
    await user.click(within(row).getByRole('button'))
    act(() => onlineManager.setOnline(false))
    await user.click(await screen.findByTestId('team-remove-member'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
    expect(toast.error.mock.calls[0]![0]).toContain('нічого не надіслано')
    act(() => onlineManager.setOnline(true))
    await settle()
    expect(writes()).toEqual([])
  })

  it('no answer: not known, the server is asked, and the next press does not race the first', async () => {
    server.answers['DELETE /teams/alpha/members/taras'] = () => {
      throw noAnswer()
    }
    const { user } = await openMember('taras')
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Невідомо, чи учасника прибрано', {
        description: 'Запит ще може виконуватися. Зачекайте хвилину і перевірте список учасників.',
      }),
    )
    await waitFor(() => expect(reads('/teams/alpha')).toBe(2))
    await user.click(within(screen.getByTestId('team-member-taras')).getByRole('button'))
    await user.click(await screen.findByTestId('team-remove-member'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2))
    expect(writes()).toHaveLength(1)
    // It holds this member alone.
    await user.click(within(screen.getByTestId('team-member-oksana')).getByRole('button'))
    await user.click(await screen.findByTestId('team-remove-member'))
    await waitFor(() => expect(writes()).toHaveLength(2))
  })

  it('a refusal without a reason gets a text of its own', async () => {
    server.answers['DELETE /teams/alpha/members/taras'] = () => {
      throw Object.assign(httpError(400), { message: '' })
    }
    await openMember('taras')
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        'Не вдалося прибрати учасника. Спробуйте ще раз трохи пізніше.',
      ),
    )
    expect(said()).toEqual([])
  })

  it('a double press is one removal, and says nothing else', async () => {
    server.answers['DELETE /teams/alpha/members/taras'] = () => new Promise(() => {})
    renderTeams('/team/alpha')
    const row = await screen.findByTestId('team-member-taras')
    await userEvent.setup().click(within(row).getByRole('button'))
    const item = await screen.findByTestId('team-remove-member')
    // One press comes at once, one after the request has gone, both before the page has drawn it.
    await act(async () => {
      item.click()
      item.click()
      await new Promise((done) => setTimeout(done, 5))
      item.click()
    })
    await settle()
    expect(writes()).toHaveLength(1)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('while it runs the row says so, keeps the focus and opens no menu', async () => {
    let refuse!: (why: unknown) => void
    server.answers['DELETE /teams/alpha/members/taras'] = () =>
      new Promise((_done, fail) => (refuse = fail))
    const { user } = await openMember('taras')
    const row = screen.getByTestId('team-member-taras')
    const button = await within(row).findByRole('button', { name: /^Прибираємо: / })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('team-members-status')).toHaveTextContent(/^Прибираємо: /)
    await waitFor(() => expect(button).toHaveFocus())
    await user.click(button)
    expect(screen.queryByTestId('team-remove-member')).toBeNull()
    for (const key of ['{Enter}', '{ArrowDown}', ' ']) {
      await user.keyboard(key)
      expect(screen.queryByTestId('team-remove-member')).toBeNull()
    }
    // The rest of the page is still a way out.
    await user.tab()
    expect(button).not.toHaveFocus()
    expect(writes()).toHaveLength(1)

    await act(async () => refuse(httpError(400)))
    expect(await within(row).findByRole('button', { name: /^Інші дії: / })).toBe(button)
    expect(button).not.toHaveAttribute('aria-disabled')
    expect(button).not.toHaveAttribute('aria-busy')
    expect(screen.getByTestId('team-members-status')).toBeEmptyDOMElement()
  })

  it('a member who was brought back before the list came is not on the way out', async () => {
    let held = false
    server.answers['DELETE /teams/alpha/members/taras'] = () => {
      held = true
      return {}
    }
    const whenFree = (answer: () => unknown) => () =>
      held ? new Promise(() => {}) : Promise.resolve(answer())
    server.answers['GET /teams/alpha'] = whenFree(() => ALPHA)
    server.answers['GET /teams'] = whenFree(() => server.teams)
    server.answers['POST /teams/alpha/members'] = () => {
      held = false
      return {}
    }
    await openMember('taras')
    await waitFor(() => expect(said()).toEqual(['Учасника прибрано']))
    const row = screen.getByTestId('team-member-taras')
    expect(within(row).getByRole('button', { name: /^Прибираємо: / })).toBeVisible()
    await undo()
    expect(await within(row).findByRole('button', { name: /^Інші дії: / })).toBeVisible()
    expect(screen.getByTestId('team-members-status')).toBeEmptyDOMElement()
  })

  it('a member who was brought back can be removed again', async () => {
    const { user } = await openMember('taras')
    await waitFor(() => expect(said()).toEqual(['Учасника прибрано']))
    await waitFor(() => expect(screen.queryByTestId('team-member-taras')).toBeNull())
    server.answers['POST /teams/alpha/members'] = () => {
      server.teams = [ALPHA]
      return {}
    }
    await undo()
    const row = await screen.findByTestId('team-member-taras')
    await user.click(within(row).getByRole('button', { name: /^Інші дії: / }))
    await user.click(await screen.findByTestId('team-remove-member'))
    await waitFor(() => expect(writes()).toHaveLength(3))
  })
})

describe('«Змінити сеньйора»', () => {
  const submit = () => screen.getByTestId('team-rotate-senior-submit')
  async function pick(user: ReturnType<typeof userEvent.setup>, name: string) {
    await user.click(await screen.findByTestId('team-rotate-senior-select'))
    await user.click(await screen.findByRole('option', { name: new RegExp(name) }))
  }

  it('says who was and who will be, sends one request, and has no way back', async () => {
    const { user, client } = await open('/team/beta', 'team-rotate-senior-button')
    expect(await screen.findByRole('dialog', { name: 'Змінити сеньйора' })).toBeTruthy()
    const select = screen.getByRole('combobox', { name: /^Новий сеньйор/ })
    expect(select.textContent).toBe('Оберіть сеньйора')
    // What the Users screen keeps: it names the team of each senior.
    client.setQueryData(['users-admin', { archived: 'all' }], [])
    expect(screen.getByTestId('rotate-before').textContent).toBe('Юлія Гнатюк')
    expect(screen.getByTestId('rotate-after').textContent).toBe('Ще не обрано')
    await pick(user, 'Роман Шевчук')
    expect(screen.getByTestId('rotate-after').textContent).toBe('Роман Шевчукroman@example.com')
    expect(submit().textContent).toBe('Змінити')
    // The active teams were there already, for the list.
    expect([reads('/users'), reads('/teams')]).toEqual([1, 1])
    await user.dblClick(submit())
    await waitFor(() => expect(said()).toEqual(['Сеньйора змінено']))
    expect(writes()).toEqual([
      { method: 'POST', url: '/teams/beta/rotate-senior', body: { newSeniorId: 'roman' } },
    ])
    expect(feedback()[0]!.action).toBeUndefined()
    // All that names the senior of this team is asked for again, the Users screen on its next visit.
    await waitFor(() =>
      expect(['/teams/beta', '/teams', '/users'].map((url) => reads(url))).toEqual([2, 2, 2]),
    )
    expect(client.getQueryState(['users-admin', { archived: 'all' }])!.isInvalidated).toBe(true)
    expect(reads('/projects')).toBe(1)
  })

  it('without a list beside the team the active teams are asked for on opening', async () => {
    await setWidth(375)
    renderTeams('/team/beta')
    const user = userEvent.setup()
    await user.click(await screen.findByTestId('team-actions'))
    const item = await screen.findByTestId('team-rotate-senior-button')
    expect(reads('/teams')).toBe(0)
    await user.click(item)
    await user.click(await screen.findByTestId('team-rotate-senior-select'))
    expect(await screen.findByRole('option', { name: /Роман Шевчук/ })).toBeTruthy()
    expect(reads('/teams')).toBe(1)
  })

  it.each([
    ['/users', '/teams'],
    ['/teams', '/users'],
  ])('%s did not come: they alone are asked for again', async (lost, came) => {
    await setWidth(375)
    server.answers[`GET ${lost}`] = () => {
      throw httpError(500)
    }
    const { user } = await open('/team/beta', 'team-rotate-senior-button')
    const dialog = await screen.findByTestId('team-rotate-senior-dialog')
    const retry = await within(dialog).findByRole('button', { name: 'Повторити' })
    expect(screen.queryByTestId('team-rotate-senior-select')).toBeNull()
    server.answers = {}
    await user.click(retry)
    await pick(user, 'Роман Шевчук')
    expect([reads(lost), reads(came)]).toEqual([2, 1])
  })

  it('nobody chosen: it closes at once; somebody chosen: it asks first', async () => {
    const { user } = await open('/team/beta', 'team-rotate-senior-button')
    await screen.findByTestId('team-rotate-senior-select')
    await user.click(screen.getByTestId('user-dialog-cancel'))
    await waitFor(() => expect(screen.queryByTestId('team-rotate-senior')).toBeNull())
    await user.click(await screen.findByTestId('team-actions'))
    await user.click(await screen.findByTestId('team-rotate-senior-button'))
    await pick(user, 'Роман Шевчук')
    await user.click(screen.getByTestId('user-dialog-cancel'))
    await user.click(await screen.findByTestId('user-dialog-leave-act'))
    await waitFor(() => expect(screen.queryByTestId('team-rotate-senior')).toBeNull())
    expect(writes()).toEqual([])
  })

  it('no answer: an edit of the same team waits, it does not race it', async () => {
    server.answers['POST /teams/beta/rotate-senior'] = () => {
      throw noAnswer()
    }
    const { user } = await open('/team/beta', 'team-rotate-senior-button')
    await pick(user, 'Роман Шевчук')
    await user.click(submit())
    await screen.findByTestId('section-edit-unknown')
    await user.click(screen.getByTestId('user-dialog-cancel'))
    await user.click(await screen.findByTestId('user-dialog-leave-act'))
    await user.click(await screen.findByTestId('team-edit-button'))
    await user.type(await screen.findByLabelText(/^Назва/), 'а')
    await user.click(screen.getByTestId('team-edit-dialog-submit'))
    expect(await screen.findByTestId('section-edit-unknown')).toBeTruthy()
    expect(writes()).toHaveLength(1)
  })

  it('opens on the select, also while the seniors are on their way', async () => {
    let come!: () => void
    server.answers['GET /users'] = async () => {
      await new Promise<void>((done) => (come = done))
      return server.users
    }
    const { user } = await open('/team/beta', 'team-rotate-senior-button')
    const select = await screen.findByTestId('team-rotate-senior-select')
    await waitFor(() => expect(select).toHaveFocus())
    expect(select).toHaveAttribute('aria-disabled', 'true')
    expect(select).toHaveAttribute('aria-busy', 'true')
    await user.click(select)
    await user.keyboard('{Enter}')
    expect(screen.queryByRole('listbox')).toBeNull()
    await act(async () => come())
    await waitFor(() => expect(select).not.toHaveAttribute('aria-disabled'))
    expect(select).not.toHaveAttribute('aria-busy')
    expect(select).toHaveFocus()
    await user.click(select)
    expect(await screen.findByRole('listbox')).toBeTruthy()
  })

  it('only seniors without an active team are offered', async () => {
    const { user } = await open('/team/beta', 'team-rotate-senior-button')
    await user.click(await screen.findByTestId('team-rotate-senior-select'))
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual([
      'Роман Шевчукroman@example.com',
    ])
  })

  it('a team without a senior gets one: «Призначити»', async () => {
    const beta = server.teams[1]!
    server.teams = [
      ALPHA,
      { ...beta, members: beta.members.filter(({ role }) => role !== 'SENIOR') },
    ]
    const { user } = await open('/team/beta', 'team-rotate-senior-button')
    expect(await screen.findByRole('dialog', { name: 'Призначити сеньйора' })).toBeTruthy()
    expect(screen.getByTestId('rotate-before').textContent).toBe('Сеньйора не призначено')
    await user.click(submit())
    expect(await screen.findByText('Оберіть нового сеньйора')).toBeTruthy()
    expect(writes()).toEqual([])
    expect(submit().textContent).toBe('Призначити')
    await pick(user, 'Роман Шевчук')
    await user.click(submit())
    await waitFor(() => expect(said()).toEqual(['Сеньйора призначено']))
  })

  it('the field is there before the seniors are, and takes no press', async () => {
    let come = () => {}
    server.answers['GET /users'] = () =>
      new Promise((resolve) => (come = () => resolve(server.users)))
    await open('/team/beta', 'team-rotate-senior-button')
    const select = await screen.findByTestId('team-rotate-senior-select')
    expect(select).toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByText('Немає сеньйорів без активної команди')).toBeNull()
    await act(async () => come())
    await waitFor(() => expect(select).not.toHaveAttribute('aria-disabled'))
  })

  it('no free senior: it says so', async () => {
    server.users = []
    await open('/team/beta', 'team-rotate-senior-button')
    expect(await screen.findByText('Немає сеньйорів без активної команди')).toBeTruthy()
  })
})

describe('«Відновити з архіву»', () => {
  const ARCHIVED = { ...ALPHA, archivedAt: '2026-02-01T00:00:00.000Z' }

  it('restores with one request', async () => {
    server.teams = [ARCHIVED]
    await open('/team/alpha', 'team-unarchive-button')
    await waitFor(() => expect(said()).toEqual(['Команду та сеньйора відновлено']))
    expect(writes()).toEqual([{ method: 'POST', url: '/teams/alpha/unarchive' }])
    await waitFor(() =>
      expect(within(screen.getByTestId('team-status')).getByText('Активна')).toBeTruthy(),
    )
  })

  it('without a connection it is refused, and nothing is sent after it is back', async () => {
    server.teams = [ARCHIVED]
    renderTeams('/team/alpha')
    const user = userEvent.setup()
    await user.click(await screen.findByTestId('team-actions'))
    act(() => onlineManager.setOnline(false))
    await user.click(await screen.findByTestId('team-unarchive-button'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
    expect(toast.error.mock.calls[0]![0]).toContain('нічого не надіслано')
    act(() => onlineManager.setOnline(true))
    await settle()
    expect(writes()).toEqual([])
  })

  it('no answer: not known, and the server is asked', async () => {
    server.teams = [ARCHIVED]
    server.answers['POST /teams/alpha/unarchive'] = () => {
      throw noAnswer()
    }
    await open('/team/alpha', 'team-unarchive-button')
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Невідомо, чи зміни збережено', expect.anything()),
    )
    await waitFor(() => expect(reads('/teams/alpha')).toBe(2))
    expect(writes()).toHaveLength(1)
  })
})

describe('«Архівувати»', () => {
  it('no answer: not known, and the team and the list are asked', async () => {
    server.answers['GET /teams/alpha/archive-impact'] = () => ({
      type: 'team',
      isPaired: true,
      teamName: 'Альфа',
      seniorName: 'Олексій Коваленко',
      projectsCount: 0,
      membersAffected: 2,
    })
    server.answers['DELETE /teams/alpha'] = () => {
      throw noAnswer()
    }
    const { user } = await open('/team/alpha', 'team-archive-button')
    const before = [reads('/teams/alpha'), reads('/teams')]
    await user.type(await screen.findByTestId('archive-confirm-input'), 'Олексій Коваленко')
    await user.click(screen.getByTestId('archive-confirm-submit'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith('Невідомо, чи зміни збережено', {
        description: 'Запит ще може виконуватися. Зачекайте хвилину і перевірте статус команди.',
      }),
    )
    await waitFor(() =>
      expect([reads('/teams/alpha'), reads('/teams')]).toEqual(before.map((n) => n + 1)),
    )
    expect(writes()).toHaveLength(1)
    expect(toast.success).not.toHaveBeenCalled()
    // The first request may still be on its way: the next press says so and does not race it.
    await user.click(screen.getByTestId('archive-confirm-submit'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2))
    expect(toast.error.mock.calls[1]).toEqual(toast.error.mock.calls[0])
    expect(writes()).toHaveLength(1)
  })

  it('asks first, in its own dialog', async () => {
    await open('/team/alpha', 'team-archive-button')
    expect(await screen.findByRole('dialog', { name: /Архівувати/ })).toBeTruthy()
    expect(writes()).toEqual([])
  })

  it('without a connection it is refused, and nothing is sent after it is back', async () => {
    server.answers['GET /teams/alpha/archive-impact'] = () => ({
      type: 'team',
      isPaired: true,
      teamName: 'Альфа',
      seniorName: 'Олексій Коваленко',
      projectsCount: 0,
      membersAffected: 2,
    })
    const { user } = await open('/team/alpha', 'team-archive-button')
    await user.type(await screen.findByTestId('archive-confirm-input'), 'Олексій Коваленко')
    act(() => onlineManager.setOnline(false))
    await user.click(screen.getByTestId('archive-confirm-submit'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
    expect(toast.error.mock.calls[0]![0]).toContain('нічого не надіслано')
    act(() => onlineManager.setOnline(true))
    await settle()
    expect(writes()).toEqual([])
  })
})
