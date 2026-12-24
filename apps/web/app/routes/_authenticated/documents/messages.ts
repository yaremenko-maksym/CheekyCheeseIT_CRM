import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import type { DocumentCategory } from '@crm/shared'
import type { CategoryFilter } from './types'

/** Section headers and filter options: the plural of the category. */
export const SECTION_MESSAGES = {
  CONTRACT: msg`Договори`,
  // «Резюме» is the same word in one and in many; the context keeps «Résumés» apart in English.
  // Stryker disable next-line ObjectLiteral: Lingui's descriptor macro must read this object as a literal at compile time
  RESUME: msg({
    // Stryker disable next-line StringLiteral: Lingui's descriptor macro must read this object as a literal at compile time
    context: 'document section',
    // Stryker disable next-line StringLiteral: Lingui's descriptor macro must read this object as a literal at compile time
    message: 'Резюме',
  }),
  SCAN: msg`Скани`,
  RECEIPT: msg`Чеки`,
  INVOICE: msg`Рахунки`,
  AVATAR: msg`Аватари`,
  LOGO: msg`Логотипи`,
} satisfies Record<DocumentCategory, MessageDescriptor>

export const CATEGORY_FILTER_MESSAGES = {
  ALL: msg`Категорія: усі`,
  CONTRACT: msg`Категорія: договори`,
  RESUME: msg`Категорія: резюме`,
  SCAN: msg`Категорія: скани`,
  RECEIPT: msg`Категорія: чеки`,
  INVOICE: msg`Категорія: рахунки`,
  AVATAR: msg`Категорія: аватари`,
  LOGO: msg`Категорія: логотипи`,
} satisfies Record<CategoryFilter, MessageDescriptor>
