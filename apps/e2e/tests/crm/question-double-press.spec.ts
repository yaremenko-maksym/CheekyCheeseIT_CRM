/**
 * The press that opened a question cannot answer it, close it or take the focus out of it; half a
 * second later the same press works. Real touches and clicks, API mocks.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  contractTemplateSchema,
  createContractTemplateSchema,
} from '../../../../packages/shared/src/schemas/contracts'
import { documentSchema } from '../../../../packages/shared/src/schemas/documents'
import { tosVersionSchema } from '../../../../packages/shared/src/schemas/tos'
import { centre, expectQuietStart, HANDS, press, shared } from '../../fixtures/double-press'
import { API_GLOB, API_RE, mockAuthAs, USERS } from '../fixtures'
import { jsonValid } from '../fixtures/route-helpers'

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const CREATED = '2026-01-01T00:00:00.000Z'

/** `/documents` with 30 files, and every write that leaves it. */
async function mockDocuments(page: Page, user: (typeof USERS)[keyof typeof USERS]) {
  await mockAuthAs(page, user)
  const writes: string[] = []
  const files = Array.from({ length: 30 }, (_, n) => ({
    id: uuid(n),
    ownerId: user.id,
    projectId: null,
    category: 'RESUME',
    name: 'file.pdf',
    originalName: `Файл ${n}.pdf`,
    thumbnailS3Key: null,
    sizeBytes: 1024,
    mimeType: 'application/pdf',
    uploadedBy: user.id,
    uploadedByDisplayName: 'User',
    deletedAt: user === USERS.admin ? CREATED : null,
    deletedBy: null,
    createdAt: CREATED,
    statusBadge: null,
    invoiceTransactionId: null,
    invoicePendingSignature: false,
  }))
  await page.route(new RegExp(`${API_RE}/documents(\\?.*)?$`), (r) =>
    jsonValid(r, documentSchema.array(), files),
  )
  await page.route(new RegExp(`${API_RE}/documents/0`), (r) => {
    writes.push(r.request().method())
    return r.abort('connectionreset')
  })
  return writes
}

async function openDocuments(page: Page, isArchive: boolean) {
  await page.goto('/documents')
  if (isArchive) await page.getByTestId('documents-archive').click()
  await page.getByTestId('document-row-menu').first().waitFor()
}

/** The first row whose `item` in the menu stands where the question will have its `answer`. */
async function rowUnder(page: Page, item: Locator, answer: Locator, isArchive: boolean) {
  await openDocuments(page, isArchive)
  await page.getByTestId('document-row-menu').first().click()
  await item.click()
  const spot = (await answer.boundingBox())!
  await openDocuments(page, isArchive)
  const menus = page.getByTestId('document-row-menu')
  for (let row = 0; row < (await menus.count()); row += 1) {
    const at = await centre(menus.nth(row))
    if (at.y > page.viewportSize()!.height - 60) break
    await menus.nth(row).click()
    const point = await shared(item, spot)
    if (point) return { row, point }
    await page.keyboard.press('Escape')
    await expect(item).toHaveCount(0)
  }
  return undefined
}

for (const { viewport, hasTouch } of HANDS)
  test.describe(`${viewport.width}: a second press`, () => {
    test.use({ viewport, hasTouch })
    test.slow()

    for (const [name, user, item] of [
      ['a document to the archive', USERS.senior, 'document-row-delete'],
      ['a document for good', USERS.admin, 'document-row-hard-delete'],
    ] as const)
      test(name, async ({ page }) => {
        const isArchive = user === USERS.admin
        const writes = await mockDocuments(page, user)
        const question = page.getByRole('alertdialog')
        const answer = question.getByRole('button').last()
        const opener = page.getByTestId(item)
        const under = await rowUnder(page, opener, answer, isArchive)
        // Under a finger there is such a row; a desktop has the question in the middle.
        expect(under !== undefined || !hasTouch, 'a row under the answer').toBe(true)
        const open = async () => {
          await openDocuments(page, isArchive)
          await page
            .getByTestId('document-row-menu')
            .nth(under?.row ?? 0)
            .click()
          return under?.point ?? centre(opener)
        }
        await expectQuietStart(page, hasTouch, { open, question, answer, writes })

        const point = await open()
        writes.length = 0
        await press(page, hasTouch, point)
        await question.waitFor()
        await page.waitForTimeout(600)
        await press(page, hasTouch, await centre(answer))
        await expect(question).toHaveCount(0)
        expect(writes).toEqual(['DELETE'])
      })

    for (const [name, path, field, button] of [
      ['a template', '/admin/contracts/senior', 'Текст шаблону', 'publish-template-button'],
      ['the terms', '/admin/tos/new', 'Текст умов', 'publish-tos-button'],
      ['a variable', '/admin/contracts/senior', undefined, 'delete-cv-days'],
    ] as const)
      test(name, async ({ page }) => {
        test.skip(viewport.width < 640 && name !== 'the terms', 'a phone only reads a template')
        await mockAuthAs(page, USERS.admin)
        await page.route(`${API_GLOB}/company-details`, (r) => r.abort())
        const writes: string[] = []
        for (const glob of ['/tos', '/contracts/templates'])
          await page.route(`${API_GLOB}${glob}`, (r) => {
            if (r.request().method() !== 'POST') return r.fallback()
            writes.push('POST')
            return r.abort('connectionreset')
          })
        const text = {
          id: uuid(1),
          version: 3,
          bodyMarkdown: '# A\n\nText',
          isActive: true,
          createdByUserId: uuid(2),
          createdAt: CREATED,
        }
        await page.route(new RegExp(`${API_RE}/contracts/templates/current/senior$`, 'i'), (r) =>
          jsonValid(
            r,
            contractTemplateSchema.extend({
              customVariables: createContractTemplateSchema.shape.customVariables,
            }),
            {
              ...text,
              targetRole: 'SENIOR',
              customVariables: [{ key: 'days', label: 'Дні', defaultValue: '5' }],
            },
          ),
        )
        await page.route(`${API_GLOB}/tos/current`, (r) => jsonValid(r, tosVersionSchema, text))
        const question = page.getByTestId(
          field ? 'publish-confirm-dialog' : 'delete-custom-variable-dialog',
        )
        const answer = page.getByTestId(
          field ? 'confirm-publish-button' : 'delete-cv-confirm-button',
        )
        const opener = page.getByTestId(button)
        const open = async () => {
          await page.goto(path)
          if (field) {
            await page.getByRole('textbox', { name: field }).click()
            await page.keyboard.type('NEW')
          } else if (viewport.width < 1024) {
            await page.getByTestId('open-variables-button').click()
            // Until the panel has stopped.
            await opener.click({ trial: true })
          }
          return centre(opener)
        }
        await expectQuietStart(page, hasTouch, { open, question, answer, writes })

        const point = await open()
        writes.length = 0
        await press(page, hasTouch, point)
        await question.waitFor()
        await page.waitForTimeout(600)
        await press(page, hasTouch, await centre(answer))
        const isDone = async () => (field ? writes.length === 1 : (await opener.count()) === 0)
        await expect.poll(isDone).toBe(true)
      })
  })

test('an Enter that is held down opens the question and does not answer it', async ({ page }) => {
  const writes = await mockDocuments(page, USERS.admin)
  await openDocuments(page, true)
  const question = page.getByRole('alertdialog')
  await page.getByTestId('document-row-menu').first().click()
  await page.getByTestId('document-row-hard-delete').focus()
  await page.keyboard.down('Enter')
  await question.waitFor()
  for (let ms = 0; ms < 800; ms += 50) {
    await page.keyboard.down('Enter')
    await page.waitForTimeout(50)
  }
  await page.keyboard.up('Enter')
  await expect(question).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(question).toHaveCount(0)
  expect(writes).toEqual([])
})

for (const { viewport, hasTouch } of HANDS)
  test.describe(`${viewport.width}: a question closed with Escape at once`, () => {
    test.use({ viewport, hasTouch })
    test('leaves the next press to the page', async ({ page }) => {
      const writes = await mockDocuments(page, USERS.admin)
      await openDocuments(page, true)
      const menus = page.getByTestId('document-row-menu')
      const next = await centre(menus.first())
      await menus.first().click()
      const item = page.getByTestId('document-row-hard-delete')
      await item.click()
      const question = page.getByRole('alertdialog')
      await question.waitFor()
      await page.waitForTimeout(100)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(200)
      await press(page, hasTouch, next)
      await expect(item).toBeVisible()
      await expect(question).toHaveCount(0)
      expect(writes).toEqual([])
    })
  })

test.describe('a finger that lies on the answer past the first half second', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true })
  test('answers nothing, because it came down too early', async ({ page }) => {
    const writes = await mockDocuments(page, USERS.admin)
    await openDocuments(page, true)
    const question = page.getByRole('alertdialog')
    await page.getByTestId('document-row-menu').first().click()
    await page.getByTestId('document-row-hard-delete').tap()
    await question.waitFor()
    const point = await centre(question.getByRole('button').last())
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await page.waitForTimeout(600)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(300)
    await expect(question).toBeVisible()
    expect(writes).toEqual([])
  })
})
