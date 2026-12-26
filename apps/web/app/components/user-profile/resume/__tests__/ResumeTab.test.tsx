/**
 * ResumeTab behaviour (task-resume-base §3, AC3/AC5/AC7; verified base resume
 * design §3/§4 — the facts form replaces the per-section content editors).
 *
 * The data hooks are mocked so each state of the server-side machine can be
 * rendered deterministically — the wiring to the real endpoints is covered by
 * ResumeFactsForm.test.tsx (real hooks over a stubbed api), the API
 * integration spec and the E2E run, not here.
 */
import {
  act,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  within,
  type RenderOptions,
} from '@testing-library/react'
import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  DEFAULT_RESUME_LAYOUT,
  EMPTY_RESUME_CONTENT,
  EMPTY_RESUME_FACTS,
  type SeniorResumeDto,
  type SeniorResumeResponse,
} from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const pace = vi.hoisted(() => ({ ms: -Infinity }))
vi.mock('@/lib/double-press', () => ({
  get DOUBLE_PRESS_MS() {
    return pace.ms
  },
}))

function render(ui: ReactElement, options?: RenderOptions) {
  return rtlRender(ui, { wrapper: I18nTestProvider, ...options })
}

const {
  saveFactsMock,
  submitMock,
  saveLayoutMock,
  uploadMock,
  ingestTextMock,
  deleteMock,
  confirmMock,
  editMock,
  regenerateMock,
  saveHeaderMock,
  state,
} = vi.hoisted(() => ({
  saveHeaderMock: vi.fn(),
  confirmMock: vi.fn(),
  editMock: vi.fn(),
  regenerateMock: vi.fn(),
  saveFactsMock: vi.fn(),
  submitMock: vi.fn(),
  saveLayoutMock: vi.fn(),
  uploadMock: vi.fn(),
  ingestTextMock: vi.fn(),
  deleteMock: vi.fn(),
  state: {
    resumeData: { resume: null, canEdit: true, canConfirm: false } as unknown,
    isLoading: false,
    isError: false,
    // Mutable so a test can observe the delete confirm button's isPending-driven text.
    deleteIsPending: false,
  },
}))

vi.mock('@/hooks/use-senior-resume', () => ({
  useSeniorResume: () => ({
    data: state.resumeData,
    isLoading: state.isLoading,
    isError: state.isError,
  }),
  useSaveResumeFacts: () => ({ mutateAsync: saveFactsMock, isPending: false }),
  useSubmitResume: () => ({ mutateAsync: submitMock, isPending: false }),
  useSaveResumeLayout: () => ({ mutate: saveLayoutMock, isPending: false }),
  useSaveResumeHeader: () => ({ mutate: saveHeaderMock, isPending: false }),
  // Covered by ResumeTemplatePicker.test.tsx over the real hook.
  useSetResumeTemplate: () => ({ mutate: vi.fn(), isPending: false }),
  useUploadResumeSource: () => ({ mutate: uploadMock, isPending: false }),
  useIngestResumeText: () => ({ mutate: ingestTextMock, isPending: false }),
  useDeleteResume: () => ({ mutate: deleteMock, isPending: state.deleteIsPending }),
  useResumeSourceUrl: () => ({ data: undefined }),
  // No blob here: jsdom cannot load a blob iframe; the preview is covered elsewhere.
  useResumePdfBlob: () => ({ blobUrl: null, isLoading: false, hasError: false }),
  resumePdfUrl: (userId: string) => `/api/users/${userId}/resume/pdf`,
  // The confirm step calls mutateAsync; each answers the current state by default.
  useConfirmResume: () => ({ mutateAsync: confirmMock, isPending: false }),
  useEditStagedField: () => ({
    mutateAsync: editMock,
    reset: vi.fn(),
    isPending: false,
    error: null,
  }),
  useRegenerateStagedField: () => ({ mutateAsync: regenerateMock, isPending: false }),
  API_BASE_URL: '/api',
}))

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { ResumeTab } from '../ResumeTab'

function setData(data: SeniorResumeResponse) {
  state.resumeData = data
}

function makeResponse(
  overrides: Partial<SeniorResumeDto> = {},
  canEdit = true,
): SeniorResumeResponse {
  const resume: SeniorResumeDto = {
    id: '11111111-1111-4111-8111-111111111111',
    userId: 'senior-1',
    content: EMPTY_RESUME_CONTENT,
    status: 'READY',
    errorCode: null,
    errorMessage: null,
    quotaResetsAt: null,
    sourceFileName: null,
    sourceFileSizeBytes: null,
    hasSourceFile: false,
    version: 1,
    updatedByUserId: null,
    updatedByName: null,
    createdAt: '2026-08-07T10:00:00.000Z',
    updatedAt: '2026-08-07T10:00:00.000Z',
    layout: DEFAULT_RESUME_LAYOUT,
    templateName: 'classic',
    hasCustomTemplate: false,
    renderStatus: 'READY',
    renderError: null,
    pdfUpToDate: true,
    facts: EMPTY_RESUME_FACTS,
    verificationStatus: 'DRAFT',
    verificationErrorCode: null,
    verificationReport: null,
    verifiedVersion: null,
    verifiedAt: null,
    verifiedByName: null,
    recheckNeededAt: null,
    header: { displayName: null, email: null, phone: null, telegram: null },
    headerDefaults: {
      displayName: 'Jane Doe',
      email: 'jane@example.com',
      phone: null,
      telegram: null,
    },
    staged: null,
    verificationBusy: false,
    ...overrides,
  }
  return { resume, canEdit, canConfirm: false }
}

const FILLED = makeResponse({
  content: {
    summary: 'Senior developer',
    skills: ['TypeScript'],
    experience: [{ company: 'Acme', role: 'Lead', period: '2021—2024', bullets: ['Led a team'] }],
    education: [],
    languages: [],
    links: [],
  },
  facts: { ...EMPTY_RESUME_FACTS, headline: 'Backend Engineer' },
})

const tab = (props: { displayName?: string; onDirtyChange?: (dirty: boolean) => void } = {}) => (
  <ResumeTab userId="senior-1" displayName={props.displayName ?? 'Alex Doe'} {...props} />
)

beforeEach(async () => {
  vi.clearAllMocks()
  state.resumeData = { resume: null, canEdit: true, canConfirm: false }
  state.isLoading = false
  state.isError = false
  state.deleteIsPending = false
  saveFactsMock.mockResolvedValue(undefined)
  submitMock.mockResolvedValue(undefined)
  for (const write of [confirmMock, editMock, regenerateMock])
    write.mockImplementation(() => Promise.resolve(state.resumeData))
  await loadCatalog('uk')
})

describe('ResumeTab — empty state', () => {
  it('invites an editor to fill the facts by hand or upload to prefill', () => {
    render(tab())
    expect(screen.getByTestId('resume-intake')).toBeInTheDocument()
    expect(screen.getByTestId('resume-upload-button')).toBeInTheDocument()
    expect(screen.getByTestId('resume-paste-toggle')).toBeInTheDocument()
    expect(screen.getByTestId('resume-fill-manually')).toBeInTheDocument()
    expect(screen.queryByTestId('resume-facts-form')).not.toBeInTheDocument()
  })

  it('"Заповнити вручну" opens the empty facts form', () => {
    render(tab())
    fireEvent.click(screen.getByTestId('resume-fill-manually'))
    expect(screen.getByTestId('resume-facts-form')).toBeInTheDocument()
    expect(screen.getByLabelText('Цільова посада')).toHaveValue('')
  })

  it('"Назад" from the empty form returns to the upload choice (G18-4)', async () => {
    render(tab())
    fireEvent.click(screen.getByTestId('resume-fill-manually'))
    fireEvent.click(screen.getByTestId('resume-manual-back'))
    expect(screen.queryByTestId('resume-facts-form')).not.toBeInTheDocument()
    expect(screen.getByTestId('resume-intake')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('resume-fill-manually')).toHaveFocus())
  })

  it('"Назад" with typed facts asks first; staying keeps them, leaving drops them', async () => {
    render(tab())
    fireEvent.click(screen.getByTestId('resume-fill-manually'))
    fireEvent.change(screen.getByLabelText('Цільова посада'), { target: { value: 'Typed' } })
    fireEvent.click(screen.getByTestId('resume-manual-back'))
    const dialog = screen.getByRole('alertdialog')
    expect(dialog).toHaveTextContent('Є незбережені зміни. Якщо перейти, їх буде втрачено')

    fireEvent.click(within(dialog).getByRole('button', { name: 'Залишитися' }))
    expect(screen.getByLabelText('Цільова посада')).toHaveValue('Typed')

    fireEvent.click(screen.getByTestId('resume-manual-back'))
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Покинути' }),
    )
    expect(screen.queryByTestId('resume-facts-form')).not.toBeInTheDocument()
    expect(screen.getByTestId('resume-intake')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('resume-fill-manually')).toHaveFocus())
  })

  it('shows a read-only message instead of the upload UI when the viewer cannot edit', () => {
    setData({ resume: null, canEdit: false, canConfirm: false })
    render(tab())
    expect(screen.getByTestId('resume-empty-readonly')).toBeInTheDocument()
    expect(screen.queryByTestId('resume-upload-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('resume-fill-manually')).not.toBeInTheDocument()
  })

  it('paste-text flow submits the text through the ingest mutation', () => {
    render(tab())
    fireEvent.click(screen.getByTestId('resume-paste-toggle'))
    fireEvent.change(screen.getByTestId('resume-text-input'), {
      target: { value: 'Alex Doe, a senior developer with plenty of experience.' },
    })
    fireEvent.click(screen.getByTestId('resume-text-submit'))
    expect(ingestTextMock).toHaveBeenCalledWith(
      'Alex Doe, a senior developer with plenty of experience.',
    )
  })
})

describe('ResumeTab — extraction states (AC3/AC5)', () => {
  it('QUEUED shows named progress, not a bare spinner, and keeps the facts form reachable', () => {
    setData(makeResponse({ status: 'QUEUED' }))
    render(tab())
    expect(screen.getByTestId('resume-progress')).toHaveTextContent('черзі на розпізнавання')
    expect(screen.getByTestId('resume-facts-form')).toBeInTheDocument()
  })

  it('RUNNING shows its own copy', () => {
    setData(makeResponse({ status: 'RUNNING' }))
    render(tab())
    expect(screen.getByTestId('resume-progress')).toHaveTextContent('Розпізнаємо резюме')
  })

  it('FAILED/NO_TEXT explains the scan case and offers pasting text', () => {
    setData(
      makeResponse({
        status: 'FAILED',
        errorCode: 'NO_TEXT',
        errorMessage: 'No text could be extracted',
      }),
    )
    render(tab())
    expect(screen.getByTestId('resume-failed')).toHaveTextContent('немає текстового шару')
    expect(screen.getByTestId('resume-paste-toggle')).toBeInTheDocument()
  })

  it('AC5: QUOTA_EXCEEDED names the reset moment and leaves the facts editable', () => {
    setData(
      makeResponse({
        status: 'FAILED',
        errorCode: 'QUOTA_EXCEEDED',
        errorMessage: 'Daily AI quota exhausted.',
        quotaResetsAt: '2026-08-08T00:00:00.000Z',
      }),
    )
    render(tab())
    const panel = screen.getByTestId('resume-failed')
    expect(panel).toHaveTextContent('ліміт')
    expect(panel).toHaveTextContent('серпня')
    expect(screen.getByLabelText('Цільова посада')).toBeEnabled()
  })

  it('AI_NOT_CONFIGURED tells the user to fill it in by hand', () => {
    setData(makeResponse({ status: 'FAILED', errorCode: 'AI_NOT_CONFIGURED' }))
    render(tab())
    expect(screen.getByTestId('resume-failed')).toHaveTextContent('вручну')
  })
})

describe('ResumeTab — facts form', () => {
  it('shows the stored facts, the Draft badge and no "facts changed" line before a first check', () => {
    setData(FILLED)
    render(tab())
    expect(screen.getByLabelText('Цільова посада')).toHaveValue('Backend Engineer')
    expect(screen.getByTestId('resume-verification-badge')).toHaveTextContent('Чернетка')
    expect(
      screen.queryByText('Факти змінено. Надішліть резюме на перевірку знову.'),
    ).not.toBeInTheDocument()
  })

  it('a DRAFT that was verified before says the facts changed', () => {
    setData(makeResponse({ ...(FILLED.resume as SeniorResumeDto), verifiedVersion: 3 }))
    render(tab())
    expect(
      screen.getByText('Факти змінено. Надішліть резюме на перевірку знову.'),
    ).toBeInTheDocument()
  })

  it('while a check runs the form is read-only and the completeness panel is gone (F-9)', () => {
    setData(
      makeResponse({
        ...(FILLED.resume as SeniorResumeDto),
        verificationStatus: 'CHECKING',
        verificationBusy: true,
      }),
    )
    render(tab())
    expect(screen.getByLabelText('Цільова посада')).toBeDisabled()
    expect(screen.queryByTestId('resume-completeness-panel')).toBeNull()
    expect(screen.queryByTestId('resume-facts-submit')).toBeNull()
  })

  it('a report from an earlier check does not lock the form: only verificationBusy does', () => {
    setData(
      makeResponse({
        ...(FILLED.resume as SeniorResumeDto),
        verificationStatus: 'DRAFT',
        verificationReport: {
          gates: [{ gate: 'names', ok: false, items: [{ path: 'headline', reason: 'x' }] }],
          fallbacks: [],
        },
        verificationBusy: false,
      }),
    )
    render(tab())
    expect(screen.getByLabelText('Цільова посада')).toBeEnabled()
    expect(screen.getByTestId('resume-delete')).toBeEnabled()
  })

  it('while a check runs, erase and re-upload are locked too', () => {
    setData(
      makeResponse({
        ...(FILLED.resume as SeniorResumeDto),
        status: 'FAILED',
        errorCode: 'NO_TEXT',
        verificationStatus: 'CHECKING',
        verificationBusy: true,
      }),
    )
    render(tab())
    expect(screen.getByTestId('resume-delete')).toBeDisabled()
    expect(screen.getByTestId('resume-upload-button')).toBeDisabled()
    expect(screen.getByTestId('resume-paste-toggle')).toBeDisabled()
  })

  it('the profile name feeds the live check (R32): a Cyrillic name is listed, not editable here', () => {
    setData(FILLED)
    render(tab({ displayName: 'Олександр Доу' }))
    const list = screen.getByRole('list', { name: 'Незаповнені поля' })
    expect(
      within(list).getByText('Ім’я в шапці резюме має бути латиницею. Виправте його в шапці'),
    ).toBeInTheDocument()
  })

  it('Save sends the facts through the facts mutation', async () => {
    setData(FILLED)
    render(tab())
    fireEvent.change(screen.getByLabelText('Цільова посада'), {
      target: { value: 'Platform Engineer' },
    })
    fireEvent.click(screen.getByTestId('resume-facts-save'))
    await waitFor(() => expect(saveFactsMock).toHaveBeenCalledTimes(1))
    expect(saveFactsMock).toHaveBeenCalledWith({
      facts: expect.objectContaining({ headline: 'Platform Engineer' }),
      silent: false,
    })
  })

  it('reports unsaved facts upward so the profile shell can guard the tab switch', () => {
    setData(FILLED)
    const onDirtyChange = vi.fn()
    render(tab({ onDirtyChange }))
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    fireEvent.change(screen.getByLabelText('Цільова посада'), { target: { value: 'Changed' } })
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  })

  it('registers exactly one beforeunload listener for the whole tab', () => {
    setData(FILLED)
    const addSpy = vi.spyOn(window, 'addEventListener')
    render(tab())
    fireEvent.change(screen.getByLabelText('Цільова посада'), { target: { value: 'Changed' } })
    const unloadRegistrations = addSpy.mock.calls.filter(([type]) => type === 'beforeunload')
    expect(unloadRegistrations).toHaveLength(1)
    addSpy.mockRestore()
  })
})

describe('ResumeTab — the confirm step (Task 19)', () => {
  const awaiting = () =>
    makeResponse({
      ...(FILLED.resume as SeniorResumeDto),
      verificationStatus: 'AWAITING_CONFIRM',
      staged: {
        runId: '22222222-2222-4222-8222-222222222222',
        content: (FILLED.resume as SeniorResumeDto).content,
        layout: DEFAULT_RESUME_LAYOUT,
        templateName: 'classic',
        pdfAvailable: true,
        editedPaths: [],
      },
    })

  it('a staged result replaces the facts form until "Змінити факти" reopens it', () => {
    setData({ ...awaiting(), canConfirm: true })
    render(tab())
    expect(screen.getByTestId('resume-confirm')).toBeInTheDocument()
    expect(screen.getByTestId('resume-facts-form')).not.toBeVisible()
    fireEvent.click(screen.getByTestId('resume-confirm-change-facts'))
    expect(screen.getByTestId('resume-facts-form')).toBeVisible()
    fireEvent.click(screen.getByTestId('resume-confirm-change-facts'))
    expect(screen.getByTestId('resume-facts-form')).not.toBeVisible()
  })

  it('collapsing Change the facts keeps the draft', () => {
    setData({ ...awaiting(), canConfirm: true })
    render(tab())
    const toggle = screen.getByTestId('resume-confirm-change-facts')
    fireEvent.click(toggle)
    fireEvent.change(screen.getByLabelText('Цільова посада'), {
      target: { value: 'Staff Engineer' },
    })
    expect(screen.getByText('Зміна фактів скасує результат цієї перевірки.')).toBeInTheDocument()
    fireEvent.click(toggle)
    // Collapsed: the amber warning goes with the form, the draft does not.
    expect(screen.queryByText('Зміна фактів скасує результат цієї перевірки.')).toBeNull()
    fireEvent.click(toggle)
    expect(screen.getByLabelText('Цільова посада')).toHaveValue('Staff Engineer')
    expect(screen.getByText('Зміна фактів скасує результат цієї перевірки.')).toBeInTheDocument()
  })

  it('Edit and Regenerate are disabled while Change the facts is open', async () => {
    setData({ ...awaiting(), canConfirm: true })
    render(tab())
    const toggle = screen.getByTestId('resume-confirm-change-facts')
    const step = within(screen.getByTestId('resume-confirm-step'))
    const writes = () => [
      ...step.getAllByRole('button', { name: /^Редагувати/ }),
      ...step.getAllByRole('button', { name: /Згенерувати заново/ }),
    ]
    fireEvent.click(toggle)
    expect(writes().length).toBeGreaterThan(1)
    for (const button of writes()) expect(button).toBeDisabled()
    // Ruling R55: Confirm and the toggle itself stay available.
    expect(step.getByRole('button', { name: 'Підтвердити' })).toBeEnabled()
    expect(toggle).toBeEnabled()
    fireEvent.click(toggle)
    for (const button of writes()) expect(button).toBeEnabled()
    fireEvent.click(step.getByRole('button', { name: 'Згенерувати заново' }))
    await waitFor(() =>
      expect(regenerateMock).toHaveBeenCalledWith({
        runId: '22222222-2222-4222-8222-222222222222',
        path: 'summary',
      }),
    )
  })

  it('a VERIFIED resume shows its badge and who checked it', () => {
    setData(
      makeResponse({
        ...(FILLED.resume as SeniorResumeDto),
        verificationStatus: 'VERIFIED',
        verifiedAt: '2026-11-01T10:00:00.000Z',
        verifiedByName: 'Olena HR',
      }),
    )
    render(tab())
    expect(screen.getByTestId('resume-verified-meta')).toHaveTextContent('Olena HR')
    expect(screen.getByTestId('resume-facts-form')).toBeInTheDocument()
  })

  const complete: SeniorResumeDto = {
    ...(FILLED.resume as SeniorResumeDto),
    facts: {
      ...EMPTY_RESUME_FACTS,
      headline: 'Backend Engineer',
      skills: ['TypeScript', 'Node.js', 'PostgreSQL', 'React', 'Docker'],
      experience: [
        {
          company: 'Acme',
          role: 'Lead Engineer',
          location: null,
          start: '2021-01',
          end: '2024-06',
          current: false,
          technologies: [],
          notes: ['Led a team of five people'],
        },
      ],
      languages: [{ name: 'English', level: 'C1' }],
    },
  }

  it('after the facts-form Submit focus moves to the progress heading', async () => {
    // The own submit counts for 1 s of real time; a loaded machine can spend that on one render.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    onTestFinished(() => clock.mockRestore())
    setData(makeResponse(complete))
    // The server answers busy; the mocked query serves the same state on the next render.
    submitMock.mockImplementation(() => {
      const busy = makeResponse({
        ...complete,
        verificationStatus: 'QUEUED',
        verificationBusy: true,
      })
      setData(busy)
      return Promise.resolve(busy)
    })
    render(tab())
    // Keyboard (or a Chrome mouse click) leaves focus on Submit: the lock-line handoff must not win.
    screen.getByTestId('resume-facts-submit').focus()
    fireEvent.click(screen.getByTestId('resume-facts-submit'))
    const heading = await screen.findByRole('heading', { name: 'У черзі на перевірку' })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(submitMock).toHaveBeenCalledTimes(1)
  })

  it('a non-busy Submit answer moves no focus, even when a run starts soon after', async () => {
    setData(makeResponse(complete))
    submitMock.mockImplementation(() => Promise.resolve(makeResponse(complete)))
    const view = render(tab())
    const submitButton = screen.getByTestId('resume-facts-submit')
    submitButton.focus()
    fireEvent.click(submitButton)
    await waitFor(() => expect(submitMock).toHaveBeenCalledTimes(1))
    await act(async () => {})
    expect(submitButton).toHaveFocus()
    // Within the focus TTL another run starts: its heading must not take focus.
    setData(makeResponse({ ...complete, verificationStatus: 'QUEUED', verificationBusy: true }))
    view.rerender(tab())
    const heading = await screen.findByRole('heading', { name: 'У черзі на перевірку' })
    // Submit held focus and unmounted: focus lands on the lock line, never on the heading.
    await waitFor(() => expect(screen.getByTestId('resume-verification-busy-lock')).toHaveFocus())
    expect(heading).not.toHaveFocus()
  })

  it('a run started elsewhere moves focus from the unmounted Submit to the lock line', async () => {
    setData(makeResponse(complete))
    const view = render(tab())
    screen.getByTestId('resume-facts-submit').focus()
    // No local submit: a refetch brings another actor's run.
    setData(makeResponse({ ...complete, verificationStatus: 'QUEUED', verificationBusy: true }))
    view.rerender(tab())
    const lock = await screen.findByTestId('resume-verification-busy-lock')
    await waitFor(() => expect(lock).toHaveFocus())
    expect(document.body).not.toHaveFocus()
    expect(screen.getByRole('heading', { name: 'У черзі на перевірку' })).not.toHaveFocus()
  })

  it('a run started elsewhere moves focus from a disabled facts field to the lock line', async () => {
    setData(makeResponse(complete))
    const view = render(tab())
    const headline = screen.getByLabelText('Цільова посада')
    headline.focus()
    expect(headline).toHaveFocus()
    // No local submit: the refetch disables the fieldset under the focused field.
    setData(makeResponse({ ...complete, verificationStatus: 'QUEUED', verificationBusy: true }))
    view.rerender(tab())
    const lock = await screen.findByTestId('resume-verification-busy-lock')
    await waitFor(() => expect(lock).toHaveFocus())
  })

  it('a template re-check started elsewhere moves focus from the unmounted panel to its status line', async () => {
    const verified = {
      ...complete,
      verificationStatus: 'VERIFIED' as const,
      verifiedVersion: 1,
      recheckNeededAt: '2026-11-15T10:00:00.000Z',
    }
    setData(makeResponse(verified))
    const view = render(tab())
    screen.getByTestId('resume-facts-submit').focus()
    // VERIFIED + busy is a template run: there is no lock line, the status line takes focus.
    setData(makeResponse({ ...verified, verificationBusy: true }))
    view.rerender(tab())
    const status = await screen.findByTestId('resume-verification-template-run')
    await waitFor(() => expect(status).toHaveFocus())
    expect(document.body).not.toHaveFocus()
  })
})

describe('ResumeTab — a viewer without write access', () => {
  it('sees the resume text read-only and no facts form', () => {
    setData(makeResponse(FILLED.resume as SeniorResumeDto, false))
    render(tab())
    expect(screen.getByTestId('resume-summary-view')).toHaveTextContent('Senior developer')
    expect(screen.queryByTestId('resume-facts-form')).not.toBeInTheDocument()
    for (const [id, title] of [
      ['summary', 'Про себе'],
      ['skills', 'Навички'],
      ['experience', 'Досвід роботи'],
      ['education', 'Освіта'],
      ['languages', 'Мови'],
      ['links', 'Посилання'],
    ] as const) {
      expect(
        within(screen.getByTestId(`resume-section-${id}`)).getByText(title),
      ).toBeInTheDocument()
    }
  })

  // [owner 2026-11-14] A SENIOR only views their resume: the API answers canEdit=false to them.
  it('a SENIOR viewer gets the PDF, the status and the facts, and not one write control', () => {
    const staged: SeniorResumeDto['staged'] = {
      runId: '22222222-2222-4222-8222-222222222222',
      content: (FILLED.resume as SeniorResumeDto).content,
      layout: DEFAULT_RESUME_LAYOUT,
      templateName: 'classic',
      pdfAvailable: true,
      editedPaths: [],
    }
    setData(
      makeResponse(
        {
          ...(FILLED.resume as SeniorResumeDto),
          verificationStatus: 'AWAITING_CONFIRM',
          staged,
          hasSourceFile: true,
        },
        false,
      ),
    )
    render(tab())
    const tabEl = screen.getByTestId('resume-tab')
    expect(screen.getByTestId('resume-pdf-preview')).toBeInTheDocument()
    expect(screen.getByTestId('resume-verification-badge')).toBeInTheDocument()
    expect(screen.getByTestId('resume-summary-view')).toHaveTextContent('Senior developer')
    for (const id of [
      'resume-delete',
      'resume-intake',
      'resume-verification-panel',
      'resume-confirm-step',
      'resume-facts-form',
      'resume-layout-panel',
      'resume-template-picker',
    ]) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument()
    }
    for (const role of ['button', 'textbox', 'checkbox', 'radio', 'switch'] as const) {
      expect(within(tabEl).queryAllByRole(role)).toEqual([])
    }
  })

  it('an empty resume reads as not filled in yet', () => {
    setData(makeResponse({}, false))
    render(tab())
    expect(screen.getByTestId('resume-empty-readonly')).toBeInTheDocument()
  })
})

describe('ResumeTab — AC7 untrusted content rendering', () => {
  const INJECTED_MARKUP = '<img src=x onerror=alert(1)>'

  it('renders markup from a resume as literal text, never as HTML', () => {
    setData(makeResponse({ content: { ...EMPTY_RESUME_CONTENT, summary: INJECTED_MARKUP } }, false))
    render(tab())
    const view = screen.getByTestId('resume-summary-view')
    expect(view).toHaveTextContent(INJECTED_MARKUP)
    // `hidden: true`: an injected `<img>` may carry aria-hidden and still run its onerror.
    expect(within(view).queryByRole('img', { hidden: true })).toBeNull()
  })

  /** The absence check above has teeth: the same query DOES find a real `<img>`. */
  it('the "no <img> was created" check is not vacuous — the query finds a real one', () => {
    render(
      <div data-testid="xss-control">
        <img src="x" />
      </div>,
    )
    const control = screen.getByTestId('xss-control')
    expect(within(control).getByRole('img', { hidden: true })).toBeInTheDocument()
  })

  it('refuses to make a javascript: link clickable — it degrades to plain text', () => {
    setData(
      makeResponse(
        {
          content: {
            ...EMPTY_RESUME_CONTENT,
            links: [
              { label: 'Bad', url: 'javascript:alert(1)' },
              { label: 'Good', url: 'https://example.com' },
            ],
          },
        },
        false,
      ),
    )
    render(tab())
    const list = screen.getByTestId('resume-links-view')
    const anchors = within(list).getAllByRole('link')
    expect(anchors).toHaveLength(1)
    expect(anchors[0]).toHaveAttribute('href', 'https://example.com')
    expect(list).toHaveTextContent('Bad')
  })
})

describe('ResumeTab — downloads', () => {
  it('offers the PDF as a plain link (no post-await window.open, which mobile blocks)', () => {
    setData(FILLED)
    render(tab())
    const link = screen.getByTestId('resume-download-pdf')
    expect(link.tagName).toBe('A')
    expect(link).toHaveAttribute('href', '/api/users/senior-1/resume/pdf')
  })

  it('does not offer a PDF of an empty resume', () => {
    setData(makeResponse({ content: EMPTY_RESUME_CONTENT, status: 'FAILED' }))
    render(tab())
    expect(screen.queryByTestId('resume-download-pdf')).not.toBeInTheDocument()
  })

  it('shows the version and the last editor', () => {
    setData(
      makeResponse({
        ...(FILLED.resume as SeniorResumeDto),
        version: 7,
        updatedByName: 'HR Ivanova',
      }),
    )
    render(tab())
    expect(screen.getByTestId('resume-tab')).toHaveTextContent('Версія 7')
    expect(screen.getByTestId('resume-tab')).toHaveTextContent('HR Ivanova')
  })
})

/**
 * Erasure of personal data. Irreversible, and it takes the stored original with
 * it, so it must ask first and say exactly what disappears.
 */
describe('ResumeTab — deleting the resume', () => {
  it('asks before erasing anything', () => {
    setData(FILLED)
    render(tab())
    fireEvent.click(screen.getByTestId('resume-delete'))
    expect(screen.getByTestId('resume-delete-confirm-dialog')).toBeInTheDocument()
    expect(deleteMock).not.toHaveBeenCalled()
  })

  it('a second press of the double one that asked erases nothing', () => {
    pace.ms = 500
    onTestFinished(() => {
      pace.ms = -Infinity
    })
    setData(FILLED)
    render(tab())
    fireEvent.click(screen.getByTestId('resume-delete'))
    fireEvent.click(screen.getByTestId('resume-delete-confirm'))
    expect(deleteMock).not.toHaveBeenCalled()
    expect(screen.getByTestId('resume-delete-confirm-dialog')).toBeInTheDocument()
  })

  it('names the stored file that is about to go with it', () => {
    setData(
      makeResponse({
        ...(FILLED.resume as SeniorResumeDto),
        hasSourceFile: true,
        sourceFileName: 'resume-ivanova.pdf',
      }),
    )
    render(tab())
    fireEvent.click(screen.getByTestId('resume-delete'))
    expect(screen.getByTestId('resume-delete-confirm-dialog')).toHaveTextContent(
      'resume-ivanova.pdf',
    )
  })

  it('erases once confirmed', () => {
    setData(FILLED)
    render(tab())
    fireEvent.click(screen.getByTestId('resume-delete'))
    fireEvent.click(screen.getByTestId('resume-delete-confirm'))
    expect(deleteMock).toHaveBeenCalledTimes(1)
  })

  it('erases nothing when the dialog is dismissed', () => {
    setData(FILLED)
    render(tab())
    fireEvent.click(screen.getByTestId('resume-delete'))
    fireEvent.click(screen.getByTestId('resume-delete-cancel'))
    expect(deleteMock).not.toHaveBeenCalled()
  })

  it('is not offered before a resume exists', () => {
    render(tab())
    expect(screen.queryByTestId('resume-delete')).not.toBeInTheDocument()
  })

  it('is reachable when a file is stored but nothing was extracted', () => {
    setData(makeResponse({ hasSourceFile: true, sourceFileName: 'resume.pdf' }))
    render(tab())
    fireEvent.click(screen.getByTestId('resume-delete'))
    fireEvent.click(screen.getByTestId('resume-delete-confirm'))
    expect(deleteMock).toHaveBeenCalledTimes(1)
  })

  it('the confirm button reads "Видалити" while idle', () => {
    setData(FILLED)
    render(tab())
    fireEvent.click(screen.getByTestId('resume-delete'))
    expect(screen.getByTestId('resume-delete-confirm')).toHaveTextContent('Видалити')
    expect(screen.getByTestId('resume-delete-confirm')).not.toHaveTextContent('Видаляємо')
    expect(screen.getByTestId('resume-delete-confirm')).not.toHaveAttribute('aria-disabled')
    expect(screen.getByTestId('resume-delete-confirm')).not.toHaveAttribute('aria-busy')
  })

  it('the confirm button keeps its label while pending, says it waits and sends no second one', () => {
    setData(FILLED)
    state.deleteIsPending = true
    render(tab())
    fireEvent.click(screen.getByTestId('resume-delete'))
    expect(screen.getByTestId('resume-delete-confirm')).toHaveTextContent(/^Видалити$/)
    const confirm = screen.getByTestId('resume-delete-confirm')
    expect(confirm).toHaveAttribute('aria-disabled', 'true')
    expect(confirm).toHaveAttribute('aria-busy', 'true')
    expect(confirm).toBeEnabled()
    fireEvent.click(confirm)
    expect(deleteMock).not.toHaveBeenCalled()
    expect(screen.getByTestId('resume-delete-confirm-dialog')).toBeInTheDocument()
  })
})

describe('ResumeTab — a failed refetch and a dirty Retry (FR-W-1, FR-W-2)', () => {
  it('a failed background refetch with cached data keeps the form and its draft', () => {
    setData(FILLED)
    const { rerender } = render(tab())
    fireEvent.change(screen.getByLabelText('Цільова посада'), { target: { value: 'Changed' } })
    state.isError = true
    rerender(tab())
    expect(screen.getByTestId('resume-facts-form')).toBeInTheDocument()
    expect(screen.getByLabelText('Цільова посада')).toHaveValue('Changed')
  })

  it('an error with no data still shows the error line', () => {
    state.resumeData = undefined
    state.isError = true
    render(tab())
    expect(screen.getByText('Не вдалося відкрити резюме. Оновіть сторінку.')).toBeInTheDocument()
  })

  it('Retry on FAILED waits while the facts have unsaved changes, so stale facts are never submitted', () => {
    setData(
      makeResponse({
        facts: { ...EMPTY_RESUME_FACTS, headline: 'Backend Engineer' },
        verificationStatus: 'FAILED',
        verificationErrorCode: 'RENDER_FAILED',
      }),
    )
    render(tab())
    expect(screen.getByTestId('resume-verification-retry')).toBeEnabled()
    fireEvent.change(screen.getByLabelText('Цільова посада'), { target: { value: 'Changed' } })
    const retry = screen.getByTestId('resume-verification-retry')
    expect(retry).toBeDisabled()
    fireEvent.click(retry)
    expect(submitMock).not.toHaveBeenCalled()
  })
})

describe('ResumeTab — the header panel', () => {
  const stagedResult = {
    runId: '22222222-2222-4222-8222-222222222222',
    content: EMPTY_RESUME_CONTENT,
    layout: DEFAULT_RESUME_LAYOUT,
    templateName: 'classic' as const,
    pdfAvailable: true,
    editedPaths: [],
  }

  it('HR sees it prefilled from the profile, and a save sends the overrides', () => {
    setData(makeResponse())
    render(tab())
    const name = screen.getByTestId('resume-header-displayName') as HTMLInputElement
    expect(name.value).toBe('Jane Doe')
    expect(screen.queryByTestId('resume-header-discards-staged')).toBeNull()
    fireEvent.change(name, { target: { value: 'Jana Doe' } })
    fireEvent.click(screen.getByTestId('resume-header-save'))
    expect(saveHeaderMock).toHaveBeenCalledWith({
      displayName: 'Jana Doe',
      email: null,
      phone: null,
      telegram: null,
    })
  })

  it('a viewer without write access sees no header panel', () => {
    setData(makeResponse({}, false))
    render(tab())
    expect(screen.queryByTestId('resume-header-panel')).toBeNull()
  })

  it('no resume yet, no header panel', () => {
    setData({ resume: null, canEdit: true, canConfirm: false })
    render(tab())
    expect(screen.queryByTestId('resume-header-panel')).toBeNull()
  })

  it('a staged result shows the discard warning', () => {
    setData(makeResponse({ verificationStatus: 'AWAITING_CONFIRM', staged: stagedResult }))
    render(tab())
    expect(screen.getByTestId('resume-header-discards-staged')).toBeInTheDocument()
  })

  it('a new server header remounts the panel with it', () => {
    setData(makeResponse())
    const { rerender } = render(tab())
    setData(
      makeResponse({
        header: { displayName: 'Server Name', email: null, phone: null, telegram: null },
      }),
    )
    rerender(tab())
    expect((screen.getByTestId('resume-header-displayName') as HTMLInputElement).value).toBe(
      'Server Name',
    )
  })
})
