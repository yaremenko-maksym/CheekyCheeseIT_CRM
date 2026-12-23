/**
 * The edit form of the interview detail: what each field is called and hints, the link field's
 * mobile keyboard, how a field shows its error, the domain select, and what a save writes.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IT_DOMAINS, type InterviewDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/hooks/use-device-class', () => ({ useDeviceClass: () => 'desktop' }))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn().mockResolvedValue({ data: [] }), patch: vi.fn(), delete: vi.fn() },
}))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { InterviewDetailSheet } from '../InterviewDetailSheet'

const INTERVIEW = {
  id: '00000000-0000-4000-8000-0000000000c1',
  seniorId: '00000000-0000-4000-8000-0000000000a1',
  seniorName: 'Anna',
  hrName: null,
  companyName: 'Acme',
  vacancyUrl: null,
  callUrl: null,
  notesDomain: null,
  notesTechStack: null,
  notesTeamSize: null,
  notesBenefits: null,
  notesPaymentType: null,
  notesSalaryReview: null,
  notesCorpTech: null,
  notesGeneral: null,
  stage: 'TECH_INTERVIEW',
  position: 0,
  createdAt: '2026-11-14T10:00:00.000Z',
} as unknown as InterviewDto

const OTHER = {
  ...INTERVIEW,
  id: '00000000-0000-4000-8000-0000000000c2',
  companyName: 'Globex',
} as InterviewDto

const BOARD_KEY = ['interviews', INTERVIEW.seniorId]

function setup(over: Partial<InterviewDto> = {}, board: InterviewDto[] | null = null) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  if (board) qc.setQueryData(BOARD_KEY, board)
  render(
    <QueryClientProvider client={qc}>
      <InterviewDetailSheet
        interview={{ ...INTERVIEW, ...over }}
        boardQueryKey={BOARD_KEY}
        presentation="inline"
        onClose={vi.fn()}
        onStageClick={vi.fn()}
        showSenior
        canEdit
        canMove={false}
        canDelete={false}
        canViewRecordings={false}
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return { qc, user: userEvent.setup() }
}

async function openEdit(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Редагувати' }))
  return screen.findByRole('textbox', { name: 'Компанія' })
}

/** The error line under a field, in the field's own row. */
// eslint-disable-next-line testing-library/no-node-access -- the error line has no role, name or testid
const errorLine = (field: HTMLElement) => field.parentElement?.querySelector('p') ?? null
const labelOf = (field: HTMLElement) => (field as HTMLInputElement).labels?.[0] as HTMLElement

function expectNoErrorLook(field: HTMLElement) {
  expect(labelOf(field)).not.toHaveClass('text-destructive')
  expect(field).not.toHaveClass('border-destructive')
  expect(errorLine(field)).toBeNull()
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(api.patch).mockReset()
  vi.mocked(toast.success).mockClear()
  vi.mocked(toast.error).mockClear()
})

describe('InterviewDetailSheet form — what each field says', () => {
  it.each([
    ['Компанія', 'Назва компанії'],
    ['Посилання на вакансію', 'https://...'],
    ['Стек технологій', 'React, Node.js, AWS'],
    ['Розмір команди', '5 розробників, 2 QA, 1 PM'],
    ['Бенефіти', '20 днів відпустки, медстрахування'],
    ['Тип оплати', 'ФОП / гіг-контракт / USDT'],
    ['Перегляд зарплати', 'через 3 місяці'],
    ['Корпоративна техніка', 'MacBook Pro M3, iPhone 15...'],
    ['Загальні нотатки', 'Довільні нотатки…'],
  ])('«%s» hints «%s»', async (label, placeholder) => {
    const { user } = setup()
    await openEdit(user)
    expect(screen.getByRole('textbox', { name: label })).toHaveAttribute('placeholder', placeholder)
  })

  it('the one-line fields are inputs, the general notes a textarea', async () => {
    const { user } = setup()
    expect((await openEdit(user)).tagName).toBe('INPUT')
    expect(screen.getByRole('textbox', { name: 'Загальні нотатки' }).tagName).toBe('TEXTAREA')
  })

  it('the vacancy link gets the URL keyboard and no autocorrect; the company field does not', async () => {
    const { user } = setup()
    const company = await openEdit(user)
    const link = screen.getByRole('textbox', { name: 'Посилання на вакансію' })
    expect(link).toHaveAttribute('type', 'url')
    expect(link).toHaveAttribute('autocapitalize', 'off')
    expect(link).toHaveAttribute('autocorrect', 'off')
    expect(link).toHaveAttribute('spellcheck', 'false')
    for (const attr of ['type', 'autocapitalize', 'autocorrect', 'spellcheck'])
      expect(company).not.toHaveAttribute(attr)
  })

  it('the form starts from the card: a set domain is selected, an empty note is blank', async () => {
    const { user } = setup({ notesDomain: IT_DOMAINS[1] })
    await openEdit(user)
    expect(screen.getByRole('combobox', { name: 'Домен' })).toHaveValue(IT_DOMAINS[1])
    expect(screen.getByRole('textbox', { name: 'Стек технологій' })).toHaveValue('')
  })
})

describe('InterviewDetailSheet form — the domain select', () => {
  it('offers «— не обрано —» first, then every domain', async () => {
    const { user } = setup()
    await openEdit(user)
    const options = within(screen.getByRole('combobox', { name: 'Домен' })).getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['— не обрано —', ...IT_DOMAINS])
    expect(options[0]).toHaveValue('')
  })

  it('a chosen domain and typed notes go into the saved body', async () => {
    vi.mocked(api.patch).mockResolvedValueOnce({ data: INTERVIEW })
    const { user } = setup()
    await openEdit(user)
    await user.selectOptions(screen.getByRole('combobox', { name: 'Домен' }), IT_DOMAINS[2])
    await user.type(screen.getByRole('textbox', { name: 'Загальні нотатки' }), 'Remote')
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.patch).mock.calls[0]?.[1]).toMatchObject({
      notesDomain: IT_DOMAINS[2],
      notesGeneral: 'Remote',
    })
  })
})

describe('InterviewDetailSheet form — a field error', () => {
  it('a fresh form shows no error on any field', async () => {
    const { user } = setup()
    expectNoErrorLook(await openEdit(user))
    expectNoErrorLook(screen.getByRole('textbox', { name: 'Посилання на вакансію' }))
    expectNoErrorLook(screen.getByRole('textbox', { name: 'Загальні нотатки' }))
  })

  it('a valid value left by Tab shows no error', async () => {
    const { user } = setup()
    const company = await openEdit(user)
    await user.type(company, ' Labs')
    await user.tab()
    expectNoErrorLook(company)
  })

  it('a bad link left by Tab marks the label and the field, and says why', async () => {
    const { user } = setup()
    await openEdit(user)
    const link = screen.getByRole('textbox', { name: 'Посилання на вакансію' })
    await user.type(link, 'not a link')
    await user.tab()
    expect(labelOf(link)).toHaveClass('text-destructive')
    expect(link).toHaveClass('border-destructive')
    expect(errorLine(link)?.textContent).not.toBe('')
    expect(errorLine(link)).toHaveClass('text-destructive')
  })

  it('general notes over 1000 characters mark the textarea', async () => {
    const { user } = setup()
    await openEdit(user)
    const notes = screen.getByRole('textbox', { name: 'Загальні нотатки' })
    await user.click(notes)
    await user.paste('x'.repeat(1001))
    await user.tab()
    expect(notes).toHaveClass('border-destructive')
    expect(errorLine(notes)?.textContent).not.toBe('')
  })
})

describe('InterviewDetailSheet form — what a save writes into the board', () => {
  it('replaces only the saved card in the board cache', async () => {
    const saved = { ...INTERVIEW, companyName: 'Acme Labs' }
    vi.mocked(api.patch).mockResolvedValueOnce({ data: saved })
    const { qc, user } = setup({}, [INTERVIEW, OTHER])
    await user.type(await openEdit(user), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    expect(qc.getQueryData(BOARD_KEY)).toEqual([saved, OTHER])
  })

  it('a save with no board in the cache still succeeds and returns to the read view', async () => {
    vi.mocked(api.patch).mockResolvedValueOnce({ data: { ...INTERVIEW, companyName: 'Acme Labs' } })
    const { user } = setup()
    await user.type(await openEdit(user), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Співбесіду збережено'))
    expect(toast.error).not.toHaveBeenCalled()
    expect(await screen.findByRole('button', { name: 'Редагувати' })).toBeInTheDocument()
  })
})
