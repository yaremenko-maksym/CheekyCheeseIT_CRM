/* eslint-disable testing-library/no-node-access -- a pane is a plain scroll box with no role */
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { TwoPane } from '../two-pane'

describe('TwoPane', () => {
  it('TwoPane shows emptyDetail when detail is null', () => {
    render(
      <TwoPane list={<div>Список</div>} detail={null} emptyDetail={<div>Оберіть запис</div>} />,
    )

    expect(screen.getByText('Оберіть запис')).toBeTruthy()
    expect(screen.getByText('Список')).toBeTruthy()
  })
  // L6: rail 80, list 440, detail the rest; both panes keep a stable scrollbar gutter.
  it('gives the list pane 440px and both panes a stable scrollbar gutter', () => {
    render(<TwoPane list={<div>Список</div>} detail={<div>Деталь</div>} emptyDetail={null} />)

    const list = screen.getByText('Список').parentElement
    const detail = screen.getByText('Деталь').parentElement
    expect(list?.className).toContain('w-[440px]')
    for (const pane of [list, detail]) {
      expect(pane?.className).toContain('[scrollbar-gutter:stable]')
      expect(pane?.className).toContain('overflow-y-auto')
    }
  })

  it('takes another width of the list from the screen', () => {
    render(
      <TwoPane
        listClassName="w-[360px]"
        list={<div>Список</div>}
        detail={null}
        emptyDetail={null}
      />,
    )
    const list = screen.getByText('Список').parentElement
    expect(list?.className).toContain('w-[360px]')
    expect(list?.className).not.toContain('w-[440px]')
  })
})
