import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { CompanyDetailsResponse } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api: apiMock }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { Route } from '../company.index'

const CompanyDetailsPage = Route.options.component!

const DETAILS: CompanyDetailsResponse = {
  companyName: 'Test Company',
  companyLegalName: 'Test Company LLC',
  companyAddress: '1 Test Street',
  companyCountry: 'Testland',
  companyContactEmail: 'contracts@example.com',
  companyRegNumber: 'TEST-REG-000',
  companyVat: '',
  companyBank: 'Test Bank\nAccount TEST-000',
  companyAuthorityBasis: '',
  version: 3,
  updatedAt: '2026-01-15T10:00:00.000Z',
}

const STALE_ERROR = {
  isAxiosError: true,
  response: {
    status: 409,
    data: { statusCode: 409, code: 'COMPANY_DETAILS_STALE', message: 'Stale company details' },
  },
}

const OPTIONAL_HINT = 'Не заповнено — контракт із цією змінною не можна буде позначити готовим'

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  render(
    <QueryClientProvider client={client}>
      <CompanyDetailsPage />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return { client, invalidate }
}

const field = (key: string) => screen.getByTestId<HTMLInputElement>(`company-details-${key}`)
const saveButton = () => screen.getByTestId('company-details-save')

async function renderLoaded(details: Partial<CompanyDetailsResponse> = {}) {
  apiMock.get.mockResolvedValue({ data: { ...DETAILS, ...details } })
  const result = renderPage()
  await screen.findByTestId('company-details-form')
  return { user: userEvent.setup(), ...result }
}

beforeEach(async () => {
  vi.clearAllMocks()
  await loadCatalog('uk')
})

describe('company details page — loading', () => {
  it('shows a skeleton and no form while the details load', async () => {
    apiMock.get.mockReturnValue(new Promise(() => undefined))
    renderPage()

    expect(await screen.findByTestId('company-details-skeleton')).toBeInTheDocument()
    expect(screen.queryByTestId('company-details-form')).not.toBeInTheDocument()
  })

  it('shows an error with a retry that loads the form', async () => {
    apiMock.get.mockRejectedValueOnce(new Error('boom'))
    renderPage()

    const retry = await screen.findByRole('button', { name: 'Повторити' })
    apiMock.get.mockResolvedValue({ data: DETAILS })
    await userEvent.click(retry)

    expect(await screen.findByTestId('company-details-form')).toBeInTheDocument()
  })
})

describe('company details page — clean and dirty', () => {
  it('fills every field and keeps Save disabled', async () => {
    await renderLoaded()

    expect(field('companyName')).toHaveValue('Test Company')
    expect(field('companyLegalName')).toHaveValue('Test Company LLC')
    expect(field('companyAddress')).toHaveValue('1 Test Street')
    expect(field('companyCountry')).toHaveValue('Testland')
    expect(field('companyContactEmail')).toHaveValue('contracts@example.com')
    expect(field('companyRegNumber')).toHaveValue('TEST-REG-000')
    expect(field('companyVat')).toHaveValue('')
    expect(field('companyBank')).toHaveValue('Test Bank\nAccount TEST-000')
    expect(field('companyAuthorityBasis')).toHaveValue('')
    expect(saveButton()).toBeDisabled()
    expect(screen.queryByText('Є незбережені зміни')).not.toBeInTheDocument()
  })

  it('hints under empty optional fields only', async () => {
    const { user } = await renderLoaded()

    expect(screen.getAllByText(OPTIONAL_HINT)).toHaveLength(2)
    expect(field('companyVat')).toHaveAccessibleDescription(OPTIONAL_HINT)

    await user.type(field('companyVat'), 'TEST-VAT-000')
    expect(screen.getAllByText(OPTIONAL_HINT)).toHaveLength(1)
  })

  it('enables Save, says so and guards the page once a value changes', async () => {
    const { user } = await renderLoaded()

    await user.type(field('companyName'), ' 2')

    expect(saveButton()).toBeEnabled()
    expect(screen.getByText('Є незбережені зміни')).toBeInTheDocument()
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it('does not count spaces or blank bank lines as a change', async () => {
    const { user } = await renderLoaded()

    await user.type(field('companyName'), '  ')
    await user.type(field('companyBank'), '\n\n')

    expect(saveButton()).toBeDisabled()
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('shows the last save date, and nothing when the details were never saved', async () => {
    await renderLoaded()
    expect(screen.getByTestId('company-details-updated-at')).toHaveTextContent('2026')
  })

  it('shows no save date when updatedAt is null', async () => {
    await renderLoaded({ updatedAt: null, version: 0 })
    expect(screen.queryByTestId('company-details-updated-at')).not.toBeInTheDocument()
  })
})

describe('company details page — saving', () => {
  it('sends trimmed values with the loaded version, then becomes clean', async () => {
    const { user, client, invalidate } = await renderLoaded()
    const saved = { ...DETAILS, companyName: 'New Name', version: 4 }
    apiMock.put.mockResolvedValue({ data: saved })

    await user.clear(field('companyName'))
    await user.type(field('companyName'), ' New Name ')
    await user.click(saveButton())

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Реквізити компанії збережено'))
    const { version: _version, updatedAt: _updatedAt, ...values } = saved
    expect(apiMock.put).toHaveBeenCalledWith('/company-details', { ...values, expectedVersion: 3 })
    expect(field('companyName')).toHaveValue('New Name')
    expect(saveButton()).toBeDisabled()
    // The variables panel and the contract fill form read these.
    expect(client.getQueryData(['company-details'])).toEqual(saved)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['contract-variables'] })

    // The next save must carry the version the server just returned.
    await user.type(field('companyName'), '!')
    await user.click(saveButton())
    await waitFor(() => expect(apiMock.put).toHaveBeenCalledTimes(2))
    expect(apiMock.put.mock.calls[1]?.[1]).toMatchObject({ expectedVersion: 4 })
  })

  it('locks the form but keeps the values readable while the save runs', async () => {
    const { user } = await renderLoaded()
    apiMock.put.mockReturnValue(new Promise(() => undefined))

    await user.type(field('companyName'), ' 2')
    await user.click(saveButton())

    await waitFor(() => expect(saveButton()).toBeDisabled())
    expect(field('companyName')).toHaveAttribute('readonly')
    expect(field('companyName')).toHaveValue('Test Company 2')
  })

  it('keeps the typed text and shows a toast when the save fails', async () => {
    const { user } = await renderLoaded()
    apiMock.put.mockRejectedValue({ isAxiosError: true, response: { status: 500, data: {} } })

    await user.type(field('companyName'), ' 2')
    await user.click(saveButton())

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(field('companyName')).toHaveValue('Test Company 2')
    expect(saveButton()).toBeEnabled()
    expect(screen.queryByTestId('company-details-conflict')).not.toBeInTheDocument()
  })
})

describe('company details page — field errors', () => {
  it('shows each message at its field, focuses the first one and sends nothing', async () => {
    const { user } = await renderLoaded()

    await user.clear(field('companyLegalName'))
    await user.clear(field('companyContactEmail'))
    await user.type(field('companyContactEmail'), 'not-an-email')
    await user.click(saveButton())

    await waitFor(() => expect(field('companyLegalName')).toHaveFocus())
    for (const key of ['companyLegalName', 'companyContactEmail']) {
      expect(field(key)).toHaveAttribute('aria-invalid', 'true')
      expect(field(key)).toHaveAccessibleDescription(/\S/)
      expect(field(key)).not.toHaveAccessibleDescription(/zod\./)
    }
    expect(field('companyName')).not.toHaveAttribute('aria-invalid', 'true')
    expect(apiMock.put).not.toHaveBeenCalled()
  })

  it('names the length limit instead of showing raw Zod text', async () => {
    const { user } = await renderLoaded()

    await user.click(field('companyCountry'))
    await user.paste('x'.repeat(101))
    await user.click(saveButton())

    await waitFor(() => expect(field('companyCountry')).toHaveAttribute('aria-invalid', 'true'))
    expect(field('companyCountry')).not.toHaveAccessibleDescription(/Too big/)
  })

  it('clears the message once the field is edited', async () => {
    const { user } = await renderLoaded()

    await user.clear(field('companyName'))
    await user.click(saveButton())
    await waitFor(() => expect(field('companyName')).toHaveAttribute('aria-invalid', 'true'))
    await user.type(field('companyName'), 'A')

    expect(field('companyName')).not.toHaveAttribute('aria-invalid', 'true')
  })
})

describe('company details page — another admin saved first', () => {
  it('keeps the typed text on 409 until the new values are loaded', async () => {
    const { user } = await renderLoaded()
    apiMock.put.mockRejectedValueOnce(STALE_ERROR)

    await user.type(field('companyName'), ' mine')
    await user.click(saveButton())

    const conflict = await screen.findByTestId('company-details-conflict')
    expect(conflict).toHaveTextContent('інший адміністратор')
    expect(field('companyName')).toHaveValue('Test Company mine')
    expect(toast.error).not.toHaveBeenCalled()

    const newer = { ...DETAILS, companyName: 'Their Name', version: 7 }
    apiMock.get.mockResolvedValue({ data: newer })
    await user.click(screen.getByRole('button', { name: 'Завантажити нові значення' }))

    await waitFor(() => expect(field('companyName')).toHaveValue('Their Name'))
    expect(screen.queryByTestId('company-details-conflict')).not.toBeInTheDocument()
    expect(saveButton()).toBeDisabled()

    apiMock.put.mockResolvedValue({ data: { ...newer, companyName: 'Their Name 2', version: 8 } })
    await user.type(field('companyName'), ' 2')
    await user.click(saveButton())
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    expect(apiMock.put.mock.calls[1]?.[1]).toMatchObject({ expectedVersion: 7 })
  })

  it('keeps the typed text when loading the new values fails', async () => {
    const { user } = await renderLoaded()
    apiMock.put.mockRejectedValueOnce(STALE_ERROR)
    await user.type(field('companyName'), ' mine')
    await user.click(saveButton())
    await screen.findByTestId('company-details-conflict')

    apiMock.get.mockRejectedValue(new Error('offline'))
    await user.click(screen.getByRole('button', { name: 'Завантажити нові значення' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(field('companyName')).toHaveValue('Test Company mine')
    expect(screen.getByTestId('company-details-conflict')).toBeInTheDocument()
  })

  it('a background refetch while dirty changes neither the text nor the version sent', async () => {
    const { user, client } = await renderLoaded()
    await user.type(field('companyName'), ' mine')

    apiMock.get.mockResolvedValue({ data: { ...DETAILS, companyName: 'Their Name', version: 7 } })
    await client.refetchQueries({ queryKey: ['company-details'] })
    expect(field('companyName')).toHaveValue('Test Company mine')

    apiMock.put.mockRejectedValueOnce(STALE_ERROR)
    await user.click(saveButton())
    await screen.findByTestId('company-details-conflict')
    expect(apiMock.put.mock.calls[0]?.[1]).toMatchObject({ expectedVersion: 3 })
  })

  it('a background refetch while clean shows the newer values', async () => {
    const { client } = await renderLoaded()

    apiMock.get.mockResolvedValue({ data: { ...DETAILS, companyName: 'Their Name', version: 7 } })
    await client.refetchQueries({ queryKey: ['company-details'] })

    await waitFor(() => expect(field('companyName')).toHaveValue('Their Name'))
    expect(saveButton()).toBeDisabled()
  })
})
