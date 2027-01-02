/**
 * task-project-status-filter-ui. `ProjectApprovalActions` is the ONE place
 * `POST /projects/:id/approve` and `/reject` are called from — mounted both
 * on `ProjectRow` (card) and `PendingProjectApprovalsPanel` (dashboard
 * widget). These tests exercise the component directly, with the two
 * mutation hooks mocked so no real HTTP happens — `isAlreadyRespondedError`
 * is kept REAL (partial mock) since its 409-only branching (SR-M-4, PR #646
 * fix-round 1 — narrowed from 409/404) is exactly what AC3's "stale item
 * disappears instead of erroring" behaviour depends on. `sonner`'s `toast`
 * is mocked to assert the SR-M-4 "404 is now a real, toasted error" fix.
 *
 * task-i18n-stage3c-pr3 (Task 3, Step 6): every visible/aria/toast string
 * now resolves through the REAL compiled catalog (`loadCatalog`, SPEC-H-1)
 * — `beforeEach` activates `uk` so every existing assertion below still
 * pins the ACTUAL rendered text, just translated.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { getUserFacingErrorMessage } from '@/lib/axios-utils'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { ProjectApprovalActions } from '../ProjectApprovalActions'

const mockApprove = vi.fn()
const mockReject = vi.fn()
const mockToastError = vi.fn()
const mockToastSuccess = vi.fn()
const mockToastWarning = vi.fn()
let approveState: { isPending: boolean; isError: boolean; error: unknown } = {
  isPending: false,
  isError: false,
  error: null,
}
let rejectState: { isPending: boolean; isError: boolean; error: unknown } = {
  isPending: false,
  isError: false,
  error: null,
}

interface Callbacks {
  onSuccess: (data: never) => void
  onError: (error: unknown) => void
  onSettled?: () => void
}
function inTurn(hook: Callbacks, press: Callbacks): Callbacks {
  return {
    onSuccess: (data) => {
      hook.onSuccess(data)
      press.onSuccess(data)
    },
    onError: (error) => {
      hook.onError(error)
      press.onError(error)
    },
    onSettled: press.onSettled!,
  }
}

vi.mock('@/hooks/use-project-approvals', async (orig) => {
  const real = await orig<typeof import('@/hooks/use-project-approvals')>()
  return {
    ...real,
    // The hooks say the answer first, then the callbacks of the press run.
    useApproveProjectDraft: (companyName: string) => ({
      mutate: (id: string, press: Callbacks) =>
        mockApprove(id, inTurn(real.approveAnswer(companyName), press)),
      ...approveState,
    }),
    useRejectProjectDraft: () => ({
      mutate: (vars: unknown, press: Callbacks) =>
        mockReject(vars, inTurn(real.rejectAnswer, press)),
      ...rejectState,
    }),
  }
})

vi.mock('sonner', () => ({
  toast: {
    error: (msg: string) => mockToastError(msg),
    success: (msg: string) => mockToastSuccess(msg),
    warning: (msg: string) => mockToastWarning(msg),
  },
}))

const PROJECT_ID = '00000000-0000-0000-0000-0000000000a1'

function conflictError(code = 'APPROVAL_ALREADY_DECIDED') {
  return Object.assign(new Error('Conflict'), {
    isAxiosError: true,
    response: { status: 409, data: { statusCode: 409, code, message: 'conflict' } },
  })
}

/**
 * SR-M-4 (PR #646 fix-round 1): a 404 is now a real error, never "already
 * responded". Body shape matches what `ApprovalsService.assertRespondable`
 * actually sends (Nest's default exception-filter JSON:
 * `{ statusCode, message, error }`) — realistic enough that
 * `getUserFacingErrorMessage` takes the SAME code path (`extractBackendMessage`
 * priority 2) a real 404 from this endpoint would.
 */
function notFoundError() {
  return Object.assign(new Error('Not Found'), {
    isAxiosError: true,
    response: {
      status: 404,
      data: { statusCode: 404, message: 'Согласование не найдено или уже погашено' },
    },
  })
}

function refusedError() {
  return Object.assign(new Error('Не удалось загрузить проекты'), {
    isAxiosError: true,
    response: { status: 403 },
  })
}

beforeEach(async () => {
  mockApprove.mockReset()
  mockReject.mockReset()
  mockToastError.mockReset()
  mockToastSuccess.mockReset()
  mockToastWarning.mockReset()
  approveState = { isPending: false, isError: false, error: null }
  rejectState = { isPending: false, isError: false, error: null }
  await loadCatalog('uk')
})

describe('ProjectApprovalActions — Confirm', () => {
  it('renders both actions with project-scoped testids and their at-rest (not pending) labels', () => {
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    const approve = screen.getByTestId(`project-approval-approve-${PROJECT_ID}`)
    const reject = screen.getByTestId(`project-approval-reject-${PROJECT_ID}`)
    expect(approve).toBeInTheDocument()
    expect(approve).toHaveTextContent('Підтвердити')
    expect(reject).toBeInTheDocument()
    expect(reject).toHaveTextContent('Відхилити')
  })

  it('mutation-gate (ProjectApprovalActions.tsx:179/183): the error paragraph is ABSENT in the normal, at-rest state — approveError/rejectError must actually gate on isError, not render unconditionally', () => {
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })

    // Both `approve.isError && !isAlreadyRespondedError(approve.error)` (and
    // the reject-side twin) collapse to the SAME wrong value — true — under
    // either a forced-true condition or a `&&`→`||` swap, because with
    // `error: null` (this file's own beforeEach default)
    // `isAlreadyRespondedError(null)` is false, so `!false` is already true
    // on its own; only the `isError` operand tells the two states apart.
    // This is the one assertion that distinguishes "correctly gated" from
    // "always shows a fallback error nobody asked for".
    expect(screen.queryByText(getUserFacingErrorMessage(null))).not.toBeInTheDocument()
  })

  it('clicking Confirm calls approve.mutate with the project id', async () => {
    const user = userEvent.setup()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })

    await user.click(screen.getByTestId(`project-approval-approve-${PROJECT_ID}`))

    expect(mockApprove).toHaveBeenCalledTimes(1)
    expect(mockApprove.mock.calls[0]?.[0]).toBe(PROJECT_ID)
  })

  describe('one decision from the press until it is settled', () => {
    const at = (what: 'approve' | 'reject') =>
      screen.getByTestId(`project-approval-${what}-${PROJECT_ID}`)
    const settle = (mutate: typeof mockApprove) =>
      act(() => (mutate.mock.lastCall![1] as { onSettled: () => void }).onSettled())
    async function openForm() {
      await userEvent.click(at('reject'))
      await userEvent.type(screen.getByRole('textbox'), 'Не той проєкт')
      return screen.getByTestId('project-approval-reject-submit')
    }
    beforeEach(() => {
      render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
        wrapper: I18nTestProvider,
      })
    })

    it('two presses of Confirm before the next render send one request', () => {
      act(() => {
        at('approve').click()
        at('approve').click()
      })
      expect(mockApprove).toHaveBeenCalledTimes(1)
      settle(mockApprove)
      act(() => at('approve').click())
      expect(mockApprove).toHaveBeenCalledTimes(2)
    })

    it('two presses of the reject submit send one request', async () => {
      const submit = await openForm()
      act(() => {
        submit.click()
        submit.click()
      })
      expect(mockReject).toHaveBeenCalledTimes(1)
      settle(mockReject)
      act(() => submit.click())
      expect(mockReject).toHaveBeenCalledTimes(2)
    })

    it('a sent Confirm refuses the reject submit, and a sent reject refuses Confirm', async () => {
      const approve = at('approve')
      const submit = await openForm()
      act(() => {
        approve.click()
        submit.click()
      })
      expect(mockApprove).toHaveBeenCalledTimes(1)
      expect(mockReject).not.toHaveBeenCalled()
      settle(mockApprove)
      act(() => {
        submit.click()
        approve.click()
      })
      expect(mockReject).toHaveBeenCalledTimes(1)
      expect(mockApprove).toHaveBeenCalledTimes(1)
    })

    it('a press of Reject right after Confirm opens no form', () => {
      act(() => {
        at('approve').click()
        at('reject').click()
      })
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  it('an "already responded" 409 leaves no error text beside the buttons', () => {
    const error = conflictError()
    approveState = { isPending: false, isError: true, error }
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    expect(screen.queryByText(getUserFacingErrorMessage(error))).not.toBeInTheDocument()
  })

  it.each(['approve', 'reject'])('a sent %s holds both buttons, and they say so', (what) => {
    const pending = { isPending: true, isError: false, error: null }
    if (what === 'approve') approveState = pending
    else rejectState = pending
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    for (const button of ['approve', 'reject'])
      expect(screen.getByTestId(`project-approval-${button}-${PROJECT_ID}`)).toHaveAttribute(
        'aria-disabled',
        'true',
      )
  })

  it('COPY-H-2 (PR #646 fix-round 2): a successful approve that flips the project to ACTIVE calls onActed AND toasts the "confirmed" message', async () => {
    const user = userEvent.setup()
    const onActed = vi.fn()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" onActed={onActed} />, {
      wrapper: I18nTestProvider,
    })

    await user.click(screen.getByTestId(`project-approval-approve-${PROJECT_ID}`))
    const opts = mockApprove.mock.calls[0]?.[1] as {
      onSuccess: (project: { status: string }) => void
    }
    act(() => opts.onSuccess({ status: 'ACTIVE' }))

    expect(onActed).toHaveBeenCalledTimes(1)
    expect(mockToastSuccess).toHaveBeenCalledWith('Проєкт «Acme» підтверджено')
  })

  it('COPY-M-8 (PR #646 fix-round 3): a successful approve that leaves the project DRAFT with dropApprovalPending=true names the drop specifically ("Чекаємо дропа"), not a generic "the other side"', async () => {
    const user = userEvent.setup()
    const onActed = vi.fn()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" onActed={onActed} />, {
      wrapper: I18nTestProvider,
    })

    await user.click(screen.getByTestId(`project-approval-approve-${PROJECT_ID}`))
    const opts = mockApprove.mock.calls[0]?.[1] as {
      onSuccess: (project: { status: string; dropApprovalPending?: boolean }) => void
    }
    act(() => opts.onSuccess({ status: 'DRAFT', dropApprovalPending: true }))

    expect(onActed).toHaveBeenCalledTimes(1)
    expect(mockToastSuccess).toHaveBeenCalledWith('Ви підтвердили. Чекаємо дропа')
  })

  it("COPY-M-8 (PR #646 fix-round 3): the same DRAFT outcome with dropApprovalPending falsy (senior still pending, or a 2-party-less project) names the senior instead — the ternary's OTHER branch, not a shared fallback string", async () => {
    const user = userEvent.setup()
    const onActed = vi.fn()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" onActed={onActed} />, {
      wrapper: I18nTestProvider,
    })

    await user.click(screen.getByTestId(`project-approval-approve-${PROJECT_ID}`))
    const opts = mockApprove.mock.calls[0]?.[1] as {
      onSuccess: (project: { status: string; dropApprovalPending?: boolean }) => void
    }
    act(() => opts.onSuccess({ status: 'DRAFT' }))

    expect(onActed).toHaveBeenCalledTimes(1)
    expect(mockToastSuccess).toHaveBeenCalledWith('Ви підтвердили. Чекаємо сеньйора')
  })

  it('an "already responded" 409 on approve calls onActed too — no error surfaced, no toast', async () => {
    const user = userEvent.setup()
    const onActed = vi.fn()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" onActed={onActed} />, {
      wrapper: I18nTestProvider,
    })

    await user.click(screen.getByTestId(`project-approval-approve-${PROJECT_ID}`))
    const opts = mockApprove.mock.calls[0]?.[1] as { onError: (e: unknown) => void }
    act(() => opts.onError(conflictError()))

    expect(onActed).toHaveBeenCalledTimes(1)
    expect(mockToastError).not.toHaveBeenCalled()
  })

  it('any other 409 on approve shows its own message and does not call onActed', async () => {
    const user = userEvent.setup()
    const onActed = vi.fn()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" onActed={onActed} />, {
      wrapper: I18nTestProvider,
    })

    await user.click(screen.getByTestId(`project-approval-approve-${PROJECT_ID}`))
    const opts = mockApprove.mock.calls[0]?.[1] as { onError: (e: unknown) => void }
    act(() => opts.onError(conflictError('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING')))

    expect(mockToastError.mock.calls).toEqual([
      ['Запис змінився, поки ви з ним працювали — оновіть сторінку та спробуйте ще раз'],
    ])
    expect(onActed).not.toHaveBeenCalled()
  })

  it('SR-M-4 (PR #646 fix-round 1): a 404 on approve does NOT call onActed — it is a real error, not "already responded" (used to be treated the same as 409)', async () => {
    const user = userEvent.setup()
    const onActed = vi.fn()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" onActed={onActed} />, {
      wrapper: I18nTestProvider,
    })

    await user.click(screen.getByTestId(`project-approval-approve-${PROJECT_ID}`))
    const opts = mockApprove.mock.calls[0]?.[1] as { onError: (e: unknown) => void }
    act(() => opts.onError(notFoundError()))

    expect(onActed).not.toHaveBeenCalled()
  })

  it('SR-M-4: a 404 on approve calls toast.error with the user-facing message — the element no longer just silently vanishes', async () => {
    const user = userEvent.setup()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })

    await user.click(screen.getByTestId(`project-approval-approve-${PROJECT_ID}`))
    const opts = mockApprove.mock.calls[0]?.[1] as { onError: (e: unknown) => void }
    act(() => opts.onError(notFoundError()))

    expect(mockToastError).toHaveBeenCalledTimes(1)
    // COPY-H-1 (PR #646 fix-round 2): the toast shows the OWN mapped
    // string, never the backend's raw "Согласование ... погашено" text
    // (fixture's own message, asserted separately below where it matters).
    expect(mockToastError.mock.calls[0]?.[0]).toBe(
      'Підтвердження недоступне: воно застаріло або адресоване не вам. Оновіть сторінку.',
    )
  })

  it('a real approve error renders the message from the mutation state, INSIDE a <p> (not as a bare text node — the `&&` must stay `&&`, not `||`)', () => {
    approveState = { isPending: false, isError: true, error: refusedError() }
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })

    // COPY-H-1 (PR #646 fix-round 2): `friendlyErrorMessage` routes anything
    // that isn't a 404 through `getUserFacingErrorMessage`, same as the
    // toast below — `refusedError()`'s hand-set `.message` string is never
    // read (that function derives the text from `response.status`/`data`,
    // never from `.message`; see its own doc for why). The assertion computes
    // the SAME real function's output rather than hardcoding its result, so
    // it can't silently drift from what the component actually calls.
    const text = screen.getByText(getUserFacingErrorMessage(refusedError()))
    expect(text.tagName).toBe('P')
    expect(text.className).toContain('text-destructive')
  })

  it('a server that failed may have saved the decision: that is said, not "it did not work"', async () => {
    const user = userEvent.setup()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId(`project-approval-approve-${PROJECT_ID}`))
    act(() =>
      mockApprove.mock.calls[0]![1].onError(
        Object.assign(new Error('boom'), { isAxiosError: true, response: { status: 502 } }),
      ),
    )
    expect(mockToastWarning).toHaveBeenCalledTimes(1)
    expect(mockToastError).not.toHaveBeenCalled()
  })

  it('a NON-"already responded" approve error does NOT call onActed — only a real resolution does', async () => {
    const user = userEvent.setup()
    const onActed = vi.fn()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" onActed={onActed} />, {
      wrapper: I18nTestProvider,
    })

    await user.click(screen.getByTestId(`project-approval-approve-${PROJECT_ID}`))
    const opts = mockApprove.mock.calls[0]?.[1] as { onError: (e: unknown) => void }
    act(() => opts.onError(refusedError()))

    expect(onActed).not.toHaveBeenCalled()
  })

  it('onSuccess/onError never crash when onActed is omitted (it is an optional prop, not a required one)', async () => {
    const user = userEvent.setup()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })

    await user.click(screen.getByTestId(`project-approval-approve-${PROJECT_ID}`))
    const opts = mockApprove.mock.calls[0]?.[1] as {
      onSuccess: (project: { status: string }) => void
      onError: (e: unknown) => void
    }
    // COPY-H-2: onSuccess now reads `project.status` off its argument (see
    // the two dedicated tests above) — a REAL mutate call always supplies a
    // project, so this "never crashes without onActed" check exercises the
    // rest of the handler (the onActed?.() optional-call itself), not a
    // shape no real caller could produce.
    expect(() => act(() => opts.onSuccess({ status: 'ACTIVE' }))).not.toThrow()
    expect(() => act(() => opts.onError(conflictError()))).not.toThrow()
  })

  it('approve.isPending holds the Confirm button and keeps its words', () => {
    approveState = { isPending: true, isError: false, error: null }
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    const button = screen.getByTestId(`project-approval-approve-${PROJECT_ID}`)
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toBeEnabled()
    expect(button).toHaveTextContent(/^Підтвердити$/)
  })

  /**
   * COPY-L-10 (PR #646 fix-round 6, optional — copy review). The icon-only
   * (compact, `lg:`) band had NO in-flight visual cue besides
   * `disabled:opacity-50` — easy to miss. Reading the rendered `<svg>`'s own
   * `class` is the only way to distinguish "spinning" from "static" here:
   * both `Check` and `Loader2` are plain lucide-react `<svg>` elements with
   * no other DOM signal (no `data-testid`, no distinguishing role).
   */
  it('COPY-L-10 (PR #646 fix-round 6, optional): the Confirm icon spins while pending, same pattern as the reveal-password icon button', () => {
    approveState = { isPending: true, isError: false, error: null }
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    expect(screen.getByTestId(`project-approval-approve-${PROJECT_ID}-spinner`)).toBeInTheDocument()
  })

  it('COPY-L-10: the Confirm icon does NOT spin at rest (static Check icon)', () => {
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    expect(
      screen.queryByTestId(`project-approval-approve-${PROJECT_ID}-spinner`),
    ).not.toBeInTheDocument()
  })

  it('UX-H-2 (PR #646 fix-round 1): both buttons are 44px high, less only for a mouse on a wide page', () => {
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    for (const name of ['approve', 'reject'])
      expect(screen.getByTestId(`project-approval-${name}-${PROJECT_ID}`)).toHaveClass(
        'h-11',
        'lg:pointer-fine:h-9',
      )
  })

  it('the actions container sits at z-[2] — the stretched-link escape ProjectRow relies on', () => {
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    expect(screen.getByTestId(`project-approval-actions-${PROJECT_ID}`).className).toContain(
      'z-[2]',
    )
  })

  it("clicking Confirm stops propagation — a wrapping click handler (ProjectRow's stretched-link row) never fires", async () => {
    const user = userEvent.setup()
    const wrapperClick = vi.fn()
    render(
      <div onClick={wrapperClick}>
        <ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />
      </div>,
      { wrapper: I18nTestProvider },
    )

    await user.click(screen.getByTestId(`project-approval-approve-${PROJECT_ID}`))
    expect(wrapperClick).not.toHaveBeenCalled()
  })

  it('clicking Відхилити (opening the dialog) also stops propagation', async () => {
    const user = userEvent.setup()
    const wrapperClick = vi.fn()
    render(
      <div onClick={wrapperClick}>
        <ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />
      </div>,
      { wrapper: I18nTestProvider },
    )

    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    expect(wrapperClick).not.toHaveBeenCalled()
  })
})

describe('ProjectApprovalActions — Reject (AC4: reason required before send)', () => {
  it('opens a dialog naming the company on click', async () => {
    const user = userEvent.setup()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme Corp" />, {
      wrapper: I18nTestProvider,
    })

    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))

    expect(await screen.findByText('Відхилити проєкт «Acme Corp»')).toBeInTheDocument()
  })

  it('mutation-gate (ProjectApprovalActions.tsx:183): with the dialog open and no error, the error paragraph is ABSENT — rejectError must actually gate on isError, not render unconditionally', async () => {
    const user = userEvent.setup()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    await screen.findByText('Відхилити проєкт «Acme»')

    expect(screen.queryByText(getUserFacingErrorMessage(null))).not.toBeInTheDocument()
  })

  it("SR-L-2 (PR #646 fix-round 1): the reason field has maxLength=500, matching the schema's own .max(500) — caught at the field, not only as a post-send 400", async () => {
    const user = userEvent.setup()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))

    const textarea = await screen.findByTestId('project-approval-reject-reason')
    expect(textarea).toHaveAttribute('maxLength', '500')
  })

  it('UX-M-1 (PR #646 fix-round 3): the {n}/500 counter is wired to the Textarea via aria-describedby, and announces itself via aria-live="polite" — a screen-reader user gets the remaining-room signal both while focused on the field and ambiently', async () => {
    const user = userEvent.setup()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))

    const textarea = await screen.findByTestId('project-approval-reject-reason')
    expect(textarea).toHaveAttribute('aria-describedby', 'project-approval-reject-reason-counter')

    const counter = screen.getByText('0/500')
    expect(counter).toHaveAttribute('id', 'project-approval-reject-reason-counter')
    expect(counter).toHaveAttribute('aria-live', 'polite')
  })

  it('CR-bm-1 (PR #646 fix-round 4): the "Причина відмови" Label is actually linked to the Textarea — it carried an id nobody referenced (no htmlFor/aria-labelledby) since fix-round 1, a Label in visual proximity only; getByLabelText only resolves through a REAL association, not just matching text near the field', async () => {
    const user = userEvent.setup()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))

    const textarea = await screen.findByTestId('project-approval-reject-reason')
    expect(screen.getByLabelText('Причина відмови, обов’язково')).toBe(textarea)
  })

  it('task-i18n-stage3c-pr3 fix-round A (CI-MUT): the reason field carries an example', async () => {
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await userEvent.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    expect(await screen.findByTestId('project-approval-reject-reason')).toHaveAttribute(
      'placeholder',
      'Наприклад, немає бюджету на Q3',
    )
  })

  it('the title names the whole company, however long: it is what is being refused', async () => {
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await userEvent.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    const title = await screen.findByText('Відхилити проєкт «Acme»')
    expect(title.className).not.toMatch(/clamp|truncate/)
  })

  it('says who reads the reason', async () => {
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await userEvent.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    expect(
      await screen.findByText('Адміністратор побачить причину і зможе запропонувати проєкт знову.'),
    ).toBeInTheDocument()
  })

  it('a press without a reason sends nothing, says what is missing and goes to the field', async () => {
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await userEvent.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    const field = await screen.findByTestId('project-approval-reject-reason')
    const submit = screen.getByTestId('project-approval-reject-submit')
    expect(submit).not.toHaveAttribute('aria-disabled')
    expect(field).not.toHaveAttribute('aria-invalid')
    await userEvent.type(field, '   ')
    await userEvent.click(submit)
    expect(mockReject).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Вкажіть причину відмови.')
    expect(field).toHaveFocus()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field).toHaveAccessibleDescription('3/500 Вкажіть причину відмови.')
    await userEvent.type(field, 'ні')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('submit calls reject.mutate with the TRIMMED reason, never sends on empty (AC4: never a post-send 400)', async () => {
    const user = userEvent.setup()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))

    const textarea = screen.getByTestId('project-approval-reject-reason')
    fireEvent.change(textarea, { target: { value: '  немає бюджету на Q3  ' } })
    await user.click(screen.getByTestId('project-approval-reject-submit'))

    expect(mockReject).toHaveBeenCalledTimes(1)
    expect(mockReject.mock.calls[0]?.[0]).toEqual({
      projectId: PROJECT_ID,
      reason: 'немає бюджету на Q3',
    })
  })

  it('a successful reject closes the dialog, clears the reason (reopening shows an EMPTY textarea, not the old text), and calls onActed', async () => {
    const user = userEvent.setup()
    const onActed = vi.fn()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" onActed={onActed} />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    fireEvent.change(screen.getByTestId('project-approval-reject-reason'), {
      target: { value: 'немає бюджету' },
    })
    await user.click(screen.getByTestId('project-approval-reject-submit'))

    const opts = mockReject.mock.calls[0]?.[1] as {
      onSuccess: () => void
      onSettled: () => void
    }
    act(() => {
      opts.onSuccess()
      opts.onSettled()
    })

    expect(onActed).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Відхилити проєкт «Acme»')).not.toBeInTheDocument()
    // COPY-H-2: reject's onSuccess takes no argument (unlike approve's,
    // which branches on project.status) — there is only one outcome, so one
    // fixed toast, asserted here since this is the main reject-success test.
    expect(mockToastSuccess).toHaveBeenCalledWith(
      'Проєкт відхилено, адміністратор побачить причину',
    )

    // Reopen — the reason field must be blank, not still carrying the old text.
    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    expect(await screen.findByTestId('project-approval-reject-reason')).toHaveValue('')
  })

  it('a successful reject never crashes when onActed is omitted', async () => {
    const user = userEvent.setup()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    fireEvent.change(screen.getByTestId('project-approval-reject-reason'), {
      target: { value: 'немає бюджету' },
    })
    await user.click(screen.getByTestId('project-approval-reject-submit'))

    const opts = mockReject.mock.calls[0]?.[1] as { onSuccess: () => void }
    expect(() => act(() => opts.onSuccess())).not.toThrow()
  })

  it('an "already responded" 409 on reject also closes the dialog, clears the reason, calls onActed, and never toasts', async () => {
    const user = userEvent.setup()
    const onActed = vi.fn()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" onActed={onActed} />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    fireEvent.change(screen.getByTestId('project-approval-reject-reason'), {
      target: { value: 'немає бюджету' },
    })
    await user.click(screen.getByTestId('project-approval-reject-submit'))

    const opts = mockReject.mock.calls[0]?.[1] as {
      onError: (e: unknown) => void
      onSettled: () => void
    }
    act(() => {
      opts.onError(conflictError())
      opts.onSettled()
    })

    expect(onActed).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Відхилити проєкт «Acme»')).not.toBeInTheDocument()
    expect(mockToastError).not.toHaveBeenCalled()

    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    expect(await screen.findByTestId('project-approval-reject-reason')).toHaveValue('')
  })

  it('an "already responded" reject error never crashes when onActed is omitted', async () => {
    const user = userEvent.setup()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    fireEvent.change(screen.getByTestId('project-approval-reject-reason'), {
      target: { value: 'немає бюджету' },
    })
    await user.click(screen.getByTestId('project-approval-reject-submit'))

    const opts = mockReject.mock.calls[0]?.[1] as { onError: (e: unknown) => void }
    expect(() => act(() => opts.onError(conflictError()))).not.toThrow()
  })

  it('SR-M-4 (PR #646 fix-round 1): a 404 on reject keeps the dialog OPEN (unlike 409) and does NOT call onActed — it is a real error now', async () => {
    const user = userEvent.setup()
    const onActed = vi.fn()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" onActed={onActed} />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    fireEvent.change(screen.getByTestId('project-approval-reject-reason'), {
      target: { value: 'немає бюджету' },
    })
    await user.click(screen.getByTestId('project-approval-reject-submit'))

    const opts = mockReject.mock.calls[0]?.[1] as { onError: (e: unknown) => void }
    act(() => opts.onError(notFoundError()))

    expect(onActed).not.toHaveBeenCalled()
    expect(screen.getByText('Відхилити проєкт «Acme»')).toBeInTheDocument()
  })

  it('SR-M-4: a 404 on reject calls toast.error with the user-facing message', async () => {
    const user = userEvent.setup()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    fireEvent.change(screen.getByTestId('project-approval-reject-reason'), {
      target: { value: 'немає бюджету' },
    })
    await user.click(screen.getByTestId('project-approval-reject-submit'))

    const opts = mockReject.mock.calls[0]?.[1] as { onError: (e: unknown) => void }
    act(() => opts.onError(notFoundError()))

    expect(mockToastError).toHaveBeenCalledTimes(1)
    // COPY-H-1 (PR #646 fix-round 2): the toast shows the OWN mapped
    // string, never the backend's raw "Согласование ... погашено" text
    // (fixture's own message, asserted separately below where it matters).
    expect(mockToastError.mock.calls[0]?.[0]).toBe(
      'Підтвердження недоступне: воно застаріло або адресоване не вам. Оновіть сторінку.',
    )
  })

  it('a NON-"already responded" reject error keeps the dialog OPEN, shows the message, and does NOT call onActed', async () => {
    const user = userEvent.setup()
    const onActed = vi.fn()
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" onActed={onActed} />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    fireEvent.change(screen.getByTestId('project-approval-reject-reason'), {
      target: { value: 'немає бюджету' },
    })
    await user.click(screen.getByTestId('project-approval-reject-submit'))

    const opts = mockReject.mock.calls[0]?.[1] as { onError: (e: unknown) => void }
    act(() => opts.onError(refusedError()))

    expect(onActed).not.toHaveBeenCalled()
    // Dialog is still mounted — the title and the reason (untouched) are both there.
    expect(screen.getByText('Відхилити проєкт «Acme»')).toBeInTheDocument()
  })

  it('a pre-set reject error renders the message INSIDE a <p> when the dialog is open', async () => {
    const user = userEvent.setup()
    rejectState = { isPending: false, isError: true, error: refusedError() }
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))

    // COPY-H-1: same reasoning as the approve-side version of this test above.
    const text = await screen.findByText(getUserFacingErrorMessage(refusedError()))
    expect(text.tagName).toBe('P')
    expect(text.className).toContain('text-destructive')
  })

  it('reject.isPending holds the submit button and keeps its words', async () => {
    const view = render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await userEvent.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    rejectState = { isPending: true, isError: false, error: null }
    view.rerender(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />)
    const submit = screen.getByTestId('project-approval-reject-submit')
    expect(submit).toHaveAttribute('aria-disabled', 'true')
    expect(submit).toHaveAttribute('aria-busy', 'true')
    expect(submit).toHaveTextContent(/^Відхилити$/)
    expect(submit).toHaveClass('bg-red-700')
    expect(screen.getByTestId(`project-approval-reject-${PROJECT_ID}-spinner`)).toBeInTheDocument()
  })

  it('Скасувати asks before typed text is lost, and never calls reject.mutate', async () => {
    render(<ProjectApprovalActions projectId={PROJECT_ID} companyName="Acme" />, {
      wrapper: I18nTestProvider,
    })
    await userEvent.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    await userEvent.type(await screen.findByTestId('project-approval-reject-reason'), 'ні')
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    const question = within(await screen.findByTestId('project-approval-reject-discard'))
    await userEvent.click(question.getByRole('button', { name: 'Закрити' }))
    await waitFor(() => expect(screen.queryByTestId('project-approval-reject-reason')).toBeNull())
    expect(mockReject).not.toHaveBeenCalled()
    await userEvent.click(screen.getByTestId(`project-approval-reject-${PROJECT_ID}`))
    expect(await screen.findByTestId('project-approval-reject-reason')).toHaveValue('')
  })
})
