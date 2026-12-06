// Owner 2026-12-06 (profiles confirm-salary-768): no child box of a dialog, sheet or popover may sit outside
// its container's padding box. Checked horizontally and at the top (a sheet may scroll at the bottom).
// Content inside an inner box that clips or scrolls horizontally (a chip row) is that box's business.
export const OVERLAY_SEL =
  '[role=dialog],[role=alertdialog],[role=menu],[role=listbox],.sheet,.dlg,.menu'

export async function overlayFit(page) {
  return page.evaluate((sel) => {
    const offenders = []
    let inspected = 0
    const label = (e) =>
      (e.getAttribute('aria-label') || e.textContent || e.tagName)
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 40)
    for (const c of document.querySelectorAll(sel)) {
      const cs = getComputedStyle(c)
      const r = c.getBoundingClientRect()
      if (cs.display === 'none' || cs.visibility === 'hidden' || !r.width || !r.height) continue
      inspected++
      const L = r.left + parseFloat(cs.borderLeftWidth) - 1
      const R = r.right - parseFloat(cs.borderRightWidth) + 1
      const T = r.top + parseFloat(cs.borderTopWidth) - 1
      for (const d of c.querySelectorAll('*')) {
        const b = d.getBoundingClientRect()
        if (b.width <= 1 || b.height <= 1) continue
        const ds = getComputedStyle(d)
        if (ds.visibility === 'hidden' || ds.position === 'fixed') continue
        let clipped = false
        for (let a = d.parentElement; a && a !== c; a = a.parentElement)
          if (getComputedStyle(a).overflowX !== 'visible') clipped = true
        if (clipped) continue
        if (b.left < L || b.right > R || b.top < T)
          offenders.push(
            `«${label(c)}» > ${d.tagName.toLowerCase()} «${label(d)}» ${Math.round(Math.min(b.left - L, R - b.right, b.top - T))}px`,
          )
      }
    }
    return { inspected, offenders }
  }, OVERLAY_SEL)
}
