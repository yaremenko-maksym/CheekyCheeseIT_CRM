import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'

import { ContractPdfService, type GenerateContractPdfParams } from './contract-pdf.service'
import { PdfGenerationService } from '../common/pdf/pdf-generation.service'
import { LEGACY_COMPANY_DETAILS } from './company-details.store'

/**
 * Byte pins of the contract PDF, captured on the renderer as it was before company details became
 * editable. The PDF of a signed contract is not stored: it is rendered again on every download, so
 * these pins protect contracts that are ALREADY SIGNED. A red pin means their files would change.
 * Do not update a hash to make a test pass. The one legitimate reason is a font or pdf-lib upgrade,
 * after comparing the pages by eye.
 *
 * Every body is invented. `<br>` in bullets and table cells is printed literally today, and signed
 * contracts depend on that too.
 */
const SIGNED = {
  contractNumber: 'CHK-7-2026',
  signedTypedName: 'Тест Тестенко',
  signedAt: new Date('2026-06-04T07:00:00.000Z'),
  verifyUrl: 'http://localhost:3000/contract/v/test-pin',
}

const COMPANY = [
  'Компанія: Cheeky Cheese IT (VolkerWessels Nederland IE B.V.)',
  'Адреса: Reggesingel 4, NL-7461 BA Rijssen, Netherlands',
]

const LONG_UK =
  'Виконавець надає послуги з розробки програмного забезпечення, а Замовник приймає та оплачує їх ' +
  'у строки, визначені цим тестовим документом, якщо сторони письмово не домовилися про інше.'
const LONG_EN =
  'The contractor provides software development services and the client accepts and pays for them ' +
  'within the periods set out in this test document, unless the parties agree otherwise in writing.'

const PARAGRAPHS_BODY = [
  '# Тестовий договір про надання послуг',
  '',
  ...COMPANY,
  '',
  '## 1. Предмет договору, викладений у достатньо довгому заголовку, щоб він перейшов на новий рядок',
  '',
  LONG_UK,
  `**Важливо:** ${LONG_EN} Кінець **жирного** абзацу.`,
  '',
  'Перший рядок<br>другий рядок<br/>третій **жирний** рядок',
  '',
  '## 2. Заголовок<br>з розривом',
  '',
  `${LONG_UK} ${LONG_EN}`,
  '',
  '---',
  'Значення у `зворотних лапках` друкується без лапок.',
].join('\n')

const BULLETS_BODY = [
  '# Тестові зобов’язання',
  '',
  ...COMPANY,
  '',
  '- Короткий пункт',
  '* Пункт із зірочкою',
  `- ${LONG_UK} ${LONG_EN}`,
  '- Пункт із **жирним** словом',
  '* Банк: Test Bank<br>Рахунок: TEST-ACC-000',
].join('\n')

const TABLE_BODY = [
  '# Тестовий двомовний договір / Bilingual test contract',
  '',
  '| Українська | English |',
  '| --- | --- |',
  `| ${COMPANY[0]} | Company: Cheeky Cheese IT (VolkerWessels Nederland IE B.V.) |`,
  `| ${LONG_UK} | ${LONG_EN} |`,
  '| Пункт із **жирним** словом | A cell with a **bold** word |',
  `| ${'T'.repeat(120)} | Over-long token |`,
  '| Банк: Test Bank<br>Рахунок: TEST-ACC-000 | Bank: Test Bank<br>Account: TEST-ACC-000 |',
  '',
  '---',
  '',
  // Enough rows for one of them to reach the bottom of the page and move to the next one.
  ...Array.from({ length: 12 }, (_, i) => `| ${i + 1}. ${LONG_UK} | ${i + 1}. ${LONG_EN} |`),
  // Taller than a whole page, so the row itself is split between pages.
  `| ${Array(16).fill(LONG_UK).join(' ')} | ${LONG_EN} |`,
].join('\n')

const QUOTE_BODY = [
  '# Тестовий шаблон',
  '',
  ...COMPANY,
  '',
  `> ${LONG_UK} **Жирний** текст у цитаті.`,
  '>',
  '> Друга цитата<br>з літеральним розривом',
  '',
  'Звичайний абзац після цитати.',
].join('\n')

const CASES: Array<{
  name: string
  params: Omit<GenerateContractPdfParams, 'company'>
  pages: number
  sha256: string
}> = [
  {
    name: 'signed: headings, wrapped paragraphs, <br> and bold',
    params: { ...SIGNED, bodyMarkdown: PARAGRAPHS_BODY },
    pages: 1,
    sha256: 'f8b20c27fe9a77492c8aff3ee44ab66886686bcd89b18d552d331dc31c22cabb',
  },
  {
    name: 'signed: bullets, one wrapped, one bold, one with a literal <br>',
    params: { ...SIGNED, bodyMarkdown: BULLETS_BODY },
    pages: 1,
    sha256: '55b37c564013bb86cd9df02b69c69ea8e78e15c5cac37423393c1ea633f9b268',
  },
  {
    name: 'signed: two-column table with wrapped, bold, over-long and page-crossing cells',
    params: { ...SIGNED, bodyMarkdown: TABLE_BODY },
    pages: 4,
    sha256: '45d527bbe28c721805e1a5dcbb8b413b709c6c466de941ef4b91bd3ffe4c3be6',
  },
  {
    name: 'signed: blockquotes',
    params: { ...SIGNED, bodyMarkdown: QUOTE_BODY },
    pages: 1,
    sha256: '3df81a76091a461a636a2f127bb10263bab03524513fb9d509741fe577b7eb63',
  },
  {
    name: 'unsigned preview: blockquotes',
    params: {
      contractNumber: '',
      signedTypedName: '',
      signedAt: null,
      verifyUrl: '',
      bodyMarkdown: QUOTE_BODY,
    },
    pages: 1,
    sha256: '75db0df27780bea4f91923e2bca2d876df136bb6e31b8e95a242b82abb0821b5',
  },
]

describe('contract PDF byte pins', () => {
  const service = new ContractPdfService(new PdfGenerationService())

  it.each(CASES)('$name', async ({ params, pages, sha256 }) => {
    const { pdfBuffer, sha256Hash } = await service.generateContractPdf({
      ...params,
      company: LEGACY_COMPANY_DETAILS,
    })
    expect({
      pages: (await PDFDocument.load(pdfBuffer)).getPageCount(),
      sha256: sha256Hash,
    }).toEqual({ pages, sha256 })
  })
})
