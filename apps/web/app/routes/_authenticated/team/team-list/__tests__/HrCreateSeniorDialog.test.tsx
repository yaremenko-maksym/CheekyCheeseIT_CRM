/* Node access: error paragraphs and the phone widget have no role/label to query, so they are reached by selector. */
/* eslint-disable testing-library/no-node-access, testing-library/prefer-presence-queries */
/**
 * HrCreateSeniorDialog — HR's "create senior" dialog on the team list page.
 * Extracted verbatim from `team/index.tsx` (pure move); this suite is the
 * behavior net for the extraction (the route file had no unit coverage).
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { SAVED_VIEW_ERROR, SAVED_VIEW_TEXT } from '@/test/saved-view-error'

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn() },
}))

/** Off but for the test of it. */
const pace = vi.hoisted(() => ({ ms: -Infinity }))
vi.mock('@/lib/double-press', () => ({
  get DOUBLE_PRESS_MS() {
    return pace.ms
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

// The page guard needs a router; here nobody leaves the page.
vi.mock('@/hooks/use-leave-guard', () => ({ useLeaveGuard: () => leaving.current }))
const leaving = vi.hoisted(() => ({
  current: { status: 'idle' } as { status: string; proceed?: () => void; reset?: () => void },
  sameViewer: () => Promise.resolve(true),
}))
vi.mock('@/context/auth', () => ({ isStillSignedInAs: () => leaving.sameViewer() }))

// `hrCreateSeniorSchema.safeParse` is wrapped in a spy that defaults to the REAL schema; tests
// that need a specific verdict (a failure, or a recognisable parsed body) override it once.
vi.mock('@crm/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@crm/shared')>()
  return {
    ...actual,
    hrCreateSeniorSchema: {
      shape: actual.hrCreateSeniorSchema.shape,
      safeParse: vi.fn((p: unknown) => actual.hrCreateSeniorSchema.safeParse(p)),
    },
  }
})

// The real slider clamps to 1..100, so the dialog's own out-of-range
// validator is unreachable through it; this stub lets a test emit any value.
vi.mock('@/components/ui/share-slider', () => ({
  ShareSlider: ({
    value,
    onChange,
    onBlur,
    error,
  }: {
    value: number
    onChange: (v: number) => void
    onBlur?: () => void
    error?: boolean
  }) => (
    <div>
      <output data-testid="share-value">{String(value)}</output>
      <output data-testid="share-error">{String(error)}</output>
      <button type="button" onClick={() => onChange(1)}>
        share-1
      </button>
      <button type="button" onClick={() => onChange(100)}>
        share-100
      </button>
      <button type="button" onClick={() => onChange(0)}>
        share-0
      </button>
      <button type="button" onClick={() => onChange(101)}>
        share-101
      </button>
      <button type="button" onClick={() => onChange(55)}>
        share-55
      </button>
      <button type="button" onClick={onBlur}>
        share-blur
      </button>
    </div>
  ),
}))

import { toast } from 'sonner'
import { hrCreateSeniorSchema } from '@crm/shared'
import { api } from '@/lib/axios'
import { HrCreateSeniorDialog } from '../components/HrCreateSeniorDialog'
import { said } from '@/test/feedback'
import { clearSnackbars } from '@/lib/undo-toast'

const mockedGet = vi.mocked(api.get)
const mockedPost = vi.mocked(api.post)
const schemaSpy = vi.mocked(hrCreateSeniorSchema.safeParse)

const HR_ID = '11111111-1111-4111-8111-111111111111'

function renderDialog(opts: { open?: boolean; onClose?: () => void; hrUserId?: string } = {}) {
  const onClose = opts.onClose ?? vi.fn()
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  const tree = (open: boolean) => (
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <HrCreateSeniorDialog open={open} onClose={onClose} hrUserId={opts.hrUserId ?? HR_ID} />
      </QueryClientProvider>
    </I18nTestProvider>
  )
  const utils = render(tree(opts.open ?? true))
  return {
    ...utils,
    qc,
    onClose,
    invalidate,
    rerenderWith: (open: boolean) => utils.rerender(tree(open)),
  }
}

const phoneEl = () => document.querySelector('input[type="tel"]') as HTMLInputElement

// Error text rendered under the field with the given label, or null.
function fieldError(label: string): string | null {
  const grid = screen.getByText(label).closest('div.grid')
  return grid?.querySelector('p.text-destructive')?.textContent ?? null
}

async function fillRequired(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByPlaceholderText('senior@cheekycheese.dev'), 'sen@cheeky.dev')
  // The phone widget pre-fills "+380", which the field validator rejects as incomplete;
  // a valid submit needs a full number or an emptied field.
  await user.clear(phoneEl())
  await user.type(phoneEl(), '+380501234567')
  await user.type(screen.getByPlaceholderText('Іван Іваненко'), '  Іван Сеньйор ')
  // A SENIOR needs at least one technical role (shared floor, SENIOR_MIN_ROLES).
  await addRoles(user, ...SENIOR_ROLES)
}

const SENIOR_ROLES = ['BACKEND_ENGINEER', 'QA_ENGINEER'] as const
const rolesTrigger = () => screen.getByTestId('roles-section-add-trigger')
async function addRoles(user: ReturnType<typeof userEvent.setup>, ...roles: string[]) {
  await user.click(rolesTrigger())
  for (const role of roles) await user.click(screen.getByTestId(`roles-section-option-${role}`))
  await user.keyboard('{Escape}')
}

beforeEach(async () => {
  vi.clearAllMocks()
  pace.ms = -Infinity
  const actual = await vi.importActual<typeof import('@crm/shared')>('@crm/shared')
  schemaSpy.mockImplementation(((p: unknown) => actual.hrCreateSeniorSchema.safeParse(p)) as never)
  leaving.sameViewer = () => Promise.resolve(true)
  await loadCatalog('uk')
})

describe('HrCreateSeniorDialog rendering', () => {
  it('renders nothing and does not load users while closed', () => {
    renderDialog({ open: false })
    expect(screen.queryByText('Створити сеньйора')).toBeNull()
    expect(mockedGet).not.toHaveBeenCalled()
  })

  it('does not load the user list when open (there is no accountant picker)', () => {
    renderDialog()
    expect(mockedGet).not.toHaveBeenCalled()
  })

  it('renders title, descriptions, fields, the HR auto block and the footer', () => {
    renderDialog()
    expect(screen.getByText('Створити сеньйора')).toBeTruthy()
    // The hint is the description of the dialog, not a second text beside a hidden one.
    expect(screen.getByRole('dialog', { name: 'Створити сеньйора' })).toHaveAccessibleDescription(
      'Буде створено обліковий запис сеньйора та сформовано команду з вами в ролі HR.',
    )
    const email = screen.getByPlaceholderText('senior@cheekycheese.dev') as HTMLInputElement
    expect(email.type).toBe('email')
    expect(email.getAttribute('autocapitalize')).toBe('off')
    expect(email.getAttribute('autocorrect')).toBe('off')
    expect(email.getAttribute('spellcheck')).toBe('false')
    expect(email.getAttribute('autocomplete')).toBe('off')
    const name = screen.getByPlaceholderText('Іван Іваненко')
    expect(name.getAttribute('autocapitalize')).toBe('words')
    expect(name.getAttribute('autocomplete')).toBe('off')
    const tg = screen.getByPlaceholderText('@username')
    expect(tg.getAttribute('autocapitalize')).toBe('off')
    expect(tg.getAttribute('autocorrect')).toBe('off')
    expect(rolesTrigger()).toBeTruthy()
    // A SENIOR is described by technical roles, never by the stack.
    expect(screen.queryByPlaceholderText('Почніть вводити: React, Node.js…')).toBeNull()
    expect(screen.getByText('Email')).toBeTruthy()
    expect(screen.getByText('Ім’я та прізвище')).toBeTruthy()
    expect(screen.getByText('Технічні ролі')).toBeTruthy()
    expect(screen.getByText('Telegram')).toBeTruthy()
    expect(screen.getByText('Телефон')).toBeTruthy()
    expect(screen.getByText('Фінанси та команда')).toBeTruthy()
    expect(screen.getByText('Частка сеньйора, %')).toBeTruthy()
    expect(screen.getByText('HR')).toBeTruthy()
    expect(screen.getByText('Ви')).toBeTruthy()
    expect(screen.getByText('авто')).toBeTruthy()
    expect(screen.queryByText('Бухгалтер')).toBeNull()
    expect(screen.getByRole('button', { name: 'Скасувати' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Створити' })).toBeTruthy()
  })

  it('marks email, name, technical roles and share as required, not telegram/phone', () => {
    renderDialog()
    expect(screen.getAllByText('*')).toHaveLength(4)
    expect(screen.getByText('Email').querySelector('span')?.textContent).toBe('*')
    expect(screen.getByText('Telegram').querySelector('span')).toBeNull()
  })

  it('defaults the senior share to 40 for a new senior', () => {
    renderDialog()
    expect(screen.getByTestId('share-value').textContent).toBe('40')
    expect(screen.getByTestId('share-error').textContent).toBe('false')
  })
})

describe('HrCreateSeniorDialog field validation on blur', () => {
  it('shows an email error only after blur, and clears it once valid', async () => {
    const user = userEvent.setup()
    renderDialog()
    const email = screen.getByPlaceholderText('senior@cheekycheese.dev')
    await user.type(email, 'not-an-email')
    expect(fieldError('Email')).toBeNull()
    await user.tab()
    expect(fieldError('Email')?.length).toBeGreaterThan(0)
    expect(email).toHaveClass('border-destructive')
    expect(email).toBeInvalid()
    expect(screen.getByText('Email').className).toContain('text-destructive')
    await user.clear(email)
    await user.type(email, 'ok@cheeky.dev')
    await user.tab()
    expect(fieldError('Email')).toBeNull()
    expect(email).not.toHaveClass('border-destructive')
    expect(screen.getByText('Email').className).not.toContain('text-destructive')
  })

  it('shows a name error for an empty name after blur and clears it for a real one', async () => {
    const user = userEvent.setup()
    renderDialog()
    const name = screen.getByPlaceholderText('Іван Іваненко')
    await user.click(name)
    expect(fieldError('Ім’я та прізвище')).toBeNull()
    await user.tab()
    expect(screen.getByText('Ім’я: мінімум 2 символи')).toBeInTheDocument()
    expect(name).toHaveClass('border-destructive')
    await user.type(name, 'Іван Іваненко')
    await user.tab()
    expect(fieldError('Ім’я та прізвище')).toBeNull()
    expect(name).not.toHaveClass('border-destructive')
    fireEvent.change(name, { target: { value: 'a'.repeat(256) } })
    fireEvent.blur(name)
    expect(await screen.findByText('Один із текстів задовгий — скоротіть його')).toBeInTheDocument()
  })

  it('accepts an empty telegram and flags an over-long one', async () => {
    const user = userEvent.setup()
    renderDialog()
    const tg = screen.getByPlaceholderText('@username')
    await user.click(tg)
    await user.tab()
    expect(fieldError('Telegram')).toBeNull()
    await user.type(tg, 'a'.repeat(80))
    await user.tab()
    expect(fieldError('Telegram')?.length).toBeGreaterThan(0)
    expect(tg).toHaveClass('border-destructive')
    await user.clear(tg)
    await user.type(tg, 'ok_name')
    await user.tab()
    expect(fieldError('Telegram')).toBeNull()
    expect(tg).not.toHaveClass('border-destructive')
  })

  it('treats a whitespace-only telegram as empty (no error)', async () => {
    const user = userEvent.setup()
    renderDialog()
    await user.type(screen.getByPlaceholderText('@username'), '   ')
    await user.tab()
    expect(fieldError('Telegram')).toBeNull()
  })

  it('pre-fills the phone widget with +380 (not an error), flags an incomplete number and accepts a full number or none', async () => {
    const user = userEvent.setup()
    renderDialog()
    expect(phoneEl().value.replace(/\s/g, '')).toBe('+380')
    await user.click(phoneEl())
    await user.tab()
    // The seeded calling code alone means "no phone" — it must not block a pristine submit.
    expect(fieldError('Телефон')).toBeNull()
    await user.clear(phoneEl())
    await user.type(phoneEl(), '+3801')
    await user.tab()
    expect(fieldError('Телефон')).toBe('Введіть номер у міжнародному форматі, напр. +380671234567')
    await user.clear(phoneEl())
    await user.type(phoneEl(), '+380501234567')
    await user.tab()
    expect(fieldError('Телефон')).toBeNull()
    await user.clear(phoneEl())
    await user.tab()
    expect(fieldError('Телефон')).toBeNull()
  })

  it('flags a share outside 1..100 on blur and passes an in-range one', async () => {
    const user = userEvent.setup()
    renderDialog()
    const label = 'Частка сеньйора, %'
    await user.click(screen.getByRole('button', { name: 'share-0' }))
    await user.click(screen.getByRole('button', { name: 'share-blur' }))
    expect(fieldError(label)).toBe('Вкажіть від 1 до 100')
    expect(screen.getByTestId('share-error').textContent).toBe('true')
    await user.click(screen.getByRole('button', { name: 'share-55' }))
    await user.click(screen.getByRole('button', { name: 'share-blur' }))
    expect(fieldError(label)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'share-101' }))
    await user.click(screen.getByRole('button', { name: 'share-blur' }))
    expect(fieldError(label)).toBe('Вкажіть від 1 до 100')
    await user.click(screen.getByRole('button', { name: 'share-55' }))
    await user.click(screen.getByRole('button', { name: 'share-blur' }))
    expect(fieldError(label)).toBeNull()
    expect(screen.getByTestId('share-error').textContent).toBe('false')
  })

  it('accepts the 1 and 100 boundaries', async () => {
    const user = userEvent.setup()
    renderDialog()
    const label = 'Частка сеньйора, %'
    await user.click(screen.getByRole('button', { name: 'share-1' }))
    await user.click(screen.getByRole('button', { name: 'share-blur' }))
    expect(fieldError(label)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'share-100' }))
    await user.click(screen.getByRole('button', { name: 'share-blur' }))
    expect(fieldError(label)).toBeNull()
  })
})

describe('HrCreateSeniorDialog submit', () => {
  it('posts the normalized payload and, on success, toasts, invalidates, closes and resets', async () => {
    const user = userEvent.setup()
    const view = renderDialog()
    await fillRequired(user)
    await user.type(screen.getByPlaceholderText('@username'), '  senior_tg ')
    await addRoles(user, 'FRONTEND_ENGINEER')
    await user.click(screen.getByRole('button', { name: 'share-55' }))
    schemaSpy.mockImplementationOnce((() => ({ success: true, data: { parsed: true } })) as never)
    mockedPost.mockResolvedValue({ data: {} } as never)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(1))
    // The request body is the schema's parsed output, not the raw payload.
    expect(mockedPost).toHaveBeenCalledWith('/users', { parsed: true })
    expect(schemaSpy).toHaveBeenCalledWith({
      email: 'sen@cheeky.dev',
      displayName: 'Іван Сеньйор',
      role: 'SENIOR',
      telegram: '@senior_tg',
      phone: '+380501234567',
      technicalRoles: ['BACKEND_ENGINEER', 'FRONTEND_ENGINEER', 'QA_ENGINEER'],
      seniorSharePercent: 55,
      hrIds: [HR_ID],
    })
    await waitFor(() => expect(view.onClose).toHaveBeenCalledTimes(1))
    expect(said()).toEqual(['Сеньйора створено, команду сформовано'])
    expect(view.invalidate).toHaveBeenCalledWith({ queryKey: ['teams'] })
    expect(view.invalidate).toHaveBeenCalledWith({ queryKey: ['users'] })
    expect(toast.error).not.toHaveBeenCalled()
    // form.reset(): typed values are gone
    expect((screen.getByPlaceholderText('senior@cheekycheese.dev') as HTMLInputElement).value).toBe(
      '',
    )
    expect(screen.getByTestId('share-value').textContent).toBe('40')
  })

  it('a double click on the create button sends one request', async () => {
    mockedPost.mockResolvedValue({ data: {} } as never)
    renderDialog()
    await fillRequired(userEvent.setup())
    const submit = screen.getByRole('button', { name: 'Створити' })
    fireEvent.click(submit)
    fireEvent.click(submit)
    await waitFor(() => expect(said()).toHaveLength(1))
    expect(mockedPost).toHaveBeenCalledOnce()
  })

  it('REGRESSION: a pristine form (phone widget untouched, seeded "+380") submits without a phone', async () => {
    const user = userEvent.setup()
    const view = renderDialog()
    await user.type(screen.getByPlaceholderText('senior@cheekycheese.dev'), 'sen@cheeky.dev')
    await user.type(screen.getByPlaceholderText('Іван Іваненко'), 'Іван Сеньйор')
    await addRoles(user, ...SENIOR_ROLES)
    expect(phoneEl().value).toBe('+380')
    mockedPost.mockResolvedValue({ data: {} } as never)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(1))
    expect((mockedPost.mock.calls[0]?.[1] as Record<string, unknown>).phone).toBeUndefined()
    expect(fieldError('Телефон')).toBeNull()
    await waitFor(() => expect(view.onClose).toHaveBeenCalledTimes(1))
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('keeps an existing @ on telegram and omits empty optional fields', async () => {
    const user = userEvent.setup()
    renderDialog()
    await fillRequired(user)
    await user.clear(phoneEl())
    await user.type(screen.getByPlaceholderText('@username'), '@already')
    mockedPost.mockResolvedValue({ data: {} } as never)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(1))
    const payload = mockedPost.mock.calls[0]?.[1] as Record<string, unknown>
    expect(payload.telegram).toBe('@already')
    expect(payload.phone).toBeUndefined()
    expect(payload.technicalRoles).toEqual(SENIOR_ROLES)
    expect('techStack' in payload).toBe(false)
    expect('accountantId' in payload).toBe(false)
    expect(payload.seniorSharePercent).toBe(40)
  })

  it('omits telegram when it is blank', async () => {
    const user = userEvent.setup()
    renderDialog()
    await fillRequired(user)
    await user.type(screen.getByPlaceholderText('@username'), '   ')
    mockedPost.mockResolvedValue({ data: {} } as never)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(1))
    expect((mockedPost.mock.calls[0]?.[1] as Record<string, unknown>).telegram).toBeUndefined()
  })

  it('REGRESSION: the real schema accepts the requisite-less payload, POSTs it and succeeds', async () => {
    const user = userEvent.setup()
    const view = renderDialog()
    await fillRequired(user)
    mockedPost.mockResolvedValue({ data: {} } as never)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(1))
    // Parsed by the REAL hrCreateSeniorSchema: HR sends no payment method, wallet or legal name.
    expect(mockedPost).toHaveBeenCalledWith('/users', {
      email: 'sen@cheeky.dev',
      displayName: 'Іван Сеньйор',
      role: 'SENIOR',
      phone: '+380501234567',
      technicalRoles: SENIOR_ROLES,
      seniorSharePercent: 40,
      hrIds: [HR_ID],
    })
    await waitFor(() => expect(view.onClose).toHaveBeenCalledTimes(1))
    expect(said()).toEqual(['Сеньйора створено, команду сформовано'])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('toasts the text of the first schema issue, never a text that is not translated', async () => {
    const user = userEvent.setup()
    renderDialog()
    await fillRequired(user)
    schemaSpy.mockImplementationOnce((() => ({
      success: false,
      error: { issues: [{ message: 'Custom failure' }, { message: 'second' }] },
    })) as never)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(toast.error).toHaveBeenLastCalledWith('Перевірте заповнені поля')
    schemaSpy.mockImplementationOnce((() => ({
      success: false,
      error: { issues: [{ message: 'zod.PHONE_INVALID' }] },
    })) as never)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2))
    expect(toast.error).toHaveBeenLastCalledWith(
      'Введіть номер у міжнародному форматі, напр. +380671234567',
    )
    expect(mockedPost).not.toHaveBeenCalled()
  })

  it('says in the form that a refused request created nobody, and keeps what was typed', async () => {
    const user = userEvent.setup()
    const view = renderDialog()
    await fillRequired(user)
    mockedPost.mockRejectedValue({ response: { status: 400 } })
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    const alert = await screen.findByTestId('create-senior-error')
    expect(alert).toHaveTextContent(
      'Сеньйора не створеноНе вдалося створити сеньйора. Спробуйте ще раз трохи пізніше.',
    )
    expect(view.onClose).not.toHaveBeenCalled()
    expect(view.invalidate).not.toHaveBeenCalled()
    expect(said()).toEqual([])
    expect(toast.error).not.toHaveBeenCalled()
    expect((screen.getByPlaceholderText('senior@cheekycheese.dev') as HTMLInputElement).value).toBe(
      'sen@cheeky.dev',
    )
  })

  it('created without an answer: the catalog text, and the lists refetch (#1880)', async () => {
    const user = userEvent.setup()
    const view = renderDialog()
    await fillRequired(user)
    mockedPost.mockRejectedValue(SAVED_VIEW_ERROR)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(SAVED_VIEW_TEXT))
    expect(view.invalidate.mock.calls).toEqual([
      [{ queryKey: ['teams'] }],
      [{ queryKey: ['users'] }],
    ])
    expect(view.onClose).not.toHaveBeenCalled()
    // The form does not claim the opposite, and closes without a question.
    expect(screen.queryByTestId('create-senior-error')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(view.onClose).toHaveBeenCalledOnce()
  })

  it('the second tap on «Залишитися» does not create the senior; a later one does', async () => {
    const user = userEvent.setup()
    renderDialog()
    await fillRequired(user)
    mockedPost.mockReturnValue(new Promise(() => {}))
    await user.click(screen.getByRole('button', { name: 'Скасувати' }))
    fireEvent.click(screen.getByRole('button', { name: 'Залишитися' }))
    pace.ms = 60_000
    const press = screen.getByRole('button', { name: 'Створити', hidden: true })
    fireEvent.click(press)
    await act(async () => {})
    expect(mockedPost).not.toHaveBeenCalled()
    pace.ms = -Infinity
    fireEvent.click(press)
    await waitFor(() => expect(mockedPost).toHaveBeenCalledOnce())
  })

  it('with no answer it says so and asks the list again', async () => {
    const user = userEvent.setup()
    const view = renderDialog()
    await fillRequired(user)
    mockedPost.mockRejectedValue({})
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    expect(await screen.findByTestId('create-senior-unknown')).toHaveTextContent(
      'Невідомо, чи сеньйора створено',
    )
    expect(screen.queryByTestId('create-senior-error')).toBeNull()
    expect(view.invalidate).toHaveBeenCalledWith({ queryKey: ['teams'] })
    // «Скасувати» does not claim that nobody was created.
    await user.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(screen.getByText('Закрити форму?')).toBeInTheDocument()
  })

  it('sends nothing while offline', async () => {
    const user = userEvent.setup()
    renderDialog()
    await fillRequired(user)
    onlineManager.setOnline(false)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    expect(await screen.findByTestId('create-senior-error')).toHaveTextContent(
      'нічого не надіслано',
    )
    expect(mockedPost).not.toHaveBeenCalled()
    onlineManager.setOnline(true)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(1))
  })

  it('two fast presses send one request', async () => {
    const user = userEvent.setup()
    renderDialog()
    await fillRequired(user)
    mockedPost.mockReturnValue(new Promise(() => {}))
    const press = screen.getByRole('button', { name: 'Створити' })
    act(() => {
      press.click()
      press.click()
    })
    await waitFor(() => expect(mockedPost).toHaveBeenCalled())
    await act(async () => {})
    expect(mockedPost).toHaveBeenCalledTimes(1)
  })

  it('a second try is sent only while the same person is signed in', async () => {
    const user = userEvent.setup()
    const view = renderDialog()
    await fillRequired(user)
    mockedPost.mockRejectedValue({ response: { status: 400 } })
    const press = screen.getByRole('button', { name: 'Створити' })
    const asked = vi.fn(() => Promise.resolve(true))
    leaving.sameViewer = asked
    await user.click(press)
    await screen.findByTestId('create-senior-error')
    // The first one goes out at once.
    expect(asked).not.toHaveBeenCalled()

    leaving.sameViewer = () => Promise.reject(new Error('no answer'))
    await user.click(press)
    await waitFor(() => expect(press).not.toHaveAttribute('aria-busy'))
    expect(mockedPost).toHaveBeenCalledTimes(1)
    expect(view.onClose).not.toHaveBeenCalled()
    // Both tries are known to have created nobody.
    expect(screen.getByTestId('create-senior-error')).toBeInTheDocument()

    leaving.sameViewer = () => Promise.resolve(true)
    await user.click(press)
    await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(press).not.toHaveAttribute('aria-busy'))

    leaving.sameViewer = () => Promise.resolve(false)
    await user.click(press)
    await waitFor(() => expect(view.onClose).toHaveBeenCalledTimes(1))
    expect(mockedPost).toHaveBeenCalledTimes(2)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each([
    ['nobody can say who is signed in', () => {}],
    ['the connection is lost too', () => act(() => onlineManager.setOnline(false))],
  ])('no answer, and at the second try %s: still unknown, not «не створено»', async (_, lose) => {
    const user = userEvent.setup()
    renderDialog()
    await fillRequired(user)
    mockedPost.mockRejectedValue({})
    const press = screen.getByRole('button', { name: 'Створити' })
    await user.click(press)
    await screen.findByTestId('create-senior-unknown')
    leaving.sameViewer = () => Promise.reject(new Error('no answer'))
    lose()
    try {
      await user.click(press)
      await waitFor(() => expect(press).not.toHaveAttribute('aria-busy'))
      expect(screen.queryByTestId('create-senior-error')).toBeNull()
      expect(screen.getByTestId('create-senior-unknown')).toBeInTheDocument()
      expect(mockedPost).toHaveBeenCalledTimes(1)
    } finally {
      act(() => onlineManager.setOnline(true))
    }
  })

  describe('a try after a lost answer meets «email already exists»', () => {
    const TAKEN = {
      response: {
        status: 409,
        data: { statusCode: 409, code: 'USER_EMAIL_EXISTS', message: 'taken' },
      },
    }
    const lost = async () => {
      const user = userEvent.setup()
      const view = renderDialog()
      await fillRequired(user)
      mockedPost.mockRejectedValueOnce({}).mockRejectedValue(TAKEN)
      const press = screen.getByRole('button', { name: 'Створити' })
      await user.click(press)
      await screen.findByTestId('create-senior-unknown')
      view.invalidate.mockClear()
      return { user, view, press }
    }

    it('says at every try that they exist, asks the lists again and leaves without a question', async () => {
      const { user, view, press } = await lost()
      for (const times of [2, 3]) {
        await user.click(press)
        await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(times))
        const alert = await screen.findByTestId('create-senior-exists')
        expect(alert).toHaveTextContent('Схоже, цього користувача вже створено')
        expect(alert).toHaveTextContent('sen@cheeky.dev')
        expect(screen.queryByTestId('create-senior-error')).toBeNull()
      }
      expect(view.invalidate).toHaveBeenCalledWith({ queryKey: ['teams'] })
      expect(view.invalidate).toHaveBeenCalledWith({ queryKey: ['users'] })
      await user.click(screen.getByRole('button', { name: 'Скасувати' }))
      expect(view.onClose).toHaveBeenCalledTimes(1)
    })

    it('an email refused from the start is refused at every try: nobody was created', async () => {
      const user = userEvent.setup()
      renderDialog()
      await fillRequired(user)
      mockedPost.mockRejectedValue(TAKEN)
      const press = screen.getByRole('button', { name: 'Створити' })
      for (const times of [1, 2]) {
        await user.click(press)
        await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(times))
        await waitFor(() => expect(press).not.toHaveAttribute('aria-busy'))
        expect(await screen.findByTestId('create-senior-error')).toBeInTheDocument()
        expect(screen.queryByTestId('create-senior-exists')).toBeNull()
      }
    })

    it('another email is news about that email: nobody was created with it', async () => {
      const { user, view, press } = await lost()
      await user.type(screen.getByPlaceholderText('senior@cheekycheese.dev'), 'x')
      await user.click(press)
      expect(await screen.findByTestId('create-senior-error')).toHaveTextContent(
        'Сеньйора не створено',
      )
      expect(screen.queryByTestId('create-senior-exists')).toBeNull()
      expect(view.invalidate).not.toHaveBeenCalled()
    })

    it('after the form was closed the toast says it', async () => {
      const { user, view, press } = await lost()
      let refuse!: (error: unknown) => void
      mockedPost.mockReset().mockReturnValue(new Promise((_, reject) => (refuse = reject)) as never)
      await user.click(press)
      await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(1))
      await user.click(screen.getByRole('button', { name: 'Скасувати' }))
      await user.click(screen.getByRole('button', { name: 'Закрити' }))
      expect(view.onClose).toHaveBeenCalledTimes(1)
      await act(async () => refuse(TAKEN))
      expect(toast.error).toHaveBeenCalledExactlyOnceWith('Схоже, цього користувача вже створено')
    })
  })

  it('a form opened after a lost answer starts anew', async () => {
    const user = userEvent.setup()
    renderDialog()
    await fillRequired(user)
    mockedPost.mockRejectedValue({})
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    await screen.findByTestId('create-senior-unknown')
    await user.click(screen.getByRole('button', { name: 'Скасувати' }))
    await user.click(screen.getByRole('button', { name: 'Закрити' }))
    expect(screen.queryByTestId('create-senior-unknown')).toBeNull()

    leaving.sameViewer = () => Promise.reject(new Error('no answer'))
    await fillRequired(user)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    expect(await screen.findByTestId('create-senior-error')).toBeInTheDocument()
  })

  it('keeps the label of the button and holds the fields while the request is in flight', async () => {
    const user = userEvent.setup()
    renderDialog()
    await fillRequired(user)
    let release: (v: unknown) => void = () => undefined
    mockedPost.mockReturnValue(new Promise((r) => (release = r)) as never)
    const button = screen.getByRole('button', { name: 'Створити' })
    await user.click(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'))
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveTextContent(/^Створити$/)
    expect(screen.getByPlaceholderText('senior@cheekycheese.dev')).toBeDisabled()
    await user.click(button)
    expect(mockedPost).toHaveBeenCalledTimes(1)
    await act(async () => {
      release({ data: {} })
    })
    await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'))
    expect(button).not.toHaveAttribute('aria-disabled')
  })
})

describe('HrCreateSeniorDialog closing', () => {
  it('an untouched form closes at once', async () => {
    const user = userEvent.setup()
    const view = renderDialog()
    await user.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(view.onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('user-dialog-leave')).toBeNull()
  })

  it.each<[string, (user: ReturnType<typeof userEvent.setup>) => Promise<void>]>([
    ['the cancel button', (user) => user.click(screen.getByRole('button', { name: 'Скасувати' }))],
    ['Escape', async () => void fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })],
  ])('%s asks before typed values are lost, then resets and closes', async (_, leave) => {
    const user = userEvent.setup()
    const view = renderDialog()
    await fillRequired(user)
    const email = screen.getByPlaceholderText('senior@cheekycheese.dev') as HTMLInputElement
    await leave(user)
    expect(await screen.findByText('Вийти без збереження?')).toBeInTheDocument()
    expect(
      screen.getByText('Користувача не створено. Введені дані буде втрачено.'),
    ).toBeInTheDocument()
    expect(view.onClose).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Залишитися' }))
    expect(screen.queryByText('Вийти без збереження?')).toBeNull()
    expect(email.value).toBe('sen@cheeky.dev')

    await leave(user)
    await user.click(await screen.findByRole('button', { name: 'Вийти' }))
    expect(view.onClose).toHaveBeenCalledTimes(1)
    expect(email.value).toBe('')
    expect(mockedPost).not.toHaveBeenCalled()
  })

  it.each<[string, (user: ReturnType<typeof userEvent.setup>) => Promise<void>]>([
    ['an email', (user) => user.type(screen.getByPlaceholderText('senior@cheekycheese.dev'), 'a')],
    ['a name', (user) => user.type(screen.getByPlaceholderText('Іван Іваненко'), 'І')],
    ['a handle', (user) => user.type(screen.getByPlaceholderText('@username'), 'a')],
    ['a phone', (user) => user.type(phoneEl(), '5')],
    ['a role', (user) => addRoles(user, 'QA_ENGINEER')],
    ['another share', (user) => user.click(screen.getByRole('button', { name: 'share-55' }))],
  ])('%s alone is something to lose', async (_, type) => {
    const user = userEvent.setup()
    const view = renderDialog()
    await type(user)
    await user.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(await screen.findByText('Вийти без збереження?')).toBeInTheDocument()
    expect(view.onClose).not.toHaveBeenCalled()
  })

  it('a way out of the page asks the same, and is let through or taken back', async () => {
    const user = userEvent.setup()
    const view = renderDialog()
    leaving.current = { status: 'blocked', proceed: vi.fn(), reset: vi.fn() }
    try {
      // The next render brings the question over the open form.
      await user.type(screen.getByPlaceholderText('Іван Іваненко'), 'І')
      await user.click(await screen.findByRole('button', { name: 'Залишитися' }))
      expect(leaving.current.reset).toHaveBeenCalledTimes(1)
      expect(view.onClose).not.toHaveBeenCalled()
      await user.click(screen.getByRole('button', { name: 'Вийти' }))
      expect(leaving.current.proceed).toHaveBeenCalledTimes(1)
      expect(view.onClose).toHaveBeenCalledTimes(1)
    } finally {
      leaving.current = { status: 'idle' }
    }
  })

  describe('closed while the request runs', () => {
    async function closeWhileRunning(answer: Promise<unknown>) {
      const user = userEvent.setup()
      const view = renderDialog()
      await fillRequired(user)
      mockedPost.mockReturnValue(answer as never)
      await user.click(screen.getByRole('button', { name: 'Створити' }))
      await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(1))
      await user.click(screen.getByRole('button', { name: 'Скасувати' }))
      expect(await screen.findByText(/Запит ще виконується/)).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Закрити' }))
      expect(view.onClose).toHaveBeenCalledTimes(1)
      return { ...view, user }
    }

    it('a success is told and leaves the next form alone', async () => {
      let release: (v: unknown) => void = () => undefined
      const { onClose, user } = await closeWhileRunning(new Promise((r) => (release = r)))
      await act(async () => release({ data: {} }))
      expect(said()).toEqual(['Сеньйора створено, команду сформовано'])
      expect(onClose).toHaveBeenCalledTimes(1)
      const name = screen.getByPlaceholderText('Іван Іваненко') as HTMLInputElement
      await user.type(name, 'Олена')
      expect(name.value).toBe('Олена')
    })

    it('a failure is told by a toast, not in the next form', async () => {
      let refuse: (e: unknown) => void = () => undefined
      const { onClose } = await closeWhileRunning(new Promise((_, r) => (refuse = r)))
      await act(async () => refuse({ response: { status: 400 } }))
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          'Не вдалося створити сеньйора. Спробуйте ще раз трохи пізніше.',
        ),
      )
      expect(screen.queryByTestId('create-senior-error')).toBeNull()
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('the next form sends nothing until this one is answered', async () => {
      let release: (v: unknown) => void = () => undefined
      await closeWhileRunning(new Promise((r) => (release = r)))
      const press = screen.getByRole('button', { name: 'Створити' })
      expect(press).toHaveAttribute('aria-disabled', 'true')
      await act(async () => release({ data: {} }))
      await waitFor(() => expect(press).not.toHaveAttribute('aria-disabled'))
    })

    it.each<[string, (end: Record<'release' | 'refuse', (v: unknown) => void>) => void]>([
      ['a success', ({ release }) => release({ data: {} })],
      ['a failure', ({ refuse }) => refuse({ response: { status: 400 } })],
    ])('%s is not told to the account that signed in since', async (_, answer) => {
      let end = {} as Record<'release' | 'refuse', (v: unknown) => void>
      await closeWhileRunning(new Promise((release, refuse) => (end = { release, refuse })))
      act(() => clearSnackbars())
      await act(async () => answer(end))
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Створити' })).not.toHaveAttribute('aria-busy'),
      )
      expect(said()).toEqual([])
      expect(toast.error).not.toHaveBeenCalled()
    })

    it('no answer: the next form does not take it for its own', async () => {
      let refuse: (e: unknown) => void = () => undefined
      const { user } = await closeWhileRunning(new Promise((_, r) => (refuse = r)))
      await act(async () => refuse({}))
      const press = screen.getByRole('button', { name: 'Створити' })
      await waitFor(() => expect(press).not.toHaveAttribute('aria-busy'))
      leaving.sameViewer = () => Promise.reject(new Error('no answer'))
      await fillRequired(user)
      await user.click(press)
      expect(await screen.findByTestId('create-senior-error')).toBeInTheDocument()
    })

    it('another account at a second try: the closed form is not closed twice', async () => {
      const user = userEvent.setup()
      const view = renderDialog()
      await fillRequired(user)
      mockedPost.mockRejectedValue({ response: { status: 400 } })
      await user.click(screen.getByRole('button', { name: 'Створити' }))
      await screen.findByTestId('create-senior-error')
      let say: (same: boolean) => void = () => undefined
      leaving.sameViewer = () => new Promise((r) => (say = r))
      await user.click(screen.getByRole('button', { name: 'Створити' }))
      await user.click(screen.getByRole('button', { name: 'Скасувати' }))
      await user.click(await screen.findByRole('button', { name: 'Закрити' }))
      expect(view.onClose).toHaveBeenCalledTimes(1)
      await act(async () => say(false))
      expect(view.onClose).toHaveBeenCalledTimes(1)
      expect(mockedPost).toHaveBeenCalledTimes(1)
    })
  })

  it('ties each label and error to its field', async () => {
    const user = userEvent.setup()
    renderDialog()
    const email = screen.getByRole('textbox', { name: /^Email/ })
    expect(email).not.toHaveAttribute('aria-invalid')
    await user.type(email, 'nope')
    await user.tab()
    expect(email).toHaveAttribute('aria-invalid', 'true')
    expect(email).toHaveAccessibleDescription(fieldError('Email')!)
  })
})

describe('HrCreateSeniorDialog data wiring and trimming', () => {
  it('trims the email for validation and for the payload', async () => {
    const user = userEvent.setup()
    renderDialog()
    const email = screen.getByPlaceholderText('senior@cheekycheese.dev')
    // type=email makes the DOM strip whitespace; a text input lets the padding reach the form.
    email.setAttribute('type', 'text')
    await user.type(email, '  pad@cheeky.dev  ')
    await user.tab()
    expect(fieldError('Email')).toBeNull()
    await user.type(screen.getByPlaceholderText('Іван Іваненко'), 'Іван Сеньйор')
    await user.clear(phoneEl())
    await addRoles(user, ...SENIOR_ROLES)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    await waitFor(() => expect(schemaSpy).toHaveBeenCalledTimes(1))
    expect(schemaSpy.mock.calls[0]?.[0]).toMatchObject({ email: 'pad@cheeky.dev' })
  })

  it('treats a whitespace-only name as empty', async () => {
    const user = userEvent.setup()
    renderDialog()
    const name = screen.getByPlaceholderText('Іван Іваненко')
    await user.type(name, '   ')
    await user.tab()
    expect(fieldError('Ім’я та прізвище')?.length).toBeGreaterThan(0)
  })

  it('highlights the phone widget only while the phone has an error', async () => {
    const user = userEvent.setup()
    renderDialog()
    const marked = () =>
      Array.from(document.querySelectorAll('*')).filter((el) =>
        (el.getAttribute('class') ?? '').includes('[&_input]:border-destructive'),
      )
    expect(marked()).toHaveLength(0)
    await user.clear(phoneEl())
    await user.type(phoneEl(), '+3801')
    await user.tab()
    expect(marked()).toHaveLength(1)
    await user.clear(phoneEl())
    await user.type(phoneEl(), '+380501234567')
    await user.tab()
    expect(marked()).toHaveLength(0)
  })

  it('feeds the chosen share back into the slider', async () => {
    const user = userEvent.setup()
    renderDialog()
    await user.click(screen.getByRole('button', { name: 'share-55' }))
    expect(screen.getByTestId('share-value').textContent).toBe('55')
  })

  it('falls back to the generic form message when the schema reports no issue text', async () => {
    const user = userEvent.setup()
    renderDialog()
    await fillRequired(user)
    schemaSpy.mockImplementationOnce((() => ({
      success: false,
      error: { issues: [] },
    })) as never)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(toast.error).toHaveBeenCalledWith('Перевірте заповнені поля')
    expect(mockedPost).not.toHaveBeenCalled()
  })
})

describe('HrCreateSeniorDialog — SENIOR role floor (>= 1 technical role)', () => {
  const MIN_ROLES_UK = 'Сеньйору потрібна щонайменше одна технічна роль'

  async function fillAllButRoles(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByPlaceholderText('senior@cheekycheese.dev'), 'sen@cheeky.dev')
    await user.clear(phoneEl())
    await user.type(screen.getByPlaceholderText('Іван Іваненко'), 'Іван Сеньйор')
  }

  it('an empty form takes the user to the email, the first invalid field', async () => {
    const user = userEvent.setup()
    renderDialog()
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    const email = screen.getByPlaceholderText('senior@cheekycheese.dev')
    await waitFor(() => expect(email).toHaveFocus())
    expect(email).toBeInvalid()
  })

  it('a name and a telegram left wrong are marked for a screen reader', async () => {
    const user = userEvent.setup()
    renderDialog()
    const name = screen.getByPlaceholderText('Іван Іваненко')
    const telegram = screen.getByPlaceholderText('@username')
    expect(name).toBeValid()
    expect(telegram).toBeValid()
    await user.click(name)
    await user.type(telegram, '!!')
    await user.tab()
    await waitFor(() => expect(telegram).toBeInvalid())
    expect(name).toBeInvalid()
  })

  it('blocks submit with no roles and shows SENIOR_MIN_ROLES inline, tied to the add trigger', async () => {
    const user = userEvent.setup()
    renderDialog()
    await fillAllButRoles(user)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    const error = await screen.findByText(MIN_ROLES_UK)
    expect(rolesTrigger().getAttribute('aria-invalid')).toBe('true')
    expect(rolesTrigger().getAttribute('aria-describedby')).toBe(error.id)
    expect(error.id).not.toBe('')
    // Announced when it appears.
    expect(error.getAttribute('role')).toBe('alert')
    // UX-M-2: focus moves from «Створити» to the invalid control…
    await waitFor(() => expect(rolesTrigger()).toHaveFocus())
    // …and is not stolen back while the user types elsewhere.
    const telegram = screen.getByPlaceholderText('@username')
    await user.click(telegram)
    await user.type(telegram, 'abc')
    expect(telegram).toHaveFocus()
    expect(mockedPost).not.toHaveBeenCalled()
  })

  it('stays quiet while roles are added before the first submit', async () => {
    const user = userEvent.setup()
    renderDialog()
    // No role yet, but nothing was submitted: no error.
    expect(screen.queryByText(MIN_ROLES_UK)).toBeNull()
    expect(rolesTrigger().getAttribute('aria-invalid')).toBeNull()
    await addRoles(user, 'BACKEND_ENGINEER')
    expect(screen.queryByText(MIN_ROLES_UK)).toBeNull()
    expect(rolesTrigger().getAttribute('aria-describedby')).toBeNull()
  })

  it('clears the error once a role is added, then submits it', async () => {
    const user = userEvent.setup()
    renderDialog()
    await fillAllButRoles(user)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    await screen.findByText(MIN_ROLES_UK)
    await addRoles(user, 'DATA_ENGINEER')
    await waitFor(() => expect(screen.queryByText(MIN_ROLES_UK)).toBeNull())
    expect(rolesTrigger().getAttribute('aria-describedby')).toBeNull()
    mockedPost.mockResolvedValue({ data: {} } as never)
    await user.click(screen.getByRole('button', { name: 'Створити' }))
    await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(1))
    expect((mockedPost.mock.calls[0]?.[1] as Record<string, unknown>).technicalRoles).toEqual([
      'DATA_ENGINEER',
    ])
  })
})
