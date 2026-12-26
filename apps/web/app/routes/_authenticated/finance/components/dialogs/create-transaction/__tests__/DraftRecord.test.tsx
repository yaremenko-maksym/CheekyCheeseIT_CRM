/** The read-only record of what was sent: every value under its name, nothing the kind does not have. */
import { render, screen } from '@testing-library/react'
import { beforeEach, expect, it } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { draft } from '../../../../__tests__/draft-fixtures'
import { DraftRecord } from '../DraftRecord'

const SENT = new Date(2026, 11, 20, 14, 32).getTime()
const plain = (el: HTMLElement) => (el.textContent ?? '').replace(/\s/g, ' ')
const show = (over: Parameters<typeof draft>[0]) =>
  render(<DraftRecord draft={draft({ sentAt: SENT, ...over })} />, { wrapper: I18nTestProvider })
const rows = () => {
  const values = screen.getAllByRole('definition').map(plain)
  return screen.getAllByRole('term').map((term, i) => [plain(term), values[i]])
}
const receipt = (over: object) => ({
  mode: 'file' as const,
  documentId: null,
  externalUrl: '',
  fileName: '',
  previewUrl: null,
  mimeType: '',
  ...over,
})

beforeEach(() => loadCatalog('uk'))

it('a salary: the sum, the kind, the time of the send, and its month', () => {
  show({ form: { category: 'Хостинг', notes: 'Аванс', receipt: receipt({ fileName: 'a.pdf' }) } })
  expect(plain(screen.getByTestId('create-transaction-record'))).toMatch(
    /^−100,00 USDЗарплата.*Надіслано 20 грудня о 14:32Змінити не можна/,
  )
  expect(rows()).toEqual([
    ['Дата', '20.12.2026'],
    ['Отримувач', 'Олег'],
    ['Місяць', expect.stringMatching(/листопад.* 2026/i)],
    ['Опис', 'Аванс'],
    ['Чек', 'a.pdf'],
  ])
})

it('the reason of an old day stands under the day', () => {
  show({ form: { txDate: '2025-01-02', backdateReason: 'Пізній рахунок' } })
  expect(rows().slice(0, 2)).toEqual([
    ['Дата', '02.01.2025'],
    ['Причина давньої дати', 'Пізній рахунок'],
  ])
})

it('an expense: its project, category and payer, no month; the link when there is no file', () => {
  show({
    type: 'EXPENSE',
    names: { project: 'Альфа', receiver: null, payer: 'Ірина' },
    form: {
      category: 'Хостинг',
      txDate: '',
      notes: '',
      receipt: receipt({ externalUrl: 'https://receipt.test/1' }),
    },
  })
  expect(rows()).toEqual([
    ['Проєкт', 'Альфа'],
    ['Категорія', 'Хостинг'],
    ['Хто оплатив', 'Ірина'],
    ['Опис', 'Без опису'],
    ['Чек', 'https://receipt.test/1'],
  ])
})
