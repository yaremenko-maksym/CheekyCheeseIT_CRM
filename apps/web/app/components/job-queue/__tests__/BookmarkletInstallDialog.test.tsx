import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { BookmarkletInstallDialog, bookmarkletFor, browserOf } from '../BookmarkletInstallDialog'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const FIREFOX_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'
const FIREFOX_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.0; rv:133.0) Gecko/20100101 Firefox/133.0'
const SAFARI_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const EDGE_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0'
const CHROME_ANDROID =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'
const FIREFOX_ANDROID = 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0'
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'

const renderDialog = () =>
  render(
    <I18nTestProvider>
      <BookmarkletInstallDialog open onOpenChange={() => {}} />
    </I18nTestProvider>,
  )

beforeEach(async () => {
  await loadCatalog('uk')
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('browserOf', () => {
  it('tells the browser families apart, Edge and Chrome sharing one set of steps', () => {
    expect(browserOf(CHROME_MAC)).toBe('chromium')
    expect(browserOf(EDGE_WIN)).toBe('chromium')
    expect(browserOf(FIREFOX_WIN)).toBe('firefox')
    expect(browserOf(SAFARI_MAC)).toBe('safari')
  })

  it('gives a phone or a tablet its own steps in any browser', () => {
    expect(browserOf(CHROME_ANDROID)).toBe('android')
    expect(browserOf(FIREFOX_ANDROID)).toBe('android')
    expect(browserOf(SAFARI_IPHONE)).toBe('ios')
    expect(browserOf(SAFARI_IPHONE.replaceAll('iPhone', 'iPad'))).toBe('ios')
    expect(browserOf(SAFARI_IPHONE.replaceAll('iPhone', 'iPod'))).toBe('ios')
  })

  it('knows an iPad that names itself a Mac by its touch screen', () => {
    expect(browserOf(SAFARI_MAC, 5)).toBe('ios')
    expect(browserOf(SAFARI_MAC, 1)).toBe('safari')
    // a Windows laptop with a touch screen is still a computer
    expect(browserOf(EDGE_WIN, 10)).toBe('chromium')
  })
})

describe('bookmarkletFor', () => {
  it('bakes the CRM origin into the script', () => {
    const url = bookmarkletFor('https://app.example.com')
    expect(url.startsWith('javascript:')).toBe(true)
    expect(decodeURIComponent(url)).toContain("'https://app.example.com/job-queue'")
    expect(url).not.toContain('__CRM_ORIGIN__')
  })
})

describe('BookmarkletInstallDialog', () => {
  it('copies the script with the CRM origin and confirms it', async () => {
    const user = userEvent.setup({ delay: null })
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    renderDialog()
    await user.click(screen.getByTestId('bookmarklet-copy'))
    expect(writeText).toHaveBeenCalledWith(bookmarkletFor(window.location.origin))
    expect(toast.success).toHaveBeenCalledWith('Скрипт скопійовано')
  })

  it('says so when the clipboard refuses, so HR can drag the link instead', async () => {
    const user = userEvent.setup({ delay: null })
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
    renderDialog()
    await user.click(screen.getByTestId('bookmarklet-copy'))
    expect(toast.error).toHaveBeenCalledWith(
      'Не вдалося скопіювати скрипт. Перетягніть посилання «До CRM» на панель закладок.',
    )
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('offers the same script as a draggable link that does nothing when clicked here', async () => {
    renderDialog()
    const link = screen.getByTestId('bookmarklet-drag-link')
    expect(link.getAttribute('href')).toBe(bookmarkletFor(window.location.origin))
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    link.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
    expect(toast.info).toHaveBeenCalledWith(
      'Перетягніть «До CRM» на панель закладок, а не клацайте.',
    )
  })

  // one marker per browser's own step: each list must carry its marker and none of the others
  const MARKERS = {
    chromium: 'менеджер закладок',
    firefox: 'бібліотека закладок',
    safari: 'Редагувати закладки',
    android: 'меню «⋮» → «☆»',
    ios: 'квадрат зі стрілкою вгору',
  } as const
  const shownMarkers = () => {
    const steps = screen.getByTestId('bookmarklet-steps').textContent ?? ''
    return Object.entries(MARKERS)
      .filter(([, marker]) => steps.includes(marker))
      .map(([name]) => name)
  }
  it.each([
    ['chromium', CHROME_MAC, 'Cmd+Option+B'],
    ['chromium', EDGE_WIN, 'Ctrl+Shift+O'],
    ['firefox', FIREFOX_WIN, 'Ctrl+Shift+O'],
    ['firefox', FIREFOX_MAC, 'Cmd+Shift+O'],
    ['safari', SAFARI_MAC, 'Cmd+D'],
  ] as const)(
    'shows only the %s steps for its user agent, with its own keys',
    (browser, ua, keys) => {
      vi.stubGlobal('navigator', { ...navigator, userAgent: ua })
      renderDialog()
      const steps = screen.getByTestId('bookmarklet-steps')
      expect(steps.dataset.browser).toBe(browser)
      expect(steps).toHaveTextContent(keys)
      expect(shownMarkers()).toEqual([browser])
    },
  )

  it.each([
    ['android', CHROME_ANDROID, 'в адресному рядку'],
    ['ios', SAFARI_IPHONE, 'Запустіть закладку «До CRM»'],
  ] as const)(
    'names nothing a phone lacks on %s: no shortcut, no bookmarks bar, no dragging',
    async (browser, ua, run) => {
      const user = userEvent.setup({ delay: null })
      vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
      vi.stubGlobal('navigator', {
        userAgent: ua,
        maxTouchPoints: 5,
        clipboard: navigator.clipboard,
      })
      renderDialog()
      const dialog = screen.getByTestId('bookmarklet-install-dialog')
      expect(screen.getByTestId('bookmarklet-steps').dataset.browser).toBe(browser)
      expect(shownMarkers()).toEqual([browser])
      expect(dialog).not.toHaveTextContent(/Cmd|Ctrl|панель закладок|правою кнопкою/)
      expect(screen.queryByTestId('bookmarklet-drag-link')).toBeNull()
      expect(screen.getByTestId('bookmarklet-how-it-works')).toHaveTextContent(run)
      await user.click(screen.getByTestId('bookmarklet-copy'))
      expect(toast.error).toHaveBeenCalledWith(
        'Не вдалося скопіювати скрипт. Спробуйте ще раз або додайте закладку на комп’ютері.',
      )
    },
  )

  it('explains how to use the script and what "not recognized" means', () => {
    renderDialog()
    const how = within(screen.getByTestId('bookmarklet-how-it-works'))
    expect(how.getAllByRole('listitem').length).toBeGreaterThanOrEqual(4)
    // On a phone the bookmark is started from the address bar: there is nothing to click.
    expect(screen.getByTestId('bookmarklet-not-recognized')).toHaveTextContent(
      'Виділіть її текст і запустіть закладку ще раз або вставте його у форму.',
    )
  })
})
