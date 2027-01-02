import { expect, type Page } from '@playwright/test'

const FONTS = "Verdana, 'DejaVu Sans', sans-serif"
const SAMPLE =
  'Очікуваний розрахунок із сеньйором, 12 проєктів, 123 456 789,12 USDT. Awaiting a payout to the senior, 12 projects.'
/** The sample in em: Verdana and 0.05em, with which the old filter of 320 px is 4 and 23 px too wide (on CI, usual letters: 3 and 18). */
const TARGET_EM = 66.61

/** The width of the sample in em, with this much room after each letter. */
const sampleEm = (page: Page, spacing: number): Promise<number> =>
  page.evaluate(
    ([font, text, room]) => {
      const size = 100
      const line = document.createElement('span')
      line.style.cssText = `position: absolute; white-space: pre; font: 400 ${size}px ${font}; letter-spacing: ${room}em`
      line.textContent = text
      document.documentElement.append(line)
      const { width } = line.getBoundingClientRect()
      line.remove()
      return width / size
    },
    [FONTS, SAMPLE, spacing] as const,
  )

/**
 * Letters wider than those of the app. Each system has another wide font, so the room between the
 * letters is what is left to one fixed width of the sample. Only the sample, of the usual weight, is as
 * wide everywhere: another text differs by some percent and a bold one by up to a tenth (Arial, Georgia
 * beside Verdana). So a layout must not rest on a fit within those limits. Call it before `goto`.
 */
export async function useWideLetters(page: Page): Promise<void> {
  const spacing = (TARGET_EM - (await sampleEm(page, 0))) / SAMPLE.length
  expect(await sampleEm(page, spacing), 'the wide letters have their width').toBeCloseTo(
    TARGET_EM,
    1,
  )
  await page.addInitScript(
    ([font, room]) => {
      document.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style')
        style.textContent = `* { font-family: ${font} !important; letter-spacing: ${room}em !important }`
        document.head.append(style)
      })
    },
    [FONTS, spacing] as const,
  )
}
