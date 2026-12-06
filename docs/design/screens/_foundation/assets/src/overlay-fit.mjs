// Owner 2026-12-06 (profiles confirm-salary-768): no child box of a dialog, sheet or popover may sit outside
// its container's padding box, on any edge.
// - Bottom: a container that does not scroll is checked at its bottom edge; one that clips or scrolls
//   vertically is checked against its scroll box (its content may continue below, it scrolls).
// - An inner box that clips or scrolls on one axis hides its children's overflow on that axis only, so only that
//   axis is skipped for them; the clipping box itself is still checked against the container.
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
    const clips = (v) => v !== 'visible'
    for (const c of document.querySelectorAll(sel)) {
      const cs = getComputedStyle(c)
      const r = c.getBoundingClientRect()
      if (cs.display === 'none' || cs.visibility === 'hidden' || !r.width || !r.height) continue
      inspected++
      const L = r.left + parseFloat(cs.borderLeftWidth) - 1
      const R = r.right - parseFloat(cs.borderRightWidth) + 1
      const T = r.top + parseFloat(cs.borderTopWidth) - 1
      const B = clips(cs.overflowY)
        ? r.top + parseFloat(cs.borderTopWidth) + c.scrollHeight + 1
        : r.bottom - parseFloat(cs.borderBottomWidth) + 1
      for (const d of c.querySelectorAll('*')) {
        const b = d.getBoundingClientRect()
        if (b.width <= 1 || b.height <= 1) continue
        const ds = getComputedStyle(d)
        if (ds.visibility === 'hidden' || ds.position === 'fixed') continue
        let clipX = false
        let clipY = false
        for (let a = d.parentElement; a && a !== c; a = a.parentElement) {
          const as = getComputedStyle(a)
          if (clips(as.overflowX)) clipX = true
          if (clips(as.overflowY)) clipY = true
        }
        const out = []
        if (!clipX && b.left < L) out.push(`left ${Math.round(b.left - L)}`)
        if (!clipX && b.right > R) out.push(`right ${Math.round(R - b.right)}`)
        if (!clipY && b.top < T) out.push(`top ${Math.round(b.top - T)}`)
        if (!clipY && b.bottom > B) out.push(`bottom ${Math.round(B - b.bottom)}`)
        if (out.length)
          offenders.push(
            `«${label(c)}» > ${d.tagName.toLowerCase()} «${label(d)}» ${out.join(', ')}px`,
          )
      }
    }
    return { inspected, offenders }
  }, OVERLAY_SEL)
}
