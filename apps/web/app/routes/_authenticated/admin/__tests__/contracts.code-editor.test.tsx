/** The real CodeMirror behind the template text: its name, its set-up and the view it hands out. */
import { render, screen } from '@testing-library/react'
import { EditorView, type ReactCodeMirrorProps } from '@uiw/react-codemirror'
import { expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => ({ props: null as ReactCodeMirrorProps | null }))
vi.mock('@uiw/react-codemirror', async (original) => {
  const real = await original<typeof import('@uiw/react-codemirror')>()
  return {
    ...real,
    default: (props: ReactCodeMirrorProps) => {
      seen.props = props
      return <real.default {...props} />
    },
  }
})

import CodeEditor from '../components/publish/CodeEditor'

it('is a named text field with line numbers and nothing that types or searches by itself', () => {
  const viewRef = { current: null as EditorView | null }
  render(
    <CodeEditor
      value="line one"
      onChange={() => {}}
      label="Текст шаблону"
      viewRef={viewRef}
      tokens={[]}
    />,
  )

  expect(screen.getByRole('textbox', { name: 'Текст шаблону' })).toHaveTextContent('line one')
  expect(viewRef.current).toBeInstanceOf(EditorView)
  expect(seen.props?.basicSetup).toEqual({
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
  })
})

it('works for a page that needs neither the view nor the variables', () => {
  render(<CodeEditor value="line one" onChange={() => {}} label="Текст умов" />)
  expect(screen.getByRole('textbox', { name: 'Текст умов' })).toHaveTextContent('line one')
})
