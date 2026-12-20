/**
 * Mikado leaf 13 — characterization of the project edit dialog extracted from
 * `$projectId.tsx` into `ProjectEditDialog.tsx`. SECURITY-SENSITIVE: the point of
 * this file is the field-scoped RBAC in the submitted PATCH body — HR/SENIOR/
 * JUNIOR (`canEditOverride=false`) must NEVER send `paymentType`,
 * `seniorSharePercentOverride` or `dropSharePercentOverride`. Expected values are
 * hand-written literals, not derived from the code under test.
 *
 * `ProjectEditFields` is stubbed: it is covered by its own spec; here it only
 * exposes the dialog-owned `form` so tests can put the form into a known state.
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useStore } from '@tanstack/react-form'
import type { ProjectDetailDto } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { ProjectEditDialog } from '../ProjectEditDialog'

interface StubForm {
  setFieldValue: (name: string, value: unknown) => void
  store: Parameters<typeof useStore>[0]
}
const h = vi.hoisted(() => ({
  form: null as unknown,
  fieldProps: null as unknown,
  options: null as unknown,
  renders: [] as string[],
}))

vi.mock('@tanstack/react-form', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-form')>()
  return {
    ...actual,
    useForm: (opts: unknown) => {
      h.options = opts
      return (actual.useForm as (o: unknown) => unknown)(opts)
    },
  }
})

vi.mock('../ProjectEditFields', () => ({
  ProjectEditFields: (props: { form: StubForm }) => {
    h.form = props.form
    h.fieldProps = props
    const values = useStore(props.form.store, (s) => (s as { values: unknown }).values)
    h.renders.push(String((values as Record<string, unknown>).name))
    return <pre data-testid="form-values">{JSON.stringify(values)}</pre>
  },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

import { toast } from 'sonner'
import { api } from '@/lib/axios'

function makeProject(over: Partial<Record<string, unknown>> = {}): ProjectDetailDto {
  return {
    id: 'proj-1',
    name: 'Alpha',
    companyName: 'Acme',
    domain: 'FinTech',
    logoDocumentId: null,
    logoExternalUrl: 'https://img.example/logo.png',
    rate: 40,
    currency: 'EUR',
    seniorSharePercentOverride: 30,
    dropSharePercentOverride: 7,
    seniorSharePercentDefault: 26,
    dropSharePercentDefault: null,
    dropId: 'drop-1',
    pendingSeniorShare: null,
    techStack: 'React',
    teamSize: '5',
    benefits: 'Gym',
    paymentType: 'GIG_CONTRACT',
    salaryReview: 'Yearly',
    corpTech: 'Slack',
    notesGeneral: 'Note',
    ...over,
  } as unknown as ProjectDetailDto
}

const form = (): StubForm => h.form as StubForm
const setField = (name: string, value: unknown): void => {
  act(() => form().setFieldValue(name, value))
}
const shownValues = (): Record<string, unknown> =>
  JSON.parse(screen.getByTestId('form-values').textContent ?? '{}') as Record<string, unknown>

type Props = React.ComponentProps<typeof ProjectEditDialog>

let qc: QueryClient
function tree(props: Props) {
  return (
    <QueryClientProvider client={qc}>
      <ProjectEditDialog {...props} />
    </QueryClientProvider>
  )
}
function baseProps(over: Partial<Props> = {}): Props {
  return {
    project: makeProject(),
    projectId: 'proj-1',
    viewerRole: 'ADMIN',
    canOpenEdit: true,
    canEditOverride: true,
    open: true,
    onClose: vi.fn(),
    ...over,
  }
}
function setup(over: Partial<Props> = {}) {
  const props = baseProps(over)
  const utils = render(tree(props), { wrapper: I18nTestProvider })
  return { props, ...utils }
}

async function save(): Promise<Record<string, unknown>> {
  await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }))
  await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
  const [url, body] = vi.mocked(api.patch).mock.calls[0] ?? []
  expect(url).toBe('/projects/proj-1')
  return body as Record<string, unknown>
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(toast.error).mockClear()
  vi.mocked(api.patch).mockReset()
  vi.mocked(api.patch).mockResolvedValue({ data: {} })
  h.form = null
  h.fieldProps = null
  h.options = null
  h.renders = []
  qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
})

describe('ProjectEditDialog — open / reset-on-open', () => {
  it('renders nothing while closed', () => {
    setup({ open: false })
    expect(screen.queryByText('Редагувати — Acme')).toBeNull()
    expect(screen.queryByTestId('form-values')).toBeNull()
  })

  it('populates every field from the project when opened', async () => {
    setup()
    expect(await screen.findByText('Редагувати — Acme')).toBeTruthy()
    expect(shownValues()).toEqual({
      name: 'Alpha',
      companyName: 'Acme',
      domain: 'FinTech',
      logoDocumentId: null,
      logoExternalUrl: 'https://img.example/logo.png',
      rate: '40',
      currency: 'EUR',
      seniorSharePercentOverride: 30,
      dropSharePercentOverride: 7,
      techStack: 'React',
      teamSize: '5',
      benefits: 'Gym',
      paymentType: 'GIG_CONTRACT',
      salaryReview: 'Yearly',
      corpTech: 'Slack',
      notesGeneral: 'Note',
    })
  })

  it('falls back to FOP / null / empty for a legacy project and coerces an unknown domain to Other', () => {
    setup({
      project: makeProject({
        domain: 'Legacy-Domain',
        paymentType: null,
        seniorSharePercentOverride: null,
        dropSharePercentOverride: null,
        logoExternalUrl: null,
        techStack: null,
        teamSize: null,
        benefits: null,
        salaryReview: null,
        corpTech: null,
        notesGeneral: null,
      }),
    })
    const v = shownValues()
    expect(v.domain).toBe('Other')
    expect(v.paymentType).toBe('FOP')
    expect(v.seniorSharePercentOverride).toBeNull()
    expect(v.dropSharePercentOverride).toBeNull()
    expect(v.logoExternalUrl).toBeNull()
    expect(v.techStack).toBe('')
    expect(v.teamSize).toBe('')
    expect(v.benefits).toBe('')
    expect(v.salaryReview).toBe('')
    expect(v.corpTech).toBe('')
    expect(v.notesGeneral).toBe('')
  })

  it('re-reads the CURRENT project on reopen, discarding earlier edits', () => {
    const { rerender, props } = setup()
    setField('name', 'Typed but abandoned')
    rerender(tree({ ...props, open: false }))
    rerender(tree({ ...props, open: true, project: makeProject({ name: 'Beta', rate: 99 }) }))
    expect(shownValues().name).toBe('Beta')
    expect(shownValues().rate).toBe('99')
  })

  it('does not clobber in-progress edits when the project refetches while open', () => {
    const { rerender, props } = setup()
    setField('name', 'Typing…')
    rerender(tree({ ...props, project: makeProject({ name: 'Server renamed' }) }))
    expect(shownValues().name).toBe('Typing…')
  })

  it('exposes the initial form defaults derived from the project (before any open)', () => {
    setup({ open: false })
    expect((h.options as { defaultValues: unknown }).defaultValues).toEqual({
      name: 'Alpha',
      companyName: 'Acme',
      domain: 'FinTech',
      logoDocumentId: null,
      logoExternalUrl: 'https://img.example/logo.png',
      rate: '40',
      currency: 'EUR',
      seniorSharePercentOverride: 30,
      dropSharePercentOverride: 7,
      techStack: 'React',
      teamSize: '5',
      benefits: 'Gym',
      paymentType: 'GIG_CONTRACT',
      salaryReview: 'Yearly',
      corpTech: 'Slack',
      notesGeneral: 'Note',
    })
  })

  it('falls back to empty / null / USDT / FOP / Other defaults for a legacy project', () => {
    setup({
      open: false,
      project: makeProject({
        domain: 'Legacy-Domain',
        logoDocumentId: null,
        logoExternalUrl: null,
        rate: null,
        currency: null,
        paymentType: null,
        seniorSharePercentOverride: null,
        dropSharePercentOverride: null,
        techStack: null,
        teamSize: null,
        benefits: null,
        salaryReview: null,
        corpTech: null,
        notesGeneral: null,
      }),
    })
    expect((h.options as { defaultValues: unknown }).defaultValues).toStrictEqual({
      name: 'Alpha',
      companyName: 'Acme',
      domain: 'Other',
      logoDocumentId: null,
      logoExternalUrl: null,
      rate: '',
      currency: 'USDT',
      seniorSharePercentOverride: null,
      dropSharePercentOverride: null,
      techStack: '',
      teamSize: '',
      benefits: '',
      paymentType: 'FOP',
      salaryReview: '',
      corpTech: '',
      notesGeneral: '',
    })
  })

  it('populates a stored logo document id on open and in the initial defaults', () => {
    setup({ project: makeProject({ logoDocumentId: 'doc-9', logoExternalUrl: null }) })
    expect(
      (h.options as { defaultValues: Record<string, unknown> }).defaultValues.logoDocumentId,
    ).toBe('doc-9')
    expect(shownValues().logoDocumentId).toBe('doc-9')
    expect(shownValues().logoExternalUrl).toBeNull()
  })

  it('never renders the fields with stale values: not on first open, not on reopen', () => {
    const closedA = baseProps({ open: false })
    const { rerender } = render(tree(closedA), { wrapper: I18nTestProvider })
    const openB = { ...closedA, open: true, project: makeProject({ name: 'Beta' }) }
    rerender(tree(openB))
    expect(h.renders.length).toBeGreaterThan(0)
    expect(h.renders.every((n) => n === 'Beta')).toBe(true)

    setField('name', 'Typed')
    rerender(tree({ ...openB, open: false }))
    h.renders = []
    rerender(tree({ ...openB, open: true, project: makeProject({ name: 'Gamma' }) }))
    expect(h.renders.length).toBeGreaterThan(0)
    expect(h.renders.every((n) => n === 'Gamma')).toBe(true)
  })

  it('keeps the edited values after closing (no reset on close) until the next open', () => {
    const { rerender, props } = setup()
    setField('name', 'Typed')
    rerender(tree({ ...props, open: false }))
    const state = (form().store as unknown as { state: { values: Record<string, unknown> } }).state
    expect(state.values.name).toBe('Typed')
    expect(screen.queryByTestId('form-values')).toBeNull()
  })

  it('passes the page-supplied RBAC context through to the fields', () => {
    setup({ viewerRole: 'HR', canEditOverride: true })
    const p = h.fieldProps as Record<string, unknown>
    expect(p.mode).toBe('info')
    expect(p.canEditOverride).toBe(true)
    expect(p.viewerRole).toBe('HR')
    expect(p.projectId).toBe('proj-1')
    expect(p.defaultSharePercent).toBe(26)
    expect(p.defaultDropSharePercent).toBe(5)
    expect(p.dropId).toBe('drop-1')
  })

  it('passes the drop default share when the project has one', () => {
    setup({ project: makeProject({ dropSharePercentDefault: 9 }) })
    expect((h.fieldProps as Record<string, unknown>).defaultDropSharePercent).toBe(9)
  })

  it('shows neither fields nor footer when the viewer cannot open edit', () => {
    setup({ canOpenEdit: false })
    expect(screen.queryByTestId('form-values')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Зберегти' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Скасувати' })).toBeNull()
  })
})

describe('ProjectEditDialog — SECURITY: field-scoped RBAC in the PATCH body', () => {
  it('canEditOverride=false: financial keys are ABSENT even when the form holds changed values', async () => {
    setup({ canEditOverride: false, viewerRole: 'HR' })
    setField('paymentType', 'USDT')
    setField('seniorSharePercentOverride', 45)
    setField('dropSharePercentOverride', 12)
    setField('name', 'Alpha 2')
    // the non-financial change is still sent, and nothing else
    expect(await save()).toStrictEqual({ name: 'Alpha 2' })
  })

  it('canEditOverride=true: only the changed paymentType is sent', async () => {
    setup()
    setField('paymentType', 'USDT')
    expect(await save()).toStrictEqual({ paymentType: 'USDT' })
  })

  it('canEditOverride=true: a changed senior override is sent, the unchanged drop override is not', async () => {
    setup()
    setField('seniorSharePercentOverride', 35)
    const body = await save()
    expect(body.seniorSharePercentOverride).toBe(35)
    expect(Object.keys(body)).not.toContain('dropSharePercentOverride')
  })

  it('canEditOverride=true: a changed drop override is sent, the unchanged senior override is not', async () => {
    setup()
    setField('dropSharePercentOverride', 10)
    const body = await save()
    expect(body.dropSharePercentOverride).toBe(10)
    expect(Object.keys(body)).not.toContain('seniorSharePercentOverride')
  })

  it('canEditOverride=true: clearing an override to null is sent as an explicit null', async () => {
    setup()
    setField('seniorSharePercentOverride', null)
    setField('dropSharePercentOverride', null)
    const body = await save()
    expect(body.seniorSharePercentOverride).toBeNull()
    expect(body.dropSharePercentOverride).toBeNull()
  })

  it('canEditOverride=true: undefined vs null override counts as unchanged (null-normalised)', async () => {
    setup({
      project: makeProject({ seniorSharePercentOverride: null, dropSharePercentOverride: null }),
    })
    setField('seniorSharePercentOverride', undefined)
    setField('dropSharePercentOverride', undefined)
    setField('name', 'Alpha 2')
    expect(await save()).toStrictEqual({ name: 'Alpha 2' })
  })

  it('sends the override when the project had none and the user sets one (0 is a real change)', async () => {
    setup({
      project: makeProject({ seniorSharePercentOverride: null, dropSharePercentOverride: null }),
    })
    setField('seniorSharePercentOverride', 0)
    const body = await save()
    expect(body.seniorSharePercentOverride).toBe(0)
    expect(Object.keys(body)).not.toContain('dropSharePercentOverride')
  })
})

describe('ProjectEditDialog — payload trimming', () => {
  it('trims strings; empty / whitespace-only optional text becomes null, required text undefined', async () => {
    setup()
    setField('name', '   ')
    setField('companyName', '  Globex  ')
    setField('techStack', '   ')
    setField('teamSize', ' 8 ')
    setField('benefits', '  ')
    setField('salaryReview', '  Quarterly ')
    setField('corpTech', '   ')
    setField('notesGeneral', ' hi ')
    const body = await save()
    expect(body.name).toBeUndefined()
    expect(body.companyName).toBe('Globex')
    expect(body.techStack).toBeNull()
    expect(body.teamSize).toBe('8')
    expect(body.benefits).toBeNull()
    expect(body.salaryReview).toBe('Quarterly')
    expect(body.corpTech).toBeNull()
    expect(body.notesGeneral).toBe('hi')
  })

  it('coerces rate to a number; an empty/zero rate becomes undefined', async () => {
    setup()
    setField('rate', '55')
    expect((await save()).rate).toBe(55)
    vi.mocked(api.patch).mockClear()
    setField('rate', '')
    setField('name', 'Alpha 2')
    expect(await save()).toStrictEqual({ name: 'Alpha 2' })
  })

  it.each([
    ['rate', '55', { rate: 55, currency: 'EUR' }],
    ['currency', 'USDT', { rate: 40, currency: 'USDT' }],
  ])('a change of only the %s sends the whole amount', async (field, value, body) => {
    setup()
    setField(field, value)
    expect(await save()).toStrictEqual(body)
  })

  it.each([
    ['alone', 'EUR'],
    ['beside a changed currency', 'USDT'],
  ])('an emptied rate %s sends neither the rate nor the currency', async (_case, currency) => {
    const { rerender, props } = setup()
    setField('rate', '')
    setField('currency', currency)
    setField('name', 'Alpha 2')
    expect(await save()).toStrictEqual({ name: 'Alpha 2' })

    // 60 USD of somebody else must not become 60 of the currency shown here.
    vi.mocked(api.patch).mockClear()
    rerender(tree({ ...props, project: makeProject({ rate: 60, currency: 'USD' }) }))
    expect(shownValues()).toMatchObject({ rate: '', currency })
    expect(await save()).toStrictEqual({ name: 'Alpha 2' })
  })

  it('sends a changed domain', async () => {
    setup()
    setField('domain', 'AI / ML')
    expect(await save()).toStrictEqual({ domain: 'AI / ML' })
  })

  it('replacing a logo link with an uploaded file sends both logo columns', async () => {
    setup()
    setField('logoDocumentId', 'doc-9')
    setField('logoExternalUrl', null)
    expect(await save()).toStrictEqual({ logoDocumentId: 'doc-9', logoExternalUrl: null })
  })

  it.each([
    ['link', {}, 'logoExternalUrl'],
    ['file', { logoDocumentId: 'doc-1', logoExternalUrl: null }, 'logoDocumentId'],
  ])('clearing a logo %s sends both logo columns', async (_case, over, field) => {
    setup({ project: makeProject(over) })
    setField(field, null)
    expect(await save()).toStrictEqual({ logoDocumentId: null, logoExternalUrl: null })
  })
})

/**
 * QA-M-1 (PR #1724 round 1): the form is filled from the project in memory, so a save that sends
 * every field writes old data over a change somebody else made in the meantime.
 */
describe('ProjectEditDialog — a save writes only what the user changed', () => {
  it('a save without changes sends nothing and closes', async () => {
    const { props } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1))
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('a save without changes sends nothing for a legacy project whose fields show defaults', async () => {
    const { props } = setup({
      project: makeProject({ domain: 'Legacy-Domain', paymentType: null, rate: null }),
    })
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1))
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('an untouched save after somebody else changed the project sends nothing', async () => {
    const { rerender, props } = setup()
    const newer = makeProject({ rate: 60, currency: 'USD', paymentType: 'USDT', benefits: 'Car' })
    rerender(tree({ ...props, project: newer }))
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1))
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('a change of one field keeps the newer rate of somebody else, whether or not it arrived here', async () => {
    const { rerender, props } = setup()
    setField('notesGeneral', 'My note')
    expect(await save()).toStrictEqual({ notesGeneral: 'My note' })

    vi.mocked(api.patch).mockClear()
    rerender(tree({ ...props, project: makeProject({ rate: 60 }) }))
    expect(await save()).toStrictEqual({ notesGeneral: 'My note' })
  })

  it('newer data fills the untouched fields and keeps the touched ones', () => {
    const { rerender, props } = setup()
    setField('name', 'Typing…')
    rerender(
      tree({
        ...props,
        project: makeProject({ name: 'Server name', rate: 60, currency: 'USD', teamSize: '9' }),
      }),
    )
    expect(shownValues()).toMatchObject({
      name: 'Typing…',
      rate: '60',
      currency: 'USD',
      teamSize: '9',
    })
  })

  it('a field that took newer data can be changed back to the first value', async () => {
    const { rerender, props } = setup()
    rerender(tree({ ...props, project: makeProject({ teamSize: '9' }) }))
    setField('teamSize', '5')
    expect(await save()).toStrictEqual({ teamSize: '5' })
  })

  it.each([
    ['rate', '55', { rate: 55, currency: 'EUR' }],
    ['currency', 'USDT', { rate: 40, currency: 'USDT' }],
  ])(
    'rate and currency are one amount: a changed %s sends both as shown',
    async (field, value, body) => {
      const { rerender, props } = setup()
      setField(field, value)
      rerender(tree({ ...props, project: makeProject({ rate: 60, currency: 'USD' }) }))
      expect(shownValues()).toMatchObject({ [field]: value })
      expect(await save()).toStrictEqual(body)
    },
  )

  it('a changed logo is one value: a newer link does not slip in beside the uploaded file', () => {
    const { rerender, props } = setup({ project: makeProject({ logoExternalUrl: null }) })
    setField('logoDocumentId', 'doc-9')
    rerender(
      tree({ ...props, project: makeProject({ logoExternalUrl: 'https://img.example/new.png' }) }),
    )
    expect(shownValues()).toMatchObject({ logoDocumentId: 'doc-9', logoExternalUrl: null })
  })
})

describe('ProjectEditDialog — mutation lifecycle', () => {
  it('closes the dialog and invalidates the projects queries on success', async () => {
    const spy = vi.spyOn(qc, 'invalidateQueries')
    const { props } = setup()
    setField('name', 'Alpha 2')
    await save()
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1))
    expect(spy).toHaveBeenCalledWith({ queryKey: ['projects'] })
  })

  it('keeps the dialog open and does not invalidate when the PATCH fails', async () => {
    vi.mocked(api.patch).mockRejectedValue(new Error('boom'))
    const spy = vi.spyOn(qc, 'invalidateQueries')
    const { props } = setup()
    setField('name', 'Alpha 2')
    await save()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Зберегти' })).toBeTruthy())
    expect(props.onClose).not.toHaveBeenCalled()
    expect(spy).not.toHaveBeenCalled()
  })

  it('disables Save and shows the pending label while the PATCH is in flight', async () => {
    let resolve: (v: { data: object }) => void = () => {}
    vi.mocked(api.patch).mockReturnValue(
      new Promise((r) => {
        resolve = r
      }),
    )
    setup()
    setField('name', 'Alpha 2')
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }))
    const pending = await screen.findByRole('button', { name: 'Збереження…' })
    expect((pending as HTMLButtonElement).disabled).toBe(true)
    await act(async () => {
      resolve({ data: {} })
    })
  })

  it('Cancel closes the dialog without sending anything', async () => {
    const { props } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(props.onClose).toHaveBeenCalledTimes(1)
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('Escape closes the dialog through onClose', async () => {
    const { props } = setup()
    await userEvent.keyboard('{Escape}')
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })
})

// QA-M-21 (PR #1724): a refused save kept the dialog open and said nothing.
describe('ProjectEditDialog — a refused save', () => {
  it('says why, stays open and keeps the typed value', async () => {
    vi.mocked(api.patch).mockRejectedValue({
      response: {
        status: 403,
        data: {
          statusCode: 403,
          code: 'PROJECT_NOT_IN_YOUR_TEAMS',
          message: 'Project is not in your teams',
        },
      },
    })
    const { props } = setup()
    setField('name', 'Beta')
    await save()
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(toast.error).toHaveBeenCalledWith('Немає доступу: проєкт не належить вашим командам')
    expect(props.onClose).not.toHaveBeenCalled()
    expect(shownValues().name).toBe('Beta')
    expect(screen.getByRole('button', { name: 'Зберегти' })).toBeEnabled()
  })

  it('gets the general text when the failure carries no reason', async () => {
    vi.mocked(api.patch).mockRejectedValue({})
    setup()
    setField('name', 'Beta')
    await save()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Не вдалося зберегти зміни — дані залишилися у формі, спробуйте ще раз',
      ),
    )
  })
})
