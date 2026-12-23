import type { Ref } from 'react'
import CodeMirror, { EditorView, type Extension } from '@uiw/react-codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { oneDark } from '@codemirror/theme-one-dark'

const LANGUAGE = markdown()

/** The template's markdown source. A chunk of its own: heavy, and never loaded on a phone. */
export default function CodeEditor({
  value,
  onChange,
  label,
  viewRef,
  tokens,
}: {
  value: string
  onChange: (value: string) => void
  label: string
  viewRef: Ref<EditorView | null>
  tokens: Extension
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
        if (viewRef && typeof viewRef === 'object') viewRef.current = view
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
      className="h-full"
      style={{ fontSize: '13px' }}
      data-testid="contract-editor-codemirror"
    />
  )
}
