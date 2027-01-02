/**
 * The inline opacity a motion wrapper paints on its first render, read from the element
 * `levelsUp` ancestors above `el` (for wrappers that carry no role or test id of their own).
 * `initial={false}` paints the `animate` target at once ('1'); an entrance animation leaves it
 * unset or at its start value.
 */
export function firstPaintOpacity(el: HTMLElement, levelsUp = 0): string | undefined {
  let node: HTMLElement | null = el
  for (let i = 0; i < levelsUp; i++) node = node?.parentElement ?? null
  return node?.style.opacity
}

/**
 * The first-frame inline opacities, on `el` and every ancestor, that are not the final one: an
 * empty list means nothing above the element fades in (markup with no motion wrapper included).
 */
export function fadingOpacities(el: HTMLElement | null): string[] {
  const found: string[] = []
  for (let node = el; node; node = node.parentElement) {
    const opacity = node.style.opacity
    if (opacity !== '' && opacity !== '1') found.push(opacity)
  }
  return found
}
