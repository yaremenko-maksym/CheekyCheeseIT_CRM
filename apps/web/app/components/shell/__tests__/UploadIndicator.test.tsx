import { act, fireEvent, render, screen } from '@testing-library/react'
import { msg } from '@lingui/core/macro'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { UploadIndicator } from '@/components/shell/UploadIndicator'
import { FEEDBACK_TIMING, clearSnackbars, snackbar, undoToast } from '@/lib/undo-toast'
import { dismissUpload, enqueueUpload } from '@/lib/upload-queue'

function renderIndicator() {
  return render(
    <I18nTestProvider>
      <UploadIndicator />
    </I18nTestProvider>,
  )
}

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
  it('is a polite status with the subject and «Скасувати», gone after the undo window', () => {
    renderIndicator()
    act(() => undoToast({ message: msg`Архівовано: Богдан Ткач`, undo: () => Promise.resolve() }))
    const toast = screen.getByRole('status', { name: /Архівовано: Богдан Ткач/ })
    expect(toast).toHaveTextContent('Скасувати')
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs - 1))
    expect(screen.getByText('Архівовано: Богдан Ткач')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(screen.queryByText('Архівовано: Богдан Ткач')).not.toBeInTheDocument()
  })

  it('«Скасувати» runs undo and closes the toast', () => {
    renderIndicator()
    const undo = vi.fn(() => Promise.resolve())
    act(() => undoToast({ message: msg`Архівовано: Олена Коваль`, undo }))
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(undo).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Архівовано: Олена Коваль')).not.toBeInTheDocument()
  })

  it('hover pauses the timer and leaving restarts it in full', () => {
    renderIndicator()
    act(() => undoToast({ message: msg`Архівовано: Тарас Савчук`, undo: () => Promise.resolve() }))
    const toast = screen.getByRole('status', { name: /Тарас Савчук/ })
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs - 100))
    fireEvent.pointerEnter(toast)
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs * 3))
    expect(screen.getByText('Архівовано: Тарас Савчук')).toBeInTheDocument()
    fireEvent.pointerLeave(toast)
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs - 1))
    expect(screen.getByText('Архівовано: Тарас Савчук')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(screen.queryByText('Архівовано: Тарас Савчук')).not.toBeInTheDocument()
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
    expect(screen.getByText('Архівовано: Марія Петренко')).toBeInTheDocument()
    visibility.mockReturnValue('visible')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs))
    expect(screen.queryByText('Архівовано: Марія Петренко')).not.toBeInTheDocument()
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
    expect(screen.getByText('Збережено')).toBeInTheDocument()
    expect(screen.queryByText('Оновлено')).not.toBeInTheDocument()
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.snackbarMs))
    expect(screen.queryByText('Збережено')).not.toBeInTheDocument()
    expect(screen.getByText('Оновлено')).toBeInTheDocument()
  })

  it('lives 6 s when it carries an action', () => {
    renderIndicator()
    act(() => snackbar({ message: msg`Збережено`, action: { label: msg`Відкрити`, run: vi.fn() } }))
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.snackbarMs))
    expect(screen.getByText('Збережено')).toBeInTheDocument()
    act(() =>
      vi.advanceTimersByTime(FEEDBACK_TIMING.snackbarWithActionMs - FEEDBACK_TIMING.snackbarMs),
    )
    expect(screen.queryByText('Збережено')).not.toBeInTheDocument()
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
