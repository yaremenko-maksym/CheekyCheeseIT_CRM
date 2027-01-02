/**
 * Characterization of the create-project dialog + form hook extracted from the
 * projects list route (`projects/index.tsx`). Mounted through a tiny harness that
 * wires `useCreateProjectForm` into `ProjectCreateDialog` exactly like the page does.
 * Expected values are hand-written literals.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IS_APPLE } from '@/lib/shortcuts'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { get, post, toastError, toastSuccess, viewer } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  viewer: { role: 'ADMIN' },
  get: vi.fn(),
  post: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('sonner', () => ({ toast: { error: toastError, success: toastSuccess } }))

vi.mock('@/lib/axios', () => ({ api: { get, post } }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'viewer-1', role: viewer.role } }),
}))
// The router's guard is tested in `use-leave-guard.test.tsx`; here nobody leaves.
vi.mock('@tanstack/react-router', () => ({ useBlocker: () => ({ status: 'idle' }) }))

import { ProjectCreateDialog } from '../components/ProjectCreateDialog'
import { clearWrites, SERVER_LIMIT_MS } from '../project-writes'
import { useCreateProjectForm } from '../use-create-project-form'

const SENIOR_ID = '11111111-1111-4111-8111-111111111111'
const DROP_ID = '22222222-2222-4222-8222-222222222222'
const SENIORS = [{ id: SENIOR_ID, displayName: 'Sen One' }]
const DROPS = [{ id: DROP_ID, displayName: 'Drop One' }]

type CreateForm = ReturnType<typeof useCreateProjectForm>['createForm']

let formHandle: CreateForm | null = null
let dialogOpen = true
/** Closes the form as its own close does, and opens it again. */
let reopen: () => void = () => {}
/** What the list of people says when it is read again. */
let offerDrops: (drops: typeof DROPS) => void = () => {}

function Harness({
  canEditPaymentType,
  canEditSeniorShare,
  seniorUsers,
  dropUsers,
}: {
  canEditPaymentType: boolean
  canEditSeniorShare: boolean
  seniorUsers: typeof SENIORS | undefined
  dropUsers: { id: string; displayName: string }[]
}) {
  const [showCreate, setShow] = useState(true)
  const [drops, setDrops] = useState(dropUsers)
  offerDrops = setDrops
  const setShowCreate = (open: boolean) => {
    dialogOpen = open
    setShow(open)
  }
  const createForm = useCreateProjectForm({
    canEditPaymentType,
    canEditSeniorShare,
    setShowCreate,
  })
  formHandle = createForm.createForm
  reopen = () => {
    createForm.close()
    setShowCreate(true)
  }
  return (
    <ProjectCreateDialog
      showCreate={showCreate}
      form={createForm}
      canEditPaymentType={canEditPaymentType}
      canEditSeniorShare={canEditSeniorShare}
      seniorUsers={seniorUsers}
      dropUsers={drops}
    />
  )
}

function mount(
  opts: {
    canEditPaymentType?: boolean
    canEditSeniorShare?: boolean
    seniorUsers?: typeof SENIORS | undefined
    dropUsers?: typeof DROPS
  } = {},
) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  render(
    <QueryClientProvider client={qc}>
      <I18nTestProvider>
        <Harness
          canEditPaymentType={opts.canEditPaymentType ?? true}
          canEditSeniorShare={opts.canEditSeniorShare ?? true}
          seniorUsers={'seniorUsers' in opts ? opts.seniorUsers : SENIORS}
          dropUsers={opts.dropUsers ?? []}
        />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  return { invalidate, qc }
}

function form(): CreateForm {
  if (!formHandle) throw new Error('form not mounted')
  return formHandle
}

function setValue(name: string, value: unknown) {
  act(() => {
    ;(form() as unknown as { setFieldValue: (n: string, v: unknown) => void }).setFieldValue(
      name,
      value,
    )
  })
}

function seniorSelect(): HTMLSelectElement {
  const found = screen
    .getAllByRole('combobox')
    .find((el) => within(el).queryByText('Сеньйора не обрано') !== null)
  if (!found) throw new Error('senior select not found')
  return found as HTMLSelectElement
}

function domainSelect(): HTMLSelectElement {
  const found = screen
    .getAllByRole('combobox')
    .find((el) => within(el).queryByText('FinTech') !== null)
  if (!found) throw new Error('domain select not found')
  return found as HTMLSelectElement
}

/** The six free-text boxes with an empty placeholder, in DOM order. */
function freeTextBoxes(): HTMLElement[] {
  const boxes = screen.getAllByRole('textbox').filter((el) => el.getAttribute('placeholder') === '')
  expect(boxes).toHaveLength(6)
  return boxes
}

function destructiveParagraphs(): number {
  return document.querySelectorAll('p.text-destructive').length
}

function fillRequired() {
  fireEvent.change(screen.getByPlaceholderText('AI Platform v2'), { target: { value: ' Proj ' } })
  fireEvent.change(screen.getByPlaceholderText('TechCorp AI'), { target: { value: ' Acme ' } })
  fireEvent.change(seniorSelect(), { target: { value: SENIOR_ID } })
  fireEvent.change(screen.getByTestId('amount-currency-amount-input'), {
    target: { value: '1200' },
  })
}

async function submitAndGetBody(): Promise<Record<string, unknown>> {
  fireEvent.click(screen.getByTestId('project-form-submit'))
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
  const [url, body] = post.mock.calls[0] as [string, Record<string, unknown>]
  expect(url).toBe('/projects')
  return body
}

beforeEach(async () => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-03-05T10:00:00Z'))
  formHandle = null
  viewer.role = 'ADMIN'
  dialogOpen = true
  post.mockResolvedValue({ data: { id: 'p-1' } })
  get.mockResolvedValue({ data: [] })
  clearWrites()
  await loadCatalog('uk')
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('ProjectCreateDialog + useCreateProjectForm', () => {
  it('renders every title, label and button text', () => {
    mount({ dropUsers: DROPS, canEditPaymentType: false })
    expect(screen.getByRole('dialog', { name: 'Новий проєкт' })).toBeInTheDocument()
    expect(screen.getByText('Створення проєкту')).toBeInTheDocument()
    for (const text of [
      'Логотип компанії',
      'Назва проєкту',
      'Компанія',
      'Домен',
      'Сеньйор',
      'Дроп (необов’язково)',
      'Якщо обрано, надходження за проєктом підуть через дропа. Діє частка з профілю дропа (5%, якщо її не змінювали).',
      'Ставка',
      'Дата початку',
      'Стек технологій',
      'Склад команди',
      'Бенефіти',
      'Тип оплати',
      'Перегляд зарплати',
      'Корпоративна техніка',
      'Загальні нотатки',
      'Скасувати',
      'Створити',
      'Сеньйора не обрано',
      'Без дропа',
      'Змінювати може лише адміністратор.',
    ]) {
      expect(screen.getByText(text)).toBeInTheDocument()
    }
    expect(screen.getByTestId('create-project-logo')).toBeInTheDocument()
  })

  it('starts empty: blank name/company/senior, default date and USDT/FOP defaults', () => {
    mount()
    expect(screen.getByPlaceholderText('AI Platform v2')).toHaveValue('')
    expect(screen.getByPlaceholderText('TechCorp AI')).toHaveValue('')
    expect(seniorSelect()).toHaveValue('')
    expect(form().state.values.seniorId).toBe('')
    expect(screen.getByDisplayValue('2026-03-05')).toBeInTheDocument()
    expect(screen.getByTestId('amount-currency-amount-input')).toHaveValue('')
    expect(destructiveParagraphs()).toBe(0)
  })

  it('submits a trimmed body without dropId and with paymentType for ADMIN', async () => {
    const { invalidate } = mount({ canEditPaymentType: true })
    fillRequired()
    expect(screen.getByTestId('amount-currency-amount-input')).toHaveValue('1200')
    const body = await submitAndGetBody()
    expect(body).toStrictEqual({
      name: 'Proj',
      companyName: 'Acme',
      domain: 'Other',
      logoDocumentId: null,
      logoExternalUrl: null,
      seniorId: SENIOR_ID,
      rate: 1200,
      currency: 'USDT',
      startDate: '2026-03-05T00:00:00.000Z',
      techStack: null,
      teamSize: null,
      benefits: null,
      paymentType: 'FOP',
      salaryReview: null,
      corpTech: null,
      notesGeneral: null,
    })
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['projects'] }))
    await waitFor(() => expect(dialogOpen).toBe(false))
    expect(form().state.values.name).toBe('')
  })

  it('trims every free-text field and turns blank ones into null', async () => {
    mount()
    fillRequired()
    const boxes = freeTextBoxes()
    fireEvent.change(boxes[0]!, { target: { value: '  Go  ' } })
    fireEvent.change(boxes[1]!, { target: { value: '   ' } })
    fireEvent.change(boxes[2]!, { target: { value: ' Gym ' } })
    fireEvent.change(boxes[3]!, { target: { value: '   ' } })
    fireEvent.change(boxes[4]!, { target: { value: ' Mac ' } })
    fireEvent.change(boxes[5]!, { target: { value: ' Notes ' } })
    const body = await submitAndGetBody()
    expect(body).toMatchObject({
      techStack: 'Go',
      teamSize: null,
      benefits: 'Gym',
      salaryReview: null,
      corpTech: 'Mac',
      notesGeneral: 'Notes',
    })
  })

  it('sends the typed start date, domain and payment type', async () => {
    mount()
    fillRequired()
    fireEvent.change(screen.getByDisplayValue('2026-03-05'), { target: { value: '2026-04-10' } })
    fireEvent.change(domainSelect(), { target: { value: 'FinTech' } })
    fireEvent.click(screen.getByTestId('project-payment-type-trigger'))
    fireEvent.click(within(screen.getByRole('listbox')).getByText('гіг-контракт'))
    const body = await submitAndGetBody()
    expect(body).toMatchObject({
      startDate: '2026-04-10T00:00:00.000Z',
      domain: 'FinTech',
      paymentType: 'GIG_CONTRACT',
    })
  })

  it('sends the chosen currency', async () => {
    mount()
    fillRequired()
    const trigger = screen.getAllByRole('combobox').find((el) => el.textContent === 'USDT')!
    fireEvent.click(trigger)
    fireEvent.click(within(screen.getByRole('listbox')).getByText('EUR'))
    const body = await submitAndGetBody()
    expect(body).toMatchObject({ currency: 'EUR', rate: 1200 })
  })

  it('sends the logo URL and feeds the form value back into the upload field', async () => {
    post.mockReturnValue(new Promise(() => {}))
    mount()
    fillRequired()
    setValue('logoExternalUrl', 'https://a.test/l.png')
    fireEvent.click(screen.getByTestId('project-form-submit'))
    // the pending mutation re-renders the dialog, which re-reads the form's logo value
    await waitFor(() =>
      expect(screen.getByTestId('project-form-submit')).toHaveAttribute('aria-busy', 'true'),
    )
    expect(post.mock.calls[0]![1]).toMatchObject({
      logoDocumentId: null,
      logoExternalUrl: 'https://a.test/l.png',
    })
    fireEvent.click(screen.getByTestId('image-upload-field-mode-url'))
    expect(screen.getByTestId('image-upload-field-url-input')).toHaveValue('https://a.test/l.png')
  })

  // QA-M-20 (PR #1724)
  it('a logo URL typed and then left for the file mode is dropped from the form', () => {
    mount()
    fireEvent.click(screen.getByTestId('image-upload-field-mode-url'))
    const input = screen.getByTestId('image-upload-field-url-input')
    fireEvent.change(input, { target: { value: 'https://b.test/ghost.png' } })
    fireEvent.blur(input)
    expect(screen.getByTestId('image-upload-field-reset')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('image-upload-field-mode-file'))
    expect(screen.queryByTestId('image-upload-field-reset')).not.toBeInTheDocument()
    expect(form().state.values.logoExternalUrl).toBeNull()
  })

  // QA-M-21 (PR #1724)
  it('a refused create says why, keeps the dialog open and the typed values', async () => {
    post.mockRejectedValue({
      response: {
        status: 403,
        data: {
          statusCode: 403,
          code: 'PROJECT_NOT_IN_YOUR_TEAMS',
          message: 'Project is not in your teams',
        },
      },
    })
    mount()
    fillRequired()
    await submitAndGetBody()
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
    expect(toastError).toHaveBeenCalledWith('Немає доступу: проєкт не належить вашим командам')
    expect(dialogOpen).toBe(true)
    expect(screen.getByPlaceholderText('TechCorp AI')).toHaveValue(' Acme ')
    expect(screen.getByTestId('project-form-submit')).toBeEnabled()
  })

  describe('a refused senior', () => {
    const refusal = (code: string) => ({
      response: { status: 400, data: { statusCode: 400, code, message: 'refused' } },
    })
    const atField = () =>
      screen.queryByText(/заархівовано|Сеньйора не знайдено|не сеньйор і не адміністратор/)
        ?.textContent
    const refused = async (code: string) => {
      post.mockRejectedValue(refusal(code))
      mount()
      fillRequired()
      await submitAndGetBody()
      await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
    }

    it.each([
      ['ARCHIVED_USER_CANNOT_JOIN_PROJECT', /заархівовано/],
      ['SENIOR_NOT_FOUND', /Сеньйора не знайдено/],
      ['USER_NOT_SENIOR_OR_ADMIN', /не сеньйор і не адміністратор/],
    ])('%s: the reason stands at the field, which waits for another choice', async (code, text) => {
      await refused(code)
      await waitFor(() => expect(atField()).toMatch(text))
      expect(seniorSelect()).toHaveAttribute('aria-invalid', 'true')
      expect(seniorSelect()).toHaveAccessibleDescription(text)
      expect(seniorSelect()).toHaveValue('')
      expect(form().state.values.seniorId).toBe('')
      expect(screen.getByPlaceholderText('TechCorp AI')).toHaveValue(' Acme ')
      // Without a choice nothing is sent again.
      fireEvent.click(screen.getByTestId('project-form-submit'))
      await waitFor(() => expect(seniorSelect()).toHaveFocus())
      expect(post).toHaveBeenCalledTimes(1)
      expect(atField()).toMatch(text)

      fireEvent.change(seniorSelect(), { target: { value: SENIOR_ID } })
      fireEvent.blur(seniorSelect())
      expect(atField()).toBeUndefined()
      expect(seniorSelect()).not.toHaveAttribute('aria-invalid')
    })

    it('another refusal says nothing at a field and keeps the senior', async () => {
      await refused('PROJECT_NOT_IN_YOUR_TEAMS')
      expect(atField()).toBeUndefined()
      expect(seniorSelect()).toHaveValue(SENIOR_ID)
    })

    it('a senior changed while the answer was on its way is not touched', async () => {
      let refuse: (error: unknown) => void = () => {}
      post.mockReturnValue(new Promise((_, reject) => (refuse = reject)))
      const other = '33333333-3333-4333-8333-333333333333'
      mount({ seniorUsers: [...SENIORS, { id: other, displayName: 'Sen Two' }] })
      fillRequired()
      await submitAndGetBody()
      setValue('seniorId', other)
      refuse(refusal('SENIOR_NOT_FOUND'))
      await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
      expect(atField()).toBeUndefined()
      expect(seniorSelect()).toHaveValue(other)
    })

    it('a closed form forgets the reason', async () => {
      await refused('SENIOR_NOT_FOUND')
      await waitFor(() => expect(atField()).toBeDefined())
      act(() => reopen())
      expect(seniorSelect()).toHaveValue('')
      expect(atField()).toBeUndefined()
    })
  })

  describe('a refused drop', () => {
    const OTHER = { id: '44444444-4444-4444-8444-444444444444', displayName: 'Drop Two' }
    const dropSelect = () => screen.getByTestId('create-project-drop-select')
    /** Refused, and then the list is read again: it has `left`. */
    const refuse = async (code: string, left: typeof DROPS) => {
      post.mockRejectedValueOnce({
        response: { status: 400, data: { statusCode: 400, code, message: 'refused' } },
      })
      mount({ dropUsers: [...DROPS, ...left] })
      fillRequired()
      fireEvent.change(dropSelect(), { target: { value: DROP_ID } })
      expect(await submitAndGetBody()).toMatchObject({ dropId: DROP_ID })
      await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
      act(() => offerDrops(left))
    }
    const sendAgain = async () => {
      fireEvent.click(screen.getByTestId('project-form-submit'))
      await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
      return post.mock.calls[1]![1] as Record<string, unknown>
    }

    it.each([
      ['DROP_NOT_FOUND', 'Дропа не знайдено', []],
      ['USER_NOT_DROP', 'Цей користувач не дроп', []],
      ['DROP_ARCHIVED', 'Дропа вже заархівовано', []],
      ['DROP_ARCHIVED', 'Дропа вже заархівовано', [OTHER]],
    ])('%s: %s, with %j left: the next press sends what is shown', async (code, text, left) => {
      await refuse(code, left)
      expect(dropSelect()).toHaveValue('')
      expect(dropSelect()).toHaveDisplayValue('Без дропа')
      expect(dropSelect()).toHaveAttribute('aria-invalid', 'true')
      expect(dropSelect()).toHaveAccessibleDescription(text)
      expect(dropSelect()).toHaveClass('w-full', 'border-destructive')
      expect(screen.getByText('Дроп (необов’язково)')).toHaveClass('text-destructive')
      expect(screen.queryByTestId('create-project-senior-share-section')).not.toBeInTheDocument()
      expect(screen.getByPlaceholderText('TechCorp AI')).toHaveValue(' Acme ')
      const body = await sendAgain()
      expect(body).not.toHaveProperty('dropId')
      expect(body).not.toHaveProperty('seniorSharePercentOverride')
      expect(body).toMatchObject({ seniorId: SENIOR_ID, companyName: 'Acme' })
    })

    it('another drop takes the reason away and is the one that is sent', async () => {
      await refuse('DROP_ARCHIVED', [OTHER])
      fireEvent.change(dropSelect(), { target: { value: OTHER.id } })
      expect(screen.queryByText('Дропа вже заархівовано')).not.toBeInTheDocument()
      expect(dropSelect()).not.toHaveAttribute('aria-invalid')
      expect(dropSelect()).not.toHaveAttribute('aria-describedby')
      expect(dropSelect()).toHaveClass('w-full', 'border-input-border')
      expect(screen.getByText('Дроп (необов’язково)')).not.toHaveClass('text-destructive')
      expect(await sendAgain()).toMatchObject({ dropId: OTHER.id })
    })

    it('a refused senior brings no field of a drop when there is none', async () => {
      post.mockRejectedValueOnce({
        response: {
          status: 404,
          data: { statusCode: 404, code: 'SENIOR_NOT_FOUND', message: 'refused' },
        },
      })
      mount()
      fillRequired()
      await submitAndGetBody()
      await screen.findByText('Сеньйора не знайдено')
      expect(screen.queryByTestId('create-project-drop-select')).not.toBeInTheDocument()
    })
  })

  it('a create that fails without a reason gets the general text', async () => {
    post.mockRejectedValue({ response: { status: 400, data: {} } })
    mount()
    fillRequired()
    await submitAndGetBody()
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        'Не вдалося створити проєкт. Дані залишилися у формі. Спробуйте ще раз трохи пізніше.',
      ),
    )
  })

  // QA-M-22 (PR #1724)
  it('says that there are no seniors only when the list is known to be empty', () => {
    mount({ seniorUsers: [] })
    expect(screen.getByText('Немає сеньйорів')).toBeInTheDocument()
    cleanup()
    mount({ seniorUsers: undefined })
    expect(seniorSelect().options).toHaveLength(1)
    expect(screen.queryByText('Немає сеньйорів')).not.toBeInTheDocument()
    cleanup()
    mount()
    expect(screen.queryByText('Немає сеньйорів')).not.toBeInTheDocument()
  })

  it('stores a logo picked through the upload field in the form', () => {
    mount()
    setValue('logoDocumentId', 'doc-1')
    fireEvent.click(screen.getByTestId('image-upload-field-mode-url'))
    const input = screen.getByTestId('image-upload-field-url-input')
    fireEvent.change(input, { target: { value: 'https://b.test/x.png' } })
    fireEvent.blur(input)
    expect(form().state.values.logoExternalUrl).toBe('https://b.test/x.png')
    expect(form().state.values.logoDocumentId).toBeNull()
  })

  it('omits paymentType for viewers who cannot edit it and disables the select', async () => {
    mount({ canEditPaymentType: false })
    expect(screen.getByTestId('project-payment-type-trigger')).toBeDisabled()
    fillRequired()
    const body = await submitAndGetBody()
    expect('paymentType' in body).toBe(false)
  })

  it('enables the payment type select and hides the hint for privileged viewers', () => {
    mount({ canEditPaymentType: true })
    expect(screen.getByTestId('project-payment-type-trigger')).not.toBeDisabled()
    expect(screen.queryByText('Змінювати може лише адміністратор.')).toBeNull()
  })

  it('shows the payment type placeholder when no type is selected', () => {
    mount()
    setValue('paymentType', '')
    expect(screen.getByText('Виберіть тип оплати')).toBeInTheDocument()
  })

  it('renders the drop select only when drop users exist and sends the chosen dropId', async () => {
    mount({ dropUsers: DROPS })
    fillRequired()
    fireEvent.change(screen.getByTestId('create-project-drop-select'), {
      target: { value: DROP_ID },
    })
    const body = await submitAndGetBody()
    expect(body.dropId).toBe(DROP_ID)
  })

  it('trims the dropId before sending', async () => {
    mount({ dropUsers: DROPS })
    fillRequired()
    setValue('dropId', ` ${DROP_ID} `)
    const body = await submitAndGetBody()
    expect(body.dropId).toBe(DROP_ID)
  })

  it('treats a blank dropId as no drop', async () => {
    mount({ dropUsers: DROPS })
    fillRequired()
    setValue('dropId', '   ')
    const body = await submitAndGetBody()
    expect('dropId' in body).toBe(false)
  })

  // Owner decision 2026-12-06: a drop-project's senior share defaults to 20%.
  it('a chosen drop shows the senior share at 20 and sends it as the override', async () => {
    mount({ dropUsers: DROPS })
    fillRequired()
    expect(screen.queryByTestId('create-project-senior-share')).toBeNull()
    fireEvent.change(screen.getByTestId('create-project-drop-select'), {
      target: { value: DROP_ID },
    })
    expect(screen.getByTestId('create-project-senior-share')).toHaveValue(20)
    expect(
      within(screen.getByTestId('create-project-senior-share-section')).getByText(
        'Частка сеньйора (%)',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Для проєкту з дропом частка сеньйора за замовчуванням 20%.'),
    ).toBeInTheDocument()
    const body = await submitAndGetBody()
    expect(body.dropId).toBe(DROP_ID)
    expect(body.seniorSharePercentOverride).toBe(20)
  })

  it('sends the senior share the creator moved the slider to', async () => {
    mount({ dropUsers: DROPS })
    fillRequired()
    setValue('dropId', DROP_ID)
    fireEvent.change(screen.getByTestId('create-project-senior-share'), {
      target: { value: '25' },
    })
    expect(screen.getByTestId('create-project-senior-share')).toHaveValue(25)
    const body = await submitAndGetBody()
    expect(body.seniorSharePercentOverride).toBe(25)
  })

  it('a whitespace-only dropId shows no senior share section', () => {
    mount({ dropUsers: DROPS })
    setValue('dropId', '   ')
    expect(screen.queryByTestId('create-project-senior-share-section')).toBeNull()
  })

  it('without a drop sends no senior share override', async () => {
    mount({ dropUsers: DROPS })
    fillRequired()
    const body = await submitAndGetBody()
    expect('seniorSharePercentOverride' in body).toBe(false)
  })

  it('a viewer who may not set the share sees 20% read-only and sends no override', async () => {
    mount({ dropUsers: DROPS, canEditSeniorShare: false })
    fillRequired()
    setValue('dropId', DROP_ID)
    expect(screen.queryByTestId('create-project-senior-share')).toBeNull()
    expect(screen.getByTestId('create-project-senior-share-readonly')).toHaveTextContent('20%')
    // CR-L-2: no control has the id, so the label must not point at one.
    expect(screen.getByText('Частка сеньйора (%)')).not.toHaveAttribute('for')
    const body = await submitAndGetBody()
    expect(body.dropId).toBe(DROP_ID)
    expect('seniorSharePercentOverride' in body).toBe(false)
  })

  it('has no drop select when there are no drop users', () => {
    mount({ dropUsers: [] })
    expect(screen.queryByTestId('create-project-drop-select')).toBeNull()
  })

  it('flags an empty name and company on blur, then clears the flag styling when valid', () => {
    mount()
    const name = screen.getByPlaceholderText('AI Platform v2')
    const company = screen.getByPlaceholderText('TechCorp AI')
    expect(screen.getByText('Назва проєкту').className).not.toContain('text-destructive')
    expect(name).not.toHaveClass('border-destructive')
    expect(screen.getByText('Компанія').className).not.toContain('text-destructive')
    expect(company).not.toHaveClass('border-destructive')

    fireEvent.change(name, { target: { value: '   ' } })
    fireEvent.blur(name)
    fireEvent.change(company, { target: { value: '   ' } })
    fireEvent.blur(company)

    expect(destructiveParagraphs()).toBe(2)
    expect(screen.getByText('Назва проєкту').className).toContain('text-destructive')
    expect(name).toHaveClass('border-destructive')
    expect(name.className).toContain('focus-visible:ring-destructive/30')
    expect(screen.getByText('Компанія').className).toContain('text-destructive')
    expect(company).toHaveClass('border-destructive')

    fireEvent.change(name, { target: { value: 'Ok' } })
    fireEvent.blur(name)
    expect(destructiveParagraphs()).toBe(1)
    expect(name).not.toHaveClass('border-destructive')
  })

  it('shows the senior validation message after blur on an empty senior', () => {
    mount()
    const senior = seniorSelect()
    expect(senior.className).toContain('rounded-md')
    expect(senior.className).toContain('border-input-border')
    expect(screen.getByText('Сеньйор').className).not.toContain('text-destructive')
    fireEvent.blur(senior)
    const message = screen.getByText('Виберіть сеньйора')
    expect(message.tagName).toBe('P')
    expect(message.className).toContain('text-xs text-destructive')
    expect(senior).toHaveClass('border-destructive')
    expect(senior).toHaveAttribute('aria-invalid', 'true')
    expect(senior).toHaveAccessibleDescription('Виберіть сеньйора')
    expect(senior.className).not.toContain('border-input-border')
    expect(screen.getByText('Сеньйор').className).toContain('text-destructive')
    fireEvent.change(senior, { target: { value: SENIOR_ID } })
    fireEvent.blur(senior)
    expect(screen.queryByText('Виберіть сеньйора')).toBeNull()
    expect(destructiveParagraphs()).toBe(0)
  })

  it('the keyboard sends the form once, and leaves Enter alone while a word is composed', async () => {
    mount()
    fillRequired()
    const field = screen.getByPlaceholderText('AI Platform v2')
    const keys = { key: 'Enter', ctrlKey: !IS_APPLE, metaKey: IS_APPLE }
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.keyDown(field, { ...keys, key: 'a' })
    fireEvent.keyDown(field, { ...keys, isComposing: true })
    expect(fireEvent.keyDown(field, keys)).toBe(false)
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
  })

  it('the pending button is the same one, busy', async () => {
    post.mockReturnValue(new Promise(() => {}))
    mount()
    fillRequired()
    fireEvent.click(screen.getByTestId('project-form-submit'))
    const pending = screen.getByTestId('project-form-submit')
    await waitFor(() => expect(pending).toHaveAttribute('aria-busy', 'true'))
    expect(pending).toHaveAttribute('data-track', 'project-create')
  })

  it('Cancel closes the dialog, resets entered values and does not submit', () => {
    mount()
    const name = screen.getByPlaceholderText('AI Platform v2')
    fireEvent.change(name, { target: { value: 'Typed' } })
    expect(name).toHaveValue('Typed')
    fireEvent.click(screen.getByTestId('project-form-cancel'))
    fireEvent.click(screen.getByTestId('project-form-discard-act'))
    expect(dialogOpen).toBe(false)
    expect(form().state.values.name).toBe('')
    expect(post).not.toHaveBeenCalled()
  })

  it.each([
    ['Стек технологій', 'techStack', '500'],
    ['Склад команди', 'teamSize', '100'],
    ['Бенефіти', 'benefits', '500'],
    ['Перегляд зарплати', 'salaryReview', '255'],
    ['Корпоративна техніка', 'corpTech', '255'],
    ['Загальні нотатки', 'notesGeneral', '1000'],
  ] as const)('the label "%s" names the %s field, limited to %s characters', (label, name, max) => {
    mount()
    const field = screen.getByLabelText(label)
    expect(field).toHaveAttribute('maxlength', max)
    fireEvent.change(field, { target: { value: 'typed' } })
    expect(form().state.values[name]).toBe('typed')
  })
})

describe('ProjectCreateDialog — every label names its control (QA-L-1)', () => {
  it('ties each label to its control', () => {
    mount({ dropUsers: DROPS })
    setValue('dropId', DROP_ID)
    expect(screen.getByRole('group', { name: 'Логотип компанії' })).toBe(
      screen.getByTestId('create-project-logo'),
    )
    setValue('name', 'My project')
    setValue('companyName', 'My company')
    setValue('startDate', '2026-12-20')
    expect(screen.getByLabelText('Назва проєкту')).toHaveValue('My project')
    expect(screen.getByLabelText('Компанія')).toHaveValue('My company')
    expect(screen.getByLabelText('Домен').tagName).toBe('SELECT')
    expect(screen.getByLabelText('Сеньйор')).toBe(seniorSelect())
    expect(screen.getByLabelText('Дроп (необов’язково)')).toBe(
      screen.getByTestId('create-project-drop-select'),
    )
    expect(screen.getByLabelText('Частка сеньйора (%)')).toBe(
      screen.getByTestId('create-project-senior-share'),
    )
    expect(screen.getByLabelText('Ставка')).toBe(screen.getByTestId('amount-currency-amount-input'))
    expect(screen.getByRole('combobox', { name: 'Валюта' })).toBeInTheDocument()
    expect(screen.getByLabelText('Дата початку')).toHaveValue('2026-12-20')
    expect(screen.getByLabelText('Тип оплати')).toBe(
      screen.getByTestId('project-payment-type-trigger'),
    )
  })
})

describe('ProjectCreateDialog, the frame', () => {
  describe('the write', () => {
    const submit = () => fireEvent.click(screen.getByTestId('project-form-submit'))
    const alert = () => screen.findByTestId('project-write-unanswered')
    const listed = (id: string, over = {}) => ({
      id,
      name: 'Proj',
      companyName: 'Acme',
      seniorId: SENIOR_ID,
      createdAt: new Date().toISOString(),
      ...over,
    })
    /** Sends the filled form and gets no answer. */
    async function unanswered() {
      post.mockRejectedValue(new Error('Network Error'))
      fillRequired()
      submit()
      return alert()
    }

    it('one press is one request, and the button keeps its words', async () => {
      post.mockReturnValue(new Promise(() => {}))
      mount()
      fillRequired()
      submit()
      submit()
      await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
      const button = screen.getByTestId('project-form-submit')
      expect(button).toHaveAttribute('aria-disabled', 'true')
      expect(button).toHaveTextContent('Створити')
    })

    it('an answer that never came is neither success nor failure, and blocks a second one', async () => {
      mount()
      await unanswered()
      expect(toastError).not.toHaveBeenCalled()
      expect(dialogOpen).toBe(true)
      expect(screen.getByPlaceholderText('TechCorp AI')).toHaveValue(' Acme ')
      submit()
      expect(post).toHaveBeenCalledTimes(1)
    })

    it('a check that finds the new project closes the form and empties it', async () => {
      toastSuccess.mockReset()
      const { qc } = mount()
      qc.setQueryData(['projects', { archived: 'active' }], [listed('old')])
      await unanswered()
      get.mockResolvedValue({ data: [listed('old'), listed('new')] })
      fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
      await waitFor(() => expect(dialogOpen).toBe(false))
      expect(get).toHaveBeenCalledWith('/projects')
      expect(form().state.values.name).toBe('')
      expect(toastSuccess.mock.calls).toEqual([['Проєкт створено']])
    })

    it('a form emptied before the check lost no words, so the message speaks of none', async () => {
      toastSuccess.mockReset()
      mount()
      await unanswered()
      act(() => form().reset())
      get.mockResolvedValue({ data: [listed('new')] })
      fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
      await waitFor(() => expect(dialogOpen).toBe(false))
      expect(toastSuccess.mock.calls).toEqual([['Проєкт створено']])
    })

    it.each([
      ['the one that was there before', listed('old')],
      ['another name', listed('new', { name: 'Other' })],
      ['another company', listed('new', { companyName: 'Other' })],
      ['another senior', listed('new', { seniorId: DROP_ID })],
    ])(
      'a check that finds only %s lifts no block before the server gave up',
      async (_what, project) => {
        const { qc } = mount()
        qc.setQueryData(['projects', { archived: 'active' }], [listed('old')])
        await unanswered()
        get.mockResolvedValue({ data: [project] })
        fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
        expect(
          await screen.findByText('Сервер ще може зберегти зміни. Перевірте ще раз за хвилину.'),
        ).toBeInTheDocument()
        submit()
        expect(post).toHaveBeenCalledTimes(1)

        vi.setSystemTime(Date.now() + SERVER_LIMIT_MS)
        fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
        await waitFor(() => expect(screen.queryByTestId('project-write-unanswered')).toBeNull())
        expect(dialogOpen).toBe(true)
        expect(screen.getByPlaceholderText('TechCorp AI')).toHaveValue(' Acme ')
        submit()
        await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
      },
    )

    it('an admin who leads the project is known by the name alone: a MANAGER gets no id', async () => {
      viewer.role = 'MANAGER'
      mount()
      await unanswered()
      get.mockResolvedValue({ data: [listed('new', { seniorId: null })] })
      fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
      await waitFor(() => expect(dialogOpen).toBe(false))
    })

    it('an HR reads no drafts: "not found" is never "not saved", and only the HR lifts the block', async () => {
      viewer.role = 'HR'
      mount()
      await unanswered()
      get.mockResolvedValue({ data: [] })
      const allow = () => screen.queryByRole('button', { name: 'Дозволити новий запис' })
      fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
      await screen.findByText('Сервер ще може зберегти зміни. Перевірте ще раз за хвилину.')
      expect(allow()).toBeNull()

      vi.setSystemTime(Date.now() + SERVER_LIMIT_MS)
      fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
      await screen.findByText(
        'Звідси не видно, чи створено цей проєкт. Проєкти, що очікують рішення, бачать не всі. Запитайте адміністратора й лише тоді дозвольте новий запис.',
      )
      expect(toastError).not.toHaveBeenCalled()
      submit()
      expect(post).toHaveBeenCalledTimes(1)

      fireEvent.click(allow()!)
      await waitFor(() => expect(screen.queryByTestId('project-write-unanswered')).toBeNull())
      expect(dialogOpen).toBe(true)
      expect(screen.getByPlaceholderText('TechCorp AI')).toHaveValue(' Acme ')
      submit()
      await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    })

    it('an HR finds the project once it is active', async () => {
      viewer.role = 'HR'
      mount()
      await unanswered()
      get.mockResolvedValue({ data: [listed('new')] })
      fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
      await waitFor(() => expect(dialogOpen).toBe(false))
    })

    it.each(['ADMIN', 'MANAGER', 'HR'])(
      'an older project of the same name is no proof for %s, and none of a loss either',
      async (role) => {
        viewer.role = role
        mount()
        await unanswered()
        get.mockResolvedValue({ data: [listed('old', { createdAt: '2025-01-01T00:00:00.000Z' })] })
        vi.setSystemTime(Date.now() + SERVER_LIMIT_MS)
        fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
        expect(
          await screen.findByText('Звідси не видно, чи створено цей проєкт', { exact: false }),
        ).toBeInTheDocument()
        expect(dialogOpen).toBe(true)
        expect(screen.getByPlaceholderText('TechCorp AI')).toHaveValue(' Acme ')
        expect(toastError).not.toHaveBeenCalled()
      },
    )

    it.each([
      ['five minutes before the press', 5 * 60_000, true],
      ['a moment later than that', 5 * 60_000 - 1, false],
    ])('a project made %s: the form stays open: %s', async (_when, before, stays) => {
      mount()
      const pressedAt = Date.now()
      await unanswered()
      const createdAt = new Date(pressedAt - Number(before)).toISOString()
      get.mockResolvedValue({ data: [listed('it', { createdAt })] })
      fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
      await waitFor(() => expect(get).toHaveBeenCalled())
      await waitFor(() => expect(dialogOpen).toBe(stays))
    })

    it('a MANAGER over the limit knows that a project which is not listed was not created', async () => {
      viewer.role = 'MANAGER'
      mount()
      await unanswered()
      get.mockResolvedValue({ data: [] })
      vi.setSystemTime(Date.now() + SERVER_LIMIT_MS)
      fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
      await waitFor(() => expect(screen.queryByTestId('project-write-unanswered')).toBeNull())
      expect(dialogOpen).toBe(true)
    })

    it('works without a list to compare with', async () => {
      mount()
      await unanswered()
      get.mockResolvedValue({ data: [listed('new')] })
      fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
      await waitFor(() => expect(dialogOpen).toBe(false))
    })

    it('text typed after the unanswered press stays when the press turns out saved', async () => {
      toastSuccess.mockReset()
      mount()
      await unanswered()
      fireEvent.change(screen.getByPlaceholderText('AI Platform v2'), { target: { value: 'Next' } })
      get.mockResolvedValue({ data: [listed('new')] })
      fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
      await waitFor(() => expect(screen.queryByTestId('project-write-unanswered')).toBeNull())
      expect(dialogOpen).toBe(true)
      expect(screen.getByPlaceholderText('AI Platform v2')).toHaveValue('Next')
      expect(toastSuccess.mock.calls).toEqual([
        ['Проєкт створено без того, що ви ввели після натискання. Внесіть це на сторінці проєкту.'],
      ])
    })
  })

  describe('text typed while the project was being created', () => {
    const TOO_LATE =
      'Проєкт створено без того, що ви ввели після натискання. Внесіть це на сторінці проєкту.'
    const title = () => screen.getByPlaceholderText('AI Platform v2')

    it('stays in the form, and the person is told that it was not sent', async () => {
      toastSuccess.mockReset()
      let answer: (value: unknown) => void = () => {}
      post.mockReturnValue(new Promise((resolve) => (answer = resolve)))
      mount()
      fillRequired()
      fireEvent.click(screen.getByTestId('project-form-submit'))
      await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
      fireEvent.change(title(), { target: { value: 'Next' } })
      await act(async () => answer({ data: { id: 'new' } }))
      expect(dialogOpen).toBe(true)
      expect(title()).toHaveValue('Next')
      expect(toastSuccess.mock.calls).toEqual([[TOO_LATE]])
    })

    it('an untouched form closes and says that the project is there', async () => {
      toastSuccess.mockReset()
      post.mockResolvedValue({ data: { id: 'new' } })
      mount()
      fillRequired()
      fireEvent.click(screen.getByTestId('project-form-submit'))
      await waitFor(() => expect(dialogOpen).toBe(false))
      expect(toastSuccess.mock.calls.map(([text]) => text)).toEqual(['Проєкт створено'])
    })

    it('a project that waits for a decision: its maker is told so', async () => {
      toastSuccess.mockReset()
      const names = { companyName: 'Acme', name: 'Proj' }
      post.mockResolvedValue({ data: { id: 'new', status: 'DRAFT', ...names } })
      mount()
      fillRequired()
      fireEvent.click(screen.getByTestId('project-form-submit'))
      await waitFor(() => expect(dialogOpen).toBe(false))
      expect(toastSuccess.mock.calls).toEqual([
        ['Проєкт створено. Він чекає на підтвердження.', { description: 'Acme, Proj' }],
      ])
    })
  })

  describe('leaving the form', () => {
    it('asks nothing when nothing was typed', () => {
      mount()
      fireEvent.click(screen.getByTestId('project-form-cancel'))
      expect(dialogOpen).toBe(false)
    })

    it('asks before typed text is lost, and forgets it on yes', async () => {
      mount()
      fireEvent.change(screen.getByPlaceholderText('AI Platform v2'), { target: { value: 'X' } })
      fireEvent.click(screen.getByTestId('project-form-cancel'))
      expect(dialogOpen).toBe(true)
      fireEvent.click(await screen.findByTestId('project-form-discard-act'))
      expect(dialogOpen).toBe(false)
      expect(form().state.values.name).toBe('')
    })
  })
})
