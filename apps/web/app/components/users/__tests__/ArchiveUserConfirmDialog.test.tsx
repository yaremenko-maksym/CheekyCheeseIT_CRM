/**
 * ArchiveUserConfirmDialog (users list page variant) — interaction tests.
 *
 * task-archive-pending-modal (round 2, code-review H2). This file previously
 * had ZERO test coverage — the mutation gate independently confirmed
 * `users/ArchiveConfirmDialog.tsx: 0.00% covered, 106 no-coverage` even
 * though the component is one of the three surfaces this task rewrote
 * (the pending-transactions list, the confirm-by-typing-name mechanic).
 * Brought up to the same level the generic dialog already has via
 * `AdminActionsMenu.unarchive-role.test.tsx`.
 *
 * task-i18n-stage3b (Task 2 / PR2): the per-role impact TEXT this file used
 * to own (`ImpactWarning`'s SENIOR/DROP cascade branch, isPaired gating,
 * "(0 шт.)" fallbacks) moved verbatim into
 * `components/archive/UserArchiveImpact.tsx` — that file's own suite
 * (`archive/__tests__/UserArchiveImpact.test.tsx`) now owns per-role/locale
 * text coverage. What THIS dialog still owns: its own query/mutation
 * wiring, the confirm-by-typing-name mechanic, the pending-mutation dismiss
 * guard (security-review PR #584 round 3), and delegating to
 * `UserArchiveImpact` with the right props.
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  notifyManager,
  onlineManager,
} from '@tanstack/react-query'
import type { UserProfileDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    patch: vi.fn(),
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

const { blocker } = vi.hoisted(() => ({
  blocker: vi.fn((_: { disabled: boolean }): object => ({ status: 'idle' })),
}))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useBlocker: blocker,
}))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import { createQueryClient } from '@/lib/query-client'
import { clearSnackbars } from '@/lib/undo-toast'
import { dropWrite, findWrite } from '@/lib/user-writes'
import { UploadIndicator } from '@/components/shell/UploadIndicator'
import { said } from '@/test/feedback'
import { SAVED_VIEW_ERROR, SAVED_VIEW_TEXT } from '@/test/saved-view-error'
import { ArchiveUserConfirmDialog } from '../ArchiveUserConfirmDialog'

const BASE_USER = {
  id: 'u-1',
  email: 'u1@example.com',
  displayName: 'Oleksiy Kovalenko',
  avatarUrl: null,
  avatarDocumentId: null,
  telegram: null,
  phone: null,
  techStack: [],
  paymentMethod: 'USDT_ERC20',
  walletUsdtErc20: null,
  walletUsdtLabel: null,
  bankUahRecipient: null,
  bankUahIban: null,
  bankUahRnokpp: null,
  bankUahBankName: null,
  seniorSharePercent: 26,
  dropSharePercent: null,
  legalFullName: null,
  registrationAddress: null,
  monthlySalary: null,
  salaryCurrency: 'USD',
  archivedAt: null,
  adminNote: null,
  createdAt: new Date(),
} as unknown as UserProfileDto

function makeUser(overrides: Partial<UserProfileDto>): UserProfileDto {
  return { ...BASE_USER, ...overrides } as UserProfileDto
}

// task-i18n-stage3a (Task 1) blast-radius: this dialog renders the shared
// `ArchivePendingTransactionsList` (`components/archive/`), which now calls
// `useLingui()` — outside this file's own perimeter back then; both are
// migrated as of this wave.
const WRITE = 'archive-u-1'
/** The footer's way out; the dialog's «×» has the same name. */
const closeButton = () => screen.getAllByRole('button', { name: 'Закрити' }).at(-1)!

beforeEach(async () => {
  clearSnackbars()
  dropWrite(WRITE)
  await loadCatalog('uk')
})

const ARCHIVED = 'Архівовано: Oleksiy Kovalenko'

function renderDialog(user: UserProfileDto | null, onClose = vi.fn()) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const utils = render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <ArchiveUserConfirmDialog
          user={user}
          canRestore={() => true}
          onClose={onClose}
          onReopen={vi.fn()}
        />
        <UploadIndicator />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  return { ...utils, queryClient: qc, onClose }
}

describe('ArchiveUserConfirmDialog (users list) — loading + gating', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders nothing (no dialog) when user is null', () => {
    renderDialog(null)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  // happy-dom computes no layout; users-form-guards.spec.ts looks for both actions at 568x320.
  it('M-3: the body keeps room for the consequences, grows with them and gives way on a short window', () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}))
    renderDialog(makeUser({}))
    const body = screen.getByTestId('archive-body')
    expect(body).toHaveClass('min-h-[min(18rem,calc(90dvh-13rem))]', 'flex-initial')
    expect(body).not.toHaveClass('h-72')
  })

  it('a failure keeps the room, and the box grows upwards: its buttons stay where they are', async () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network Error'))
    renderDialog(makeUser({}))
    await screen.findByTestId('archive-impact-error')
    expect(screen.getByTestId('archive-body')).toHaveClass('min-h-[min(18rem,calc(90dvh-13rem))]')
    const box = screen.getByTestId('archive-confirm-dialog')
    expect(box).toHaveClass('translate-y-[calc(var(--half)_-_100%)]')
    expect(box).not.toHaveClass('translate-y-[-50%]')
  })

  it('SPEC-H-1: the sr-only accessible description names the user being archived', async () => {
    // CI Mutation Gate (@crm/web) survivor, PR #718 round C (COPY-L-4):
    // round C replaced the static `<Trans>Архівування користувача</Trans>`
    // description with a dynamic, name-interpolated one — a new occurrence
    // no existing test read, so its exact text content was unverified.
    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { type: 'user', role: 'ADMIN', noDependencies: true },
    })
    renderDialog(makeUser({ displayName: 'Oleksiy Kovalenko' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(
      within(dialog).getByText('Oleksiy Kovalenko більше не зможе увійти в CRM.'),
    ).toBeInTheDocument()
  })

  it('shows skeletons while the impact query is pending', async () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}))
    renderDialog(makeUser({ role: 'JUNIOR' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).queryByTestId('archive-warning-junior')).not.toBeInTheDocument()
  })

  it('the loading condition is `!impactReady && !isError`, not `&&`-gated on isError — an unsettled query with a real user still shows skeletons', async () => {
    // SR-M-2 (fix-round D) replaced the old `isLoading || !user` gate with
    // `!impactReady && !isError` (see the long comment on `impactReady` in
    // the component) — this test now pins THAT condition instead: a query
    // that never settles (`impact` stays undefined, `isError` stays false)
    // must show the skeleton, not silently render nothing.
    ;(api.get as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}))
    renderDialog(makeUser({ role: 'JUNIOR', displayName: 'Oleksiy Kovalenko' }))
    const dialog = await screen.findByRole('alertdialog')
    // A POSITIVE assertion on the loading testid (not just the warning's
    // absence) is what actually distinguishes "shows skeleton" from
    // "renders nothing" — a mutant that flips `!impactReady && !isError` to
    // always-false would make BOTH the skeleton and the warning absent,
    // which a negative-only assertion would not catch.
    expect(within(dialog).getByTestId('archive-impact-loading')).toBeInTheDocument()
    // FID4-L-1: who it is about is said before the consequences are counted.
    expect(dialog).toHaveTextContent('Користувач: Oleksiy Kovalenko')
    expect(within(dialog).queryByTestId('archive-warning-junior')).not.toBeInTheDocument()
    // Spec §2.2 (P6): no name field before the impact says whether a name is asked for at all.
    expect(within(dialog).queryByTestId('archive-confirm-name-input')).not.toBeInTheDocument()
  })

  it('fetches the archive-impact for THIS specific user id (not an empty/mistyped url)', async () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { type: 'user', role: 'ADMIN', noDependencies: true },
    })
    renderDialog(makeUser({ id: 'u-42', role: 'ADMIN' }))
    await screen.findByRole('alertdialog')
    expect(api.get).toHaveBeenCalledWith('/users/u-42/archive-impact')
  })

  it('the query key includes the user id — switching users (same QueryClient) fetches BOTH, not a shared/stale cache entry', async () => {
    // mutation-gate survivor: `queryKey: ['users-archive-impact', user?.id]`,
    // ArrayDeclaration/StringLiteral mutants. A constant key (`[]`) would
    // make react-query treat every user as the SAME cached query — switching
    // the `user` prop would silently keep showing the FIRST user's impact
    // instead of fetching the second one's.
    ;(api.get as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ data: { type: 'user', role: 'ADMIN', noDependencies: true } })
      .mockResolvedValueOnce({ data: { type: 'user', role: 'ADMIN', noDependencies: true } })
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    const userA = makeUser({ id: 'u-a', displayName: 'User A' })
    const userB = makeUser({ id: 'u-b', displayName: 'User B' })
    const { rerender } = render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <ArchiveUserConfirmDialog
            user={userA}
            canRestore={() => true}
            onClose={vi.fn()}
            onReopen={vi.fn()}
          />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith('/users/u-a/archive-impact'))
    // Code-review CR-H-1 (fix-round A): calling `api.get` with both URLs
    // does not depend on the query-key's first element at all (the URL
    // comes from `queryFn`'s own template string, a SEPARATE mutant already
    // killed elsewhere) — it would look identical under a `['', user?.id]`
    // mutant too. What actually depends on the literal 'users-archive-impact'
    // label is react-query's OWN cache, keyed by the full array: querying
    // that exact key must find the resolved data.
    await vi.waitFor(() =>
      expect(qc.getQueryData(['users-archive-impact', 'u-a'])).not.toBeUndefined(),
    )

    rerender(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <ArchiveUserConfirmDialog
            user={userB}
            canRestore={() => true}
            onClose={vi.fn()}
            onReopen={vi.fn()}
          />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith('/users/u-b/archive-impact'))
    await vi.waitFor(() =>
      expect(qc.getQueryData(['users-archive-impact', 'u-b'])).not.toBeUndefined(),
    )
    expect(api.get).toHaveBeenCalledTimes(2)
  })

  it('confirm button stays disabled until the typed name matches exactly', async () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { type: 'user', role: 'ADMIN', noDependencies: true },
    })
    const user = userEvent.setup()
    renderDialog(makeUser({ role: 'ADMIN', displayName: 'Oleksiy Kovalenko' }))

    const submit = await screen.findByTestId('archive-confirm-submit')
    expect(submit).toHaveAttribute('aria-disabled', 'true')

    const input = await screen.findByTestId('archive-confirm-name-input')
    await user.type(input, 'wrong name')
    expect(submit).toHaveAttribute('aria-disabled', 'true')

    await user.clear(input)
    await user.type(input, 'Oleksiy Kovalenko')
    expect(submit).not.toHaveAttribute('aria-disabled')
  })

  it('SR-M-2: nothing can be confirmed while the impact is not yet ready', async () => {
    // A never-resolving promise has the shape of TanStack Query's offline `paused` state: neither
    // loading nor failed. The gate asks for a fresh impact, not for the absence of a bad state.
    ;(api.get as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}))
    const user = userEvent.setup()
    renderDialog(makeUser({ role: 'ADMIN' }))

    const submit = await screen.findByTestId('archive-confirm-submit')
    expect(submit).toHaveAttribute('aria-disabled', 'true')
    await user.click(submit)
    expect(api.delete).not.toHaveBeenCalled()
  })

  it('trims whitespace on the typed value before comparing — padded input still matches', async () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { type: 'user', role: 'ADMIN', noDependencies: true },
    })
    const user = userEvent.setup()
    renderDialog(makeUser({ role: 'ADMIN', displayName: 'Oleksiy Kovalenko' }))

    const input = await screen.findByTestId('archive-confirm-name-input')
    const submit = screen.getByTestId('archive-confirm-submit')
    await user.type(input, '  Oleksiy Kovalenko  ')
    expect(submit).not.toHaveAttribute('aria-disabled')
  })

  it('trims whitespace on user.displayName before comparing — a padded stored name still matches a clean type', async () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { type: 'user', role: 'ADMIN', noDependencies: true },
    })
    const user = userEvent.setup()
    renderDialog(makeUser({ role: 'ADMIN', displayName: '  Oleksiy Kovalenko  ' }))

    const input = await screen.findByTestId('archive-confirm-name-input')
    const submit = screen.getByTestId('archive-confirm-submit')
    await user.type(input, 'Oleksiy Kovalenko')
    expect(submit).not.toHaveAttribute('aria-disabled')
  })

  it('preserves the space before the confirm-name value (no run-together text)', async () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { type: 'user', role: 'ADMIN', noDependencies: true },
    })
    renderDialog(makeUser({ role: 'ADMIN', displayName: 'Oleksiy Kovalenko' }))

    const dialog = await screen.findByRole('alertdialog')
    await screen.findByTestId('archive-confirm-name-input')
    expect(dialog.textContent ?? '').toContain('ім’я: Oleksiy Kovalenko')
  })

  it('the pending confirm keeps its label, shows a spinner for its icon and announces the work once', async () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { type: 'user', role: 'ADMIN', noDependencies: true },
    })
    let resolveDelete!: () => void
    ;(api.delete as ReturnType<typeof vi.fn>).mockReturnValue(
      new Promise((resolve) => {
        resolveDelete = () => resolve({ data: {} })
      }),
    )
    const user = userEvent.setup()
    const { onClose } = renderDialog(makeUser({ role: 'ADMIN', displayName: 'Oleksiy Kovalenko' }))

    const input = await screen.findByTestId('archive-confirm-name-input')
    const submit = screen.getByTestId('archive-confirm-submit')
    const status = within(screen.getByRole('alertdialog')).getByRole('status')
    expect(submit).toHaveTextContent(/^Архівувати$/)
    expect(submit).not.toHaveAttribute('aria-busy')
    // 44 px under a finger.
    expect(submit).toHaveClass('pointer-coarse:h-11')
    expect(within(submit).queryByTestId('archive-confirm-spinner')).not.toBeInTheDocument()
    expect(input).not.toHaveAttribute('readonly')
    expect(status).toBeEmptyDOMElement()

    await user.type(input, 'Oleksiy Kovalenko')
    expect(submit).not.toHaveClass('opacity-45')
    await user.click(submit)

    await vi.waitFor(() => expect(submit).toHaveAttribute('aria-busy', 'true'))
    expect(submit).toHaveTextContent(/^Архівувати$/)
    expect(submit).toHaveAttribute('aria-disabled', 'true')
    // Full colour while pending (spec P2), and focusable: no native `disabled`.
    expect(submit).not.toHaveClass('opacity-45')
    expect(submit).not.toHaveAttribute('disabled')
    expect(submit).toHaveFocus()
    expect(within(submit).getByTestId('archive-confirm-spinner')).toBeInTheDocument()
    expect(input).toHaveAttribute('readonly')
    expect(status).toHaveTextContent(/^Архівуємо$/)

    // A second press, by pointer or by Enter in the field, sends nothing.
    await user.click(submit)
    await user.type(input, '{Enter}')
    expect(api.delete).toHaveBeenCalledTimes(1)
    resolveDelete()
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('two presses in one tick send one DELETE', async () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { type: 'user', role: 'ADMIN', noDependencies: true },
    })
    ;(api.delete as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}))
    renderDialog(makeUser({ role: 'ADMIN', displayName: 'Oleksiy Kovalenko' }))
    fireEvent.change(await screen.findByTestId('archive-confirm-name-input'), {
      target: { value: 'Oleksiy Kovalenko' },
    })
    const submit = screen.getByTestId('archive-confirm-submit')
    act(() => {
      submit.click()
      submit.click()
    })
    await vi.waitFor(() => expect(api.delete).toHaveBeenCalled())
    expect(api.delete).toHaveBeenCalledTimes(1)
  })

  it('Enter in the name input submits when the typed name matches, and does nothing when it does not', async () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { type: 'user', role: 'ADMIN', noDependencies: true },
    })
    ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
    const user = userEvent.setup()
    renderDialog(makeUser({ role: 'ADMIN', displayName: 'Oleksiy Kovalenko' }))

    const input = await screen.findByTestId('archive-confirm-name-input')
    await user.type(input, 'wrong name')
    await user.keyboard('{Enter}')
    expect(api.delete).not.toHaveBeenCalled()

    await user.clear(input)
    await user.type(input, 'Oleksiy Kovalenko')
    // Any other key only moves about in the field.
    await user.keyboard('{ArrowLeft}')
    expect(api.delete).not.toHaveBeenCalled()
    await user.keyboard('{Enter}')
    expect(api.delete).toHaveBeenCalledWith('/users/u-1')
  })

  it('a refused archive says why in the dialog and keeps the typed name', async () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { type: 'user', role: 'ADMIN', noDependencies: true },
    })
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 400, data: {} },
    })
    const user = userEvent.setup()
    renderDialog(makeUser({ role: 'ADMIN', displayName: 'Oleksiy Kovalenko' }))

    await user.type(await screen.findByTestId('archive-confirm-name-input'), 'Oleksiy Kovalenko')
    await user.click(screen.getByTestId('archive-confirm-submit'))

    const alert = await screen.findByTestId('archive-failed')
    expect(alert).toHaveTextContent(
      'Не вдалося архівувати користувача. Спробуйте ще раз трохи пізніше.',
    )
    expect(alert).toHaveTextContent('Нічого не змінено. Введене ім’я залишилось.')
    expect(alert).toHaveFocus()
    expect(screen.getByTestId('archive-confirm-name-input')).toHaveValue('Oleksiy Kovalenko')
    expect(closeButton()).toBeInTheDocument()
    expect(findWrite(WRITE)?.open).toBe(true)

    // It can be sent again.
    const submit = screen.getByTestId('archive-confirm-submit')
    expect(submit).not.toHaveAttribute('aria-disabled')
    await user.click(submit)
    await vi.waitFor(() => expect(api.delete).toHaveBeenCalledTimes(2))
  })

  it('Скасувати closes without calling DELETE', async () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { type: 'user', role: 'ADMIN', noDependencies: true },
    })
    const user = userEvent.setup()
    const { onClose } = renderDialog(makeUser({ role: 'ADMIN' }))

    await screen.findByRole('alertdialog')
    await user.click(screen.getByRole('button', { name: 'Скасувати' }))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(api.delete).not.toHaveBeenCalled()
  })

  it('Скасувати clears the typed name (handleClose resets to an empty string, not a stray value)', async () => {
    // mutation-gate survivor: `setTyped('')` inside handleClose, StringLiteral
    // mutant. `onClose` here is a plain spy that does NOT unmount the dialog
    // (the `user` prop stays the same object), so the component instance
    // survives the click — the typed-name input must show empty, not
    // whatever the mutant substituted.
    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { type: 'user', role: 'ADMIN', noDependencies: true },
    })
    const user = userEvent.setup()
    renderDialog(makeUser({ role: 'ADMIN', displayName: 'Oleksiy Kovalenko' }))

    const input = await screen.findByTestId('archive-confirm-name-input')
    await user.type(input, 'partial')
    expect(input).toHaveValue('partial')

    await user.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(input).toHaveValue('')
  })
})

describe('ArchiveUserConfirmDialog (users list) — delegates impact text to UserArchiveImpact + AC2 pending list', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each(['SENIOR', 'DROP'] as const)(
    '%s: renders UserArchiveImpact with the fetched name/team, AND the pending-transactions warning alongside it (AC2)',
    async (role) => {
      ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: {
          type: 'user',
          role,
          teamName: 'Alpha Team',
          projectsCount: 2,
          projectNames: ['Project A', 'Project B'],
          hrAccountantsOnTeam: 3,
          juniorsAffected: 4,
          pendingTransactions: [
            {
              id: 'tx-1',
              type: 'SALARY',
              salaryMonth: '2026-07',
              txDate: null,
              amount: '500.00',
              currency: 'USD',
            },
          ],
        },
      })
      renderDialog(makeUser({ role, displayName: 'Oleksiy Kovalenko' }))

      const dialog = await screen.findByRole('alertdialog')
      const block = await within(dialog).findByTestId('archive-warning-senior')
      expect(within(block).getByTestId('archive-confirm-user-name')).toHaveTextContent(
        'Oleksiy Kovalenko',
      )
      expect(block.textContent).toContain('Alpha Team')
      expect(within(dialog).getByTestId('archive-pending-transactions-warning')).toBeInTheDocument()
    },
  )

  it.each([
    ['HR', 'archive-warning-hr'],
    ['JUNIOR', 'archive-warning-junior'],
    ['ADMIN', 'archive-warning-admin'],
  ] as const)(
    '%s: renders UserArchiveImpact with its own testid, no pending list when the payload has none',
    async (role, testId) => {
      ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: { type: 'user', role, teamsCount: 1, projectsCount: 1, pendingTransactions: [] },
      })
      renderDialog(makeUser({ role }))

      const dialog = await screen.findByRole('alertdialog')
      expect(await within(dialog).findByTestId(testId)).toBeInTheDocument()
      expect(screen.queryByTestId('archive-pending-transactions-warning')).not.toBeInTheDocument()
    },
  )

  it('SENIOR: the archive-impact query FAILING does not crash — impact stays undefined, no warning block, no pending list', async () => {
    // security-review PR #584 round 2 (mutation-gate survivor, OptionalChaining
    // on `impact?.type`). `isLoading: false` does NOT guarantee `impact` is
    // defined — a query ERROR also settles `isLoading` to false while `data`
    // stays `undefined`. That is a REAL reachable state (a 500 from GET
    // .../archive-impact), not just defensive typing — proven here rather
    // than suppressed.
    ;(api.get as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('network down'))
    renderDialog(makeUser({ role: 'SENIOR', displayName: 'Oleksiy Kovalenko' }))

    const dialog = await screen.findByRole('alertdialog')
    // Waits for the SKELETON to go away, not just for the always-present
    // name input to appear (that renders on the FIRST paint, before the
    // query has any chance to settle — a false-negative race that let a
    // real mutant survive: `queryByTestId(...).not.toBeInTheDocument()`
    // trivially passes while still loading, mutated guard or not).
    await vi.waitFor(() =>
      expect(within(dialog).queryByTestId('archive-impact-loading')).not.toBeInTheDocument(),
    )
    expect(within(dialog).queryByTestId('archive-warning-senior')).not.toBeInTheDocument()
    expect(screen.queryByTestId('archive-pending-transactions-warning')).not.toBeInTheDocument()
  })

  it('SR-M-1: a failed archive-impact fetch shows an explicit error and keeps the cascade unconfirmable', async () => {
    // security-review SR-M-1 (fix-round A): previously, an errored impact
    // query left the SENIOR/DROP cascade warning silently ABSENT while
    // "Архівувати" stayed enabled as soon as the name matched — an
    // administrator could archive a SENIOR (and their whole team+projects)
    // without ever seeing that warning, purely because the impact request
    // failed. Now: explicit error text, submit stays disabled even with a
    // matching typed name.
    ;(api.get as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('network down'))
    const user = userEvent.setup()
    renderDialog(makeUser({ role: 'SENIOR', displayName: 'Oleksiy Kovalenko' }))

    const dialog = await screen.findByRole('alertdialog')
    expect(await within(dialog).findByTestId('archive-impact-error')).toHaveTextContent(
      'Не вдалося порахувати наслідки архівації',
    )

    const submit = screen.getByTestId('archive-confirm-submit')
    expect(submit).toHaveAttribute('aria-disabled', 'true')
    expect(submit).toHaveClass('opacity-45')
    // No field that cannot be satisfied (P6); «Повторити» asks for the impact again.
    expect(screen.queryByTestId('archive-confirm-name-input')).not.toBeInTheDocument()
    await user.click(submit)
    expect(api.delete).not.toHaveBeenCalled()

    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { type: 'user', role: 'SENIOR', teamName: 'Alpha', projectsCount: 1 },
    })
    await user.click(within(dialog).getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId('archive-confirm-name-input')).toBeInTheDocument()
    expect(screen.queryByTestId('archive-impact-error')).not.toBeInTheDocument()
  })

  it('the pending-list guard checks impact.type, not just truthiness — a non-"user" shape never renders it here', async () => {
    // security-review PR #584 round 2 (mutation-gate survivor): mirrors the
    // identical fix in ArchiveUserDialog.test.tsx — a fake that only ever
    // resolves `type: 'user'` cannot distinguish `impact?.type === 'user'`
    // from an unconditional `true`. A team-shaped-but-truthy-
    // pendingTransactions fixture makes the two observably different.
    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: {
        type: 'team',
        // A `role` field here makes the absence assertion below actually
        // test the `impact?.type === 'user'` guard — without it,
        // `TESTID_BY_ROLE[impact.role]` resolves to `TESTID_BY_ROLE[undefined]`
        // regardless of the guard, so `archive-warning-junior` would never be
        // found either way (PR2 mutation-gate round, mirrors the identical
        // fix in ArchiveUserDialog.test.tsx).
        role: 'JUNIOR',
        teamName: 'Not This User',
        pendingTransactions: [
          {
            id: 'tx-x',
            type: 'SALARY',
            salaryMonth: '2026-01',
            txDate: null,
            amount: '100.00',
            currency: 'USD',
          },
        ],
      },
    })
    renderDialog(makeUser({ role: 'JUNIOR' }))

    const dialog = await screen.findByRole('alertdialog')
    // No 'user'-typed impact was returned, so neither the warning block nor
    // the pending-list renders — this dialog only recognizes its own shape.
    // See the SENIOR/query-failure test above for why this waits on the
    // skeleton, not the always-present name input.
    await vi.waitFor(() =>
      expect(within(dialog).queryByTestId('archive-impact-loading')).not.toBeInTheDocument(),
    )
    expect(screen.queryByTestId('archive-warning-junior')).not.toBeInTheDocument()
    expect(screen.queryByTestId('archive-pending-transactions-warning')).not.toBeInTheDocument()
  })
})

describe('ArchiveUserConfirmDialog (users list) — confirm mutation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each(['SENIOR', 'DROP', 'JUNIOR', 'HR', 'MANAGER', 'ADMIN'] as const)(
    'an archive of a %s with an impact names the person in one snackbar and offers no undo',
    async (role) => {
      ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: {
          type: 'user',
          role,
          teamName: 'Alpha',
          teamsCount: 1,
          projectsCount: 1,
          pendingTransactions: [],
        },
      })
      ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
      const user = userEvent.setup()
      const { onClose } = renderDialog(makeUser({ role, displayName: 'Oleksiy Kovalenko' }))

      await user.type(await screen.findByTestId('archive-confirm-name-input'), 'Oleksiy Kovalenko')
      await user.click(screen.getByTestId('archive-confirm-submit'))

      expect(api.delete).toHaveBeenCalledWith('/users/u-1')
      await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
      // `hidden`: the spy never closes the dialog, which hides the rest of the page.
      const groups = await screen.findAllByRole('group', { hidden: true })
      expect(groups.map((g) => g.textContent)).toEqual([ARCHIVED])
      expect(toast.success).not.toHaveBeenCalled()
    },
  )

  it.each(['SENIOR', 'DROP'] as const)(
    '%s: also invalidates teams + projects queries on success (cascade side-effects)',
    async (role) => {
      ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: { type: 'user', role, pendingTransactions: [] },
      })
      ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
      const user = userEvent.setup()
      const { queryClient, onClose } = renderDialog(
        makeUser({ role, displayName: 'Oleksiy Kovalenko' }),
      )
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

      await screen.findByRole('alertdialog')
      await user.type(await screen.findByTestId('archive-confirm-name-input'), 'Oleksiy Kovalenko')
      await user.click(screen.getByTestId('archive-confirm-submit'))

      await vi.waitFor(() => expect(onClose).toHaveBeenCalled())
      const invalidatedKeys = invalidateSpy.mock.calls.map(
        (call) => (call[0] as { queryKey: unknown[] } | undefined)?.queryKey,
      )
      expect(invalidatedKeys).toContainEqual(['teams'])
      expect(invalidatedKeys).toContainEqual(['projects'])
    },
  )

  it('JUNIOR: does NOT invalidate teams/projects queries on success (no cascade)', async () => {
    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { type: 'user', role: 'JUNIOR', pendingTransactions: [] },
    })
    ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
    const user = userEvent.setup()
    const { queryClient, onClose } = renderDialog(
      makeUser({ role: 'JUNIOR', displayName: 'Oleksiy Kovalenko' }),
    )
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

    await screen.findByRole('alertdialog')
    await user.type(await screen.findByTestId('archive-confirm-name-input'), 'Oleksiy Kovalenko')
    await user.click(screen.getByTestId('archive-confirm-submit'))

    await vi.waitFor(() => expect(onClose).toHaveBeenCalled())
    const invalidatedKeys = invalidateSpy.mock.calls.map(
      (call) => (call[0] as { queryKey: unknown[] } | undefined)?.queryKey,
    )
    expect(invalidatedKeys).not.toContainEqual(['teams'])
    expect(invalidatedKeys).not.toContainEqual(['projects'])
    expect(invalidatedKeys).toContainEqual(['users-admin'])
  })

  it.each(['Закрити', 'Escape'])(
    'while the DELETE runs «%s» closes the dialog and cancels nothing',
    async (way) => {
      ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: { type: 'user', role: 'SENIOR', pendingTransactions: [] },
      })
      ;(api.delete as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}))
      const user = userEvent.setup()
      const { onClose } = renderDialog(makeUser({ role: 'SENIOR' }))

      await user.type(await screen.findByTestId('archive-confirm-name-input'), 'Oleksiy Kovalenko')
      await user.click(screen.getByTestId('archive-confirm-submit'))
      await vi.waitFor(() => expect(api.delete).toHaveBeenCalledTimes(1))

      if (way === 'Escape') await user.keyboard('{Escape}')
      else await user.click(closeButton())
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(findWrite(WRITE)?.state).toBe('pending')
    },
  )

  it('Escape closes the dialog normally when NOT pending (baseline for the guard below)', async () => {
    // Proves onOpenChange -> handleClose actually wires up to a REAL Radix
    // dismiss gesture (Escape), not just the Cancel button's own onClick —
    // the two are separate code paths (onOpenChange also covers overlay-click).
    ;(api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { type: 'user', role: 'SENIOR', pendingTransactions: [] },
    })
    const user = userEvent.setup()
    const { onClose } = renderDialog(makeUser({ role: 'SENIOR' }))

    await screen.findByRole('alertdialog')
    await user.keyboard('{Escape}')

    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('ArchiveUserConfirmDialog (users list): plain confirm and undo (spec N5)', () => {
  const get = api.get as ReturnType<typeof vi.fn>
  const del = api.delete as ReturnType<typeof vi.fn>
  const post = api.post as ReturnType<typeof vi.fn>
  const HR = makeUser({ role: 'HR' })
  const EMPTY_HR = { type: 'user', role: 'HR', teamsCount: 0, pendingTransactions: [] }

  beforeEach(() => {
    vi.clearAllMocks()
    get.mockResolvedValue({ data: EMPTY_HR })
    del.mockResolvedValue({ data: {} })
    post.mockResolvedValue({ data: {} })
  })

  /** The page's part: the dialog closes by dropping its user. */
  function Page({
    canRestore = true,
    target = HR,
  }: {
    canRestore?: boolean
    target?: UserProfileDto
  }) {
    const [user, setUser] = useState<UserProfileDto | null>(null)
    return (
      <>
        <button onClick={() => setUser(target)}>open</button>
        <button onClick={() => setUser(OTHER)}>open other</button>
        <button onClick={() => setUser({ ...target, displayName: 'Нове Ім’я' })}>open newer</button>
        <ArchiveUserConfirmDialog
          user={user}
          canRestore={() => canRestore}
          onClose={() => setUser(null)}
          onReopen={setUser}
        />
      </>
    )
  }
  const OTHER = makeUser({ id: 'u-2', role: 'HR', displayName: 'Ірина Мельник' })

  function renderPage(
    page: ReactNode = <Page />,
    qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    }),
  ) {
    const tree = (ui: ReactNode) => (
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          {ui}
          <UploadIndicator />
        </QueryClientProvider>
      </I18nTestProvider>
    )
    const view = render(tree(page))
    return { qc, leavePage: () => view.rerender(tree(null)) }
  }

  const confirmPlain = async (opener = 'open') => {
    fireEvent.click(screen.getByText(opener))
    await screen.findByTestId('archive-plain-confirm')
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  }
  const undoButton = () => screen.findByRole('button', { name: 'Відновити' })

  it('asks for no name, names the person and starts on «Скасувати»', async () => {
    renderPage()
    fireEvent.click(screen.getByText('open'))
    expect(await screen.findByTestId('archive-plain-confirm')).toHaveTextContent(
      'Oleksiy Kovalenko: профіль піде в архів. Вхід у CRM для цього облікового запису буде закрито.',
    )
    expect(screen.getByTestId('archive-plain-confirm')).toHaveTextContent(
      'Профіль можна відновити з архіву.',
    )
    expect(screen.queryByTestId('archive-confirm-name-input')).not.toBeInTheDocument()
    expect(screen.queryByTestId('archive-warning-hr')).not.toBeInTheDocument()
    expect(screen.getByTestId('archive-confirm-submit')).not.toHaveAttribute('aria-disabled')
    expect(screen.getByRole('button', { name: 'Скасувати' })).toHaveFocus()
  })

  it('a typed confirm moves the focus to the name field once it appears', async () => {
    get.mockResolvedValue({ data: { ...EMPTY_HR, teamsCount: 1 } })
    renderPage()
    fireEvent.click(screen.getByText('open'))
    const input = await screen.findByTestId('archive-confirm-name-input')
    expect(input).toHaveFocus()
    expect(input).toHaveClass('h-11', 'lg:pointer-fine:h-9')
  })

  it('consequences that need a scroll are read from their top: the field does not take the focus', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(399)
    get.mockResolvedValue({ data: { ...EMPTY_HR, teamsCount: 1 } })
    renderPage()
    fireEvent.click(screen.getByText('open'))
    expect(await screen.findByTestId('archive-confirm-name-input')).not.toHaveFocus()
    expect(screen.getByRole('button', { name: 'Скасувати' })).toHaveFocus()
  })

  it('the instruction names the field (SOL-U4A-M-4)', async () => {
    get.mockResolvedValue({ data: { ...EMPTY_HR, teamsCount: 1 } })
    renderPage()
    fireEvent.click(screen.getByText('open'))
    expect(await screen.findByTestId('archive-confirm-name-input')).toHaveAccessibleName(
      'Для підтвердження введіть ім’я: Oleksiy Kovalenko',
    )
  })

  it.each([{ isComposing: true }, { keyCode: 229 }])(
    'Enter that accepts an input method candidate does not archive: %o (SOL-U4A-M-1)',
    async (ime) => {
      get.mockResolvedValue({ data: { ...EMPTY_HR, teamsCount: 1 } })
      renderPage()
      fireEvent.click(screen.getByText('open'))
      const input = await screen.findByTestId('archive-confirm-name-input')
      fireEvent.change(input, { target: { value: 'Oleksiy Kovalenko' } })
      const asked = get.mock.calls.length
      fireEvent.keyDown(input, { key: 'Enter', ...ime })
      await act(() => new Promise((done) => setTimeout(done, 20)))
      expect(get).toHaveBeenCalledTimes(asked)
      expect(del).not.toHaveBeenCalled()
      fireEvent.keyDown(input, { key: 'Enter' })
      await vi.waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    },
  )

  it('a SENIOR with no team and no project gets the plain confirm too', async () => {
    get.mockResolvedValue({
      data: { type: 'user', role: 'SENIOR', isPaired: true, teamName: null, projectsCount: 0 },
    })
    renderPage(<Page target={makeUser({ role: 'SENIOR' })} />)
    await confirmPlain()
    fireEvent.click(await undoButton())
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith('/users/u-1/unarchive'))
    // Nothing but the person was archived, so nothing else is said to be back (SOL-U3B-M-4).
    await vi.waitFor(() =>
      expect(said()).toEqual([expect.stringMatching(/^Користувача відновлено: \S/)]),
    )
  })

  const tx = {
    id: 'tx-1',
    type: 'SALARY',
    salaryMonth: '2026-07',
    txDate: null,
    amount: '500.00',
    currency: 'USD',
  }
  it.each([
    ['HR with a team', { role: 'HR', teamsCount: 1 }],
    ['HR whose team count is missing', { role: 'HR' }],
    ['HR with an open payment', { role: 'HR', teamsCount: 0, pendingTransactions: [tx] }],
    ['SENIOR with a team', { role: 'SENIOR', teamName: 'Alpha', projectsCount: 0 }],
    ['SENIOR with a project', { role: 'SENIOR', teamName: null, projectsCount: 1 }],
    [
      'DROP: the impact does not list his other teams',
      { role: 'DROP', teamName: null, projectsCount: 0 },
    ],
    ['JUNIOR', { role: 'JUNIOR', projectsCount: 0 }],
    ['MANAGER', { role: 'MANAGER', teamsCount: 0 }],
    ['ADMIN', { role: 'ADMIN', noDependencies: true }],
  ])('%s: the typed confirm', async (_name, impact) => {
    get.mockResolvedValue({ data: { type: 'user', ...impact } })
    renderPage()
    fireEvent.click(screen.getByText('open'))
    expect(await screen.findByTestId('archive-confirm-name-input')).toBeInTheDocument()
    expect(screen.queryByTestId('archive-plain-confirm')).not.toBeInTheDocument()
  })

  it('«Відновити» restores the archived person after the dialog closed and the page is gone', async () => {
    const { leavePage } = renderPage()
    await confirmPlain()
    const toastGroup = await screen.findByRole('group', { name: ARCHIVED })
    leavePage()
    expect(toastGroup).toBeInTheDocument()
    const undo = await undoButton()
    act(() => {
      undo.click()
      undo.click()
    })
    await vi.waitFor(() =>
      expect(said()).toEqual([expect.stringMatching(/^Користувача відновлено: \S/)]),
    )
    expect(post.mock.calls).toEqual([['/users/u-1/unarchive']])
    expect(screen.queryByRole('group', { name: ARCHIVED })).not.toBeInTheDocument()
  })

  describe('the undo takes back its own archive only', () => {
    const MADE = '2026-12-27T10:00:00.000Z'
    const now = (archivedAt: string | null) =>
      get.mockImplementation((url: string) =>
        Promise.resolve({
          data: url.endsWith('/archive-impact') ? EMPTY_HR : { user: { archivedAt } },
        }),
      )
    beforeEach(() => {
      del.mockResolvedValue({ data: { id: 'u-1', archivedAt: MADE } })
    })
    const undo = async () => {
      renderPage()
      await confirmPlain()
      fireEvent.click(await undoButton())
    }

    it('still the same one: the person is restored', async () => {
      now(MADE)
      await undo()
      await vi.waitFor(() => expect(post).toHaveBeenCalledOnce())
      expect(get).toHaveBeenLastCalledWith('/users/u-1')
      expect(toast.error).not.toHaveBeenCalled()
    })

    it.each([
      ['archived again since', '2026-12-27T10:00:03.000Z'],
      ['restored already', null],
    ])('%s: nothing is sent, and it says so', async (_name, archivedAt) => {
      now(archivedAt)
      await undo()
      await vi.waitFor(() =>
        expect(toast.error).toHaveBeenCalledExactlyOnceWith(
          'Нічого не змінено: користувача Oleksiy Kovalenko тим часом відновили або архівували ще раз',
        ),
      )
      expect(post).not.toHaveBeenCalled()
      expect(findWrite('restore-u-1')).toBeUndefined()
    })

    it('another account signs in while the person is read: nothing is sent or said', async () => {
      let read!: (value: unknown) => void
      get.mockImplementation((url: string) =>
        url.endsWith('/archive-impact')
          ? Promise.resolve({ data: EMPTY_HR })
          : new Promise((resolve) => (read = resolve)),
      )
      await undo()
      await vi.waitFor(() => expect(get).toHaveBeenLastCalledWith('/users/u-1'))
      act(() => clearSnackbars())
      await act(async () => read({ data: { user: { archivedAt: MADE } } }))
      expect(post).not.toHaveBeenCalled()
      expect(toast.error).not.toHaveBeenCalled()
      expect(findWrite('restore-u-1')).toBeUndefined()
    })

    it('the person could not be read: nothing is sent, and it can be tried again', async () => {
      get.mockImplementation((url: string) =>
        url.endsWith('/archive-impact')
          ? Promise.resolve({ data: EMPTY_HR })
          : Promise.reject(new Error('down')),
      )
      await undo()
      await vi.waitFor(() => expect(findWrite('restore-u-1')?.state).toBe('failed'))
      expect(post).not.toHaveBeenCalled()
      now(MADE)
      act(() => findWrite('restore-u-1')!.onRetry!())
      await vi.waitFor(() => expect(post).toHaveBeenCalledOnce())
    })
  })

  it('each undo restores its own person, whoever the dialog shows now', async () => {
    renderPage()
    await confirmPlain()
    await confirmPlain('open other')
    const first = screen.getByRole('group', { name: ARCHIVED })
    fireEvent.click(within(first).getByRole('button', { name: 'Відновити' }))
    await vi.waitFor(() => expect(post).toHaveBeenCalled())
    expect(post.mock.calls).toEqual([['/users/u-1/unarchive']])
    expect(screen.getByRole('group', { name: 'Архівовано: Ірина Мельник' })).toBeInTheDocument()
  })

  it('offers no undo to a viewer who may not restore', async () => {
    renderPage(<Page canRestore={false} />)
    await confirmPlain()
    expect(await screen.findByRole('group', { name: ARCHIVED })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Відновити' })).not.toBeInTheDocument()
  })

  it('a write for somebody else does not hold this archive back', async () => {
    const { qc } = renderPage()
    const other = qc.getMutationCache().build(qc, {
      mutationKey: ['user-unarchive', 'u-9'],
      mutationFn: () => new Promise(() => {}),
    })
    void other.execute(undefined)
    await confirmPlain()
    expect(del.mock.calls).toEqual([['/users/u-1']])
  })

  it('an answer that is no user impact unlocks nothing, not even for a blank name', async () => {
    get.mockResolvedValue({ data: { type: 'team', teamName: 'Alpha' } })
    renderPage(<Page target={makeUser({ role: 'HR', displayName: ' ' })} />)
    fireEvent.click(screen.getByText('open'))
    await vi.waitFor(() =>
      expect(screen.queryByTestId('archive-impact-loading')).not.toBeInTheDocument(),
    )
    expect(screen.getByTestId('archive-confirm-submit')).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    expect(del).not.toHaveBeenCalled()
  })

  const CHANGED = 'Дані змінилися. Перевірте їх і підтвердьте ще раз.'
  const status = () => within(screen.getByRole('alertdialog')).getByRole('status')

  it('an impact that changed since it was shown stops the archive and asks again (SOL-U3B-H-1)', async () => {
    renderPage()
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-plain-confirm')
    let answer!: (value: unknown) => void
    get.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    // The check is part of the pending archive: the text stays, the button is busy.
    expect(screen.getByTestId('archive-plain-confirm')).toBeInTheDocument()
    expect(screen.getByTestId('archive-confirm-submit')).toHaveAttribute('aria-busy', 'true')

    await act(async () => answer({ data: { ...EMPTY_HR, teamsCount: 1 } }))
    const input = await screen.findByTestId('archive-confirm-name-input')
    await vi.waitFor(() => expect(status()).toHaveTextContent(CHANGED))
    expect(del).not.toHaveBeenCalled()
    expect(findWrite(WRITE)).toBeUndefined()

    // Confirmed against the new impact: archived, with no undo.
    get.mockResolvedValue({ data: { ...EMPTY_HR, teamsCount: 1 } })
    fireEvent.change(input, { target: { value: 'Oleksiy Kovalenko' } })
    expect(status()).toHaveTextContent(CHANGED)
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await vi.waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('group', { name: ARCHIVED })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Відновити' })).not.toBeInTheDocument()
  })

  it('a changed impact empties the typed name, and a later open starts without the notice', async () => {
    get.mockResolvedValue({ data: { ...EMPTY_HR, teamsCount: 1 } })
    renderPage()
    fireEvent.click(screen.getByText('open'))
    const input = await screen.findByTestId('archive-confirm-name-input')
    fireEvent.change(input, { target: { value: 'Oleksiy Kovalenko' } })
    get.mockResolvedValue({ data: { ...EMPTY_HR, teamsCount: 2 } })
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await vi.waitFor(() => expect(status()).toHaveTextContent(CHANGED))
    expect(input).toHaveValue('')
    expect(del).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    get.mockReturnValue(new Promise(() => {}))
    fireEvent.click(screen.getByText('open'))
    expect(await screen.findByTestId('archive-impact-loading')).toBeInTheDocument()
    expect(status()).toBeEmptyDOMElement()
  })

  // R9-CR-L-1: the name stands for the consequences it was typed under.
  it('a refused archive whose consequences changed meanwhile asks for the name again', async () => {
    const teams = (teamsCount: number) => ({ data: { ...EMPTY_HR, teamsCount } })
    get.mockResolvedValue(teams(1))
    renderPage()
    fireEvent.click(screen.getByText('open'))
    const input = await screen.findByTestId('archive-confirm-name-input')
    fireEvent.change(input, { target: { value: 'Oleksiy Kovalenko' } })
    del.mockRejectedValueOnce(REFUSED)
    get.mockResolvedValueOnce(teams(1)).mockResolvedValue(teams(2))
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await screen.findByTestId('archive-failed')
    await vi.waitFor(() => expect(status()).toHaveTextContent(CHANGED))
    expect(input).toHaveValue('')
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    expect(del).toHaveBeenCalledOnce()

    // Typed for these ones, it archives, and the notice is done.
    del.mockReturnValue(new Promise(() => {}))
    fireEvent.change(input, { target: { value: 'Oleksiy Kovalenko' } })
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await vi.waitFor(() => expect(del).toHaveBeenCalledTimes(2))
    expect(status()).not.toHaveTextContent(CHANGED)
  })

  it('a refused archive with the same consequences keeps the typed name', async () => {
    get.mockResolvedValue({ data: { ...EMPTY_HR, teamsCount: 1 } })
    del.mockRejectedValueOnce(REFUSED)
    renderPage()
    fireEvent.click(screen.getByText('open'))
    const input = await screen.findByTestId('archive-confirm-name-input')
    fireEvent.change(input, { target: { value: 'Oleksiy Kovalenko' } })
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await screen.findByTestId('archive-failed')
    await vi.waitFor(() =>
      expect(screen.getByTestId('archive-confirm-submit')).not.toHaveAttribute('aria-disabled'),
    )
    expect(input).toHaveValue('Oleksiy Kovalenko')
    expect(status()).not.toHaveTextContent(CHANGED)
  })

  it('two Enter presses before the next render send one DELETE', async () => {
    get.mockResolvedValue({ data: { ...EMPTY_HR, teamsCount: 1 } })
    renderPage()
    fireEvent.click(screen.getByText('open'))
    const input = await screen.findByTestId('archive-confirm-name-input')
    // A long name without spaces wraps inside the dialog; happy-dom runs no layout, so the class.
    expect(screen.getByRole('alertdialog').innerHTML).toContain('text-sm break-words')
    fireEvent.change(input, { target: { value: 'Oleksiy Kovalenko' } })
    act(() => {
      fireEvent.keyDown(input, { key: 'Enter' })
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(await screen.findByRole('group', { name: ARCHIVED })).toBeInTheDocument()
    expect(del).toHaveBeenCalledTimes(1)
  })

  it('offline the archive fails at once and is not sent after a reconnect', async () => {
    renderPage()
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-plain-confirm')
    get.mockRejectedValue(new Error('Network Error'))
    act(() => onlineManager.setOnline(false))
    try {
      fireEvent.click(screen.getByTestId('archive-confirm-submit'))
      expect(await screen.findByTestId('archive-impact-error')).toBeInTheDocument()
      expect(status()).toBeEmptyDOMElement()
      expect(findWrite(WRITE)).toBeUndefined()
    } finally {
      get.mockResolvedValue({ data: EMPTY_HR })
      act(() => onlineManager.setOnline(true))
    }
    await act(async () => new Promise<void>((done) => setTimeout(done, 0)))
    expect(del).not.toHaveBeenCalled()
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
  })

  it('with the app defaults a failed check is not asked again behind the press (SOL-U3B2-H-1)', async () => {
    renderPage(<Page />, createQueryClient())
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-plain-confirm')
    get.mockRejectedValueOnce(new Error('Network Error'))
    act(() => onlineManager.setOnline(false))
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    act(() => onlineManager.setOnline(true))
    // The app default retries once after 1 s; the network is back by then.
    await act(async () => new Promise<void>((done) => setTimeout(done, 1300)))
    expect(del).not.toHaveBeenCalled()
    // The third is the shown impact, loaded anew after the reconnect.
    expect(get).toHaveBeenCalledTimes(3)
    expect(screen.getByTestId('archive-impact-error')).toBeInTheDocument()
  })

  it('does not join a refetch that started just before the press and is retried (SOL-U4A-H-1)', async () => {
    const { qc } = renderPage(<Page />, createQueryClient())
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-plain-confirm')
    get.mockRejectedValueOnce(new Error('Network Error'))
    get.mockRejectedValueOnce(new Error('Network Error'))
    // Not flushed: the button is still the one from before the refetch.
    const refetch = qc.refetchQueries({ queryKey: ['users-archive-impact', HR.id] })
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    expect(await screen.findByTestId('archive-impact-error')).toBeInTheDocument()
    expect(get).toHaveBeenCalledTimes(3)
    // The refetch is retried after 1 s and succeeds: the pressed archive stays dead.
    await act(() => refetch)
    expect(get).toHaveBeenCalledTimes(4)
    expect(del).not.toHaveBeenCalled()
    expect(screen.getByTestId('archive-impact-error')).toBeInTheDocument()
    expect(screen.getByTestId('archive-confirm-submit')).toHaveAttribute('aria-disabled', 'true')
  })

  it('does not join a refetch that waits for the window to be focused (SOL-U4A-H-1)', async () => {
    const { qc } = renderPage(<Page />, createQueryClient())
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-plain-confirm')
    const key = ['users-archive-impact', HR.id]
    const held: Array<() => void> = []
    try {
      // Held back: the press comes before the render that would show the paused refetch.
      notifyManager.setScheduler((flush) => held.push(flush))
      focusManager.setFocused(false)
      get.mockRejectedValueOnce(new Error('Network Error'))
      get.mockRejectedValueOnce(new Error('Network Error'))
      const refetch = qc.refetchQueries({ queryKey: key })
      await vi.waitFor(() => expect(qc.getQueryState(key)?.fetchStatus).toBe('paused'), 3000)
      fireEvent.click(screen.getByTestId('archive-confirm-submit'))
      notifyManager.setScheduler((flush) => setTimeout(flush, 0))
      act(() => held.forEach((flush) => flush()))
      expect(await screen.findByTestId('archive-impact-error')).toBeInTheDocument()
      act(() => focusManager.setFocused(true))
      await act(() => refetch)
      expect(qc.getQueryState(key)?.status).toBe('success')
      expect(del).not.toHaveBeenCalled()
    } finally {
      notifyManager.setScheduler((flush) => setTimeout(flush, 0))
      focusManager.setFocused(undefined)
    }
  })

  it('an older answer still on its way does not replace the one just checked', async () => {
    const { qc } = renderPage(<Page />, createQueryClient())
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-plain-confirm')
    let late!: (value: unknown) => void
    get.mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
    get.mockResolvedValueOnce({ data: { ...EMPTY_HR, teamsCount: 1 } })
    void qc.refetchQueries({ queryKey: ['users-archive-impact', HR.id] })
    let other!: (value: string) => void
    void qc.prefetchQuery({
      queryKey: ['other'],
      queryFn: () => new Promise<string>((resolve) => (other = resolve)),
    })
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    expect(await screen.findByTestId('archive-confirm-name-input')).toBeInTheDocument()
    await act(async () => {
      late({ data: EMPTY_HR })
      other('kept')
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(qc.getQueryData(['users-archive-impact', HR.id])).toMatchObject({ teamsCount: 1 })
    expect(screen.getByTestId('archive-confirm-name-input')).toBeInTheDocument()
    expect(qc.getQueryData(['other'])).toBe('kept')
    expect(del).not.toHaveBeenCalled()
  })

  it('an empty answer is no check', async () => {
    renderPage(<Page />, createQueryClient())
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-plain-confirm')
    get.mockResolvedValueOnce({ data: undefined })
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    expect(await screen.findByTestId('archive-impact-error')).toBeInTheDocument()
    expect(del).not.toHaveBeenCalled()
  })

  it('a DELETE that ends after the account changed leaves nothing in the next session (SOL-U3B-H-2)', async () => {
    let finish!: (value: unknown) => void
    del.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const { qc } = renderPage()
    qc.setQueryData(['users-admin', { archived: 'false' }], [HR])
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-plain-confirm')
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await vi.waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    act(() => clearSnackbars()) // what `auth.tsx` does on a changed account
    await act(async () => finish({ data: {} }))
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })
    expect(post).not.toHaveBeenCalled()
    // The archive did happen: a list the next session already loaded is stale.
    expect(qc.getQueryState(['users-admin', { archived: 'false' }])?.isInvalidated).toBe(true)
  })

  it('a failure that ends after the account changed says nothing either', async () => {
    let fail!: (reason: unknown) => void
    del.mockReturnValue(new Promise((_, reject) => (fail = reject)))
    renderPage()
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-plain-confirm')
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await vi.waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    act(() => clearSnackbars())
    await act(async () => fail(null))
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(findWrite(WRITE)).toBeUndefined()
  })

  it('an account changed during the check sends no DELETE under the new session', async () => {
    renderPage()
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-plain-confirm')
    let answer!: (value: unknown) => void
    get.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    act(() => clearSnackbars())
    await act(async () => answer({ data: EMPTY_HR }))
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(del).not.toHaveBeenCalled()
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
  })

  const REFUSED = { response: { status: 409, data: {} } }

  it('a failed undo stays with the unsettled writes, named', async () => {
    post.mockRejectedValue(REFUSED)
    renderPage()
    await confirmPlain()
    fireEvent.click(await undoButton())
    await vi.waitFor(() =>
      expect(findWrite('restore-u-1')).toMatchObject({ state: 'failed', name: HR.displayName }),
    )
  })

  /** Confirms, closes while the DELETE runs, and hands over its answer. */
  const closePending = async (qc?: QueryClient) => {
    let ok!: (value: unknown) => void
    let fail!: (reason: unknown) => void
    del.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        ok = resolve
        fail = reject
      }),
    )
    const view = renderPage(<Page />, qc)
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-plain-confirm')
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await vi.waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    fireEvent.click(closeButton())
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    return { ...view, ok, fail }
  }

  it('closed while it runs: a success ends the entry and offers the undo', async () => {
    const { ok } = await closePending()
    expect(findWrite(WRITE)).toMatchObject({
      kind: 'archive',
      state: 'pending',
      name: HR.displayName,
      userId: 'u-1',
      open: false,
      holdsValues: false,
    })
    await act(async () => ok({ data: {} }))
    expect(await undoButton()).toBeInTheDocument()
    expect(findWrite(WRITE)).toBeUndefined()
  })

  // M-1, spec §2.9.5.
  it.each([
    ['done', true],
    ['refused', false],
  ])('the page is held while it runs, closed too, and let go once it is %s', async (_, works) => {
    const held = () => blocker.mock.calls.at(-1)?.[0].disabled === false
    const { ok, fail } = await closePending()
    expect(held()).toBe(true)
    await act(async () => (works ? ok({ data: {} }) : fail(REFUSED)))
    await vi.waitFor(() => expect(held()).toBe(false))
  })

  it.each([1280, 375])('at %i leaving asks: stay keeps the page, close goes on', async (width) => {
    const { happyDOM } = window as unknown as {
      happyDOM: { setViewport(v: { width: number }): void }
    }
    happyDOM.setViewport({ width })
    const blocked = { status: 'blocked', proceed: vi.fn(), reset: vi.fn() }
    blocker.mockImplementation(({ disabled }) => (disabled ? { status: 'idle' } : blocked))
    try {
      del.mockReturnValueOnce(new Promise(() => {}))
      renderPage()
      fireEvent.click(screen.getByText('open'))
      await screen.findByTestId('archive-plain-confirm')
      expect(screen.queryByTestId('user-dialog-leave')).toBeNull()
      fireEvent.click(screen.getByTestId('archive-confirm-submit'))
      const card = await screen.findByTestId('user-dialog-leave')
      expect(card).toHaveTextContent('Залишити сторінку?')
      expect(card).toHaveTextContent('Запит ще виконується, вихід зі сторінки його не скасує.')
      expect(card).not.toHaveTextContent('форм')
      expect(screen.getByTestId('user-dialog-leave-act')).toHaveTextContent('Вийти')
      fireEvent.click(screen.getByTestId('user-dialog-leave-safe'))
      expect(blocked.reset).toHaveBeenCalledOnce()
      expect(blocked.proceed).not.toHaveBeenCalled()
      fireEvent.click(screen.getByTestId('user-dialog-leave-act'))
      expect(blocked.proceed).toHaveBeenCalledOnce()
    } finally {
      blocker.mockImplementation(() => ({ status: 'idle' }))
      happyDOM.setViewport({ width: 1024 })
    }
  })

  it('an answer for a closed dialog does not close another user’s one', async () => {
    const { ok } = await closePending()
    fireEvent.click(screen.getByText('open other'))
    await screen.findByTestId('archive-plain-confirm')
    await act(async () => ok({ data: {} }))
    await vi.waitFor(() => expect(findWrite(WRITE)).toBeUndefined())
    expect(screen.getByTestId('archive-confirm-user-name')).toHaveTextContent('Ірина Мельник')
  })

  it('a closed dialog keeps its state under another user’s one, once per user', async () => {
    const { fail } = await closePending()
    fireEvent.click(screen.getByText('open other'))
    await screen.findByTestId('archive-plain-confirm')
    await act(async () => fail(REFUSED))
    const problems = vi.spyOn(console, 'error').mockImplementation(() => {})
    fireEvent.click(screen.getByText('open'))
    expect(await screen.findByTestId('archive-failed')).toBeInTheDocument()
    fireEvent.click(screen.getByText('open other'))
    fireEvent.click(screen.getByText('open'))
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1)
    // Two of one user would share a key.
    expect(problems).not.toHaveBeenCalled()
    problems.mockRestore()
  })

  it('the typed name waits too, while another user is asked about', async () => {
    get.mockResolvedValue({ data: { ...EMPTY_HR, teamsCount: 1 } })
    let fail!: (reason: unknown) => void
    del.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    renderPage()
    fireEvent.click(screen.getByText('open'))
    const input = await screen.findByTestId('archive-confirm-name-input')
    fireEvent.change(input, { target: { value: HR.displayName } })
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await vi.waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByText('open other'))
    await act(async () => fail(REFUSED))
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-failed')
    expect(await screen.findByTestId('archive-confirm-name-input')).toHaveValue(HR.displayName)
  })

  it('a list that was read again shows its newer data in the one dialog of that user', async () => {
    const problems = vi.spyOn(console, 'error').mockImplementation(() => {})
    renderPage()
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-plain-confirm')
    fireEvent.click(screen.getByText('open newer'))
    expect(screen.getByTestId('archive-confirm-user-name')).toHaveTextContent('Нове Ім’я')
    // Two of one user would share a key.
    expect(problems).not.toHaveBeenCalled()
    problems.mockRestore()
  })

  it('a banner that was hidden takes the typed name and the failure with it', async () => {
    get.mockResolvedValue({ data: { ...EMPTY_HR, teamsCount: 1 } })
    let fail!: (reason: unknown) => void
    del.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    renderPage()
    const open = async () => {
      fireEvent.click(screen.getByText('open'))
      return screen.findByTestId('archive-confirm-name-input')
    }
    fireEvent.change(await open(), { target: { value: HR.displayName } })
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await vi.waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    fireEvent.click(closeButton())
    await act(async () => fail(REFUSED))
    act(() => dropWrite(WRITE))
    expect(await open()).toHaveValue('')
    expect(screen.queryByTestId('archive-failed')).toBeNull()
  })

  it('a check of the impact that failed keeps the typed name', async () => {
    get.mockResolvedValue({ data: { ...EMPTY_HR, teamsCount: 1 } })
    renderPage()
    fireEvent.click(screen.getByText('open'))
    const input = await screen.findByTestId('archive-confirm-name-input')
    fireEvent.change(input, { target: { value: HR.displayName } })
    get.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await screen.findByTestId('archive-impact-error')
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId('archive-confirm-name-input')).toHaveValue(HR.displayName)
  })

  it('closed and refused: the retry asks for the impact again, then sends', async () => {
    const { fail } = await closePending()
    const asked = get.mock.calls.length
    await act(async () => fail(REFUSED))
    expect(findWrite(WRITE)?.state).toBe('failed')
    // Nobody looks at the impact of a closed dialog.
    expect(get).toHaveBeenCalledTimes(asked)
    act(() => findWrite(WRITE)?.onRetry?.())
    await vi.waitFor(() => expect(del).toHaveBeenCalledTimes(2))
    expect(get.mock.calls.length).toBeGreaterThan(asked)
    expect(await undoButton()).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('a retry whose check has no answer stays a failure above the list', async () => {
    const { fail } = await closePending()
    await act(async () => fail(REFUSED))
    get.mockRejectedValueOnce(new Error('offline'))
    act(() => findWrite(WRITE)?.onRetry?.())
    await vi.waitFor(() => expect(findWrite(WRITE)?.state).toBe('failed'))
    // The retry's own callback comes a few ticks later.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(del).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('a retry that finds an impact sends nothing and opens the typed confirm', async () => {
    const { fail } = await closePending()
    await act(async () => fail(REFUSED))
    get.mockResolvedValue({ data: { ...EMPTY_HR, teamsCount: 1 } })
    act(() => findWrite(WRITE)?.onRetry?.())
    expect(await screen.findByTestId('archive-confirm-name-input')).toHaveValue('')
    expect(del).toHaveBeenCalledTimes(1)
  })

  it('an archive with an impact has no blind retry: its banner opens the dialog', async () => {
    get.mockResolvedValue({ data: { ...EMPTY_HR, teamsCount: 1 } })
    del.mockRejectedValue(REFUSED)
    renderPage()
    fireEvent.click(screen.getByText('open'))
    const input = await screen.findByTestId('archive-confirm-name-input')
    fireEvent.change(input, { target: { value: HR.displayName } })
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await screen.findByTestId('archive-failed')
    expect(findWrite(WRITE)?.onRetry).toBeUndefined()
    // Seen and closed: nothing is left to say.
    fireEvent.click(closeButton())
    expect(findWrite(WRITE)).toBeUndefined()
  })

  it.each([
    ['a changed impact', { ...EMPTY_HR, teamsCount: 1 }, false],
    ['no impact answer', null, true],
  ])('closed during the check, %s: failed, and nothing was sent', async (_, data, retry) => {
    renderPage()
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-plain-confirm')
    let answer!: (value: unknown) => void
    let refuse!: (reason: unknown) => void
    get.mockReturnValue(
      new Promise((resolve, reject) => {
        answer = resolve
        refuse = reject
      }),
    )
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    fireEvent.click(await vi.waitFor(closeButton))
    await act(async () => (data ? answer({ data }) : refuse(new Error('Network Error'))))
    await vi.waitFor(() => expect(findWrite(WRITE)?.state).toBe('failed'))
    expect(Boolean(findWrite(WRITE)?.onRetry)).toBe(retry)
    expect(del).not.toHaveBeenCalled()
  })

  describe('without an answer', () => {
    const lost = async () => {
      del.mockRejectedValueOnce(new Error('Network Error'))
      renderPage()
      fireEvent.click(screen.getByText('open'))
      await screen.findByTestId('archive-plain-confirm')
      fireEvent.click(screen.getByTestId('archive-confirm-submit'))
      return screen.findByTestId('archive-unknown')
    }
    const check = () => screen.getByTestId('archive-check')
    // Somebody else in the archive stands first: the answer is about the person asked for.
    const list = (archivedAt: string | null) => ({
      data: [
        { ...HR, id: 'u-0', archivedAt: '2026-01-01T00:00:00Z' },
        { ...HR, archivedAt },
      ],
    })

    it('the dialog says so and asks the server instead of sending again', async () => {
      expect(await lost()).toHaveTextContent(
        'Невідомо, чи користувача архівованоВідповідь не надійшла. «Перевірити» оновить список і покаже, чи користувача архівовано.',
      )
      expect(screen.queryByTestId('archive-confirm-submit')).not.toBeInTheDocument()
      let answer!: (value: unknown) => void
      get.mockReturnValue(new Promise((resolve) => (answer = resolve)))
      expect(check()).toHaveClass('pointer-coarse:h-11')
      expect(check()).not.toHaveAttribute('aria-disabled')
      expect(check()).not.toHaveAttribute('aria-busy')
      fireEvent.click(check())
      expect(check()).toHaveTextContent('Перевірити')
      expect(check()).toHaveAttribute('aria-disabled', 'true')
      expect(check()).toHaveAttribute('aria-busy', 'true')
      await act(async () => answer(list('2026-12-23T10:00:00Z')))
      expect(await undoButton()).toBeInTheDocument()
      await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
      expect(del).toHaveBeenCalledTimes(1)
    })

    it('the undo after a check takes back the archive that the check found', async () => {
      await lost()
      get.mockResolvedValue(list('2026-12-23T10:00:00Z'))
      fireEvent.click(check())
      const undo = await undoButton()
      get.mockResolvedValue({ data: { user: { archivedAt: '2026-12-23T10:00:09Z' } } })
      fireEvent.click(undo)
      await vi.waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
      expect(post).not.toHaveBeenCalled()
    })

    it('not archived: the failure alert, a fresh impact, and the same confirm again', async () => {
      await lost()
      get.mockImplementation(async (url: string) =>
        url.startsWith('/users?') ? list(null) : { data: EMPTY_HR },
      )
      const asked = get.mock.calls.length
      fireEvent.click(check())
      expect(await screen.findByTestId('archive-failed')).toHaveTextContent(/Нічого не змінено\.$/)
      expect(screen.getByTestId('archive-confirm-submit')).toBeInTheDocument()
      expect(get.mock.calls.length).toBe(asked + 2)
    })

    it('a check without an answer keeps the question open', async () => {
      const alert = await lost()
      get.mockRejectedValue(new Error('Network Error'))
      fireEvent.click(check())
      await vi.waitFor(() =>
        expect(alert).toHaveTextContent('Перевірка не вдалася. Спробуйте ще раз.'),
      )
      expect(check()).toHaveTextContent('Перевірити')
      expect(check()).not.toHaveAttribute('aria-disabled')
    })

    it('a list without the person is no failure: it says what is known, and can be asked again', async () => {
      const alert = await lost()
      get.mockResolvedValue({ data: [] })
      fireEvent.click(check())
      await vi.waitFor(() =>
        expect(alert).toHaveTextContent(
          'Цієї людини вже немає у списку. Результат не підтверджено.',
        ),
      )
      expect(alert).not.toHaveTextContent('Перевірка не вдалася')
      expect(screen.queryByTestId('archive-confirm-submit')).not.toBeInTheDocument()
      expect(del).toHaveBeenCalledTimes(1)

      get.mockRejectedValue(new Error('Network Error'))
      fireEvent.click(check())
      await vi.waitFor(() =>
        expect(alert).toHaveTextContent('Перевірка не вдалася. Спробуйте ще раз.'),
      )
    })

    it('closed it stays a question; once hidden, the next open starts afresh', async () => {
      await lost()
      fireEvent.click(closeButton())
      expect(findWrite(WRITE)).toMatchObject({ state: 'unknown', open: false })
      act(() => findWrite(WRITE)?.onOpen?.())
      expect(await screen.findByTestId('archive-unknown')).toBeInTheDocument()
      fireEvent.click(closeButton())
      act(() => dropWrite(WRITE))
      fireEvent.click(screen.getByText('open'))
      await screen.findByTestId('archive-plain-confirm')
      expect(screen.queryByTestId('archive-unknown')).not.toBeInTheDocument()
      expect(screen.queryByTestId('archive-failed')).not.toBeInTheDocument()
    })
  })

  it('every open asks for a fresh impact: a cached empty one never allows a plain confirm', async () => {
    renderPage()
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-plain-confirm')
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())

    let answer!: (value: unknown) => void
    get.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    fireEvent.click(screen.getByText('open'))
    expect(await screen.findByTestId('archive-impact-loading')).toBeInTheDocument()
    expect(screen.queryByTestId('archive-plain-confirm')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    expect(del).not.toHaveBeenCalled()

    await act(async () => answer({ data: { ...EMPTY_HR, teamsCount: 1 } }))
    expect(await screen.findByTestId('archive-confirm-name-input')).toBeInTheDocument()
  })

  it('a failed archive keeps the dialog and refetches the impact before the next press (§2.9.3)', async () => {
    del.mockRejectedValueOnce(REFUSED)
    renderPage()
    fireEvent.click(screen.getByText('open'))
    await screen.findByTestId('archive-plain-confirm')
    let answer!: (value: unknown) => void
    get
      .mockResolvedValueOnce({ data: EMPTY_HR })
      .mockReturnValue(new Promise((resolve) => (answer = resolve)))
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    await screen.findByTestId('archive-failed')
    // The open, the check before the DELETE, the refetch after it.
    expect(get).toHaveBeenCalledTimes(3)
    // The text stays where it is, only the button waits.
    expect(screen.getByTestId('archive-plain-confirm')).toBeInTheDocument()
    expect(screen.getByTestId('archive-confirm-submit')).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(screen.getByTestId('archive-confirm-submit'))
    expect(del).toHaveBeenCalledTimes(1)

    await act(async () => answer({ data: { ...EMPTY_HR, teamsCount: 1 } }))
    expect(await screen.findByTestId('archive-confirm-name-input')).toBeInTheDocument()
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
  })
})

// Spec §2.9 and the `archive-*-375` frames: under 640 px the same confirm is a bottom sheet.
describe('ArchiveUserConfirmDialog (users list): main’s #1892 and #1900', () => {
  const get = api.get as ReturnType<typeof vi.fn>
  const del = api.delete as ReturnType<typeof vi.fn>
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => onlineManager.setOnline(true))
  const typeName = async () =>
    fireEvent.change(await screen.findByTestId('archive-confirm-name-input'), {
      target: { value: 'Oleksiy Kovalenko' },
    })
  const submit = () => screen.getByTestId('archive-confirm-submit')

  it('a failed refresh of the impact closes the archive again, also over older numbers', async () => {
    get.mockResolvedValue({ data: { type: 'user', role: 'ADMIN', noDependencies: true } })
    const { queryClient } = renderDialog(makeUser({}))
    await typeName()
    await vi.waitFor(() => expect(submit()).not.toHaveAttribute('aria-disabled'))
    get.mockRejectedValue(new Error('network down'))
    await act(() => queryClient.invalidateQueries())

    expect(await screen.findByTestId('archive-impact-error')).toBeInTheDocument()
    expect(submit()).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(submit())
    expect(del).not.toHaveBeenCalled()
  })

  it.each([
    ['SENIOR', [['teams'], ['projects']]],
    ['DROP', [['teams'], ['projects']]],
    ['JUNIOR', []],
  ] as const)(
    '%s archived without an answer: the catalog text, the lists refetch, the dialog stays (#1880)',
    async (role, more) => {
      get.mockResolvedValue({
        data: { type: 'user', role, teamsCount: 1, pendingTransactions: [] },
      })
      del.mockRejectedValue(SAVED_VIEW_ERROR)
      const { queryClient, onClose } = renderDialog(makeUser({ role }))
      const refresh = vi.spyOn(queryClient, 'invalidateQueries')
      await typeName()
      fireEvent.click(submit())

      await vi.waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(SAVED_VIEW_TEXT))
      expect(refresh.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
        ['users-admin'],
        ['users'],
        ['user-profile', 'u-1'],
        ...more,
      ])
      expect(onClose).not.toHaveBeenCalled()
      expect(findWrite(WRITE)).toBeUndefined()
      expect(screen.queryByTestId('archive-failed')).toBeNull()
      expect(screen.queryByTestId('archive-unknown')).toBeNull()
    },
  )

  it('another archive error does not refetch the lists', async () => {
    get.mockResolvedValue({
      data: { type: 'user', role: 'SENIOR', teamsCount: 1, pendingTransactions: [] },
    })
    del.mockRejectedValue({ response: { status: 403, data: {} } })
    const { queryClient } = renderDialog(makeUser({ role: 'SENIOR' }))
    const refresh = vi.spyOn(queryClient, 'invalidateQueries')
    await typeName()
    fireEvent.click(submit())
    expect(await screen.findByTestId('archive-failed')).toBeInTheDocument()
    expect(refresh).not.toHaveBeenCalled()
  })

  it('opened offline: the error shows instead of the skeleton, the reconnect loads the consequences', async () => {
    onlineManager.setOnline(false)
    get.mockRejectedValue(new Error('Network Error'))
    renderDialog(makeUser({ role: 'ADMIN' }))
    expect(await screen.findByTestId('archive-impact-error')).toBeInTheDocument()
    expect(screen.queryByTestId('archive-impact-loading')).toBeNull()
    get.mockResolvedValue({ data: { type: 'user', role: 'ADMIN', noDependencies: true } })
    act(() => onlineManager.setOnline(true))
    expect(await screen.findByTestId('archive-confirm-name-input')).toBeInTheDocument()
    expect(screen.queryByTestId('archive-impact-error')).toBeNull()
  })
})

describe('ArchiveUserConfirmDialog (users list): the phone sheet', () => {
  const get = api.get as ReturnType<typeof vi.fn>
  const del = api.delete as ReturnType<typeof vi.fn>
  const HR = makeUser({ role: 'HR' })
  const TYPED = { type: 'user', role: 'HR', teamsCount: 1 }
  const SUMMARY = 'archive-impact-summary'
  const FULL = 'archive-warning-hr'
  const realMatchMedia = window.matchMedia

  beforeEach(() => {
    vi.clearAllMocks()
    get.mockResolvedValue({ data: TYPED })
    del.mockResolvedValue({ data: {} })
    // No `min-width` query matches: a phone, as `useDeviceClass` reads it.
    window.matchMedia = ((media: string) => ({
      matches: false,
      media,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia
  })
  afterEach(() => {
    window.matchMedia = realMatchMedia
  })

  const submit = () => screen.getByTestId('archive-confirm-submit')
  const cancel = () => screen.getByRole('button', { name: 'Скасувати' })
  const nameField = () => screen.findByTestId('archive-confirm-name-input')

  it('«Перевірити» is a finger target too', async () => {
    get.mockResolvedValue({ data: { ...TYPED, teamsCount: 0, pendingTransactions: [] } })
    del.mockRejectedValueOnce(new Error('Network Error'))
    renderDialog(HR)
    await screen.findByTestId('archive-plain-confirm')
    fireEvent.click(submit())
    expect(await screen.findByTestId('archive-check')).toHaveClass('h-11', 'w-full')
  })
  const typeName = (input: HTMLElement) => {
    act(() => input.focus())
    fireEvent.change(input, { target: { value: 'Oleksiy Kovalenko' } })
  }

  it('is a sheet named «Архівувати» that does not open the keyboard, with one button in its bar', async () => {
    renderDialog(HR)
    const input = await nameField()
    const sheet = screen.getByRole('alertdialog', { name: 'Архівувати' })
    expect(sheet).toHaveAttribute('data-presentation', 'bottom')
    expect(sheet).toHaveAccessibleDescription('Oleksiy Kovalenko більше не зможе увійти в CRM.')
    expect(sheet.textContent.match(/Профіль можна відновити з архіву/g)).toHaveLength(1)
    expect(within(sheet).getAllByRole('button')).toEqual([cancel(), submit()])
    expect(submit()).toHaveClass('h-11', 'w-full')
    expect(input).toHaveClass('h-11')
    // The empty notice place lies over the impact: it neither hides it nor takes its taps.
    const notice = within(sheet).getByRole('status')
    expect(notice).toHaveClass('pointer-events-none')
    expect(notice).not.toHaveClass('bg-card')
    // The keyboard would cover the impact, so the field waits for a tap.
    expect(input).not.toHaveFocus()
    expect(screen.getByTestId(FULL)).toBeInTheDocument()
    expect(screen.queryByTestId(SUMMARY)).not.toBeInTheDocument()
  })

  it('folds the impact and the payments into one line while the name is typed', async () => {
    const pendingTransactions = [
      { id: 't', type: 'SALARY', salaryMonth: '2026-07', amount: '5.00', currency: 'USD' },
    ]
    get.mockResolvedValue({ data: { ...TYPED, pendingTransactions } })
    renderDialog(HR)
    const input = await nameField()
    expect(screen.getByTestId('archive-pending-transactions-warning')).toBeInTheDocument()
    act(() => input.focus())
    expect(screen.getByTestId(SUMMARY)).toHaveTextContent('1 незакрита транзакція')
    expect(screen.queryByTestId(FULL)).not.toBeInTheDocument()
    expect(screen.queryByTestId('archive-pending-transactions-warning')).not.toBeInTheDocument()
    expect(input).toHaveFocus()
    act(() => input.blur())
    expect(screen.getByTestId(FULL)).toBeInTheDocument()
    expect(screen.queryByTestId(SUMMARY)).not.toBeInTheDocument()
  })

  it('a press on the button leaves the focus in the name field, so nothing moves under it', async () => {
    renderDialog(HR)
    const input = await nameField()
    // `fireEvent` returns false for a prevented default.
    expect(fireEvent.mouseDown(submit())).toBe(true)
    typeName(input)
    expect(fireEvent.mouseDown(submit())).toBe(false)
  })

  it('the archive runs on when the sheet is closed; an answer closes only an open one', async () => {
    let finish!: (value: unknown) => void
    del.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const { onClose } = renderDialog(HR)
    typeName(await nameField())
    fireEvent.click(submit())
    await vi.waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    expect(submit()).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId(SUMMARY)).toBeInTheDocument()
    fireEvent.click(closeButton())
    expect(onClose).toHaveBeenCalledTimes(1)
    // This page never took the user away, so the sheet still counts as open.
    await act(async () => finish({ data: {} }))
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(2))
  })

  it('stays folded while the archive runs and shows the whole impact again when it fails', async () => {
    let fail!: (reason: unknown) => void
    del.mockReturnValue(new Promise((_, reject) => (fail = reject)))
    renderDialog(HR)
    const input = await nameField()
    typeName(input)
    fireEvent.click(submit())
    await vi.waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    act(() => input.blur())
    expect(screen.getByTestId(SUMMARY)).toBeInTheDocument()
    await act(async () => fail(new Error('500')))
    expect(await screen.findByTestId(FULL)).toBeInTheDocument()
    expect(input).toHaveValue('Oleksiy Kovalenko')
  })

  it('does not unfold while it slides out, and opens unfolded again', async () => {
    const onClose = vi.fn()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const tree = (user: UserProfileDto | null) => (
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <ArchiveUserConfirmDialog
            user={user}
            canRestore={() => true}
            onClose={onClose}
            onReopen={vi.fn()}
          />
        </QueryClientProvider>
      </I18nTestProvider>
    )
    const { rerender } = render(tree(HR))
    const input = await nameField()
    typeName(input)
    fireEvent.click(cancel())
    expect(screen.getByTestId(SUMMARY)).toBeInTheDocument()
    // The exit animation never ends here, so the closing sheet stays in the DOM.
    const sheet = screen.getByRole('alertdialog')
    const running = { finished: new Promise<never>(() => {}), playState: 'running' } as unknown
    sheet.getAnimations = () => [running as Animation]
    rerender(tree(null))
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect(screen.getByTestId(SUMMARY)).toBeInTheDocument()
    expect(screen.queryByTestId(FULL)).not.toBeInTheDocument()
    rerender(tree(HR))
    expect(await screen.findByTestId(FULL)).toBeInTheDocument()
    expect(screen.queryByTestId(SUMMARY)).not.toBeInTheDocument()
  })

  it('stays folded when the archive is done, until it has slid out', async () => {
    const { onClose } = renderDialog(HR)
    typeName(await nameField())
    fireEvent.click(submit())
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(submit()).not.toHaveAttribute('aria-busy'))
    expect(del).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId(SUMMARY)).toBeInTheDocument()
    expect(screen.queryByTestId(FULL)).not.toBeInTheDocument()
  })

  it('folds again when the button is pressed from the keyboard, until it has closed (SOL-U4A-M-3)', async () => {
    let finish!: (value: unknown) => void
    del.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const { onClose } = renderDialog(HR)
    typeName(await nameField())
    act(() => submit().focus())
    expect(screen.getByTestId(FULL)).toBeInTheDocument()
    fireEvent.click(submit())
    await vi.waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    expect(submit()).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId(SUMMARY)).toBeInTheDocument()
    await act(async () => finish({ data: {} }))
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId(SUMMARY)).toBeInTheDocument()
  })

  it('is folded when a pending desktop confirm becomes a phone one (SOL-U4A-M-3)', async () => {
    let desktop = true
    const listeners = new Set<() => void>()
    window.matchMedia = ((media: string) => ({
      get matches() {
        return desktop
      },
      media,
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    })) as unknown as typeof window.matchMedia
    del.mockReturnValue(new Promise(() => {}))
    renderDialog(HR)
    typeName(await nameField())
    act(() => submit().focus())
    fireEvent.click(submit())
    await vi.waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId(FULL)).toBeInTheDocument()
    desktop = false
    act(() => listeners.forEach((listener) => listener()))
    expect(screen.getByTestId(SUMMARY)).toBeInTheDocument()
    expect(submit()).toHaveAttribute('aria-busy', 'true')
  })

  it('«Скасувати» closes it and forgets the typed name', async () => {
    const { onClose } = renderDialog(HR)
    const input = await nameField()
    typeName(input)
    fireEvent.click(cancel())
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(input).toHaveValue('')
  })

  it('changed data shows in full again with the notice, until the name is typed anew', async () => {
    renderDialog(HR)
    const input = await nameField()
    typeName(input)
    get.mockResolvedValue({ data: { ...TYPED, teamsCount: 2 } })
    fireEvent.click(submit())
    await vi.waitFor(() =>
      expect(within(screen.getByRole('alertdialog')).getByRole('status')).toHaveTextContent(
        'Дані змінилися. Перевірте їх і підтвердьте ще раз.',
      ),
    )
    expect(within(screen.getByRole('alertdialog')).getByRole('status')).toHaveClass('bg-card')
    expect(screen.getByTestId(FULL)).toHaveTextContent('2 команд')
    expect(input).toHaveFocus()
    fireEvent.change(input, { target: { value: 'O' } })
    expect(screen.getByTestId(SUMMARY)).toHaveTextContent('2 команд')
    expect(del).not.toHaveBeenCalled()
  })

  it('a failed impact still names the person', async () => {
    get.mockRejectedValue(new Error('500'))
    renderDialog(HR)
    expect(await screen.findByTestId('archive-impact-error')).toBeInTheDocument()
    expect(screen.getByText('Користувач:')).toHaveTextContent('Користувач: Oleksiy Kovalenko')
  })
})
