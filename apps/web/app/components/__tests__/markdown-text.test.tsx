/** The structure of a legal text: no typography plugin is installed, so every class is explicit. */
import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { MarkdownText } from '../markdown-text'

const BODY = `# One

## Two

### Three

#### Four

First {{city}}.

- a point
  - inside it

1. a step
`

it('headings go under the heading of the page and are bold', () => {
  render(<MarkdownText body={BODY} kind="terms" label="Text" testId="text" />)
  const headings = screen.getAllByRole('heading')
  expect(headings.map((h) => [h.tagName, h.textContent])).toEqual([
    ['H3', 'One'],
    ['H4', 'Two'],
    ['H5', 'Three'],
    ['H6', 'Four'],
  ])
  for (const heading of headings) expect(heading).toHaveClass('font-semibold')
})

it('lists have their marks, a variable is marked', () => {
  render(<MarkdownText body={BODY} kind="terms" label="Text" testId="text" />)
  const text = within(screen.getByRole('article', { name: 'Text' }))
  const [points, inner, steps] = text.getAllByRole('list')
  expect(points).toHaveClass('list-disc')
  expect(inner).toHaveClass('list-disc')
  expect(steps).toHaveClass('list-decimal')
  expect(text.getByText('{{city}}').tagName).toBe('MARK')
})

/** Whether the PDF breaks the line, as `ContractPdfService` and `TosPdfService` draw the same text. */
const BREAKS = [
  ['a heading', '# One<br>two', { contract: true, terms: true }],
  ['a small heading', '### One<br>two', { contract: true, terms: true }],
  ['a paragraph', 'One<br>two', { contract: true, terms: true }],
  ['<BR>', 'One<BR>two', { contract: true, terms: true }],
  ['<br/>', 'One<br/>two', { contract: true, terms: true }],
  ['<br  />', 'One<br  />two', { contract: true, terms: true }],
  ['a point', '- One<br>two', { contract: false, terms: false }],
  ['a point with a star', '* One<br>two', { contract: false, terms: false }],
  ['a point inside a point', '- Zero\n  - One<br>two', { contract: true, terms: true }],
  ['a numbered line', '1. One<br>two', { contract: true, terms: false }],
  ['a line of ten and more', '10. One<br>two', { contract: true, terms: false }],
  [
    'a cell of a table',
    '| A | B |\n| --- | --- |\n| One<br>two | C |',
    { contract: false, terms: true },
  ],
  [
    'a cell of an indented row',
    '| A | B |\n| --- | --- |\n  | One<br>two | C |  ',
    { contract: false, terms: true },
  ],
  [
    'a cell of a row without its last bar',
    '| A | B |\n| --- | --- |\n| One<br>two | C',
    { contract: true, terms: true },
  ],
  ['a paragraph with these signs', 'One > - * 1. | 2 |<br>two', { contract: true, terms: true }],
  ['a quote', '> One<br>two', { contract: false, terms: false }],
  ['a line of its own', 'One\n\n<br>\n\ntwo', { contract: true, terms: true }],
  ['a line right above a text', 'One\n\n<br>\ntwo', { contract: true, terms: true }],
  ['an indented line right above a text', 'One\n\n  <br>\ntwo', { contract: true, terms: true }],
  ['a line that ends as on Windows', 'One\r\n\r\n<br>\r\ntwo', { contract: true, terms: true }],
  ['a line right above a bold text', '<BR />  \n**One** two', { contract: true, terms: true }],
] as const

describe.each(['contract', 'terms'] as const)('%s: a line break', (kind) => {
  it.each(BREAKS)('in %s is where the PDF has it', (_where, body, pdf) => {
    render(<MarkdownText body={body} kind={kind} testId="text" />)
    const text = screen.getByTestId('text')
    expect(text.innerHTML.match(/<br>/g) ?? []).toHaveLength(pdf[kind] ? 1 : 0)
    expect(/<br/i.test(text.textContent!)).toBe(!pdf[kind])
    expect(text).toHaveTextContent(/One.*two/)
  })
})

it('the text under a lone line break is a text of its own', () => {
  render(<MarkdownText body={'<br>\n**One** two'} kind="terms" testId="text" />)
  expect(screen.getByText('One').tagName).toBe('STRONG')
})

it.each([
  ['a numbered step', '1. <br>\n   One two'],
  ['a step with a bracket', '1) <br>\n   One two'],
  ['a point', '- <br>\n  One two'],
  ['a point with a plus', '+ <br>\n  One two'],
  ['a point inside a point', '- Zero\n  - <br>\n    One two'],
  ['a quote', '> <br>\n> One two'],
  ['an indented quote', '  > <br>\n  > One two'],
  ['a line that ends as on an old Mac', '<br>\rOne two'],
])('nothing of the text under a line break is lost in %s', (_where, body) => {
  for (const kind of ['contract', 'terms'] as const) {
    const { unmount } = render(<MarkdownText body={body} kind={kind} testId="text" />)
    expect(screen.getByTestId('text')).toHaveTextContent('One two')
    unmount()
  }
})

it('a variable after a line break is marked', () => {
  render(<MarkdownText body="# One<br>{{city}} two" kind="contract" testId="text" />)
  expect(screen.getByText('{{city}}').tagName).toBe('MARK')
})

it.each([
  ['written as text', 'One \\<br> two', 'One <br> two'],
  ['written as code', 'One `<br>` two', 'One <br> two'],
  ['at the end of other HTML', '<div>\n<br>', '<div> <br>'],
])('a tag %s breaks no line', (_what, body, shown) => {
  render(<MarkdownText body={body} kind="terms" testId="text" />)
  expect(screen.getByTestId('text')).toHaveTextContent(shown)
  expect(screen.getByTestId('text').innerHTML).not.toContain('<br>')
})

it.each([
  '<br class="a">',
  '<br//>',
  '</br>',
  '<b>bold</b>',
  '<img src="x" onerror="alert(1)">',
  '<!-- note -->',
])('%s stays the characters it is', (html) => {
  render(<MarkdownText body={`One ${html} two\n\n<script>x</script>`} kind="terms" testId="text" />)
  const text = screen.getByTestId('text')
  expect(text).toHaveTextContent(`One ${html} two`)
  expect(text).toHaveTextContent('<script>x</script>')
  expect(text.innerHTML).not.toMatch(/<(b|img|script|br)\b/)
})
