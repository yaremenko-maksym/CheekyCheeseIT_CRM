import type { ComponentProps } from 'react'
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { CloudAlert } from 'lucide-react'
import {
  PageShownContext,
  STATE_ACTION_CLASS,
  StateBlock,
  StateFrameContext,
} from '@/components/state-block'

type Frame = 'shell' | 'page' | 'card' | null

function show(frame: Frame, props: Partial<ComponentProps<typeof StateBlock>> = {}, shown = true) {
  const ui = (isShown: boolean) => (
    <StateFrameContext.Provider value={frame}>
      <PageShownContext.Provider value={isShown}>
        <StateBlock
          icon={CloudAlert}
          isError
          title="Title"
          text="Text"
          actions={<button className={STATE_ACTION_CLASS}>Go</button>}
          {...props}
        />
      </PageShownContext.Provider>
    </StateFrameContext.Provider>
  )
  const view = render(ui(shown))
  return { ...view, setShown: (isShown: boolean) => view.rerender(ui(isShown)) }
}
const title = () => screen.getByRole('heading', { level: 1, name: 'Title' })

const INSET = ['px-4', 'pt-4', 'pb-6', 'sm:px-6', 'lg:pt-16']
const LARGE_TITLE = ['max-lg:order-first', 'max-lg:text-[28px]', 'max-lg:leading-[34px]']

describe('StateBlock', () => {
  it.each<[Frame, { inset: boolean; largeTitle: boolean; ownMain: boolean }]>([
    ['shell', { inset: true, largeTitle: true, ownMain: false }],
    ['page', { inset: false, largeTitle: true, ownMain: false }],
    ['card', { inset: false, largeTitle: true, ownMain: false }],
    [null, { inset: false, largeTitle: false, ownMain: true }],
  ])('frame %s: inset, title size below the desktop, landmark', (frame, want) => {
    show(frame)
    for (const name of INSET) {
      expect(screen.getByRole('alert').classList.contains(name)).toBe(want.inset)
    }
    for (const name of LARGE_TITLE) {
      expect(title().classList.contains(name)).toBe(want.largeTitle)
    }
    expect(screen.queryAllByRole('main')).toHaveLength(want.ownMain ? 1 : 0)
    expect(screen.queryAllByText('CheekyCheeseIT CRM')).toHaveLength(want.ownMain ? 1 : 0)
  })

  it('the text leaves no single word on its last line', () => {
    show('shell')
    expect(screen.getByText('Text')).toHaveClass('text-pretty')
  })

  it('the title has the focus and is no Tab stop', () => {
    show('shell')
    expect(title()).toHaveFocus()
    expect(title()).toHaveAttribute('tabindex', '-1')
    expect(title()).toHaveClass('outline-none')
  })

  it('takes the focus when its page is shown, not while it is hidden', () => {
    const { setShown } = show('shell', {}, false)
    expect(title()).not.toHaveFocus()
    setShown(true)
    expect(title()).toHaveFocus()
  })

  it('only an error is an alert with a red icon', () => {
    const { container, unmount } = show('shell')
    expect(screen.getByRole('alert')).toContainElement(title())
    expect(container.innerHTML).toMatch(/<span class="[^"]*\btext-destructive\b/)
    unmount()
    const plain = show('shell', { isError: false })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(plain.container.innerHTML).toMatch(/<span class="[^"]*\btext-muted-foreground\b/)
    expect(plain.container.innerHTML).not.toContain('text-destructive')
  })

  it('has the line above the title only when there is one', () => {
    const { unmount } = show('shell')
    expect(screen.getAllByRole('paragraph')).toHaveLength(1)
    unmount()
    show('shell', { eyebrow: 'Error 404' })
    expect(screen.getAllByRole('paragraph').map((p) => p.textContent)).toEqual([
      'Error 404',
      'Text',
    ])
  })

  it('an action is 44 px high under a finger and 36 px with a mouse', () => {
    show('shell')
    expect(screen.getByRole('button')).toHaveClass('h-11', 'text-base', 'lg:pointer-fine:h-9')
  })
})
