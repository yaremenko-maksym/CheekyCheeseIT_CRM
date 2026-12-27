/**
 * The shared part of `CashPartiesLoadError`: where the focus goes when the alert is taken away. The
 * places that show it are covered by `load-error-retry-focus.test.tsx` of the finance dialogs.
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

const RETRY = { name: 'Спробувати ще раз' }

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
  it('asks again on a press, and says that the retry runs without disabling the button', () => {
    const onRetry = vi.fn()
    const alert = (retrying: boolean) => (
      <CashPartiesLoadError testId="alert" message="Failed" retrying={retrying} onRetry={onRetry} />
    )
    const view = render(alert(false), { wrapper: I18nTestProvider })
    fireEvent.click(screen.getByRole('button', RETRY))
    expect(onRetry).toHaveBeenCalledTimes(1)
    view.rerender(alert(true))
    expect(screen.getByRole('button', { name: 'Завантаження…' })).toBeEnabled()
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
