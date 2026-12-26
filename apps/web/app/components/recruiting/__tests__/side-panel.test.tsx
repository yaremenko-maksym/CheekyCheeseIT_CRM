/** One object beside its list: which panel each device class gets, and what may close it. */
import { Component, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { focusPanel, usePanelItem } from '../focus-panel'
import { DOCK_QUERY, SidePanel } from '../SidePanel'

const env = vi.hoisted(() => ({ device: 'desktop', wide: false }))
vi.mock('@/hooks/use-device-class', async (original) => ({
  ...(await original<typeof import('@/hooks/use-device-class')>()),
  useDeviceClass: () => env.device,
  useMediaQuery: (query: string) => query === DOCK_QUERY && env.wide,
}))

const onClose = vi.fn()

function show(props: Partial<ComponentProps<typeof SidePanel>> = {}) {
  render(
    <>
      <button type="button">Рядок списку</button>
      <SidePanel
        open
        title="Панель"
        description="Опис панелі"
        testId="panel"
        onClose={onClose}
        footer={<button type="button">Дія</button>}
        {...props}
      >
        {props.children ?? <p>Вміст</p>}
      </SidePanel>
    </>,
    { wrapper: I18nTestProvider },
  )
}

beforeEach(async () => {
  env.device = 'desktop'
  env.wide = false
  onClose.mockReset()
  await loadCatalog('uk')
})

describe('SidePanel', () => {
  it.each([
    ['tablet', false, true, 'side'],
    ['desktop', false, true, 'side'],
    ['desktop', true, false, 'side'],
    ['desktop', true, true, 'docked'],
  ] as const)('%s, wide %s, docked %s: a %s panel', (device, wide, docked, presentation) => {
    env.device = device
    env.wide = wide
    show({ docked })
    const panel = screen.getByRole('dialog', { name: 'Панель' })
    expect(panel).toHaveAccessibleDescription('Опис панелі')
    expect(panel).toHaveAttribute('data-presentation', presentation)
    expect(panel).toHaveTextContent('Вміст')
    expect(screen.getByRole('button', { name: 'Дія' })).toBeInTheDocument()
  })

  it('a phone gets the bottom sheet with the same name, content and footer', async () => {
    env.device = 'mobile'
    show()
    const sheet = await screen.findByRole('dialog', { name: 'Панель' })
    expect(sheet).toHaveAccessibleDescription('Опис панелі')
    expect(screen.getByTestId('panel')).toHaveTextContent('Вміст')
    expect(screen.getByTestId('panel')).not.toHaveAttribute('data-presentation')
    expect(screen.getByRole('button', { name: 'Дія' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it.each([true, undefined])(
    'on a phone, tall %s: the whole height at once or as its content',
    async (tall) => {
      env.device = 'mobile'
      show(tall ? { tall } : {})
      const sheet = await screen.findByRole('dialog', { name: 'Панель' })
      // the class that gives the sheet the height of the viewport
      expect(/(^|\s)h-\[calc\(100dvh/.test(sheet.className)).toBe(tall === true)
    },
  )

  it.each(['mobile', 'desktop'])('%s: says when the content is still loading', (device) => {
    env.device = device
    show({ busy: true })
    expect(screen.getByTestId('panel')).toHaveAttribute('aria-busy', 'true')
  })

  it.each(['mobile', 'desktop'])('%s: is not busy otherwise', (device) => {
    env.device = device
    show()
    expect(screen.getByTestId('panel')).not.toHaveAttribute('aria-busy')
  })

  it('beside the list, Escape closes it', async () => {
    show()
    await userEvent.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('leaves Escape to the content that asks for it', async () => {
    show({ onEscapeKeyDown: (event) => event.preventDefault() })
    await userEvent.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each(['mobile', 'desktop'])('%s: stays while a write is on its way', async (device) => {
    env.device = device
    show({ dismissible: false })
    await userEvent.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /Закрити/ })).toBeNull()
  })

  it('docked, the list stays in use: a press on it closes nothing, the panel button does', async () => {
    env.wide = true
    show({ docked: true, dismissible: false })
    const row = screen.getByRole('button', { name: 'Рядок списку' })
    fireEvent.pointerDown(row)
    await userEvent.click(row)
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: /Закрити/ }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('hands the focus over on close', async () => {
    const onCloseAutoFocus = vi.fn()
    function Host() {
      const [open, setOpen] = useState(true)
      return (
        <SidePanel
          open={open}
          title="Панель"
          description="Опис"
          onClose={() => setOpen(false)}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          Вміст
        </SidePanel>
      )
    }
    render(<Host />, { wrapper: I18nTestProvider })
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(onCloseAutoFocus).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('the focus of a panel that opens', () => {
  const form = (
    <form>
      <button type="button">Кнопка</button>
      <input aria-label="Назва" />
    </form>
  )

  it.each(['mobile', 'tablet', 'desktop'])(
    '%s: a form starts on its first field',
    async (device) => {
      env.device = device
      show({ children: form })
      await waitFor(() => expect(screen.getByLabelText('Назва')).toHaveFocus())
    },
  )

  it.each([
    ['mobile', false],
    ['desktop', false],
    ['desktop', true],
  ])(
    '%s, docked %s: a card starts on its title, never on its close button',
    async (device, wide) => {
      env.device = device
      env.wide = wide
      show({ docked: true })
      await waitFor(() => expect(screen.getByText('Панель')).toHaveFocus())
      // Tab does not stop on it
      expect(screen.getByText('Панель')).toHaveAttribute('tabindex', '-1')
    },
  )

  it('on a phone new content leaves the focus where the person put it', async () => {
    env.device = 'mobile'
    const sheet = (content: string) => (
      <SidePanel open title="Панель" description="Опис" onClose={onClose}>
        <button type="button">Дія</button>
        <p>{content}</p>
      </SidePanel>
    )
    const { rerender } = render(sheet('було'), { wrapper: I18nTestProvider })
    await waitFor(() => expect(screen.getByText('Панель')).toHaveFocus())
    screen.getByRole('button', { name: 'Дія' }).focus()
    rerender(sheet('стало'))
    expect(screen.getByText('стало')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Дія' })).toHaveFocus()
  })
})

describe('what a docked panel takes', () => {
  const root = document.documentElement
  const taken = () => [
    root.style.getPropertyValue('--dock-inset'),
    root.style.getPropertyValue('--dock-top'),
  ]
  const Panel = (props: Partial<ComponentProps<typeof SidePanel>>) => (
    <SidePanel open docked title="A" description="B" onClose={onClose} {...props}>
      Вміст
    </SidePanel>
  )
  const draw = (ui: ReactElement) => render(ui, { wrapper: I18nTestProvider })
  let resized = () => {}
  const observe = vi.fn()
  const disconnect = vi.fn()
  let top = 65
  let content: HTMLElement

  beforeEach(() => {
    env.wide = true
    top = 65
    observe.mockReset()
    disconnect.mockReset()
    content = document.createElement('main')
    content.id = 'app-content'
    content.getBoundingClientRect = () => ({ top }) as DOMRect
    document.body.append(content)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(onResize: () => void) {
          resized = onResize
        }
        observe = observe
        disconnect = disconnect
      },
    )
  })
  afterEach(() => {
    content.remove()
    vi.unstubAllGlobals()
  })

  it('is known while it stands: its width, and the header it starts under', () => {
    const { rerender } = draw(<Panel />)
    expect(taken()).toEqual(['480px', '65px'])
    expect(observe).toHaveBeenCalledExactlyOnceWith(content)
    // a banner came under the header
    top = 109
    resized()
    expect(taken()).toEqual(['480px', '109px'])
    rerender(<Panel open={false} />)
    expect(taken()).toEqual(['', ''])
    expect(disconnect).toHaveBeenCalledTimes(1)
  })

  it('is nothing once the page is left', () => {
    draw(<Panel />).unmount()
    expect(taken()).toEqual(['', ''])
  })

  it('is nothing once the window is too narrow to dock', () => {
    const { rerender } = draw(<Panel />)
    env.wide = false
    rerender(<Panel title="C" />)
    expect(taken()).toEqual(['', ''])
  })

  it('is nothing after the page around it breaks', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const Broken = ({ now }: { now: boolean }) => {
      if (now) throw new Error('broken')
      return null
    }
    class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
      override state = { failed: false }
      static getDerivedStateFromError = () => ({ failed: true })
      override render() {
        // eslint-disable-next-line testing-library/no-node-access -- the prop of React, no node
        return this.state.failed ? 'Збій' : this.props.children
      }
    }
    const page = (now: boolean) => (
      <Boundary>
        <Panel />
        <Broken now={now} />
      </Boundary>
    )
    const { rerender } = draw(page(false))
    expect(taken()[0]).toBe('480px')
    rerender(page(true))
    expect(screen.getByText('Збій')).toBeInTheDocument()
    expect(taken()).toEqual(['', ''])
    vi.restoreAllMocks()
  })

  it.each([
    ['a panel over the page', { docked: false }, 'desktop'],
    ['a sheet', {}, 'mobile'],
    ['a panel that is shut', { open: false }, 'desktop'],
  ])('is nothing for %s', (_, props, device) => {
    env.device = device
    draw(<Panel {...props} />)
    expect(taken()).toEqual(['', ''])
  })

  it('stays known when one panel takes the place of another, whichever goes first', () => {
    const two = (first: boolean, second: boolean) => (
      <>
        <Panel open={first} />
        <Panel open={second} title="C" />
      </>
    )
    const { rerender } = draw(two(true, false))
    rerender(two(true, true))
    rerender(two(false, true))
    expect(taken()).toEqual(['480px', '65px'])
    rerender(two(true, false))
    expect(taken()).toEqual(['480px', '65px'])
    rerender(two(false, false))
    expect(taken()).toEqual(['', ''])
  })

  it('without the content of the shell the panel starts at the top', () => {
    content.remove()
    draw(<Panel />)
    expect(taken()).toEqual(['480px', ''])
    expect(observe).not.toHaveBeenCalled()
  })

  it('the panel that closes hands the focus over only when no other one opened', async () => {
    const onCloseAutoFocus = vi.fn()
    const two = (first: boolean, second: boolean) => (
      <>
        <Panel open={first} onCloseAutoFocus={onCloseAutoFocus} />
        <Panel open={second} title="C" />
      </>
    )
    const { rerender } = draw(two(true, false))
    rerender(two(false, true))
    await waitFor(() => expect(screen.getByText('C')).toHaveFocus())
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(screen.getByText('C')).toHaveFocus()
    expect(onCloseAutoFocus).not.toHaveBeenCalled()
  })
})

describe('a menu whose item opens a panel', () => {
  function Host() {
    const [open, setOpen] = useState(false)
    const { opens, onCloseAutoFocus } = usePanelItem()
    // what a menu does when it closes
    const close = () => {
      const event = new Event('closeAutoFocus', { cancelable: true })
      onCloseAutoFocus(event)
      if (!event.defaultPrevented) screen.getByText('Меню').focus()
    }
    return (
      <>
        <button type="button">Меню</button>
        <button type="button" onClick={opens(() => setOpen(true))}>
          Відкрити
        </button>
        <button type="button" onClick={close}>
          Закрити меню
        </button>
        <SidePanel open={open} docked title="Панель" description="Опис" onClose={onClose}>
          Вміст
        </SidePanel>
      </>
    )
  }

  it('leaves the focus to the panel once, and to its button otherwise', async () => {
    env.wide = true
    render(<Host />, { wrapper: I18nTestProvider })
    const close = screen.getByText('Закрити меню')
    fireEvent.click(close)
    expect(screen.getByText('Меню')).toHaveFocus()
    fireEvent.click(screen.getByText('Відкрити'))
    act(() => close.focus())
    fireEvent.click(close)
    expect(screen.getByText('Панель')).toHaveFocus()
    // the next closing of the menu opened nothing
    fireEvent.click(close)
    expect(screen.getByText('Меню')).toHaveFocus()
  })
})

describe('focusPanel', () => {
  it('without an open panel moves nothing', () => {
    focusPanel()
    expect(document.body).toHaveFocus()
  })
})
