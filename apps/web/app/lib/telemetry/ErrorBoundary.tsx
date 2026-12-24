/**
 * telemetry/ErrorBoundary — task-telemetry-web §3 ("интеграция с
 * существующим ErrorBoundary — найди через ast-grep; если его нет —
 * добавь корневой"). ast-grep/codegraph search (T2 recon) found no
 * pre-existing error boundary anywhere in `apps/web` — this is the first
 * one, mounted at the very top of `__root.tsx` (via `TelemetryProvider`) so
 * it catches render errors from EVERY CRM route, authenticated or not.
 *
 * Class component — `componentDidCatch` is the only React error-catching
 * primitive; there's no hook equivalent. Reports through the same
 * fail-silent `reportClientError` pipeline as `window.onerror`/
 * `unhandledrejection` (same dedupe, same immediate-send, same disabled-SDK
 * no-op) — see `errors.ts`.
 *
 * security-review round 2, MED-1: routes `error` through
 * `sanitizeErrorForReport` (the SAME funnel `use-global-error-handlers.ts`
 * uses) rather than reading `error.message`/`.stack` directly — so an
 * axios error thrown during render (however unlikely) can't slip a
 * backend-echoed message past this entry point just because it's a
 * different one from the other two.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'
import { RotateCw, TriangleAlert } from 'lucide-react'
import { STATE_ACTION_CLASS, StateBlock } from '@/components/state-block'
import { Button } from '@/components/ui/button'
import { reportClientError, sanitizeErrorForReport } from './errors'

interface TelemetryErrorBoundaryProps {
  children: ReactNode
}

interface TelemetryErrorBoundaryState {
  hasError: boolean
}

export class TelemetryErrorBoundary extends Component<
  TelemetryErrorBoundaryProps,
  TelemetryErrorBoundaryState
> {
  state: TelemetryErrorBoundaryState = { hasError: false }

  static getDerivedStateFromError(): TelemetryErrorBoundaryState {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const { message, stack } = sanitizeErrorForReport(error)
    reportClientError(message, { stack: stack ?? info.componentStack ?? undefined })
  }

  private handleReload = (): void => {
    window.location.reload()
  }

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children
    return (
      <StateBlock
        icon={TriangleAlert}
        isError
        title={<Trans>Щось пішло не так</Trans>}
        text={
          <Trans>
            Сталася непередбачена помилка. Ми вже знаємо про неї. Спробуйте оновити сторінку.
          </Trans>
        }
        actions={
          <Button onClick={this.handleReload} className={STATE_ACTION_CLASS}>
            <RotateCw aria-hidden="true" />
            <Trans>Оновити сторінку</Trans>
          </Button>
        }
      />
    )
  }
}
