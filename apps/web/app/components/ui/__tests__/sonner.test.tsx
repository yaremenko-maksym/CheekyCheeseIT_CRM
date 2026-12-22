import { act, render, screen } from '@testing-library/react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { clearToastsAfterEach } from '@/test/toasts'
import { Toaster } from '../sonner'

beforeEach(() => loadCatalog('uk'))

clearToastsAfterEach()

describe('Toaster', () => {
  // UX-M-1 (r3): a Radix modal sets `pointer-events: none` on <body>; the toaster re-enables itself
  it('keeps its toasts pressable under a modal dialog', async () => {
    render(<Toaster />, { wrapper: I18nTestProvider })
    act(() => {
      toast('Saved')
    })
    const toaster = await screen.findByRole('list')
    expect(toaster).toHaveAttribute('data-sonner-toaster')
    expect(toaster).toHaveClass('pointer-events-auto')
  })

  // backlog 397: every toast, not only those of the job queue
  it.each([
    ['uk', 'Закрити сповіщення'],
    ['en', 'Close notification'],
  ] as const)(
    '%s: names the close button and gives it a 44 px target on mobile',
    async (locale, name) => {
      await loadCatalog(locale)
      render(<Toaster />, { wrapper: I18nTestProvider })
      act(() => {
        toast('Saved')
      })
      const close = await screen.findByRole('button', { name })
      // a transparent 44 px hit area around the 20 px circle, not a 44 px circle
      expect(close).toHaveClass('max-sm:before:absolute', 'max-sm:before:-inset-[13px]')
      // the circle sits inside the toast; the content moves right to clear it
      expect(close).toHaveClass('max-sm:transform-none!', 'max-sm:top-1.5!', 'max-sm:left-1.5!')
      expect(screen.getByRole('listitem')).toHaveClass('max-sm:pl-10!')
    },
  )
})
