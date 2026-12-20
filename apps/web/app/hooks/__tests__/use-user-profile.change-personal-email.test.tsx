/**
 * useChangePersonalEmail / useResendPersonalEmailInvite — mutation-gate
 * closure (security-review PR #623 round 5): this file had zero prior
 * coverage of either hook's `onSuccess` toast branching, so the gate found
 * every conditional inside both callbacks surviving unmutated.
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi, beforeEach } from 'vitest'
// task-i18n-stage3a (Task 2) — both hooks now call `useLingui()` for their
// toasts, which needs an `I18nProvider` in the tree or `useLingui()` throws
// before the mutation callbacks even run.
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

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import { useChangePersonalEmail, useResendPersonalEmailInvite } from '../use-user-profile'

/** Fires the given mutation once on click and exposes nothing else — the
 * hooks under test are pure side-effect (toast) machines, so a tiny probe
 * component is enough; no need for `renderHook` + manual `act()` wrangling
 * across an async mutation. Generic over the mutation's own variables type
 * (`string | null` for `useChangePersonalEmail`, `void` for
 * `useResendPersonalEmailInvite`) — `react-query`'s `UseMutateFunction` is
 * contravariant in its parameter, so a widened `unknown` signature here is
 * not assignable to it; matching the real type is required, not cosmetic. */
function MutationProbe<TVariables>({
  hook,
  arg,
}: {
  hook: () => { mutate: (variables: TVariables) => void }
  arg: TVariables
}) {
  const mutation = hook()
  return (
    <button data-testid="fire" onClick={() => mutation.mutate(arg)}>
      fire
    </button>
  )
}

function renderProbe<TVariables>(
  hook: () => { mutate: (variables: TVariables) => void },
  arg: TVariables,
) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <MutationProbe hook={hook} arg={arg} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  return { qc }
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
})

describe('useChangePersonalEmail — onSuccess toast branches', () => {
  it('delivered === null (removal / no-op) → names the removed access, not a generic "saved"', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { ok: true, delivered: null },
    })
    renderProbe(() => useChangePersonalEmail('u-1'), null)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Особистий email видалено — увійти через нього більше не можна',
      ),
    )
  })

  it('delivered === true → the "email sent" success toast', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { ok: true, delivered: true },
    })
    renderProbe(() => useChangePersonalEmail('u-1'), 'new@example.com')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Запрошення надіслано на особистий email'),
    )
  })

  it('delivered === false → the delivery-FAILED error toast, not success', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { ok: true, delivered: false },
    })
    renderProbe(() => useChangePersonalEmail('u-1'), 'new@example.com')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Запрошення не надіслано — поштовий сервіс не відповів. Спробуйте ще раз за кілька хвилин',
      ),
    )
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('a rejected request shows the backend error message', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('Этот адрес уже занят другим пользователем.'),
    )
    renderProbe(() => useChangePersonalEmail('u-1'), 'taken@example.com')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Этот адрес уже занят другим пользователем.'),
    )
  })

  it('a rejected request with no backend message falls back to the generic sentence', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockRejectedValue({})
    renderProbe(() => useChangePersonalEmail('u-1'), 'taken@example.com')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося змінити особистий email. Спробуйте ще раз'),
    )
  })

  it('PATCHes the exact endpoint for this user with the given address', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { ok: true, delivered: true },
    })
    renderProbe(() => useChangePersonalEmail('u-42'), 'x@example.com')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith('/users/u-42/personal-email', {
        personalEmail: 'x@example.com',
      }),
    )
  })

  // mutation-gate closure (CI full-diff round): `qc.invalidateQueries({
  // queryKey: ['user-profile', userId] })` mutated three ways (empty object,
  // empty array, wrong string) and nothing here noticed — every other test
  // in this block only watches the TOAST, never the cache invalidation. A
  // mutant that stops (or misdirects) the invalidation would leave the
  // profile showing the pre-change value until an unrelated refetch.
  it('invalidates exactly the ["user-profile", userId] query on success', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { ok: true, delivered: true },
    })
    const { qc } = renderProbe(() => useChangePersonalEmail('u-77'), 'x@example.com')
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['user-profile', 'u-77'] }),
    )
  })
})

describe('useResendPersonalEmailInvite — onSuccess toast branches', () => {
  it('delivered === true → success toast', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { ok: true, delivered: true },
    })
    renderProbe(() => useResendPersonalEmailInvite('u-1'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Запрошення надіслано на особистий email'),
    )
  })

  it('delivered === false → delivery-failed error toast, not success', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { ok: true, delivered: false },
    })
    renderProbe(() => useResendPersonalEmailInvite('u-1'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Запрошення не надіслано — поштовий сервіс не відповів. Спробуйте ще раз за кілька хвилин',
      ),
    )
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('POSTs the exact resend-invite endpoint for this user', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { ok: true, delivered: true },
    })
    renderProbe(() => useResendPersonalEmailInvite('u-7'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/users/u-7/personal-email/resend-invite'),
    )
  })

  // mutation-gate closure (CI full-diff round): same class as
  // useChangePersonalEmail's own closure above — `qc.invalidateQueries({
  // queryKey: ['user-profile', userId] })` mutated three ways, unnoticed by
  // the toast-only tests above.
  it('invalidates exactly the ["user-profile", userId] query on success', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { ok: true, delivered: true },
    })
    const { qc } = renderProbe(() => useResendPersonalEmailInvite('u-9'), undefined)
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['user-profile', 'u-9'] }),
    )
  })

  // mutation-gate closure: `onError: (e: Error) => toast.error(...)` mutated
  // to `() => undefined` — every test above only exercises the SUCCESS
  // path, so a mutant that silently drops the error toast entirely went
  // unnoticed.
  it('a rejected request shows the backend error message, not silence', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Приглашение недействительно'))
    renderProbe(() => useResendPersonalEmailInvite('u-1'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Приглашение недействительно'),
    )
  })

  it('a rejected request with no backend message falls back to the generic sentence', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockRejectedValue({})
    renderProbe(() => useResendPersonalEmailInvite('u-1'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося надіслати запрошення. Спробуйте ще раз'),
    )
  })
})
