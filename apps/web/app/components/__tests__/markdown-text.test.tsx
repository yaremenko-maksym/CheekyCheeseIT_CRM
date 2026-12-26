/** The structure of a legal text: no typography plugin is installed, so every class is explicit. */
import { render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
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
  render(<MarkdownText body={BODY} label="Text" testId="text" />)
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
  render(<MarkdownText body={BODY} label="Text" testId="text" />)
  const text = within(screen.getByRole('article', { name: 'Text' }))
  const [points, inner, steps] = text.getAllByRole('list')
  expect(points).toHaveClass('list-disc')
  expect(inner).toHaveClass('list-disc')
  expect(steps).toHaveClass('list-decimal')
  expect(text.getByText('{{city}}').tagName).toBe('MARK')
})

it.each(['<br>', '<br/>', '<br />', '<BR>', '<br  >'])('%s breaks the line', (tag) => {
  render(<MarkdownText body={`# One${tag}{{city}} two`} testId="text" />)
  const heading = screen.getByRole('heading')
  expect(heading.innerHTML.match(/<br>/g)).toHaveLength(1)
  expect(heading.textContent!.replace(/\s+/g, ' ')).toBe('One {{city}} two')
})

it.each([
  ['written as text', 'One \\<br> two', 'One <br> two'],
  ['written as code', 'One `<br>` two', 'One <br> two'],
  ['inside a list', '- One<br>two', 'One<br>two'],
  ['at the end of other HTML', '<div>\n<br>', '<div> <br>'],
])('a tag %s breaks no line', (_what, body, shown) => {
  render(<MarkdownText body={body} testId="text" />)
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
  render(<MarkdownText body={`One ${html} two\n\n<br>\n<script>x</script>`} testId="text" />)
  const text = screen.getByTestId('text')
  expect(text).toHaveTextContent(`One ${html} two`)
  expect(text).toHaveTextContent('<script>x</script>')
  expect(text.innerHTML).not.toMatch(/<(b|img|script|br)\b/)
})
