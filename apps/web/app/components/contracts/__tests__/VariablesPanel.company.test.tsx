import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { COMPANY_DETAIL_KEYS, type CompanyDetailsResponse } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, ...rest }: { children: ReactNode; to: string }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}))

import { VariablesPanel } from '../VariablesPanel'

const DETAILS: CompanyDetailsResponse = {
  companyName: 'Test Company',
  companyLegalName: 'Test Company LLC',
  companyAddress: '1 Test Street',
  companyCountry: 'Testland',
  companyContactEmail: 'contracts@example.com',
  companyRegNumber: 'TEST-REG-000',
  companyVat: '',
  companyBank: 'Test Bank\nAccount TEST-000',
  companyAuthorityBasis: '  ',
  version: 3,
  updatedAt: null,
}

function renderPanel(companyDetails: CompanyDetailsResponse | undefined) {
  render(
    <VariablesPanel
      body=""
      customVariables={[]}
      onCustomVariablesChange={vi.fn()}
      onAddVariable={vi.fn()}
      onInsertToken={vi.fn()}
      companyDetails={companyDetails}
    />,
    { wrapper: I18nTestProvider },
  )
  fireEvent.click(screen.getByTestId('system-vars-toggle'))
}

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('VariablesPanel — company details', () => {
  it('shows the current value of each filled company variable', () => {
    renderPanel(DETAILS)

    expect(screen.getByTestId('system-var-value-companyContactEmail')).toHaveTextContent(
      'contracts@example.com',
    )
    const bank = screen.getByTestId('system-var-value-companyBank')
    expect(bank.textContent).toBe('Test Bank\nAccount TEST-000')
    expect(bank).toHaveAttribute('title', 'Test Bank\nAccount TEST-000')
    expect(bank).toHaveClass('line-clamp-2', 'whitespace-pre-line')
  })

  it('marks blank company variables, and only those', () => {
    renderPanel(DETAILS)

    const empty = COMPANY_DETAIL_KEYS.filter((key) =>
      screen.queryByTestId(`system-var-empty-${key}`),
    )
    expect(empty).toEqual(['companyVat', 'companyAuthorityBasis'])
    expect(screen.getAllByText('Не заповнено')).toHaveLength(2)
  })

  it('shows neither values nor a false "empty" while loading or after an error', () => {
    renderPanel(undefined)

    expect(screen.getByTestId('system-var-row-companyName')).toBeInTheDocument()
    expect(screen.queryByTestId('system-var-value-companyName')).not.toBeInTheDocument()
    expect(screen.queryByText('Не заповнено')).not.toBeInTheDocument()
  })

  it('has one edit link, above the company group, that keeps the unsaved template open', () => {
    renderPanel(undefined)

    const link = screen.getByRole('link', { name: 'Редагувати реквізити компанії' })
    expect(link).toHaveAttribute('href', '/admin/company')
    expect(link).toHaveAttribute('target', '_blank')
    const firstCompanyRow = screen.getByTestId('system-var-row-companyName')
    const rowBefore = screen.getByTestId('system-var-row-registrationAddress')
    expect(
      link.compareDocumentPosition(firstCompanyRow) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(link.compareDocumentPosition(rowBefore) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
  })
})
