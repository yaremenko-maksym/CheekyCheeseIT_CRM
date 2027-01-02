/** The «…» button of a row: when it opens its menu, and what it says while a write is not over. */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { RowMenuTrigger } from '../RowMenuTrigger'

const show = (over: { pending?: boolean; blocked?: boolean; className?: string } = {}) => {
  render(
    <>
      <DropdownMenu>
        <RowMenuTrigger
          label="Actions: Role"
          pending={false}
          blocked={false}
          testId="more"
          {...over}
        />
        <DropdownMenuContent>
          <DropdownMenuItem>Open</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <button type="button">Next</button>
    </>,
  )
  return screen.getByRole('button', { name: 'Actions: Role' })
}

describe('RowMenuTrigger', () => {
  it.each(['click', 'key'])('opens the menu by a %s', async (way) => {
    const button = show()
    expect(button).toBe(screen.getByTestId('more'))
    expect(button).not.toHaveAttribute('aria-busy')
    expect(button).not.toHaveAttribute('aria-disabled')
    if (way === 'click') await userEvent.click(button)
    else {
      button.focus()
      await userEvent.keyboard('{Enter}')
    }
    expect(await screen.findByRole('menuitem', { name: 'Open' })).toBeInTheDocument()
  })

  it('stays shut while a write is not over, and keeps the focus until Tab takes it on', async () => {
    const button = show({ blocked: true })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toHaveAttribute('aria-busy')
    await userEvent.click(button)
    button.focus()
    await userEvent.keyboard('{Enter} {ArrowDown}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(button).toHaveFocus()
    await userEvent.tab()
    expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus()
  })

  it('says that a write is on its way', () => {
    expect(show({ pending: true, blocked: true })).toHaveAttribute('aria-busy', 'true')
  })

  it('is a target for a finger, fades while it is held and takes the place it is given', () => {
    expect(show({ className: 'col-start-4' })).toHaveClass(
      'size-11',
      'aria-disabled:opacity-45',
      'col-start-4',
    )
  })
})
