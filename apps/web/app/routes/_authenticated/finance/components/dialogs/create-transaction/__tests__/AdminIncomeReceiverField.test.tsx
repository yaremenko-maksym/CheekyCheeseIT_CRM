/**
 * `AdminIncomeReceiverField` with `managerParties`: a MANAGER's untouched picker shows himself (the
 * `isSelf` entry). A party list without a self entry must not crash and falls back to the
 * placeholder (no value), rather than showing an unknown value.
 */
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { ManagerPartyOption } from '../../../../hooks/useCashParties'
import { AdminIncomeReceiverField } from '../AdminIncomeReceiverField'

beforeEach(async () => {
  await loadCatalog('uk')
})

function renderField(managerParties: ManagerPartyOption[]) {
  render(
    <AdminIncomeReceiverField
      receiverId=""
      setReceiverId={vi.fn()}
      clearFieldError={vi.fn()}
      fieldErrors={{}}
      adminUsers={[]}
      projectManager={undefined}
      isSelectedProjectUsdt
      companyBalance={0}
      fmtUsdt={(n) => String(n)}
      managerParties={managerParties}
    />,
    { wrapper: I18nTestProvider },
  )
  return screen.getByTestId('admin-income-receiver-trigger')
}

describe('AdminIncomeReceiverField — manager parties', () => {
  it('an untouched picker shows the self entry', () => {
    const trigger = renderField([
      { id: 'mgr-1', displayName: 'Я (Kostya)', isSelf: true },
      { id: 'adm-1', displayName: 'Admin One', isSelf: false },
    ])
    expect(trigger).toHaveTextContent('Я (Kostya)')
  })

  it('a list without a self entry renders the placeholder', () => {
    const trigger = renderField([{ id: 'adm-1', displayName: 'Admin One', isSelf: false }])
    expect(trigger).toHaveTextContent('Виберіть отримувача')
  })
})
