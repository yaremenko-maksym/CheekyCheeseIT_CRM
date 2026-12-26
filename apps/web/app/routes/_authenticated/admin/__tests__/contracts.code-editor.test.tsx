/** The real CodeMirror behind the template text: its name, its set-up and the view it hands out. */
import { act, render, screen } from '@testing-library/react'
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

import { injectTokenHighlightStyles } from '@/components/contracts/contractTokenHighlight'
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
  })
})

it('marks a heading of any level by itself, and no other line', () => {
  render(
    <CodeEditor
      value={'# One\ntext # not\n###### Six\n#tag\n####### Seven'}
      onChange={() => {}}
      label="Текст умов"
    />,
  )
  for (const heading of ['# One', '###### Six'])
    expect(screen.getByText(heading)).toHaveClass('cm-heading')
  for (const line of ['text # not', '#tag', '####### Seven'])
    expect(screen.getByText(line)).not.toHaveClass('cm-heading')
})

it('marks a line that becomes a heading while it is typed', () => {
  const viewRef = { current: null as EditorView | null }
  render(<CodeEditor value="One" onChange={() => {}} label="Текст умов" viewRef={viewRef} />)
  act(() => viewRef.current!.dispatch({ changes: { from: 0, insert: '## ' } }))
  expect(screen.getByText('## One')).toHaveClass('cm-heading')
})

it('has the faces and the colours of the CRM, and no red of a ready-made theme', () => {
  const viewRef = { current: null as EditorView | null }
  render(<CodeEditor value="One" onChange={() => {}} label="Текст умов" viewRef={viewRef} />)
  injectTokenHighlightStyles()
  expect(viewRef.current!.state.facet(EditorView.darkTheme)).toBe(true)
  // eslint-disable-next-line testing-library/no-node-access -- the rules CodeMirror writes have no role
  const css = [...document.querySelectorAll('style')].map((style) => style.textContent).join('\n')
  for (const rule of [
    /\{color: var\(--foreground\); background-color: var\(--card\);\}/,
    /\.cm-scroller \{font-family: var\(--font-mono\);\}/,
    /\.cm-heading \{font-weight: 600;\}/,
    /\.cm-content \{caret-color: var\(--primary\);\}/,
    /\.cm-cursor, .*\.cm-dropCursor \{border-left-color: var\(--primary\);\}/,
    /\.cm-content ::selection \{background-color: color-mix\(in oklab, var\(--primary\) 28%, transparent\);\}/,
    /\.cm-gutters \{color: var\(--muted-foreground\); background-color: var\(--card\); border: none;\}/,
    /\.cm-activeLineGutter \{background-color: color-mix\(in oklab, var\(--foreground\) 5%, transparent\);\}/,
    /\.cm-token-custom, \.cm-token-system \{.*color: var\(--primary\)/,
    /\.cm-token-unknown \{.*underline/,
  ])
    expect(css).toMatch(rule)
})

it('works for a page that needs neither the view nor the variables', () => {
  render(<CodeEditor value="line one" onChange={() => {}} label="Текст умов" />)
  expect(screen.getByRole('textbox', { name: 'Текст умов' })).toHaveTextContent('line one')
})
