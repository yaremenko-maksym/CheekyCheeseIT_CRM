import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { API_ERROR_MESSAGES } from '@crm/shared'

/**
 * Fix-раунд 3 (task-680, SR-M-3). Same shape as `SignContractStep.spec.tsx`'s
 * impersonation coverage — under «войти как» the accept button is disabled,
 * the explanation is visible, and no accept request is ever sent.
 *
 * WHY vi.mock factories below reference module-level `const` bindings
 * declared AFTER the `vi.mock()` call — same rationale as
 * `SignContractStep.spec.tsx`: vitest hoists the `vi.mock()` CALL, not the
 * factory BODY, which only runs on first import (after every top-level
 * binding in this file is already initialised).
 */

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
  },
}))

const mockUser: { id: string; role: 'SENIOR'; impersonating: boolean } = {
  id: 'test-user-id',
  role: 'SENIOR',
  impersonating: false,
}
let userIsNull = false
const invalidate = vi.fn()

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: userIsNull ? null : { ...mockUser }, invalidate }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

// Import AFTER vi.mock declarations so hoisting resolves correctly.
import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { AcceptTosStep } from './AcceptTosStep'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

beforeEach(() => {
  i18n.load('uk', {})
  i18n.activate('uk')
})

function wrapper({ children }: { children: React.ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return (
    <I18nProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </I18nProvider>
  )
}

const TOS_VERSION = { id: 'tos-1', version: 1, bodyMarkdown: '# Terms', isActive: true }

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('AcceptTosStep', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.assign(mockUser, { id: 'test-user-id', impersonating: false })
    userIsNull = false
    vi.mocked(api.get).mockResolvedValue({ data: TOS_VERSION })
  })

  it('no published terms: says so, without a way to try again', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: null })
    render(<AcceptTosStep />, { wrapper })
    expect(await screen.findByText(/Умови використання не знайдено/)).toBeInTheDocument()
    expect(screen.queryByTestId('accept-tos-retry')).not.toBeInTheDocument()
  })

  it('renders the accept button and checkbox once ToS loads', async () => {
    render(<AcceptTosStep />, { wrapper })

    await waitFor(() => expect(screen.getByTestId('accept-tos-button')).toBeInTheDocument())
    expect(screen.getByTestId('accept-tos-checkbox')).toBeInTheDocument()
  })

  describe('under impersonation (backlog 212)', () => {
    beforeEach(() => {
      mockUser.impersonating = true
    })

    it('disables the accept button and shows the explanation; no request is sent', async () => {
      render(<AcceptTosStep />, { wrapper })

      const button = await screen.findByTestId('accept-tos-button')
      expect(button).toBeDisabled()
      expect(button).toHaveAttribute('aria-disabled', 'true')
      expect(button).toHaveAttribute('aria-describedby', 'accept-tos-explain-impersonating')

      const banner = screen.getByTestId('accept-tos-impersonating-banner')
      expect(banner.textContent).toBe(
        'Ви увійшли як інший співробітник — прийняти умови використання може лише він сам. Щоб діяти від свого імені, натисніть «Повернутися до свого профілю»',
      )
      expect(banner).toHaveAttribute('id', 'accept-tos-explain-impersonating')

      // Even checking the confirm box (the only other gate) must not enable
      // the accept request — impersonation overrides every other condition.
      const checkbox = screen.getByTestId('accept-tos-checkbox')
      checkbox.click()

      expect(screen.getByTestId('accept-tos-button')).toBeDisabled()
      // A disabled button does not fire its onClick handler in the DOM.
      button.click()
      expect(api.post).not.toHaveBeenCalled()
    })
  })

  describe('without impersonation', () => {
    it('renders no impersonation banner and gates the button only by the checkbox', async () => {
      render(<AcceptTosStep />, { wrapper })

      await screen.findByTestId('accept-tos-button')
      expect(screen.queryByTestId('accept-tos-impersonating-banner')).not.toBeInTheDocument()
      expect(screen.getByTestId('accept-tos-button')).toBeDisabled()

      const checkbox = screen.getByTestId('accept-tos-checkbox')
      checkbox.click()

      await waitFor(() => expect(screen.getByTestId('accept-tos-button')).not.toBeDisabled())
    })

    it('handles a null user without throwing (optional-chaining safety, backlog 212)', async () => {
      userIsNull = true

      expect(() => render(<AcceptTosStep />, { wrapper })).not.toThrow()
      await screen.findByTestId('accept-tos-button')
      // No impersonation is possible without a session user.
      expect(screen.queryByTestId('accept-tos-impersonating-banner')).not.toBeInTheDocument()
    })
  })

  /** PR #1730 QA-L-4: all tabs share one session cookie. */
  describe('another account signed in from another tab', () => {
    const accept = async () => {
      fireEvent.click(await screen.findByTestId('accept-tos-checkbox'))
      fireEvent.click(screen.getByTestId('accept-tos-button'))
      await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    }

    it('names the account the step was opened for, also when the page knows the new one', async () => {
      vi.mocked(api.post).mockResolvedValue({ data: {} })
      const { rerender } = render(<AcceptTosStep />, { wrapper })
      await screen.findByTestId('accept-tos-checkbox')
      mockUser.id = 'second-user-id'
      rerender(<AcceptTosStep />)

      await accept()
      expect(api.post).toHaveBeenCalledWith('/tos/accept', {
        userId: 'test-user-id',
        tosVersionId: 'tos-1',
      })
      await waitFor(() => expect(toast.success).toHaveBeenCalled())
      expect(invalidate).not.toHaveBeenCalled()
    })

    it('confirms the step for the account it was opened for, not for the one signed in by now', async () => {
      vi.mocked(api.post).mockResolvedValue({ data: {} })
      const queryClient = new QueryClient()
      queryClient.setQueryData(['auth', 'me'], { id: 'second-user-id' })
      queryClient.setQueryData(['onboarding-status'], { requiresTos: true })
      const step = () => (
        <I18nProvider i18n={i18n}>
          <QueryClientProvider client={queryClient}>
            <AcceptTosStep />
          </QueryClientProvider>
        </I18nProvider>
      )
      const { rerender } = render(step())
      await screen.findByTestId('accept-tos-checkbox')
      mockUser.id = 'second-user-id'
      rerender(step())

      await accept()
      await waitFor(() =>
        expect(queryClient.getQueryState(['onboarding-status'])?.isInvalidated).toBe(true),
      )
      expect(queryClient.getQueryData(['onboarding-status'])).toEqual({ requiresTos: true })
    })

    it.each([
      ['TOS_ACCEPT_ACCOUNT_CHANGED', 409, 1],
      ['TOS_ACCEPT_IMPERSONATION', 403, 0],
    ] as const)(
      '%s: says it; the account is asked for again only when it changed',
      async (code, status, asked) => {
        vi.mocked(api.post).mockRejectedValue({
          response: { status, data: { statusCode: status, code, message: 'x' } },
        })
        render(<AcceptTosStep />, { wrapper })

        await accept()
        await waitFor(() =>
          expect(toast.error).toHaveBeenCalledExactlyOnceWith(
            i18n._(API_ERROR_MESSAGES[code]),
            // the header above names who is signed in, so that toast must not cover it
            asked ? { position: 'bottom-center' } : undefined,
          ),
        )
        expect(invalidate).toHaveBeenCalledTimes(asked)
        expect(api.get).toHaveBeenCalledTimes(1)
        expect(toast.success).not.toHaveBeenCalled()
      },
    )

    it('an error without any text of its own gets the text of this step', async () => {
      vi.mocked(api.post).mockRejectedValue({})
      render(<AcceptTosStep />, { wrapper })

      await accept()
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledExactlyOnceWith(
          'Не вдалося прийняти Умови використання',
          undefined,
        ),
      )
      expect(invalidate).not.toHaveBeenCalled()
    })

    it('pressed offline: the version of the click is sent, also when the tick is gone by then', async () => {
      vi.mocked(api.post).mockResolvedValue({ data: {} })
      render(<AcceptTosStep />, { wrapper })
      const checkbox = await screen.findByTestId('accept-tos-checkbox')
      onlineManager.setOnline(false)
      try {
        fireEvent.click(checkbox)
        fireEvent.click(screen.getByTestId('accept-tos-button'))
        await screen.findByText('Приймаємо…')
        fireEvent.click(checkbox)
        expect(checkbox).not.toBeChecked()
        expect(api.post).not.toHaveBeenCalled()
      } finally {
        act(() => onlineManager.setOnline(true))
      }
      await waitFor(() =>
        expect(api.post).toHaveBeenCalledExactlyOnceWith('/tos/accept', {
          userId: 'test-user-id',
          tosVersionId: 'tos-1',
        }),
      )
    })

    it('TOS_VERSION_CHANGED and the same text again: the tick is gone', async () => {
      vi.mocked(api.post).mockRejectedValueOnce({
        response: {
          status: 409,
          data: { statusCode: 409, code: 'TOS_VERSION_CHANGED', message: 'x' },
        },
      })
      render(<AcceptTosStep />, { wrapper })
      await screen.findByTestId('accept-tos-checkbox')
      await accept()
      await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2))
      expect(await screen.findByTestId('accept-tos-checkbox')).not.toBeChecked()
    })

    it('TOS_VERSION_CHANGED after the user left the page: the old text is dropped', async () => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      let refuse = (_: unknown) => {}
      vi.mocked(api.post).mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)))
      const { unmount } = render(
        <I18nProvider i18n={i18n}>
          <QueryClientProvider client={client}>
            <AcceptTosStep />
          </QueryClientProvider>
        </I18nProvider>,
      )
      await screen.findByTestId('accept-tos-checkbox')
      await accept()
      client.setQueryData(['onboarding-status'], { requiresTos: true })
      unmount()
      refuse({
        response: {
          status: 409,
          data: { statusCode: 409, code: 'TOS_VERSION_CHANGED', message: 'x' },
        },
      })
      await waitFor(() => expect(client.getQueryData(['tos-current'])).toBeUndefined())
      expect(client.getQueryData(['onboarding-status'])).toEqual({ requiresTos: true })
    })

    it('TOS_VERSION_CHANGED: says it, loads the newer text and asks for it with an empty tick', async () => {
      vi.mocked(api.post).mockRejectedValueOnce({
        response: {
          status: 409,
          data: { statusCode: 409, code: 'TOS_VERSION_CHANGED', message: 'x' },
        },
      })
      render(<AcceptTosStep />, { wrapper })
      await screen.findByTestId('accept-tos-checkbox')
      vi.mocked(api.get).mockResolvedValue({ data: { ...TOS_VERSION, id: 'tos-2', version: 2 } })

      await accept()
      await waitFor(() => expect(screen.getByTestId('accept-tos-checkbox')).not.toBeChecked())
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        i18n._(API_ERROR_MESSAGES.TOS_VERSION_CHANGED),
        undefined,
      )
      expect(invalidate).not.toHaveBeenCalled()

      await accept()
      expect(api.post).toHaveBeenLastCalledWith('/tos/accept', {
        userId: 'test-user-id',
        tosVersionId: 'tos-2',
      })
    })
  })

  /**
   * Backlog 212 mutation coverage — `aria-disabled` mirrors the `disabled`
   * prop through a SEPARATE JSX expression (same source condition, two AST
   * nodes) — Stryker mutates them independently, so an assertion on
   * `disabled` alone does not kill a mutant that only changes
   * `aria-disabled`. Each test below asserts `aria-disabled` explicitly.
   */
  describe('aria-disabled — one-gate-at-a-time isolation (backlog 212)', () => {
    it('keeps the tick for the same text and drops it for a newer one', async () => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      render(
        <I18nProvider i18n={i18n}>
          <QueryClientProvider client={client}>
            <AcceptTosStep />
          </QueryClientProvider>
        </I18nProvider>,
      )
      const checkbox = await screen.findByTestId('accept-tos-checkbox')
      const button = screen.getByTestId('accept-tos-button')
      const refetch = () => act(() => client.invalidateQueries({ queryKey: ['tos-current'] }))

      const text = screen.getByRole('article')
      fireEvent.click(checkbox)
      await refetch()
      expect(checkbox).toBeChecked()
      expect(text).toBeInTheDocument()

      vi.mocked(api.get).mockRejectedValueOnce(new Error('network'))
      await refetch()
      await waitFor(() =>
        expect(client.getQueryState(['tos-current'])).toMatchObject({ status: 'error' }),
      )
      expect(text).toBeInTheDocument()

      vi.mocked(api.get).mockResolvedValue({ data: { ...TOS_VERSION, id: 'tos-2', version: 2 } })
      await refetch()
      await waitFor(() => expect(checkbox).not.toBeChecked())
      expect(text).not.toBeInTheDocument() // a new box: the scroll position of the old one is gone
      expect(button).toBeDisabled()

      fireEvent.click(checkbox)
      expect(button).toBeEnabled()
      fireEvent.click(checkbox)
      expect(button).toBeDisabled()
    })

    it('disabled while unconfirmed, even without impersonation (isolates !accepted)', async () => {
      render(<AcceptTosStep />, { wrapper })

      const button = await screen.findByTestId('accept-tos-button')
      // Checkbox left unchecked.
      expect(button).toBeDisabled()
      expect(button).toHaveAttribute('aria-disabled', 'true')
    })

    it('enabled once accepted and not impersonating (aria-disabled reflects the enabled state)', async () => {
      render(<AcceptTosStep />, { wrapper })

      const button = await screen.findByTestId('accept-tos-button')
      const checkbox = screen.getByTestId('accept-tos-checkbox')
      checkbox.click()

      await waitFor(() => expect(button).not.toBeDisabled())
      expect(button).toHaveAttribute('aria-disabled', 'false')
    })
  })
})
