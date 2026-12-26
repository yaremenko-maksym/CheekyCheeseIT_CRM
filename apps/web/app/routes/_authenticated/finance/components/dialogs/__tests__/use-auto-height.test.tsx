/** «Опис» grows with its text in the create form and in the edit forms (M22). */
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { DetailsCard } from '../create-transaction/DetailsCard'
import { EditNotes } from '../edit/EditNotes'

const box = () => screen.getByLabelText('Опис')
let content = 0

beforeEach(async () => {
  await loadCatalog('uk')
  // happy-dom has no layout: 24 px a line, and never less than the height the box is held at.
  vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
    this: HTMLTextAreaElement,
  ) {
    return Math.max(content, Number.parseInt(this.style.height, 10) || 0)
  })
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe.each([
  ['edit', (text: string) => <EditNotes value={text} onChange={vi.fn()} />],
  [
    'create',
    (text: string) => (
      <DetailsCard txDate="2026-11-09" setTxDate={vi.fn()} notes={text} setNotes={vi.fn()}>
        {null}
      </DetailsCard>
    ),
  ],
])('the description of the %s form', (_, form) => {
  it('takes the height of its text, and gives lines back when the text gets shorter', () => {
    content = 72
    const view = render(form('a'), { wrapper: I18nTestProvider })
    expect(box()).toHaveStyle({ height: '72px' })
    content = 120
    view.rerender(form('a\nb\nc'))
    expect(box()).toHaveStyle({ height: '120px' })
    content = 48
    view.rerender(form('b'))
    expect(box()).toHaveStyle({ height: '48px' })
  })

  it('stops at six lines', () => {
    render(form('a'), { wrapper: I18nTestProvider })
    expect(box()).toHaveClass('max-h-[168px]', 'leading-6')
  })

  it('without a layout it leaves the height to the class', () => {
    content = 0
    render(form('a'), { wrapper: I18nTestProvider })
    expect(box()).toHaveStyle({ height: 'auto' })
  })
})
