import { expect, type Locator, type Page } from '@playwright/test'

/** One width of every device class, plus the narrowest phone and the widest desktop. */
export const WIDTHS = [320, 375, 768, 1024, 1440, 1920]
/** Optional: `USERS_SCREENSHOTS_DIR` keeps a picture of every checked state. */
const SHOTS = process.env['USERS_SCREENSHOTS_DIR']

/** Texts in `root` below the contrast of WCAG 1.4.3 (4.5, or 3 for large text), as «text ratio». */
export async function lowContrast(root: Locator): Promise<string[]> {
  return root.evaluate((el) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    // The canvas reads every notation, oklch included, and blends the layers as the screen does.
    const paint = (layers: { color: string; alpha: number }[]) => {
      ctx.globalAlpha = 1
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, 1, 1)
      for (const { color, alpha } of layers) {
        ctx.globalAlpha = alpha
        ctx.fillStyle = color
        ctx.fillRect(0, 0, 1, 1)
      }
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
    }
    const luminance = (rgb: number[]) => {
      const [r = 0, g = 0, b = 0] = rgb.map((c) => {
        const v = c / 255
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const low = new Set<string>()
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const text = walker.currentNode.textContent?.trim()
      const host = walker.currentNode.parentElement
      if (!text || !host) continue
      const box = host.getBoundingClientRect()
      // Hidden, for screen readers only, or switched off (1.4.3 exempts inactive controls).
      if (box.width <= 1 || box.height <= 1 || !host.checkVisibility({ visibilityProperty: true }))
        continue
      if (host.closest('[aria-disabled=true], :disabled, [aria-hidden=true]')) continue
      // Drawn by the shared inputs: a segment over its sliding thumb (not an ancestor, so not
      // seen here), and the date of the exchange rate, whose look is a task of its own.
      if (host.closest('[role=radio], .text-muted-foreground\\/60')) continue
      const style = getComputedStyle(host)
      const chain: { color: string; alpha: number }[] = []
      let opacity = 1
      for (let node: Element | null = host; node; node = node.parentElement) {
        const own = getComputedStyle(node)
        opacity *= Number(own.opacity)
        chain.unshift({ color: own.backgroundColor, alpha: 1 })
      }
      const back = luminance(paint(chain))
      const front = luminance(paint([...chain, { color: style.color, alpha: opacity }]))
      const ratio = (Math.max(front, back) + 0.05) / (Math.min(front, back) + 0.05)
      const size = parseFloat(style.fontSize)
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700)
      if (ratio < (large ? 3 : 4.5)) low.add(`${text.slice(0, 40)} ${ratio.toFixed(2)}`)
    }
    return [...low]
  })
}

/**
 * Waits until `root` stands still: a new width can put another container in the place of the old
 * one, and its opening animation starts a moment later. Three frames in a row with no finite
 * animation on the page and the same box.
 */
async function standsStill(root: Locator): Promise<void> {
  await expect(async () => {
    await expect(root).toBeVisible()
    const moved = await root.evaluate(async (el) => {
      const box = () => JSON.stringify(el.getBoundingClientRect())
      const before = box()
      for (let frame = 0; frame < 3; frame++) {
        await new Promise(requestAnimationFrame)
        const animated = document
          .getAnimations()
          // A spinner never ends.
          .some(
            (a) =>
              a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity,
          )
        if (animated || !el.isConnected || box() !== before) return true
      }
      return false
    })
    expect(moved, 'still moving').toBe(false)
  }).toPass({ timeout: 8000, intervals: [50] })
}

/**
 * Nothing in `root` is wider than the box it stands in: names the elements whose content sticks
 * out. What scrolls or is clipped on purpose holds its content itself.
 */
export async function stickingOut(root: Locator): Promise<string[]> {
  return root.evaluate((el) =>
    [el, ...el.querySelectorAll('*')].flatMap((one) => {
      // An inline element has no box of its own here, a drawing has no content.
      if (one.clientWidth === 0 || one instanceof SVGElement) return []
      if (getComputedStyle(one).overflowX !== 'visible') return []
      const box = one.getBoundingClientRect()
      // Children and text, not `scrollWidth`: that one counts the unseen hit area of an `::after`.
      const out = Math.max(
        ...[...one.childNodes].map((child) => {
          const range = document.createRange()
          range.selectNode(child)
          const rect =
            child instanceof Element ? child.getBoundingClientRect() : range.getBoundingClientRect()
          return rect.width === 0 ? 0 : Math.max(rect.right - box.right, box.left - rect.left)
        }),
      )
      if (out <= 1) return []
      const id = one.getAttribute('data-testid')
      return [`${id ?? one.tagName.toLowerCase()}.${one.className} +${out}`]
    }),
  )
}

/** Nothing sticks out of the page or of `root`, on every width; and a picture when asked for. */
export async function onEveryWidth(
  page: Page,
  name: string,
  root: Locator,
  extra?: (width: number) => Promise<void>,
): Promise<void> {
  const before = page.viewportSize()
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width < 768 ? 720 : 900 })
    await standsStill(root)
    const wide = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(wide, `page overflow at ${width}`).toBeLessThanOrEqual(0)
    const box = await root.boundingBox()
    expect(box?.x, `left edge at ${width}`).toBeGreaterThanOrEqual(0)
    expect((box?.x ?? 0) + (box?.width ?? 0), `right edge at ${width}`).toBeLessThanOrEqual(width)
    await extra?.(width)
    // A segment is a shared input, as above.
    const cramped = await root.evaluate((el) =>
      [...el.querySelectorAll<HTMLButtonElement>('button:not([role=radio])')].flatMap((button) => {
        const label = document.createRange()
        label.selectNodeContents(button)
        const [text, own] = [label.getBoundingClientRect(), button.getBoundingClientRect()]
        return own.width > 1 && text.width > own.width - 8 ? [button.innerText] : []
      }),
    )
    expect(cramped, `labels up to the edge of their button at ${width}`).toEqual([])
    expect(await lowContrast(root), `contrast at ${width}`).toEqual([])
    if (SHOTS)
      await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, animations: 'disabled' })
  }
  if (before) await page.setViewportSize(before)
}
