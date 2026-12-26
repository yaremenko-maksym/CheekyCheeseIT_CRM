import { AxiosError, type AxiosResponse } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog } from '@/test/i18n'
import { assertOnline, OfflineWriteError, writeErrorMessage } from '../write-errors'

const answer = (status: number) =>
  new AxiosError('x', 'ERR', undefined, undefined, { status } as AxiosResponse)

const UNKNOWN = 'Сервер не підтвердив запис. Перевірте, чи він зберігся, перш ніж надсилати ще раз.'

beforeEach(async () => {
  await loadCatalog('uk')
})
afterEach(() => vi.restoreAllMocks())

describe('assertOnline', () => {
  it('throws offline and passes online', () => {
    expect(() => assertOnline()).not.toThrow()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    expect(() => assertOnline()).toThrow(OfflineWriteError)
  })
})

describe('writeErrorMessage', () => {
  it.each([
    ['offline', new OfflineWriteError(), 'Немає з’єднання. Нічого не надіслано.'],
    ['no answer', new AxiosError('Network Error'), UNKNOWN],
    ['500', answer(500), UNKNOWN],
    ['504', answer(504), UNKNOWN],
    ['an answer that refuses', answer(403), 'x'],
    ['a refusal without a reason', { response: { status: 499 } }, 'Не вийшло'],
    ['something that is no request at all', {}, 'Не вийшло'],
  ])('%s', (_what, error, text) => {
    expect(writeErrorMessage(error, 'Не вийшло')).toBe(text)
  })
})
