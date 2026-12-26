/**
 * CodeMirror extension: highlight {{...}} tokens by category.
 *
 * Uses MatchDecorator (auto-updates on doc change) to mark each token
 * with a CSS class based on its category:
 *   - cm-token-custom   → registered custom variable
 *   - cm-token-system   → known system variable
 *   - cm-token-unknown  → unregistered / typo token, underlined
 * The colours are those of the same marks in `MarkdownText`.
 *
 * The caller re-creates the extension whenever customVariables change
 * (stable reference via useMemo in the component).
 */
import { Decoration, EditorView, MatchDecorator, ViewPlugin } from '@codemirror/view'
import type { DecorationSet, ViewUpdate } from '@codemirror/view'
import { CONTRACT_VARIABLE_DESCRIPTIONS } from '@crm/shared'
import type { CustomVariable } from '@crm/shared'

const TOKEN_RE = /\{\{([a-zA-Z0-9_]+)\}\}/g

const SYSTEM_KEYS = new Set(Object.keys(CONTRACT_VARIABLE_DESCRIPTIONS))

class TokenHighlightPlugin {
  decorations: DecorationSet
  constructor(view: EditorView, matcher: MatchDecorator) {
    this.decorations = matcher.createDeco(view)
  }
  update(update: ViewUpdate, matcher: MatchDecorator) {
    this.decorations = matcher.updateDeco(update, this.decorations)
  }
}

export function buildTokenHighlightExtension(customVariables: CustomVariable[]) {
  const customKeys = new Set(customVariables.map((v) => v.key))

  const matcher = new MatchDecorator({
    regexp: TOKEN_RE,
    decoration: (match: RegExpExecArray) => {
      const key = match[1] ?? ''
      let cls: string
      if (customKeys.has(key)) {
        cls = 'cm-token-custom'
      } else if (SYSTEM_KEYS.has(key)) {
        cls = 'cm-token-system'
      } else {
        cls = 'cm-token-unknown'
      }
      return Decoration.mark({ class: cls, attributes: { title: key } })
    },
  })

  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = matcher.createDeco(view)
      }
      update(update: ViewUpdate) {
        this.decorations = matcher.updateDeco(update, this.decorations)
      }
    },
    { decorations: (v: TokenHighlightPlugin) => v.decorations },
  )
}

/**
 * Global CSS injected once per page for token highlight classes.
 * Call `injectTokenHighlightStyles()` once before mounting the editor.
 */
let stylesInjected = false
export function injectTokenHighlightStyles() {
  if (stylesInjected || typeof document === 'undefined') return
  stylesInjected = true
  const style = document.createElement('style')
  style.textContent = `
    .cm-token-custom, .cm-token-system { background: color-mix(in oklab, var(--primary) 15%, transparent); border-radius: 3px; color: var(--primary); }
    .cm-token-unknown { color: var(--primary); text-decoration: underline wavy; text-underline-offset: 3px; }
  `
  document.head.appendChild(style)
}
