import type { Locator } from '@playwright/test'

/** The visible words of `root` that are split between two lines. A hyphen is a place to split. */
export function brokenWords(root: Locator): Promise<string[]> {
  return root.evaluate((el) => {
    const broken: string[] = []
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let node = texts.nextNode(); node; node = texts.nextNode())
      for (const word of node.textContent!.matchAll(/[^\s-]+/g)) {
        const range = document.createRange()
        range.setStart(node, word.index)
        range.setEnd(node, word.index + word[0].length)
        if (new Set([...range.getClientRects()].map((box) => Math.round(box.y))).size > 1)
          broken.push(word[0])
      }
    return broken
  })
}
