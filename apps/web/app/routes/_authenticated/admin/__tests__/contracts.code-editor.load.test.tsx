/** The editor is a chunk of its own, loaded when a page asks for it: a fault in it is a fault of that load. */
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'

it('the chunk of the editor loads and marks a heading', async () => {
  const { default: CodeEditor } = await import('../components/publish/CodeEditor')
  render(<CodeEditor value={'# One\ntwo'} onChange={() => {}} label="Текст умов" />)
  expect(screen.getByText('# One')).toHaveClass('cm-heading')
  expect(screen.getByText('two')).not.toHaveClass('cm-heading')
})
