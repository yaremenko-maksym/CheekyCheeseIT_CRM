import { describe, expect, it } from 'vitest'
import { i18n } from '@/lib/i18n'
import { loadCatalog } from '@/test/i18n'
import { CATEGORY_FILTER_MESSAGES, SECTION_MESSAGES } from '../messages'

const words = (messages: Record<string, { id: string }>) =>
  Object.fromEntries(Object.entries(messages).map(([key, message]) => [key, i18n._(message)]))

describe('category names', () => {
  it('uk', async () => {
    await loadCatalog('uk')
    expect(words(SECTION_MESSAGES)).toEqual({
      CONTRACT: 'Договори',
      RESUME: 'Резюме',
      SCAN: 'Скани',
      RECEIPT: 'Чеки',
      INVOICE: 'Рахунки',
      AVATAR: 'Аватари',
      LOGO: 'Логотипи',
    })
    expect(words(CATEGORY_FILTER_MESSAGES)).toEqual({
      ALL: 'Категорія: усі',
      CONTRACT: 'Категорія: договори',
      RESUME: 'Категорія: резюме',
      SCAN: 'Категорія: скани',
      RECEIPT: 'Категорія: чеки',
      INVOICE: 'Категорія: рахунки',
      AVATAR: 'Категорія: аватари',
      LOGO: 'Категорія: логотипи',
    })
  })

  it('en has its own plural for resumes', async () => {
    await loadCatalog('en')
    expect(i18n._(SECTION_MESSAGES.RESUME)).toBe('Resumes')
  })
})
