import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import { msg } from '@lingui/core/macro'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { QUIET_MS } from '@/hooks/use-quiet-list'
import { UploadIndicator } from '@/components/shell/UploadIndicator'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import * as telemetry from '@/lib/telemetry/errors'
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
  // The clock starts anew in every case: a press of this one must not stand in the next.
  fireEvent.blur(window)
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

  it('a modal dialog leaves the region to a reader', () => {
    renderIndicator(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Питання</DialogTitle>
          <DialogDescription>Пояснення</DialogDescription>
        </DialogContent>
      </Dialog>,
    )
    act(() => snackbar({ message: msg`Архівовано: Олена Коваль` }))
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS))
    // By role a region under `aria-hidden` is not found.
    expect(screen.getByRole('status')).toHaveTextContent('Архівовано: Олена Коваль')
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

  it('a held shortcut takes back one change; pressed again, the next one', () => {
    renderIndicator()
    const [older, newer] = [vi.fn(() => Promise.resolve()), vi.fn(() => Promise.resolve())]
    act(() => undoToast({ message: msg`Архівовано: Олена Коваль`, undo: older }))
    act(() => undoToast({ message: msg`Архівовано: Ігор Мельник`, undo: newer }))
    const keys = { key: 'z', metaKey: true }
    fireEvent.keyDown(document.body, keys)
    for (let i = 0; i < 3; i++)
      // Still ours: the browser must not undo in a field either.
      expect(fireEvent.keyDown(document.body, { ...keys, repeat: true })).toBe(false)
    expect(newer).toHaveBeenCalledTimes(1)
    expect(older).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, keys)
    expect(older).toHaveBeenCalledTimes(1)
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

  it('⌘Z does nothing while a dialog is open, and works again after it', async () => {
    renderIndicator()
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('data-state', 'open')
    document.body.append(dialog)
    const undo = vi.fn(() => Promise.resolve())
    act(() => undoToast({ message: msg`Архівовано: Олег Романюк`, undo }))
    fireEvent.keyDown(document.body, { key: 'z', metaKey: true })
    expect(undo).not.toHaveBeenCalled()
    expect(archived('Олег Романюк')).toBeInTheDocument()
    await act(async () => {
      dialog.remove()
      await Promise.resolve()
    })
    fireEvent.keyDown(document.body, { key: 'z', metaKey: true })
    expect(undo).toHaveBeenCalledTimes(1)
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

  it('without onError a rejected undo goes to the telemetry funnel', async () => {
    const report = vi.spyOn(telemetry, 'reportCaughtError').mockImplementation(() => {})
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
      report.mockRestore()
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

// ── Mutation coverage over the whole PR diff (CR #1548 round 3) ──

type Handle = ReturnType<typeof enqueueUpload>
const started: Handle[] = []

/** An upload the test drives by hand; dismissed after the test. */
function upload(label: string) {
  let report!: (pct: number) => void
  let resolve!: () => void
  let reject!: (e: Error) => void
  let handle!: Handle
  act(() => {
    handle = enqueueUpload(
      label,
      (onProgress) =>
        new Promise<void>((res, rej) => {
          report = onProgress
          resolve = res
          reject = rej
        }),
    )
  })
  started.push(handle)
  return {
    handle,
    progress: (pct: number) => act(() => report(pct)),
    finish: () =>
      act(async () => {
        resolve()
        await handle.result
      }),
    fail: () =>
      act(async () => {
        reject(new Error('dropped'))
        await handle.result.catch(() => {})
      }),
  }
}

afterEach(() => {
  for (const h of started.splice(0)) act(() => dismissUpload(h.id))
})

const pillButton = () => screen.getByTestId('upload-pill')

describe('floating corner placement and order', () => {
  it('floats fixed: phone inset clear of the FAB above the tab bar, ≥ 640 the 420 px corner', () => {
    renderIndicator()
    // The placement is the class contract (jsdom has no layout).
    expect(screen.getByTestId('floating-stack')).toHaveClass(
      'pointer-events-none',
      'fixed',
      'z-50',
      'flex-col',
      'gap-2',
      'left-3',
      'right-20',
      'bottom-[calc(var(--mobile-tab-height)+var(--safe-bottom)+16px)]',
      'sm:left-auto',
      'sm:right-6',
      'sm:bottom-[calc(24px+var(--safe-bottom))]',
      'sm:w-[420px]',
    )
  })

  it('stacks the newest toast on top', () => {
    renderIndicator()
    act(() => {
      undoToast({ message: msg`Архівовано: Олена Коваль`, undo: () => Promise.resolve() })
      undoToast({ message: msg`Архівовано: Ігор Мельник`, undo: () => Promise.resolve() })
    })
    expect(screen.getAllByRole('group').map((g) => g.textContent)).toEqual([
      expect.stringContaining('Ігор Мельник'),
      expect.stringContaining('Олена Коваль'),
    ])
  })

  it('a plain snackbar shows beside a live undo toast', () => {
    renderIndicator()
    act(() => {
      undoToast({ message: msg`Архівовано: Олена Коваль`, undo: () => Promise.resolve() })
      snackbar({ message: msg`Збережено` })
    })
    expect(screen.getAllByRole('group')).toHaveLength(2)
  })

  it('a snackbar action is a button that runs and closes the snackbar', () => {
    renderIndicator()
    const open = vi.fn()
    act(() => snackbar({ message: msg`Збережено`, action: { label: msg`Відкрити`, run: open } }))
    fireEvent.click(screen.getByRole('button', { name: 'Відкрити' }))
    expect(open).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Збережено', T)).not.toBeInTheDocument()
  })
})

describe('a message that leaves the corner', () => {
  const button = (name: string) =>
    within(screen.getByRole('group', { name: new RegExp(name) })).getByRole('button')
  type Step = 'pointerDown' | 'pointerUp' | 'click'
  /** A press as the browser sends it, with the time on the clock of the page. */
  const press = (name: string, types: Step[] = ['pointerDown', 'pointerUp', 'click']) => {
    const target = button(name)
    for (const type of types) {
      const event = createEvent[type](target, { detail: 1 })
      Object.defineProperty(event, 'timeStamp', { value: performance.now() })
      fireEvent(target, event)
    }
  }
  const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))
  const message = (name: string) => {
    const undo = vi.fn(() => Promise.resolve())
    act(() => undoToast({ message: msg`Архівовано: ${name}`, undo }))
    return undo
  }

  it('makes the others take no press for a moment, as they moved under the finger', () => {
    renderIndicator()
    const lower = message('Олена')
    pass(1000)
    const upper = message('Ігор')
    pass(1000)
    press('Олена')
    expect(lower).toHaveBeenCalledTimes(1)
    press('Ігор')
    pass(QUIET_MS - 1)
    press('Ігор')
    expect(upper).not.toHaveBeenCalled()
    pass(1)
    press('Ігор')
    expect(upper).toHaveBeenCalledTimes(1)
  })

  it('does so too when its time is over', () => {
    renderIndicator()
    message('Олена')
    pass(1000)
    const upper = message('Ігор')
    pass(FEEDBACK_TIMING.undoWindowMs - 1000)
    expect(archived('Олена')).toBeNull()
    press('Ігор')
    expect(upper).not.toHaveBeenCalled()
    pass(QUIET_MS)
    press('Ігор')
    expect(upper).toHaveBeenCalledTimes(1)
  })

  it('and when it is a file', async () => {
    renderIndicator()
    const { handle, fail } = upload('a.jpg')
    await fail()
    await upload('b.jpg').fail()
    const undo = message('Олена')
    pass(1000)
    act(() => dismissUpload(handle.id))
    press('Олена')
    expect(undo).not.toHaveBeenCalled()
  })

  it('a file that starts to upload lifts them: no press for a moment either', () => {
    renderIndicator()
    const undo = message('Олена')
    pass(1000)
    upload('a.jpg')
    press('Олена')
    expect(undo).not.toHaveBeenCalled()
    pass(QUIET_MS)
    press('Олена')
    expect(undo).toHaveBeenCalledTimes(1)
  })

  it('a new message moves none of them: they take a press at once', () => {
    renderIndicator()
    const lower = message('Олена')
    pass(1000)
    message('Ігор')
    press('Олена')
    expect(lower).toHaveBeenCalledTimes(1)
  })

  it('a click alone counts at any time, as a screen reader may send it', () => {
    renderIndicator()
    const lower = message('Олена')
    const upper = message('Ігор')
    pass(1000)
    press('Олена', ['click'])
    press('Ігор', ['click'])
    expect(lower).toHaveBeenCalledTimes(1)
    expect(upper).toHaveBeenCalledTimes(1)
  })
})

describe('toast timer details', () => {
  it('a toast raised while the tab is hidden waits for it', () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    try {
      renderIndicator()
      act(() => snackbar({ message: msg`Збережено` }))
      act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.snackbarMs * 3))
      expect(screen.getByText('Збережено', T)).toBeInTheDocument()
    } finally {
      visibility.mockRestore()
    }
  })

  it('stops listening to visibility once the toast is gone', () => {
    const remove = vi.spyOn(document, 'removeEventListener')
    try {
      renderIndicator()
      act(() => snackbar({ message: msg`Збережено` }))
      act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.snackbarMs))
      expect(remove).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    } finally {
      remove.mockRestore()
    }
  })

  it('draws the time line over the toast duration only while the timer runs', () => {
    renderIndicator()
    act(() => undoToast({ message: msg`Архівовано: Анна Бойко`, undo: () => Promise.resolve() }))
    expect(screen.getByTestId('toast-timer')).toHaveStyle({
      animationDuration: `${FEEDBACK_TIMING.undoWindowMs}ms`,
    })
    fireEvent.pointerEnter(screen.getByRole('group'))
    expect(screen.queryByTestId('toast-timer')).not.toBeInTheDocument()
  })

  it('shows the undo key hint for an undo toast only, ⌘Z on Apple platforms', () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
    try {
      const { unmount } = renderIndicator()
      act(() =>
        snackbar({ message: msg`Збережено`, action: { label: msg`Відкрити`, run: vi.fn() } }),
      )
      expect(screen.queryByText('Ctrl+Z')).not.toBeInTheDocument()
      act(() => clearSnackbars())
      act(() => undoToast({ message: msg`Архівовано: Анна Бойко`, undo: () => Promise.resolve() }))
      expect(screen.getByText('Ctrl+Z')).toBeInTheDocument()
      unmount()
      act(() => clearSnackbars())
      platform.mockReturnValue('MacIntel')
      renderIndicator()
      act(() => undoToast({ message: msg`Архівовано: Анна Бойко`, undo: () => Promise.resolve() }))
      expect(screen.getByText('⌘Z')).toBeInTheDocument()
    } finally {
      platform.mockRestore()
    }
  })
})

describe('undo shortcut details', () => {
  function withUndo() {
    renderIndicator()
    const undo = vi.fn(() => Promise.resolve())
    act(() => undoToast({ message: msg`Архівовано: Олена Коваль`, undo }))
    return undo
  }

  it.each([
    ['Ctrl+Z', { key: 'z', ctrlKey: true }],
    ['⌘ with a capital Z', { key: 'Z', metaKey: true }],
  ])('%s runs the undo', (_, keys) => {
    const undo = withUndo()
    fireEvent.keyDown(document.body, keys)
    expect(undo).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a bare Z', { key: 'z' }],
    ['⌘⇧Z (redo)', { key: 'z', metaKey: true, shiftKey: true }],
    ['⌘⌥Z', { key: 'z', metaKey: true, altKey: true }],
    ['⌘Y', { key: 'y', metaKey: true }],
  ])('%s does nothing', (_, keys) => {
    const undo = withUndo()
    fireEvent.keyDown(document.body, keys)
    expect(undo).not.toHaveBeenCalled()
  })

  it('a key event aimed at the window itself still runs the undo', () => {
    const undo = withUndo()
    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    expect(undo).toHaveBeenCalledTimes(1)
  })

  it('runs only once: the closed toast stops listening', () => {
    const undo = withUndo()
    fireEvent.keyDown(document.body, { key: 'z', metaKey: true })
    fireEvent.keyDown(document.body, { key: 'z', metaKey: true })
    expect(undo).toHaveBeenCalledTimes(1)
  })

  it('targets the newest undo even when a plain snackbar came after it', () => {
    const undo = withUndo()
    act(() => snackbar({ message: msg`Збережено` }))
    fireEvent.keyDown(document.body, { key: 'z', metaKey: true })
    expect(undo).toHaveBeenCalledTimes(1)
  })
})

describe('upload pill details', () => {
  it('names the running count in both lengths, excludes failed jobs, and averages finished ones', async () => {
    renderIndicator()
    const failed = upload('bad.jpg')
    await failed.fail()
    const a = upload('a.jpg')
    const b = upload('b.jpg')
    a.progress(40)
    expect(screen.getByText('2 файли')).toBeInTheDocument()
    expect(screen.getByText('Завантаження 2 файлів')).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Прогрес завантаження' })).toHaveAttribute(
      'aria-valuenow',
      '20',
    )
    await b.finish()
    // b is done (100) and a runs at 40: one batch, (100 + 40) / 2
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '70')
    expect(pillButton()).toHaveClass('border-border')
    expect(pillButton()).not.toHaveClass('border-destructive/60')
  })

  it('draws the ring arc in proportion to the percent', () => {
    renderIndicator()
    upload('a.jpg').progress(40)
    const arc = screen.getByTestId('progress-arc')
    const circumference = 2 * Math.PI * 9
    expect(Number(arc.getAttribute('stroke-dasharray'))).toBeCloseTo(circumference, 3)
    expect(Number(arc.getAttribute('stroke-dashoffset'))).toBeCloseTo(circumference * 0.6, 3)
  })

  it('with only failures the pill names them in the destructive tone', async () => {
    renderIndicator()
    await upload('bad.jpg').fail()
    expect(screen.getByText('1 файл не завантажено')).toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(pillButton()).toHaveClass(
      'border-destructive/60',
      'focus-visible:ring-2',
      'focus-visible:ring-ring',
      'focus-visible:outline-none',
    )
  })

  it('the pill toggles a per-file list: progress, failure with retry and remove, done', async () => {
    renderIndicator()
    const running = upload('receipt-office.jpg')
    running.progress(62)
    const bad = upload('receipt-monitor.jpg')
    await bad.fail()
    const done = upload('receipt-hosting.pdf')
    await done.finish()

    expect(screen.queryByRole('list')).not.toBeInTheDocument()
    expect(screen.getByTestId('pill-chevron')).not.toHaveClass('rotate-180')
    fireEvent.click(pillButton())
    expect(pillButton()).toHaveAttribute('aria-expanded', 'true')
    const list = screen.getByRole('list')
    expect(pillButton()).toHaveAttribute('aria-controls', list.id)
    expect(screen.getByTestId('pill-chevron')).toHaveClass(
      'rotate-180',
      'motion-reduce:transition-none',
    )

    const rows = screen.getAllByRole('listitem')
    expect(rows.map((r) => r.textContent)).toEqual([
      'receipt-office.jpgЗавантаження 62%',
      'receipt-monitor.jpgНе вдалося завантажитиПовторити',
      'receipt-hosting.pdfГотово',
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(screen.getAllByRole('listitem')[1]).toHaveTextContent('Завантаження 0%')
    await bad.fail()
    fireEvent.click(screen.getByRole('button', { name: 'Прибрати: receipt-monitor.jpg' }))
    expect(screen.queryByText('receipt-monitor.jpg')).not.toBeInTheDocument()

    fireEvent.click(pillButton())
    expect(pillButton()).toHaveAttribute('aria-expanded', 'false')
    expect(pillButton()).not.toHaveAttribute('aria-controls')
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })
})
