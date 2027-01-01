/**
 * The shared part of `CashPartiesLoadError`: where the focus goes when the alert is taken away. The
 * places that show it, the profile's transactions too, are covered by `load-error-retry-focus.test.tsx`
 * of the finance dialogs.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { CashPartiesLoadError } from '../CashPartiesLoadError'

type Field = 'failed' | 'loaded' | 'empty' | 'gone'

/** A dialog with one control before the field; the field's own first control is never enabled. */
function Form({ field, dialogBusy = false }: { field: Field; dialogBusy?: boolean }) {
  return (
    <div role="dialog">
      <button data-testid="dialog-control" disabled={dialogBusy} />
      {field !== 'gone' && (
        <div>
          <button data-testid="field-disabled" disabled />
          <button data-testid="field-control" disabled={field !== 'loaded'} />
          {field === 'failed' && (
            <CashPartiesLoadError
              testId="alert"
              message="Failed"
              retrying={false}
              onRetry={vi.fn()}
            />
          )}
        </div>
      )}
    </div>
  )
}

const RETRY = { name: 'Повторити' }

/** Shows the failed field with the focus on `from`, then what `next` makes of it. */
async function leave(next: { field: Field; dialogBusy?: boolean }, from?: string) {
  const view = render(<Form field="failed" />, { wrapper: I18nTestProvider })
  const start = from ? screen.getByTestId(from) : screen.getByRole('button', RETRY)
  start.focus()
  expect(start).toHaveFocus()
  view.rerender(<Form {...next} />)
  await Promise.resolve()
}

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('CashPartiesLoadError', () => {
  const alert = (retrying: boolean, onRetry = vi.fn()) => (
    <CashPartiesLoadError
      message="Не вдалося"
      retrying={retrying}
      onRetry={onRetry}
      testId="load-error"
    />
  )

  it('says what failed and retries with a button of 44 px below 1024 px', () => {
    const onRetry = vi.fn()
    render(alert(false, onRetry), { wrapper: I18nTestProvider })
    expect(screen.getByTestId('load-error')).toHaveTextContent('Не вдалося')
    const retry = screen.getByRole('button', RETRY)
    expect(retry).toHaveClass('max-lg:min-h-11')
    fireEvent.click(retry)
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('says that the retry runs without disabling the button', () => {
    render(alert(true), { wrapper: I18nTestProvider })
    const retry = screen.getByRole('button', RETRY)
    expect(retry).toBeEnabled()
    expect(retry).toHaveAttribute('aria-busy', 'true')
    expect(retry).toContainHTML('animate-spin')
    expect(screen.getByText('Завантаження')).toHaveAttribute('aria-live', 'polite')
  })

  it('says nothing of a retry before one runs', () => {
    render(alert(false), { wrapper: I18nTestProvider })
    const retry = screen.getByRole('button', RETRY)
    expect(retry).toHaveAttribute('aria-busy', 'false')
    expect(retry).not.toContainHTML('animate-spin')
    expect(screen.queryByText('Завантаження')).not.toBeInTheDocument()
  })

  it('gives the focus to the first enabled control of the field, enabled in the same update', async () => {
    await leave({ field: 'loaded' })
    expect(screen.getByTestId('field-control')).toHaveFocus()
  })

  it.each(['empty', 'gone'] as const)(
    'gives the focus to the dialog when the field is %s',
    async (field) => {
      await leave({ field })
      expect(screen.getByTestId('dialog-control')).toHaveFocus()
    },
  )

  it('does nothing when there is no control to give the focus to', async () => {
    await leave({ field: 'gone', dialogBusy: true })
    expect(document.body).toHaveFocus()
  })

  it('leaves the focus where the user has moved it', async () => {
    await leave({ field: 'loaded' }, 'dialog-control')
    expect(screen.getByTestId('dialog-control')).toHaveFocus()
  })
})
