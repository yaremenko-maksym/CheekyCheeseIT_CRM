/**
 * Unit tests for ContractFillForm — focuses on AutoFilledRow rendering
 * of real resolved variable values (feat: contract-variables-real-values).
 *
 * These tests verify:
 * 1. AutoFilledRow renders variable.value when the variable is not empty.
 * 2. AutoFilledRow does NOT render a value when isEmpty=true (only label).
 * 3. The list renders all auto-variables returned by the API.
 *
 * Interaction / submit flow is covered by E2E; this file tests the display logic.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import type { ContractVariablesResponse } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

// ─── Mocks ───────────────────────────────────────────────────────────────────

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn(),
    patch: vi.fn(),
    post: vi.fn(),
  },
}))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}))

// Mock react-router-dom / TanStack Router navigate (used by MissingFieldsBanner)
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children, to, target }: { children: React.ReactNode; to?: string; target?: string }) => (
    <a href={to} target={target}>
      {children}
    </a>
  ),
}))

const auth = vi.hoisted(() => ({ user: null as { role: string } | null }))
vi.mock('@/context/auth', () => ({ useAuth: () => auth }))

const mutations = vi.hoisted(() => ({ save: vi.fn(), markReady: vi.fn() }))

// Stub useContractVariables so we control the data without HTTP
vi.mock('../useEmployeeContract', () => ({
  useContractVariables: vi.fn(),
  useSaveContractCustomValues: () => ({
    mutateAsync: mutations.save,
    isPending: false,
  }),
  useMarkContractReady: () => ({
    mutateAsync: mutations.markReady,
    isPending: false,
  }),
}))

import { useContractVariables } from '../useEmployeeContract'
import { ContractFillForm } from '../ContractFillForm'

const mockUseContractVariables = useContractVariables as ReturnType<typeof vi.fn>

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <I18nTestProvider>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </I18nTestProvider>
  )
  return Wrapper
}

function makeVariablesResponse(
  overrides: Partial<ContractVariablesResponse> = {},
): ContractVariablesResponse {
  return {
    variables: [],
    customVariables: [],
    ...overrides,
  }
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('ContractFillForm — AutoFilledRow displays resolved values', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await loadCatalog('uk')
  })

  it('renders the real resolved value for a filled company variable', async () => {
    mockUseContractVariables.mockReturnValue({
      data: makeVariablesResponse({
        variables: [
          {
            key: 'companyName',
            label: 'Название компании',
            source: 'company',
            value: 'Cheeky Cheese IT',
            isEmpty: false,
          },
        ],
      }),
      isLoading: false,
      error: null,
    })

    render(<ContractFillForm userId="user-uuid" savedCustomValues={{}} onReady={() => {}} />, {
      wrapper: makeWrapper(),
    })

    await waitFor(() => {
      // The real value should be visible in the DOM
      expect(screen.getByTestId('auto-var-value-companyName')).toBeTruthy()
      expect(screen.getByTestId('auto-var-value-companyName').textContent).toBe('Cheeky Cheese IT')
    })
  })

  it('renders the real resolved value for a filled user variable (employeeName)', async () => {
    mockUseContractVariables.mockReturnValue({
      data: makeVariablesResponse({
        variables: [
          {
            key: 'employeeName',
            label: 'ФИО сотрудника',
            source: 'user',
            value: 'Коваленко Олена Іванівна',
            isEmpty: false,
          },
        ],
      }),
      isLoading: false,
      error: null,
    })

    render(<ContractFillForm userId="user-uuid" savedCustomValues={{}} onReady={() => {}} />, {
      wrapper: makeWrapper(),
    })

    await waitFor(() => {
      expect(screen.getByTestId('auto-var-value-employeeName').textContent).toBe(
        'Коваленко Олена Іванівна',
      )
    })
  })

  it('shows a withheld company value as filled, with its label and no value element', async () => {
    mockUseContractVariables.mockReturnValue({
      data: makeVariablesResponse({
        variables: [
          { key: 'companyBank', label: 'Bank', source: 'company', value: '', isEmpty: false },
        ],
      }),
      isLoading: false,
      error: null,
    })

    render(<ContractFillForm userId="user-uuid" savedCustomValues={{}} onReady={() => {}} />, {
      wrapper: makeWrapper(),
    })

    await waitFor(() => {
      expect(screen.getByTestId('auto-var-filled-companyBank')).toBeTruthy()
      expect(screen.getByTestId('auto-var-label-companyBank').textContent).toBe('Bank')
      expect(screen.queryByTestId('auto-var-value-companyBank')).toBeNull()
      expect(screen.queryByTestId('auto-var-empty-companyBank')).toBeNull()
    })
  })

  it('does NOT render value element when variable isEmpty=true', async () => {
    mockUseContractVariables.mockReturnValue({
      data: makeVariablesResponse({
        variables: [
          {
            key: 'salary',
            label: 'Зарплата',
            source: 'user',
            value: '',
            isEmpty: true,
          },
        ],
      }),
      isLoading: false,
      error: null,
    })

    render(<ContractFillForm userId="user-uuid" savedCustomValues={{}} onReady={() => {}} />, {
      wrapper: makeWrapper(),
    })

    await waitFor(() => {
      // The value element should NOT be present for empty vars
      expect(screen.queryByTestId('auto-var-value-salary')).toBeNull()
      // The empty badge should appear
      expect(screen.getByTestId('auto-var-empty-salary')).toBeTruthy()
      // Label (description) should still show
      expect(screen.getByTestId('auto-var-label-salary')).toBeTruthy()
    })
  })

  it('renders all auto-variables in the list', async () => {
    mockUseContractVariables.mockReturnValue({
      data: makeVariablesResponse({
        variables: [
          {
            key: 'companyName',
            label: 'Компания',
            source: 'company',
            value: 'Cheeky Cheese IT',
            isEmpty: false,
          },
          {
            key: 'employeeName',
            label: 'ФИО',
            source: 'user',
            value: 'Тест Тестовий',
            isEmpty: false,
          },
          {
            key: 'salary',
            label: 'Зарплата',
            source: 'user',
            value: '',
            isEmpty: true,
          },
        ],
      }),
      isLoading: false,
      error: null,
    })

    render(<ContractFillForm userId="user-uuid" savedCustomValues={{}} onReady={() => {}} />, {
      wrapper: makeWrapper(),
    })

    await waitFor(() => {
      expect(screen.getByTestId('auto-var-row-companyName')).toBeTruthy()
      expect(screen.getByTestId('auto-var-row-employeeName')).toBeTruthy()
      expect(screen.getByTestId('auto-var-row-salary')).toBeTruthy()

      // Filled vars show value
      expect(screen.getByTestId('auto-var-value-companyName').textContent).toBe('Cheeky Cheese IT')
      expect(screen.getByTestId('auto-var-value-employeeName').textContent).toBe('Тест Тестовий')

      // Empty var shows badge, no value element
      expect(screen.queryByTestId('auto-var-value-salary')).toBeNull()
      expect(screen.getByTestId('auto-var-empty-salary')).toBeTruthy()
    })
  })

  it('renders long values (address/requisites) with break-words — no overflow truncation', async () => {
    const longAddress = 'м. Київ, вул. Богдана Хмельницького, буд. 123, кв. 45, 01054'
    mockUseContractVariables.mockReturnValue({
      data: makeVariablesResponse({
        variables: [
          {
            key: 'registrationAddress',
            label: 'Адрес регистрации',
            source: 'user',
            value: longAddress,
            isEmpty: false,
          },
        ],
      }),
      isLoading: false,
      error: null,
    })

    render(<ContractFillForm userId="user-uuid" savedCustomValues={{}} onReady={() => {}} />, {
      wrapper: makeWrapper(),
    })

    await waitFor(() => {
      const el = screen.getByTestId('auto-var-value-registrationAddress')
      expect(el.textContent).toBe(longAddress)
      // Verify break-words class is applied (not overflow:hidden / truncate)
      expect(el.className).toContain('break-words')
    })
  })
})

// task-i18n-stage3b (Task 1), mutation-gate coverage — SOURCE_LABEL had zero
// unit assertion pinning its resolved text: every fixture above sets
// `source: 'company' | 'user'` but never reads the label the row actually
// prints next to the source icon.
//
// 'custom'/'unknown' are deliberately NOT covered here: `autoVariables`
// (the only caller of AutoFilledRow, which is the only reader of
// SOURCE_LABEL) filters them out — `v.source !== 'custom' && v.source !==
// 'unknown'` — so those two map entries can never reach this component in
// the current UI flow. See the matching `// Stryker disable` comments on
// the map itself for the same reasoning at the mutation-gate level.
describe('ContractFillForm — SOURCE_LABEL text, per reachable source', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await loadCatalog('uk')
  })

  it.each([
    ['user', 'Профіль співробітника'],
    ['company', 'Дані компанії'],
    ['auto', 'Авто'],
  ] as const)('source=%s renders label %s', async (source, expectedText) => {
    mockUseContractVariables.mockReturnValue({
      data: makeVariablesResponse({
        variables: [{ key: 'someKey', label: 'Some field', source, value: 'x', isEmpty: false }],
      }),
      isLoading: false,
      error: null,
    })

    render(<ContractFillForm userId="user-uuid" savedCustomValues={{}} onReady={() => {}} />, {
      wrapper: makeWrapper(),
    })

    await waitFor(() => {
      expect(screen.getByTestId('auto-var-row-someKey')).toHaveTextContent(expectedText)
    })
  })
})

// QA-LOW-1 / QA-LOW-3: the gate uses the server's predicate, and a refused submit is handled.
describe('ContractFillForm — custom-variable gate and submit', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await loadCatalog('uk')
  })

  function renderWith(defaultValue: string, onReady = vi.fn()) {
    mockUseContractVariables.mockReturnValue({
      data: makeVariablesResponse({
        variables: [
          {
            key: 'privacyNoticeRef',
            label: 'Посилання',
            source: 'custom',
            value: '',
            isEmpty: true,
          },
        ],
        customVariables: [{ key: 'privacyNoticeRef', label: 'Посилання', defaultValue }],
      }),
      isLoading: false,
      error: null,
    })
    render(<ContractFillForm userId="user-uuid" savedCustomValues={{}} onReady={onReady} />, {
      wrapper: makeWrapper(),
    })
    return onReady
  }

  it('does not show «Усі поля заповнено» while a field still holds a `[ВПИШИ` stub', () => {
    renderWith('[ВПИШИ: посилання]')
    expect(screen.queryByTestId('all-fields-ready-indicator')).toBeNull()
    expect(screen.getByTestId('contract-fill-submit-btn')).toBeDisabled()
  })

  it('does not show it while a field is whitespace-only', () => {
    renderWith('   ')
    expect(screen.queryByTestId('all-fields-ready-indicator')).toBeNull()
  })

  it('shows it, and submits, once every field holds a real value', async () => {
    mutations.save.mockResolvedValue(undefined)
    mutations.markReady.mockResolvedValue(undefined)
    const onReady = renderWith('https://example.test/privacy')
    expect(screen.getByTestId('all-fields-ready-indicator')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('contract-fill-submit-btn'))

    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1))
    expect(mutations.save).toHaveBeenCalledWith({
      privacyNoticeRef: 'https://example.test/privacy',
    })
  })

  it('a refused mark-ready does not reject unhandled and does not call onReady', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      mutations.save.mockResolvedValue(undefined)
      mutations.markReady.mockRejectedValue(new Error('400 CONTRACT_UNFILLED_PLACEHOLDER'))
      const onReady = renderWith('https://example.test/privacy')

      fireEvent.click(screen.getByTestId('contract-fill-submit-btn'))

      await waitFor(() => expect(mutations.markReady).toHaveBeenCalledTimes(1))
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(onReady).not.toHaveBeenCalled()
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})

describe('ContractFillForm — saved values change under the form', () => {
  it('replaces the typed text only when the saved values change', async () => {
    await loadCatalog('uk')
    mockUseContractVariables.mockReturnValue({
      data: makeVariablesResponse({
        variables: [{ key: 'city', label: 'city', source: 'custom', value: '', isEmpty: true }],
      }),
      isLoading: false,
      error: null,
    })
    const form = (saved: Record<string, string>) => (
      <ContractFillForm userId="user-uuid" savedCustomValues={saved} onReady={() => {}} />
    )
    const saved = { city: 'Kyiv' }
    const { rerender } = render(form(saved), { wrapper: makeWrapper() })
    const input = screen.getByTestId<HTMLInputElement>('cv-input-city')
    expect(input.value).toBe('Kyiv')

    fireEvent.change(input, { target: { value: 'Lviv' } })
    rerender(form(saved))
    expect(input.value).toBe('Lviv')

    rerender(form({ city: 'Odesa' }))
    expect(input.value).toBe('Odesa')
  })
})

describe('ContractFillForm — variable named like an Object.prototype member', () => {
  it.each(['constructor', 'toString', '__proto__'])(
    '{{%s}} starts as an empty field',
    async (key) => {
      await loadCatalog('uk')
      mockUseContractVariables.mockReturnValue({
        data: makeVariablesResponse({
          variables: [{ key, label: key, source: 'unknown', value: '', isEmpty: true }],
        }),
        isLoading: false,
        error: null,
      })

      render(<ContractFillForm userId="user-uuid" savedCustomValues={{}} onReady={() => {}} />, {
        wrapper: makeWrapper(),
      })

      const input = screen.getByTestId<HTMLInputElement>(`cv-input-${key}`)
      expect(input.value).toBe('')
      fireEvent.change(input, { target: { value: 'typed' } })
      expect(input.value).toBe('typed')
    },
  )
})

describe('ContractFillForm — empty company variable', () => {
  const EMPTY_BANK = {
    key: 'companyBank',
    label: 'Банківські реквізити',
    source: 'company' as const,
    value: '',
    isEmpty: true,
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    auth.user = { role: 'ADMIN' }
    mutations.save.mockResolvedValue(undefined)
    mutations.markReady.mockResolvedValue(undefined)
    await loadCatalog('uk')
  })

  function renderWith(variables: ContractVariablesResponse['variables']) {
    mockUseContractVariables.mockReturnValue({
      data: makeVariablesResponse({ variables }),
      isLoading: false,
      error: null,
    })
    render(<ContractFillForm userId="user-uuid" savedCustomValues={{}} onReady={() => {}} />, {
      wrapper: makeWrapper(),
    })
  }

  it('shows it as empty with a link to the company details page for an ADMIN', () => {
    renderWith([EMPTY_BANK])

    expect(screen.getByTestId('auto-var-empty-companyBank')).toBeInTheDocument()
    expect(screen.getByTestId('auto-var-company-hint-companyBank')).toHaveTextContent(
      'Заповніть на сторінці «Реквізити компанії».',
    )
    const link = screen.getByRole('link', { name: 'Реквізити компанії' })
    expect(link).toHaveAttribute('href', '/admin/company')
    expect(link).toHaveAttribute('target', '_blank')
  })

  it.each([{ role: 'HR' }, null])(
    'tells %o that the administrator fills it in, without a link',
    (user) => {
      auth.user = user
      renderWith([EMPTY_BANK])

      expect(screen.getByTestId('auto-var-company-hint-companyBank')).toHaveTextContent(
        'Заповнює адміністратор на сторінці «Реквізити компанії».',
      )
      expect(screen.queryByRole('link', { name: 'Реквізити компанії' })).not.toBeInTheDocument()
    },
  )

  it('leaves the decision to the server: the button works, but nothing claims all is filled', async () => {
    renderWith([EMPTY_BANK])

    expect(screen.queryByTestId('all-fields-ready-indicator')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('contract-fill-submit-btn'))
    await waitFor(() => expect(mutations.markReady).toHaveBeenCalledTimes(1))
  })

  it('says that all is filled when the company variable has a value', () => {
    renderWith([{ ...EMPTY_BANK, value: 'Test Bank', isEmpty: false }])

    expect(screen.getByTestId('all-fields-ready-indicator')).toBeInTheDocument()
  })

  it('gives no company hint for an empty profile variable', () => {
    renderWith([{ ...EMPTY_BANK, key: 'salary', label: 'Зарплата', source: 'user' }])

    expect(screen.queryByTestId('auto-var-company-hint-salary')).not.toBeInTheDocument()
    expect(screen.getByTestId('contract-fill-submit-btn')).toBeDisabled()
  })
})
