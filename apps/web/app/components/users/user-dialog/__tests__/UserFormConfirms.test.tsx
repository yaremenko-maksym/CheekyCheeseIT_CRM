import { msg } from '@lingui/core/macro'
import { render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { PAYMENT_METHOD_LABELS } from '../money-changes'
import { MoneyConfirm } from '../UserFormConfirms'

beforeEach(() => loadCatalog('uk'))

describe('MoneyConfirm', () => {
  it('«Було» and «Стане» of every value; nothing stored reads «Не вказано»', () => {
    render(
      <MoneyConfirm
        open
        name="Олег Ткач"
        changes={[
          {
            field: 'paymentMethod',
            label: msg`Спосіб виплати`,
            was: null,
            now: PAYMENT_METHOD_LABELS.BANK_UAH_FOP,
          },
          { field: 'dropSharePercent', label: msg`Частка дропа`, was: '5%', now: '7%' },
          // A stored value is shown as it is, never read as a message.
          { field: 'bankUahRecipient', label: msg`IBAN`, was: 'Ткач {О}', now: 'Ткач Олег' },
        ]}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    const card = screen.getByRole('alertdialog', { name: 'Зберегти зміну виплат?' })
    expect(card).toHaveAccessibleDescription(
      'Олег Ткач: перевірте нові значення перед збереженням.',
    )
    expect(
      within(card)
        .getAllByRole('listitem')
        .map((row) => row.textContent),
    ).toEqual([
      'Спосіб виплатиБулоНе вказаноСтанеФОП (UAH)',
      'Частка дропаБуло5%Стане7%',
      'IBANБулоТкач {О}СтанеТкач Олег',
    ])
  })
})
