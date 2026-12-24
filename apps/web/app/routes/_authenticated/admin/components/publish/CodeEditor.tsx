import type { RefObject } from 'react'
import CodeMirror, { EditorView, type Extension } from '@uiw/react-codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { oneDark } from '@codemirror/theme-one-dark'

const LANGUAGE = markdown()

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
      theme={oneDark}
      value={value}
      onChange={onChange}
      extensions={[
        LANGUAGE,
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
        syntaxHighlighting: true,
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
