import { type ReactNode, useEffect, useState } from 'react'
import { Eye } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { PdfPreview } from '@/components/documents/pdf-preview'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { api } from '@/lib/axios'
import { getAxiosStatus } from '@/lib/axios-utils'

type Pdf = { url: string | null; failed: 'often' | 'other' | null }
const LOADING: Pdf = { url: null, failed: null }

/** Where the server draws the PDF, and what it is asked. */
export interface PreviewRequest {
  path: string
  payload: Record<string, string>
  filename: string
}

/** The server's PDF of the text as it was when the dialog opened; «Оновити» asks for a new one. */
function ServerPdf({ request: asked }: { request: PreviewRequest }) {
  const [pdf, setPdf] = useState(LOADING)
  const [sent] = useState(asked)
  useEffect(
    () => {
      const request = new AbortController()
      let url: string | null = null
      api
        .post<Blob>(sent.path, sent.payload, { responseType: 'blob', signal: request.signal })
        .then((res) => {
          if (request.signal.aborted) return
          url = URL.createObjectURL(res.data)
          setPdf({ url, failed: null })
        })
        .catch((error: unknown) => {
          // Stryker disable next-line ConditionalExpression: seen only when development mounts twice
          if (request.signal.aborted) return
          setPdf({ url: null, failed: getAxiosStatus(error) === 429 ? 'often' : 'other' })
        })
      return () => {
        request.abort()
        if (url) URL.revokeObjectURL(url)
      }
    },
    // Stryker disable next-line ArrayDeclaration: it does not change while this is on the page
    [sent],
  )
  return (
    <PdfPreview
      blobUrl={pdf.url}
      isLoading={pdf.url === null && !pdf.failed}
      hasError={pdf.failed !== null}
      errorText={
        pdf.failed === 'often' ? (
          <Trans>Забагато запитів поспіль. Зачекайте трохи і спробуйте ще раз</Trans>
        ) : undefined
      }
      filename={sent.filename}
      className="h-[65vh]"
      testId="preview-pdf"
    />
  )
}

export function PreviewDialog({
  open,
  onClose,
  title,
  text,
  request,
}: {
  open: boolean
  onClose: () => void
  title: ReactNode
  text: ReactNode
  request: PreviewRequest
}) {
  const [attempt, setAttempt] = useState(0)
  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent
        className="flex max-h-[calc(var(--modal-height)-1rem)] w-full max-w-4xl flex-col"
        data-testid="preview-dialog"
      >
        <DialogHeader className="pr-8">
          <DialogTitle className="flex items-center gap-2">
            <Eye aria-hidden className="h-4 w-4 shrink-0" />
            <span>{title}</span>
          </DialogTitle>
          <DialogDescription>{text}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-hidden" data-testid="preview-dialog-document">
          <ServerPdf key={attempt} request={request} />
        </div>
        <DialogFooter className="grid grid-cols-2 gap-2 sm:space-x-0">
          <Button
            variant="outline"
            className="h-11 lg:pointer-fine:h-9"
            onClick={onClose}
            data-testid="preview-dialog-close"
          >
            <Trans>Закрити</Trans>
          </Button>
          <Button
            variant="outline"
            className="h-11 lg:pointer-fine:h-9"
            // Stryker disable next-line ArithmeticOperator: each try needs a new number, up or down
            onClick={() => setAttempt((n) => n + 1)}
            data-testid="preview-dialog-refresh"
          >
            <Trans>Оновити</Trans>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
