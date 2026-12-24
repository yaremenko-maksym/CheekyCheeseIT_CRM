/** One object beside its list: which panel each device class gets, and what may close it. */
import { useState, type ComponentProps } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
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
        <p>Вміст</p>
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
