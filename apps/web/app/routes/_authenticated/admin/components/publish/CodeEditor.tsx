import type { RefObject } from 'react'
import CodeMirror, { EditorView, type Extension } from '@uiw/react-codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { Decoration, MatchDecorator, ViewPlugin, type ViewUpdate } from '@codemirror/view'

const LANGUAGE = markdown()

const HEADING = new MatchDecorator({
  regexp: /^#{1,6} .*/g,
  decoration: Decoration.mark({ class: 'cm-heading' }),
})
const headings = ViewPlugin.define(
  (view) => ({
    marks: HEADING.createDeco(view),
    update(update: ViewUpdate) {
      this.marks = HEADING.updateDeco(update, this.marks)
    },
  }),
  { decorations: (plugin) => plugin.marks },
)

/** The faces and colours of the CRM: a ready-made theme draws headings red, as an error is here. */
const THEME = EditorView.theme(
  {
    '&': { color: 'var(--foreground)', backgroundColor: 'var(--card)' },
    // The generic `monospace` takes Cyrillic from another, serif face on macOS.
    '.cm-scroller': { fontFamily: 'var(--font-mono)' },
    '.cm-heading': { fontWeight: '600' },
    '.cm-content': { caretColor: 'var(--primary)' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--primary)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
      { backgroundColor: 'color-mix(in oklab, var(--primary) 28%, transparent)' },
    '.cm-gutters': {
      color: 'var(--muted-foreground)',
      backgroundColor: 'var(--card)',
      border: 'none',
    },
    '.cm-activeLine, .cm-activeLineGutter': {
      backgroundColor: 'color-mix(in oklab, var(--foreground) 5%, transparent)',
    },
  },
  { dark: true },
)

/** The markdown source of a document. A chunk of its own: heavy, and only an editor needs it. */
export default function CodeEditor({
  value,
  onChange,
  label,
  viewRef,
  tokens = [],
}: {
  value: string
  onChange: (value: string) => void
  label: string
  viewRef?: RefObject<EditorView | null>
  tokens?: Extension
}) {
  return (
    <CodeMirror
      theme={THEME}
      value={value}
      onChange={onChange}
      extensions={[
        LANGUAGE,
        headings,
        tokens,
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': label }),
      ]}
      onCreateEditor={(view) => {
        if (viewRef) viewRef.current = view
      }}
      basicSetup={{
        lineNumbers: true,
        highlightActiveLineGutter: true,
        highlightSpecialChars: true,
        foldGutter: false,
        drawSelection: true,
        dropCursor: true,
        allowMultipleSelections: false,
        indentOnInput: false,
        syntaxHighlighting: false,
        bracketMatching: false,
        closeBrackets: false,
        autocompletion: false,
        rectangularSelection: false,
        crosshairCursor: false,
        highlightActiveLine: true,
        highlightSelectionMatches: false,
        closeBracketsKeymap: false,
        searchKeymap: false,
      }}
      height="100%"
      // iOS zooms the page into a field with smaller text.
      className="h-full text-base sm:text-[13px]"
      data-testid="markdown-editor"
    />
  )
}
