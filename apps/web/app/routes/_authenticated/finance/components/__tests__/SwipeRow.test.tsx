/**
 * The phone / tablet swipe tile (§6.2, OP-19 / P5): touch only, reveals, never writes, and the
 * «Видалити» label clears 4.5:1 on its tile.
 */
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { Pencil, Trash2 } from 'lucide-react'
vi.mock('sonner', () => ({ toast: vi.fn() }))
import { toast } from 'sonner'
import { SWIPE_TILE_TONE, SwipeRow, tileWidth, type SwipeTile } from '../SwipeRow'

// OKLCH -> linear sRGB (Björn Ottosson's matrices), then the WCAG relative luminance.
function oklchLuminance(l: number, c: number, hDeg: number): number {
  const h = (hDeg * Math.PI) / 180
  const a = c * Math.cos(h)
  const b = c * Math.sin(h)
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  const r = clamp(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_)
  const g = clamp(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_)
  const bl = clamp(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_)
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl
}
const contrast = (y1: number, y2: number) => (Math.max(y1, y2) + 0.05) / (Math.min(y1, y2) + 0.05)

function tiles(): {
  list: SwipeTile[]
  edit: ReturnType<typeof vi.fn>
  del: ReturnType<typeof vi.fn>
} {
  const edit = vi.fn()
  const del = vi.fn()
  return {
    edit,
    del,
    list: [
      { key: 'edit', label: 'Редагувати', icon: Pencil, tone: 'edit', run: edit },
      { key: 'delete', label: 'Видалити', icon: Trash2, tone: 'del', run: del },
    ],
  }
}

function swipe(el: HTMLElement, from: number, to: number, pointerType = 'touch') {
  fireEvent.pointerDown(el, { pointerType, clientX: from, clientY: 10 })
  fireEvent.pointerMove(el, { pointerType, clientX: to, clientY: 12 })
  fireEvent.pointerUp(el, { pointerType, clientX: to, clientY: 12 })
}

describe('SwipeRow', () => {
  it('OP-19: the «Видалити» tile is white on oklch(0.55 0.19 25), at least 4.5:1', () => {
    expect(SWIPE_TILE_TONE.del).toBe('bg-[oklch(0.55_0.19_25)] text-white')
    const ratio = contrast(oklchLuminance(0.55, 0.19, 25), 1)
    expect(ratio).toBeGreaterThanOrEqual(4.5)
    // The foundation tile (white on --destructive) is the 3.58:1 the override replaces.
    expect(SWIPE_TILE_TONE.del).not.toContain('bg-destructive')
  })

  it('a trailing touch swipe reveals the tiles; a tile runs its action and closes the row', () => {
    const { list, del } = tiles()
    const onRow = vi.fn()
    render(
      <SwipeRow tiles={list}>
        <button type="button" onClick={onRow}>
          row
        </button>
      </SwipeRow>,
    )
    const content = screen.getByTestId('swipe-row-content')
    swipe(content, 300, 100)
    expect(content).toHaveStyle({ transform: `translateX(-${tileWidth('Редагувати') + 84}px)` })
    expect(screen.getByTestId('swipe-row')).toHaveAttribute('data-open', 'true')
    fireEvent.click(screen.getByTestId('swipe-tile-delete'))
    expect(del).toHaveBeenCalledTimes(1)
    expect(content).toHaveStyle({ transform: 'translateX(-0px)' })
    expect(onRow).not.toHaveBeenCalled()
    // The second tap of a double tap finds a page that takes no press (RC-L-1).
    expect(document.documentElement).toHaveAttribute('data-presses-held')
  })

  it('SOL3-L-1: a held money tile shows it is held, keeps the tray open and runs nothing', () => {
    const run = vi.fn()
    const held: SwipeTile = {
      key: 'validate',
      label: 'Валідувати',
      icon: Pencil,
      tone: 'primary',
      run,
      disabledReason: 'Недоступно: результат попередньої дії ще невідомий',
    }
    render(
      <SwipeRow tiles={[held]}>
        <button type="button">row</button>
      </SwipeRow>,
    )
    const content = screen.getByTestId('swipe-row-content')
    swipe(content, 300, 100)
    const tile = screen.getByTestId('swipe-tile-validate')
    expect(tile).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(tile)
    expect(run).not.toHaveBeenCalled()
    expect(screen.getByTestId('swipe-row')).toHaveAttribute('data-open', 'true')
    // SOL4-L-2: the reason is shown (and announced by the toaster)
    expect(toast).toHaveBeenCalledWith('Недоступно: результат попередньої дії ще невідомий')
  })

  it('a short swipe springs back; a tap on an open row closes it without opening the detail', () => {
    const { list } = tiles()
    const onRow = vi.fn()
    render(
      <SwipeRow tiles={list}>
        <button type="button" onClick={onRow}>
          row
        </button>
      </SwipeRow>,
    )
    const content = screen.getByTestId('swipe-row-content')
    swipe(content, 300, 260)
    expect(content).toHaveStyle({ transform: 'translateX(-0px)' })
    swipe(content, 300, 50)
    // The tap that ends the drag is a pointer click (`detail` 1).
    fireEvent.click(screen.getByRole('button', { name: 'row' }), { detail: 1 })
    expect(onRow).not.toHaveBeenCalled()
    expect(content).toHaveStyle({ transform: 'translateX(-168px)' })
    // A tap (pointer click) on the open row only closes it.
    fireEvent.click(screen.getByRole('button', { name: 'row' }), { detail: 1 })
    expect(onRow).not.toHaveBeenCalled()
    expect(content).toHaveStyle({ transform: 'translateX(-0px)' })
    fireEvent.click(screen.getByRole('button', { name: 'row' }))
    expect(onRow).toHaveBeenCalledTimes(1)
  })

  it('after a drag, a keyboard or mouse activation is not swallowed (CR-FIN4-L-1)', () => {
    const { list } = tiles()
    const onRow = vi.fn()
    render(
      <SwipeRow tiles={list}>
        <button type="button" onClick={onRow}>
          row
        </button>
      </SwipeRow>,
    )
    const content = screen.getByTestId('swipe-row-content')
    const row = screen.getByRole('button', { name: 'row' })
    swipe(content, 300, 260) // moved, springs back, no click follows
    fireEvent.click(row, { detail: 0 }) // Enter / a screen-reader activation
    expect(onRow).toHaveBeenCalledTimes(1)
    swipe(content, 300, 260)
    fireEvent.pointerDown(content, { pointerType: 'mouse', clientX: 10, clientY: 10 })
    fireEvent.click(row, { detail: 1 }) // a mouse on a hybrid device
    expect(onRow).toHaveBeenCalledTimes(2)
  })

  it('on an open row a keyboard / AT activation closes the tiles and goes through (SOL2-L-2)', () => {
    const { list } = tiles()
    const onRow = vi.fn()
    render(
      <SwipeRow tiles={list}>
        <button type="button" onClick={onRow}>
          row
        </button>
      </SwipeRow>,
    )
    const content = screen.getByTestId('swipe-row-content')
    swipe(content, 300, 50)
    fireEvent.click(screen.getByRole('button', { name: 'row' }), { detail: 1 }) // ends the drag
    expect(screen.getByTestId('swipe-row')).toHaveAttribute('data-open', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'row' }), { detail: 0 })
    expect(onRow).toHaveBeenCalledTimes(1)
    expect(content).toHaveStyle({ transform: 'translateX(-0px)' })
  })

  it('a mouse drag and a vertical scroll never move the row', () => {
    const { list } = tiles()
    render(
      <SwipeRow tiles={list}>
        <span>row</span>
      </SwipeRow>,
    )
    const content = screen.getByTestId('swipe-row-content')
    swipe(content, 300, 50, 'mouse')
    expect(content).toHaveStyle({ transform: 'translateX(-0px)' })
    fireEvent.pointerDown(content, { pointerType: 'touch', clientX: 300, clientY: 10 })
    fireEvent.pointerMove(content, { pointerType: 'touch', clientX: 280, clientY: 200 })
    fireEvent.pointerUp(content, { pointerType: 'touch', clientX: 280, clientY: 200 })
    expect(content).toHaveStyle({ transform: 'translateX(-0px)' })
  })

  it('the tiles stay out of the tab order and the accessibility tree (SC 2.5.7: detail buttons)', () => {
    render(
      <SwipeRow tiles={tiles().list}>
        <span>row</span>
      </SwipeRow>,
    )
    expect(screen.queryByRole('button', { name: 'Видалити' })).not.toBeInTheDocument()
    expect(screen.getByTestId('swipe-tile-delete')).toHaveAttribute('tabindex', '-1')
  })

  it('a row without tiles does not move at all (no wrapper)', () => {
    render(
      <SwipeRow tiles={[]}>
        <span>row</span>
      </SwipeRow>,
    )
    expect(screen.queryByTestId('swipe-row')).not.toBeInTheDocument()
    expect(screen.getByText('row')).toBeInTheDocument()
  })

  it('keeps a sideways swipe from the browser, whose fling would take the next tap', () => {
    const { list } = tiles()
    const { rerender, unmount } = render(
      <SwipeRow tiles={[]}>
        <span>row</span>
      </SwipeRow>,
    )
    // The tiles can come later, with the answer that makes the row one of the person's own.
    rerender(
      <SwipeRow tiles={list}>
        <span>row</span>
      </SwipeRow>,
    )
    const content = screen.getByTestId('swipe-row-content')
    /** Whether the browser is told to leave the move alone. */
    const moveTo = (clientX: number, clientY: number) => {
      fireEvent.pointerMove(content, { pointerType: 'touch', clientX, clientY })
      return !fireEvent.touchMove(content)
    }
    const press = () =>
      fireEvent.pointerDown(content, { pointerType: 'touch', clientX: 300, clientY: 10 })

    expect(moveTo(300, 10)).toBe(false)
    press()
    expect(moveTo(296, 10), 'inside the slop').toBe(false)
    expect(moveTo(200, 12), 'sideways').toBe(true)
    press()
    expect(moveTo(299, 60), 'a scroll of the page').toBe(false)
    press()
    expect(moveTo(200, 12)).toBe(true)
    unmount()
    expect(fireEvent.touchMove(content), 'the row is gone').toBe(true)
  })

  it('long labels get the wide tile', () => {
    expect(tileWidth('Сплатити компанії')).toBe(144)
    expect(tileWidth('Видалити')).toBe(84)
  })
})

describe('SwipeRow gesture edges', () => {
  // Two tiles: 84 + 84 = 168 px of tray; half of it is 84.
  function mount(list = tiles().list) {
    render(
      <SwipeRow tiles={list}>
        <span>row</span>
      </SwipeRow>,
    )
    return {
      content: screen.getByTestId('swipe-row-content'),
      row: screen.getByTestId('swipe-row'),
    }
  }
  const down = (el: HTMLElement, x: number, y: number, pointerType = 'touch') =>
    fireEvent.pointerDown(el, { pointerType, clientX: x, clientY: y })
  const move = (el: HTMLElement, x: number, y: number, pointerType = 'touch') =>
    fireEvent.pointerMove(el, { pointerType, clientX: x, clientY: y })
  const up = (el: HTMLElement) => fireEvent.pointerUp(el, { pointerType: 'touch' })
  const shift = (el: HTMLElement) => el.style.transform

  it('the spec tile tones (OP-19 TILE override) for the primary and edit tiles', () => {
    expect(SWIPE_TILE_TONE.primary).toBe('bg-primary text-primary-foreground')
    expect(SWIPE_TILE_TONE.edit).toBe('bg-[oklch(0.42_0.02_250)] text-foreground')
  })

  it('a 12-character label keeps the narrow tile; each tile is as wide as its label needs', () => {
    expect(tileWidth('abcdefghijkl')).toBe(84)
    expect(tileWidth('abcdefghijklm')).toBe(144)
    mount([
      { key: 'pay', label: 'Сплатити компанії', icon: Pencil, tone: 'primary', run: vi.fn() },
      { key: 'edit', label: 'Редагувати', icon: Pencil, tone: 'edit', run: vi.fn() },
    ])
    expect(screen.getByTestId('swipe-tile-pay')).toHaveStyle({ width: '144px' })
    expect(screen.getByTestId('swipe-tile-edit')).toHaveStyle({ width: '84px' })
  })

  it('a sideways travel up to the 8 px slop does not move the row; past it, it does', () => {
    const { content } = mount()
    down(content, 300, 100)
    move(content, 296, 100)
    expect(shift(content)).toBe('translateX(-0px)')
    move(content, 292, 100)
    expect(shift(content)).toBe('translateX(-0px)')
    move(content, 291, 100)
    expect(shift(content)).toBe('translateX(-9px)')
  })

  it('a horizontal swipe low on the screen is not read as a scroll', () => {
    const { content, row } = mount()
    down(content, 300, 400)
    move(content, 200, 400)
    up(content)
    expect(row).toHaveAttribute('data-open', 'true')
  })

  it('a mostly-sideways move with some vertical travel still swipes', () => {
    const { content, row } = mount()
    down(content, 300, 100)
    move(content, 270, 110) // dx 30, dy 10: past the slop both ways, sideways wins
    expect(shift(content)).toBe('translateX(-30px)')
    move(content, 200, 120)
    up(content)
    expect(row).toHaveAttribute('data-open', 'true')
  })

  it('an equal sideways and vertical move is a swipe, not a scroll', () => {
    const { content } = mount()
    down(content, 300, 100)
    move(content, 280, 120)
    expect(shift(content)).toBe('translateX(-20px)')
  })

  it('a small vertical wobble inside the slop does not cancel the swipe', () => {
    const { content } = mount()
    down(content, 300, 100)
    move(content, 298, 108) // dy 8 > dx 2, but dy is still within the slop
    move(content, 240, 108)
    expect(shift(content)).toBe('translateX(-60px)')
  })

  it('a vertical scroll cancels the gesture: a later sideways move does nothing', () => {
    const { content, row } = mount()
    down(content, 300, 100)
    move(content, 295, 130)
    move(content, 200, 130)
    expect(shift(content)).toBe('translateX(-0px)')
    up(content)
    expect(row).not.toHaveAttribute('data-open')
  })

  it('once moving, a vertical drift does not stop the swipe', () => {
    const { content, row } = mount()
    down(content, 300, 100)
    move(content, 250, 100)
    move(content, 230, 200)
    expect(shift(content)).toBe('translateX(-70px)')
    move(content, 150, 200)
    up(content)
    expect(row).toHaveAttribute('data-open', 'true')
  })

  it('a release exactly at half the tray stays closed', () => {
    const { content, row } = mount()
    down(content, 300, 100)
    move(content, 216, 100)
    up(content)
    expect(row).not.toHaveAttribute('data-open')
  })

  it('a mouse pointer never moves the row and its release is harmless', () => {
    const errors: unknown[] = []
    const onError = (e: ErrorEvent) => {
      errors.push(e.error)
      e.preventDefault()
    }
    window.addEventListener('error', onError)
    const { content, row } = mount()
    down(content, 300, 100, 'mouse')
    move(content, 100, 100, 'mouse')
    up(content)
    window.removeEventListener('error', onError)
    expect(errors).toEqual([])
    expect(shift(content)).toBe('translateX(-0px)')
    expect(row).not.toHaveAttribute('data-open')
  })

  it('another pointer during a drag drops it: the release does not open the row', () => {
    const { content, row } = mount()
    down(content, 300, 100)
    move(content, 150, 100)
    down(content, 10, 10, 'mouse')
    up(content)
    expect(row).not.toHaveAttribute('data-open')
  })

  it('a tap on an open row does not close it before its click; a second release keeps it open', () => {
    const { content, row } = mount()
    down(content, 300, 100)
    move(content, 100, 100)
    up(content)
    expect(row).toHaveAttribute('data-open', 'true')
    fireEvent.pointerCancel(content, { pointerType: 'touch' })
    expect(row).toHaveAttribute('data-open', 'true')
    down(content, 50, 100)
    up(content)
    expect(row).toHaveAttribute('data-open', 'true')
  })

  it('the row follows the finger without a transition, and animates when released', () => {
    const { content } = mount()
    expect(content).toHaveClass('touch-pan-y', 'transition-transform')
    down(content, 300, 100)
    move(content, 250, 100)
    expect(content).not.toHaveClass('transition-transform')
    up(content)
    expect(content).toHaveClass('transition-transform')
  })

  it('a held tile is dimmed; an available one is not', () => {
    const list = tiles().list
    list[1] = { ...list[1]!, disabledReason: 'held' }
    mount(list)
    expect(screen.getByTestId('swipe-tile-delete')).toHaveClass('opacity-50')
    expect(screen.getByTestId('swipe-tile-edit')).not.toHaveClass('opacity-50')
  })
})
