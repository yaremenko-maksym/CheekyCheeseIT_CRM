/* eslint-disable testing-library/no-node-access -- a key goes to the element in focus */
/** The key that pressed the button of a message is still down when the message is gone. */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { msg } from '@lingui/core/macro'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { UploadIndicator } from '@/components/shell/UploadIndicator'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { clearSnackbars, snackbar, undoToast } from '@/lib/undo-toast'

beforeAll(async () => {
  await loadCatalog('uk')
})
afterEach(() => {
  act(() => clearSnackbars())
  // A key of this case must not be down in the next.
  fireEvent.blur(window)
})

const focused = () => document.activeElement as HTMLElement
/** A key as the browser sends it: Enter clicks a button when it comes down, also a held one. */
const down = (key: string, repeat = false) => {
  const target = focused()
  const isHeard = fireEvent.keyDown(target, { key, repeat })
  if (isHeard && key === 'Enter' && target instanceof HTMLButtonElement) fireEvent.click(target)
  return isHeard
}
/** Space clicks when it is let go. */
const up = (key: string) => {
  const target = focused()
  if (fireEvent.keyUp(target, { key }) && key === ' ' && target instanceof HTMLButtonElement)
    fireEvent.click(target)
}
const hold = (key: string) => {
  for (let i = 0; i < 3; i++) down(key, true)
}

const run = vi.fn(() => Promise.resolve())
const behind = vi.fn()
const heard = vi.fn()
const MESSAGES = {
  'an undo': () => undoToast({ message: msg`Збережено`, undo: run }),
  'any other action': () =>
    snackbar({ message: msg`Збережено`, action: { label: msg`Скасувати`, run } }),
}
beforeEach(() => {
  run.mockClear()
  behind.mockClear()
  heard.mockClear()
})

/** The page with its button in focus, then the message with its own button in focus. */
function show(message: () => void = MESSAGES['an undo']) {
  render(
    <I18nTestProvider>
      {/* It keeps its keys to itself: the release is seen all the same. */}
      <button
        type="button"
        onClick={behind}
        onKeyDown={heard}
        onKeyUp={(event) => event.stopPropagation()}
      >
        Рядок
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger>Дії</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={behind}>Відмова</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <UploadIndicator />
    </I18nTestProvider>,
  )
  return (name: string) => {
    const button = screen.getByRole('button', { name })
    act(() => button.focus())
    act(message)
    act(() => screen.getByRole('button', { name: 'Скасувати' }).focus())
    return button
  }
}

describe('the button of a message pressed by a key that stays down', () => {
  it.each(Object.entries(MESSAGES))(
    '%s: a held Enter does not press the row it returns to',
    (_, message) => {
      const row = show(message)('Рядок')
      down('Enter')
      hold('Enter')
      expect(row).toHaveFocus()
      expect(run).toHaveBeenCalledTimes(1)
      expect(behind).not.toHaveBeenCalled()
      expect(heard).not.toHaveBeenCalled()

      up('Enter')
      down('Enter')
      expect(behind).toHaveBeenCalledTimes(1)
      // Held on the row itself, it is the key of the row.
      hold('Enter')
      expect(behind).toHaveBeenCalledTimes(4)
    },
  )

  it('nor opens the menu it returns to; the next press does', () => {
    const trigger = show()('Дії')
    down('Enter')
    hold('Enter')
    expect(trigger).toHaveFocus()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    up('Enter')
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(screen.getByRole('menu')).toBeInTheDocument()
  })

  it('Space presses once, when it is let go; the next one presses the row', () => {
    const row = show()('Рядок')
    down(' ')
    hold(' ')
    expect(run).not.toHaveBeenCalled()
    up(' ')
    expect(run).toHaveBeenCalledTimes(1)
    expect(row).toHaveFocus()
    expect(behind).not.toHaveBeenCalled()
    down(' ')
    up(' ')
    expect(behind).toHaveBeenCalledTimes(1)
  })

  it('a click while Space is down closes the message too: the key is quiet till it is let go', () => {
    show()('Рядок')
    down(' ')
    fireEvent.click(focused())
    expect(down(' ', true)).toBe(false)
    up(' ')
    expect(down(' ', true)).toBe(true)
  })

  it('a second press counts at once, also when the release was not seen', () => {
    show()('Рядок')
    down('Enter')
    down('Enter')
    expect(run).toHaveBeenCalledTimes(1)
    expect(behind).toHaveBeenCalledTimes(1)
  })

  it('a key let go that was not seen to come down raises no error', () => {
    show()('Рядок')
    const failed = vi.fn((event: Event) => event.preventDefault())
    window.addEventListener('error', failed)
    try {
      up('Enter')
    } finally {
      window.removeEventListener('error', failed)
    }
    expect(failed).not.toHaveBeenCalled()
  })

  it('another key is heard, and changes nothing for the held one', () => {
    show()('Рядок')
    down('Enter')
    expect(down('Shift')).toBe(true)
    expect(down('ArrowDown', true)).toBe(true)
    up('Shift')
    expect(down('Enter', true)).toBe(false)
  })

  it.each([
    ['the window loses the focus', window, 'blur'],
    ['the page is hidden', document, 'visibilitychange'],
  ] as const)('the key is heard again when %s', (_, target, type) => {
    show()('Рядок')
    down('Enter')
    fireEvent(target, new Event(type))
    expect(down('Enter', true)).toBe(true)
  })

  it('a message pressed with the mouse leaves the keys alone', () => {
    show()('Рядок')
    fireEvent.click(focused())
    expect(run).toHaveBeenCalledTimes(1)
    expect(down('Enter', true)).toBe(true)
  })
})
