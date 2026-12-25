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
