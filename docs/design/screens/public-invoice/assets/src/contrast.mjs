function linear(color) {
  const c = color
  if (c.startsWith('#')) {
    const hex = c.length === 4 ? [...c.slice(1)].map((x) => x + x).join('') : c.slice(1)
    return [0, 2, 4].map((i) => {
      const s = parseInt(hex.slice(i, i + 2), 16) / 255
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
  }
  const m = c.match(/^oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)\)$/)
  if (!m) throw new Error(`unsupported colour: ${color} -> ${c}`)
  const [L, C, H] = m.slice(1).map(Number)
  const h = (H * Math.PI) / 180
  const a = C * Math.cos(h)
  const b = C * Math.sin(h)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const mm = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s,
  ].map((v) => Math.min(1, Math.max(0, v)))
}
const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b
export const ratio = (fg, bg) => {
  const [hi, lo] = [lum(linear(fg)), lum(linear(bg))].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

export async function checkContrast(page) {
  const entries = await page.evaluate(() => {
    const samples = []
    const background = (el) => {
      for (let node = el; node; node = node.parentElement) {
        const value = getComputedStyle(node).backgroundColor
        if (value !== 'rgba(0, 0, 0, 0)') return value
      }
      throw new Error('Background missing')
    }
    for (const el of document.querySelectorAll(
      '[data-copy],[data-fixture],.status-chip svg,.notice>svg,.surface-toast svg',
    )) {
      if (!el.checkVisibility({ checkVisibilityCSS: true })) continue
      samples.push([getComputedStyle(el).color, background(el), el instanceof SVGElement ? 3 : 4.5])
    }
    const button = document.querySelector('button:enabled:not([inert] button)')
    if (button?.checkVisibility({ checkVisibilityCSS: true })) {
      const surface = button.closest('.notice') ?? document.body
      samples.push([
        getComputedStyle(button).getPropertyValue('--focus').trim(),
        background(surface),
        3,
      ])
    }
    return samples
  })
  return entries.map(([fg, bg, limit]) => {
    const value = ratio(fg, bg)
    if (value < limit) throw new Error(`Contrast ${value.toFixed(2)} < ${limit} for ${fg} on ${bg}`)
    return value
  })
}
