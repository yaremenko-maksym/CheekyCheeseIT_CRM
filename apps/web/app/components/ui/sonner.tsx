import { useLingui } from '@lingui/react/macro'
import { Toaster as Sonner, type ToasterProps } from 'sonner'

/**
 * Every toast has a 44 px close target on mobile (sonner's styles are unlayered, hence `!`). The
 * close keeps its 20 px circle; a transparent `::before` widens its hit area. It is placed from
 * inside the circle's 1 px border: 18 + 2 × 13 = 44. Sonner's corner offset is dropped there, so the
 * circle sits inside the toast and the content moves right to clear it.
 */
const TOAST_CLASS_NAMES = {
  toast: 'max-sm:pl-10!',
  closeButton:
    'max-sm:transform-none! max-sm:top-1.5! max-sm:left-1.5! max-sm:before:absolute max-sm:before:-inset-[13px]',
}

function Toaster({ ...props }: ToasterProps) {
  const { t } = useLingui()
  return (
    <Sonner
      theme="dark"
      // a Radix modal sets `pointer-events: none` on <body>; toasts must stay pressable above it
      className="toaster group pointer-events-auto"
      position="top-center"
      closeButton
      toastOptions={{
        closeButtonAriaLabel: t`Закрити сповіщення`,
        classNames: TOAST_CLASS_NAMES,
      }}
      style={
        {
          '--normal-bg': 'var(--card)',
          '--normal-border': 'var(--border)',
          '--normal-text': 'var(--foreground)',
          '--success-bg': 'var(--card)',
          '--success-border': 'var(--border)',
          '--success-text': 'var(--foreground)',
          '--error-bg': 'var(--card)',
          '--error-border': 'var(--border)',
          '--error-text': 'var(--foreground)',
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
