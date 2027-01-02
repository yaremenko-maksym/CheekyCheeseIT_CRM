/** §9.3 cached data and offline: the stamped notices and the cold-offline state. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { renderToString } from 'react-dom/server'
import {
  ColdOfflineState,
  LoadErrorState,
  MissingDetailNotice,
  RatesNotice,
  ReadState,
  StaleDataNotice,
  dataStamp,
  useOnline,
} from '../ListStateNotices'

beforeAll(async () => {
  await loadCatalog('uk')
})
afterEach(() => vi.restoreAllMocks())

const wrap = (ui: React.ReactNode) => render(<I18nTestProvider>{ui}</I18nTestProvider>)

describe('dataStamp', () => {
  const now = new Date(2026, 11, 5, 18, 0).getTime()
  it('today: time only', () => {
    expect(dataStamp(new Date(2026, 11, 5, 14, 32).getTime(), 'uk', now)).toBe('14:32')
  })
  it('another day: dd.MM, time', () => {
    expect(dataStamp(new Date(2026, 10, 16, 14, 32).getTime(), 'uk', now)).toBe('16.11, 14:32')
  })
  it('another day in English: the day and the month with a slash', () => {
    expect(dataStamp(new Date(2026, 10, 16, 14, 32).getTime(), 'en', now)).toMatch(/^16\/11, /)
  })
})

describe('StaleDataNotice', () => {
  const at = new Date(2026, 11, 5, 14, 32).getTime()
  const now = new Date(2026, 11, 5, 18, 0).getTime()

  it('renders nothing when online and the refetch did not fail', () => {
    wrap(
      <StaleDataNotice offline={false} failed={false} updatedAt={at} onRetry={vi.fn()} now={now} />,
    )
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('failed refetch: the stamped alert with «Повторити»', () => {
    const onRetry = vi.fn()
    wrap(<StaleDataNotice offline={false} failed updatedAt={at} onRetry={onRetry} now={now} />)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Не вдалося оновити. Показано дані станом на 14:32.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('offline wins over failed: the offline notice with the same stamp', () => {
    wrap(<StaleDataNotice offline failed updatedAt={at} onRetry={vi.fn()} now={now} />)
    expect(screen.getByTestId('finance-offline-notice')).toHaveTextContent(
      'Немає з’єднання. Показано дані станом на 14:32; збереження не пройде, введене залишиться у формі.',
    )
    expect(screen.queryByTestId('finance-refetch-failed')).toBeNull()
    // §7 Live regions: the offline notice is a status, the refetch failure an alert.
    expect(screen.getByTestId('finance-offline-notice')).toHaveAttribute('role', 'status')
  })
})

describe('ColdOfflineState', () => {
  it('is its own state with «Повторити», not the error', () => {
    const onRetry = vi.fn()
    wrap(<ColdOfflineState onRetry={onRetry} />)
    const block = screen.getByTestId('finance-offline-cold')
    expect(block).toHaveTextContent('Немає з’єднання')
    expect(block).toHaveTextContent(
      'Транзакції ще не завантажено. Список з’явиться, щойно з’єднання повернеться.',
    )
    expect(block).not.toHaveTextContent('Не вдалося завантажити')
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })
})

describe('useOnline', () => {
  it('follows the browser online / offline events', () => {
    let online = true
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
    const { result } = renderHook(() => useOnline())
    expect(result.current).toBe(true)
    act(() => {
      online = false
      window.dispatchEvent(new Event('offline'))
    })
    expect(result.current).toBe(false)
    act(() => {
      online = true
      window.dispatchEvent(new Event('online'))
    })
    expect(result.current).toBe(true)
  })
})

describe('ListStateNotices edges (mutation round 2)', () => {
  it('a single-digit day and month are zero-padded', () => {
    const now = new Date(2026, 11, 5, 9, 0).getTime()
    expect(dataStamp(new Date(2026, 0, 7, 9, 5).getTime(), 'uk', now)).toBe('07.01, 09:05')
  })

  it('useOnline stops listening on unmount', () => {
    const remove = vi.spyOn(window, 'removeEventListener')
    const { unmount } = renderHook(() => useOnline())
    unmount()
    const events = remove.mock.calls.map((c) => c[0])
    expect(events).toContain('online')
    expect(events).toContain('offline')
  })

  it('on the server the connection reads as online', () => {
    function Probe() {
      return <span>{String(useOnline())}</span>
    }
    expect(renderToString(<Probe />)).toBe('<span>true</span>')
  })

  it('the load error block says nothing changed and offers a retry', () => {
    const onRetry = vi.fn()
    wrap(<LoadErrorState onRetry={onRetry} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Спробуйте ще раз трохи пізніше.')
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})

describe('RatesNotice and MissingDetailNotice', () => {
  it('missing rates are a status with a retry', () => {
    const onRetry = vi.fn()
    wrap(<RatesNotice onRetry={onRetry} />)
    expect(screen.getByRole('status')).toHaveTextContent(
      'Курс недоступний. Суми показано у валюті транзакції.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('a transaction that cannot be opened is an alert the person puts away', () => {
    const onDismiss = vi.fn()
    wrap(<MissingDetailNotice onDismiss={onDismiss} />)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Не вдалося відкрити транзакцію. Перевірте посилання або знайдіть її у списку.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Зрозуміло' }))
    expect(onDismiss).toHaveBeenCalledOnce()
  })
})

describe('ReadState: one page says «no connection» once', () => {
  const show = (over: { error?: boolean; isOfflineTold?: boolean }) =>
    wrap(
      <ReadState
        loading={false}
        error={false}
        updatedAt={1}
        onRetry={vi.fn()}
        errorTitle="x"
        skeleton={null}
        {...over}
      >
        rows
      </ReadState>,
    )

  it('offline: a list keeps its rows, and is silent when another list has said it', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const first = show({})
    expect(screen.getByTestId('finance-offline-notice')).toBeInTheDocument()
    first.unmount()
    show({ isOfflineTold: true })
    expect(screen.queryByTestId('finance-offline-notice')).toBeNull()
    expect(screen.getByText('rows')).toBeInTheDocument()
  })

  it('online: its own failed read is still told', () => {
    show({ isOfflineTold: true, error: true })
    expect(screen.getByTestId('finance-refetch-failed')).toBeInTheDocument()
  })
})

it('a list that never loaded, without a connection: says so, not a skeleton or an error', () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  for (const state of [
    { loading: true, error: false },
    { loading: false, error: true },
  ]) {
    const { unmount } = wrap(
      <ReadState
        {...state}
        updatedAt={0}
        onRetry={vi.fn()}
        errorTitle="Помилка"
        skeleton={<p>skeleton</p>}
      >
        rows
      </ReadState>,
    )
    expect(screen.getByTestId('finance-offline-cold')).toBeInTheDocument()
    expect(screen.queryByText('skeleton')).not.toBeInTheDocument()
    expect(screen.queryByText('Помилка')).not.toBeInTheDocument()
    unmount()
  }
})
