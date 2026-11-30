import { act, fireEvent, render, screen } from '@testing-library/react'
import { msg } from '@lingui/core/macro'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { UploadIndicator } from '@/components/shell/UploadIndicator'
import {
  ANNOUNCE_DELAY_MS,
  FEEDBACK_TIMING,
  clearSnackbars,
  snackbar,
  undoToast,
} from '@/lib/undo-toast'
import { dismissUpload, enqueueUpload } from '@/lib/upload-queue'

function renderIndicator(extra?: React.ReactNode) {
  return render(
    <I18nTestProvider>
      {extra}
      <UploadIndicator />
    </I18nTestProvider>,
  )
}

// The live region repeats a toast's text; toast queries skip it.
const T = { ignore: 'script, style, [data-testid="feedback-live"]' }
const liveRegion = () => screen.getByTestId('feedback-live')
const archived = (name: string) => screen.queryByText(`Архівовано: ${name}`, T)

beforeAll(async () => {
  await loadCatalog('uk')
})

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  act(() => clearSnackbars())
  vi.useRealTimers()
})

describe('undo toast', () => {
  it('names its group by the subject, offers «Скасувати», gone after the undo window', () => {
    renderIndicator()
    act(() => undoToast({ message: msg`Архівовано: Богдан Ткач`, undo: () => Promise.resolve() }))
    const toast = screen.getByRole('group', { name: /Архівовано: Богдан Ткач/ })
    expect(toast).toHaveTextContent('Скасувати')
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs - 1))
    expect(screen.getByText('Архівовано: Богдан Ткач', T)).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(screen.queryByText('Архівовано: Богдан Ткач', T)).not.toBeInTheDocument()
  })

  it('«Скасувати» runs undo and closes the toast', () => {
    renderIndicator()
    const undo = vi.fn(() => Promise.resolve())
    act(() => undoToast({ message: msg`Архівовано: Олена Коваль`, undo }))
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(undo).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Архівовано: Олена Коваль', T)).not.toBeInTheDocument()
  })

  it('hover pauses the timer and leaving restarts it in full', () => {
    renderIndicator()
    act(() => undoToast({ message: msg`Архівовано: Тарас Савчук`, undo: () => Promise.resolve() }))
    const toast = screen.getByRole('group', { name: /Тарас Савчук/ })
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs - 100))
    fireEvent.pointerEnter(toast)
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs * 3))
    expect(screen.getByText('Архівовано: Тарас Савчук', T)).toBeInTheDocument()
    fireEvent.pointerLeave(toast)
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs - 1))
    expect(screen.getByText('Архівовано: Тарас Савчук', T)).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(screen.queryByText('Архівовано: Тарас Савчук', T)).not.toBeInTheDocument()
  })

  it('a hidden tab pauses the timer', () => {
    renderIndicator()
    act(() =>
      undoToast({ message: msg`Архівовано: Марія Петренко`, undo: () => Promise.resolve() }),
    )
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs * 3))
    expect(screen.getByText('Архівовано: Марія Петренко', T)).toBeInTheDocument()
    visibility.mockReturnValue('visible')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs))
    expect(screen.queryByText('Архівовано: Марія Петренко', T)).not.toBeInTheDocument()
    visibility.mockRestore()
  })
})

describe('snackbar', () => {
  it('shows one at a time, 4 s without an action, the next queued behind it', () => {
    renderIndicator()
    act(() => {
      snackbar({ message: msg`Збережено` })
      snackbar({ message: msg`Оновлено` })
    })
    expect(screen.getByText('Збережено', T)).toBeInTheDocument()
    expect(screen.queryByText('Оновлено', T)).not.toBeInTheDocument()
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.snackbarMs))
    expect(screen.queryByText('Збережено', T)).not.toBeInTheDocument()
    expect(screen.getByText('Оновлено', T)).toBeInTheDocument()
  })

  it('lives 6 s when it carries an action', () => {
    renderIndicator()
    act(() => snackbar({ message: msg`Збережено`, action: { label: msg`Відкрити`, run: vi.fn() } }))
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.snackbarMs))
    expect(screen.getByText('Збережено', T)).toBeInTheDocument()
    act(() =>
      vi.advanceTimersByTime(FEEDBACK_TIMING.snackbarWithActionMs - FEEDBACK_TIMING.snackbarMs),
    )
    expect(screen.queryByText('Збережено', T)).not.toBeInTheDocument()
  })
})

describe('upload pill', () => {
  it('shows the running count and whole percent with a progressbar', async () => {
    renderIndicator()
    let report!: (pct: number) => void
    let finish!: () => void
    let handle!: ReturnType<typeof enqueueUpload>
    act(() => {
      handle = enqueueUpload(
        'receipt-office.jpg',
        (onProgress) =>
          new Promise<void>((resolve) => {
            report = onProgress
            finish = resolve
          }),
      )
    })
    act(() => report(40.6))
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40')
    expect(screen.getByRole('button', { name: /40%/ })).toBeInTheDocument()
    await act(async () => {
      finish()
      await handle.result
    })
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    dismissUpload(handle.id)
  })
})

describe('feedback a11y and timing (CR #1548)', () => {
  it('announces through one persistent region that exists before the first toast', () => {
    renderIndicator()
    expect(liveRegion()).toHaveAttribute('role', 'status')
    expect(liveRegion()).toBeEmptyDOMElement()
    act(() => snackbar({ message: msg`Збережено` }))
    expect(screen.getByRole('group', { name: 'Збережено' })).toBeInTheDocument()
    expect(screen.getAllByRole('status')).toEqual([liveRegion()])
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS))
    expect(liveRegion()).toHaveTextContent('Збережено')
  })

  it('re-announces the same message twice in a row by clearing the region first', () => {
    renderIndicator()
    act(() => snackbar({ message: msg`Збережено` }))
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.snackbarMs))
    act(() => snackbar({ message: msg`Збережено` }))
    expect(liveRegion()).toBeEmptyDOMElement()
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS))
    expect(liveRegion()).toHaveTextContent('Збережено')
  })

  it('returns focus to where it was before the toast when its action runs', () => {
    renderIndicator(<button type="button">До тосту</button>)
    const before = screen.getByRole('button', { name: 'До тосту' })
    before.focus()
    act(() => undoToast({ message: msg`Архівовано: Ігор Мельник`, undo: () => Promise.resolve() }))
    const action = screen.getByRole('button', { name: 'Скасувати' })
    act(() => action.focus())
    fireEvent.click(action)
    expect(before).toHaveFocus()
  })

  it('falls back to the shell content when the earlier focus target is gone', () => {
    const shellContent = (child?: React.ReactNode) => (
      <main id="app-content" data-testid="app-content" tabIndex={-1}>
        {child}
      </main>
    )
    const { rerender, unmount } = renderIndicator(
      shellContent(<button type="button">Тимчасова</button>),
    )
    const gone = screen.getByRole('button', { name: 'Тимчасова' })
    gone.focus()
    act(() => undoToast({ message: msg`Архівовано: Анна Бойко`, undo: () => Promise.resolve() }))
    rerender(
      <I18nTestProvider>
        {shellContent()}
        <UploadIndicator />
      </I18nTestProvider>,
    )
    const action = screen.getByRole('button', { name: 'Скасувати' })
    act(() => action.focus())
    fireEvent.click(action)
    expect(screen.getByTestId('app-content')).toHaveFocus()
    unmount()
  })

  it('⌘Z runs the newest undo once and closes it, and does nothing inside an input', () => {
    renderIndicator(<input aria-label="Пошук" />)
    const older = vi.fn(() => Promise.resolve())
    const newer = vi.fn(() => Promise.resolve())
    act(() => {
      undoToast({ message: msg`Архівовано: Олена Коваль`, undo: older })
      undoToast({ message: msg`Архівовано: Ігор Мельник`, undo: newer })
    })
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Пошук' }), { key: 'z', metaKey: true })
    expect(newer).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: 'z', metaKey: true })
    expect(newer).toHaveBeenCalledTimes(1)
    expect(older).not.toHaveBeenCalled()
    expect(archived('Ігор Мельник')).not.toBeInTheDocument()
    expect(archived('Олена Коваль')).toBeInTheDocument()
  })

  it('stacked undo toasts each keep their full window', () => {
    renderIndicator()
    act(() => undoToast({ message: msg`Архівовано: Олена Коваль`, undo: () => Promise.resolve() }))
    act(() => vi.advanceTimersByTime(3000))
    act(() => undoToast({ message: msg`Архівовано: Ігор Мельник`, undo: () => Promise.resolve() }))
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs - 3000))
    expect(archived('Олена Коваль')).not.toBeInTheDocument()
    expect(archived('Ігор Мельник')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(3000))
    expect(archived('Ігор Мельник')).not.toBeInTheDocument()
  })

  it('keyboard focus inside a toast pauses it and blur restarts it in full', () => {
    renderIndicator(<button type="button">Поза тостом</button>)
    act(() => undoToast({ message: msg`Архівовано: Софія Кравчук`, undo: () => Promise.resolve() }))
    act(() => screen.getByRole('button', { name: 'Скасувати' }).focus())
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs * 3))
    expect(archived('Софія Кравчук')).toBeInTheDocument()
    act(() => screen.getByRole('button', { name: 'Поза тостом' }).focus())
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs - 1))
    expect(archived('Софія Кравчук')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(archived('Софія Кравчук')).not.toBeInTheDocument()
  })

  it('an open dialog pauses the timers until it closes', async () => {
    renderIndicator()
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('data-state', 'open')
    document.body.append(dialog)
    act(() => undoToast({ message: msg`Архівовано: Олег Романюк`, undo: () => Promise.resolve() }))
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs * 3))
    expect(archived('Олег Романюк')).toBeInTheDocument()
    await act(async () => {
      dialog.remove()
      await Promise.resolve()
    })
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs))
    expect(archived('Олег Романюк')).not.toBeInTheDocument()
  })

  it('a rejected undo goes to onError, never unhandled', async () => {
    renderIndicator()
    const onError = vi.fn()
    const failure = new Error('undo failed')
    act(() =>
      undoToast({
        message: msg`Архівовано: Петро Гнатюк`,
        undo: () => Promise.reject(failure),
        onError,
      }),
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
      await Promise.resolve()
    })
    expect(onError).toHaveBeenCalledWith(failure)
  })

  it('announces each toast once: a dismissal does not replay the newest one', () => {
    renderIndicator()
    act(() => undoToast({ message: msg`Архівовано: Олена Коваль`, undo: () => Promise.resolve() }))
    act(() => vi.advanceTimersByTime(1000))
    act(() => undoToast({ message: msg`Архівовано: Ігор Мельник`, undo: () => Promise.resolve() }))
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS))
    expect(liveRegion()).toHaveTextContent('Архівовано: Ігор Мельник')
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs - 1000 - ANNOUNCE_DELAY_MS))
    expect(archived('Олена Коваль')).not.toBeInTheDocument()
    expect(liveRegion()).toHaveTextContent('Архівовано: Ігор Мельник')
  })

  it('returns focus to the first outside origin even after a round trip through <body>', () => {
    renderIndicator(<button type="button">До тосту</button>)
    const before = screen.getByRole('button', { name: 'До тосту' })
    act(() => undoToast({ message: msg`Архівовано: Анна Бойко`, undo: () => Promise.resolve() }))
    const action = screen.getByRole('button', { name: 'Скасувати' })
    act(() => before.focus())
    act(() => action.focus())
    act(() => action.blur())
    act(() => action.focus())
    fireEvent.click(action)
    expect(before).toHaveFocus()
  })

  it('with no origin and no shell content, the action still runs and closes', () => {
    renderIndicator()
    const undo = vi.fn(() => Promise.resolve())
    act(() => undoToast({ message: msg`Архівовано: Петро Гнатюк`, undo }))
    const action = screen.getByRole('button', { name: 'Скасувати' })
    act(() => action.focus())
    fireEvent.click(action)
    expect(undo).toHaveBeenCalledTimes(1)
    expect(archived('Петро Гнатюк')).not.toBeInTheDocument()
  })

  it('a press that left focus outside the toast does not move focus', () => {
    renderIndicator(
      <main id="app-content" data-testid="app-content" tabIndex={-1}>
        <button type="button">Інша</button>
      </main>,
    )
    const other = screen.getByRole('button', { name: 'Інша' })
    act(() => undoToast({ message: msg`Архівовано: Ірина Шевчук`, undo: () => Promise.resolve() }))
    act(() => other.focus())
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(other).toHaveFocus()
  })

  it('without onError a rejected undo goes to reportError', async () => {
    const report = vi.fn()
    vi.stubGlobal('reportError', report)
    try {
      renderIndicator()
      const failure = new Error('undo failed')
      act(() =>
        undoToast({ message: msg`Архівовано: Олег Романюк`, undo: () => Promise.reject(failure) }),
      )
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
        await Promise.resolve()
      })
      expect(report).toHaveBeenCalledWith(failure)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('upload announcements and pill', () => {
  it('renders no pill without jobs, keeps a 44 px floor on touch, announces start then failure', async () => {
    renderIndicator()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    let fail!: (e: Error) => void
    let finish!: () => void
    let a!: ReturnType<typeof enqueueUpload>
    let b!: ReturnType<typeof enqueueUpload>
    act(() => {
      a = enqueueUpload('a.jpg', () => new Promise<void>((_, rej) => (fail = rej)))
      b = enqueueUpload('b.jpg', () => new Promise<void>((res) => (finish = res)))
    })
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS))
    expect(liveRegion()).toHaveTextContent('Почалося завантаження 2 файлів')
    const pill = screen.getByRole('button', { expanded: false })
    expect(pill).toHaveClass('min-h-14', 'lg:pointer-fine:min-h-10')
    expect(pill).not.toHaveClass('lg:min-h-10')
    await act(async () => {
      fail(new Error('dropped'))
      await a.result.catch(() => {})
    })
    expect(liveRegion()).toHaveTextContent('Почалося завантаження 2 файлів')
    await act(async () => {
      finish()
      await b.result
    })
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS))
    expect(liveRegion()).toHaveTextContent('Не вдалося завантажити 1 файл')
    // Dismissing the failed row while nothing runs is no new batch: nothing is announced.
    act(() => dismissUpload(a.id))
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS))
    expect(liveRegion()).toHaveTextContent('Не вдалося завантажити 1 файл')
  })

  it('announces a clean batch as done', async () => {
    renderIndicator()
    let finish!: () => void
    let h!: ReturnType<typeof enqueueUpload>
    act(() => {
      h = enqueueUpload('c.jpg', () => new Promise<void>((res) => (finish = res)))
    })
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS))
    expect(liveRegion()).toHaveTextContent('Почалося завантаження 1 файлу')
    await act(async () => {
      finish()
      await h.result
    })
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS))
    expect(liveRegion()).toHaveTextContent('Файли завантажено')
  })
})
