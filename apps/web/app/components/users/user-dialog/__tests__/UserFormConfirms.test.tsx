import { msg } from '@lingui/core/macro'
import { render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { PAYMENT_METHOD_LABELS } from '../money-changes'
import { LeaveConfirm, MoneyConfirm } from '../UserFormConfirms'

const SHARE = msg`Частка дропа`

beforeEach(() => loadCatalog('uk'))

describe('LeaveConfirm', () => {
  const LOSES = ['Вийти без збереження?', 'Вийти'] as const
  const KEEPS = ['Закрити форму?', 'Закрити'] as const
  it.each([
    ['create', LOSES, 'Користувача не створено. Введені дані буде втрачено.'],
    [
      'contract',
      LOSES,
      'Користувача вже створено. Незбережені зміни в тексті контракту буде втрачено.',
    ],
    ['edit', LOSES, 'Незбережені зміни буде втрачено.'],
    [
      'unknown',
      KEEPS,
      // The spaces are the test library's reading of `<wbr>`; a browser reads one word.
      'Ще невідомо, чи створено a @example. com. Список оновиться, а над ним залишиться нагадування, доки це не з’ясується.',
    ],
    [
      'unsaved',
      KEEPS,
      'Ще невідомо, чи зміни збережено. Над списком користувачів залишиться нагадування, доки це не з’ясується.',
    ],
    ['writing', KEEPS, 'Запит ще виконується, закриття його не скасує. Згодом перевірте список.'],
    ['team', KEEPS, 'Запит ще виконується, закриття його не скасує. Згодом перевірте команду.'],
    [
      'archiving',
      ['Залишити сторінку?', 'Вийти'],
      'Запит ще виконується, вихід зі сторінки його не скасує. Згодом перевірте список.',
    ],
  ] as const)('%s', (reason, [title, act], text) => {
    render(
      <LeaveConfirm
        open
        reason={reason}
        email="a@example.com"
        onStay={vi.fn()}
        onLeave={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByRole('alertdialog', { name: title })).toHaveAccessibleDescription(text)
    expect(screen.getByTestId('user-dialog-leave-act')).toHaveTextContent(act)
  })
})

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
          {
            field: 'dropSharePercent',
            label: SHARE,
            was: '5%',
            now: '7%',
            diff: '+2%',
          },
          // A stored value is shown as it is, never read as a message.
          { field: 'bankUahRecipient', label: msg`IBAN`, was: SHARE.id, now: 'Ткач Олег' },
          { field: 'walletUsdtLabel', label: msg`Мітка гаманця`, was: 'Binance', now: null },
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
      'Частка дропаБуло5%Стане7%Різниця+2%',
      `IBANБуло${SHARE.id}СтанеТкач Олег`,
      'Мітка гаманцяБулоBinanceСтанеНе вказано',
    ])
    // SP-M-3: the old value is struck out; where there was none, nothing is.
    expect(within(card).getByText('5%')).toHaveClass('line-through')
    expect(within(card).getByText('7%')).not.toHaveClass('line-through')
    for (const none of within(card).getAllByText('Не вказано'))
      expect(none).not.toHaveClass('line-through')
  })
})
