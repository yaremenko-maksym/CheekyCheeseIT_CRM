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

it('a line that only ends in a line break goes on in the same paragraph', () => {
  render(<MarkdownText body={'One<br>\ntwo'} kind="terms" testId="text" />)
  expect(screen.getAllByRole('paragraph')).toHaveLength(1)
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

const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, td, th, pre, br, div'
const wordsOf = (text: string): string[] =>
  text.replace(/<br\s*\/?>/gi, ' ').match(/[\p{L}\p{N}]+/gu) ?? []

/** The words as they stand on the page; the number of a step is one of them. */
function wordsOnPage(body: string, kind: 'contract' | 'terms') {
  const { container, unmount } = render(<MarkdownText body={body} kind={kind} testId="text" />)
  // eslint-disable-next-line testing-library/no-container -- every block of the text, whatever its role
  for (const block of container.querySelectorAll(BLOCKS)) {
    const number = block.matches('ol > li') ? block.getAttribute('value') : ''
    block.prepend(` ${number} `)
    block.after(' ')
  }
  const words = wordsOf(container.textContent!)
  unmount()
  return words
}

const LONG_ROW = '| A | B |\n| --- | --- |\n| c | d | e | f |\n| g |\n\nafter'
const FORMS = [
  ['a row longer than the head', LONG_ROW],
  ['a definition of a link', 'before\n\n[name]: https://example.com/a "A title"\n\nafter'],
  ['a definition after its use', 'see [name] and [text][name]\n\n[name]: /address (A title)'],
  ['a definition of a word', '[Party]: the-company\nThe [Party] pays'],
  ['a footnote', 'one[^1] two\n\n[^1]: the note\n\n    and more of it\n\nthree'],
  ['a footnote nobody uses', 'one\n\n[^x]: the note\n\ntwo'],
  ['a link with a title', 'see [the text](https://example.com/a?b=c "A title") here'],
  ['an image', 'see ![other words](https://example.com/a.png "A title") here'],
  ['an image by its name', '![other words][pic]\n\n[pic]: /a.png'],
  ['an address', 'see <https://example.com/a> and www.example.com and <one@example.com>'],
  ['a character reference', 'one&nbsp;two &copy; three &#167; four &#x41; five &amp; six'],
  ['a fence with an info word', 'one\n\n```js title\ntwo\n```\n\nthree'],
  ['a fence of tildes', 'one\n\n~~~ info words\ntwo\n~~~\n\nthree'],
  ['a fence that never ends', '```info\none\n\n# two'],
  ['a list of tasks', '- [ ] one\n- [x] two\n- [X] three'],
  ['a text struck out', 'one ~~two~~ ~three~ four'],
  ['a heading underlined', 'One\n===\n\nTwo\n---\n\nthree'],
  ['numbers out of order', '1. one\n1. two\n5. three\n\ntext\n\n3. four\n7. five'],
  ['a number inside a point', '- one\n  4. two\n  9. three\n- 6. four'],
  ['numbers in lines of an old Mac', 'one\r\r4. two\r9. three'],
  ['a number with a bracket', '2) one\n4) two'],
  ['a quote', '> one\n> [a]: /b\n>\n> 3. two\n> 8. three'],
  ['HTML', '<details><summary>one</summary>two</details> <!-- three -->\n\n<?four?>\n\n<!FIVE>'],
  ['code', 'one `two` ``three``\n\n    four five'],
  ['escapes', 'one \\[two\\]\\(three\\) \\_\\_\\_ four\\\nfive  \nsix'],
  ['a heading with marks at its end', '# one two ##\n\n###### three'],
  ['a table with marks in it', '| **A** | B |\n| :-- | --: |\n| [c](d "e") | f \\| g | h&amp; |'],
] as const

describe.each(['contract', 'terms'] as const)('%s: every word is on the page', (kind) => {
  it.each(FORMS)('in its place, of %s', (_form, body) => {
    expect(wordsOnPage(body, kind)).toEqual(wordsOf(body))
  })
})

it('a cell beyond the head is a cell', () => {
  render(<MarkdownText body={LONG_ROW} kind="contract" testId="text" />)
  const cells = screen.getAllByRole('cell').map((cell) => cell.textContent)
  expect(cells).toEqual(['c', 'd', 'e', 'f', 'g', '', '', ''])
})

it.each(['[a] https://a.com/_x_/y', '![a](https://a.com/_x_/y)'])(
  'an address after a bracket is whole in %s',
  (body) => {
    render(<MarkdownText body={body} kind="terms" testId="text" />)
    expect(screen.getByTestId('text')).toHaveTextContent(body)
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://a.com/_x_/y')
  },
)

it('what Markdown would take away stays the characters the author wrote', () => {
  const body = 'a [b](c "d") ![e](f) &copy; ~~g~~ [^1]\n\n- [x] h\n\nj\n===\n\n[^1]: i'
  render(<MarkdownText body={body} kind="terms" testId="text" />)
  expect(screen.getByTestId('text')).toHaveTextContent(
    'a [b](c "d") ![e](f) &copy; ~~g~~ [^1] [x] h j === [^1]: i',
  )
})

/** The texts of the repository: what a new company starts with, and the drafts. Both by an alias of `vitest.config.ts`. */
const SEEDS = Object.entries(
  import.meta.glob<Record<string, { bodyMarkdown: string }>>(
    ['@crm/seed-templates/contract-*.ts', '!@crm/seed-templates/*.spec.ts'],
    { eager: true },
  ),
).flatMap(([file, texts]) =>
  Object.values(texts).map(({ bodyMarkdown }) => [file, 'contract', bodyMarkdown] as const),
)
const DRAFTS = Object.entries(
  import.meta.glob<string>('@crm/contract-drafts/{contract-*,user-agreement-tos}.md', {
    eager: true,
    query: '?raw',
    import: 'default',
  }),
).map(([file, body]) => [file, file.includes('tos') ? 'terms' : 'contract', body] as const)

it('the texts of the repository are read', () => {
  expect(SEEDS).toHaveLength(3)
  expect(DRAFTS).toHaveLength(5)
})

it.each([...SEEDS, ...DRAFTS])('every word of %s is on the page', (_file, kind, body) => {
  const words = wordsOf(body)
  expect(words.length).toBeGreaterThan(300)
  expect(wordsOnPage(body, kind)).toEqual(words)
})
