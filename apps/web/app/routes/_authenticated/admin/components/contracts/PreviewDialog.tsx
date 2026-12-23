import { useEffect, useState } from 'react'
import { Eye } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import type { ContractTargetRole } from '@crm/shared'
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

type Pdf = { url: string | null; failed: boolean }
const LOADING: Pdf = { url: null, failed: false }

/** The server's PDF of the text as it was when the dialog opened; «Оновити» asks for a new one. */
function TemplatePdf({ body, role }: { body: string; role: ContractTargetRole }) {
  const [pdf, setPdf] = useState(LOADING)
  const [sent] = useState(body)
  useEffect(
    () => {
      const request = new AbortController()
      let url: string | null = null
      api
        .post<Blob>(
          '/contracts/templates/preview-pdf',
          { bodyMarkdown: sent, role },
          { responseType: 'blob', signal: request.signal },
        )
        .then((res) => {
          if (request.signal.aborted) return
          url = URL.createObjectURL(res.data)
          setPdf({ url, failed: false })
        })
        .catch(() => {
          // Stryker disable next-line ConditionalExpression: seen only when development mounts twice
          if (!request.signal.aborted) setPdf({ url: null, failed: true })
        })
      return () => {
        request.abort()
        if (url) URL.revokeObjectURL(url)
      }
    },
    // Stryker disable next-line ArrayDeclaration: neither changes while this is on the page
    [sent, role],
  )
  return (
    <PdfPreview
      blobUrl={pdf.url}
      isLoading={pdf.url === null && !pdf.failed}
      hasError={pdf.failed}
      filename={`contract-preview-${role}.pdf`}
      className="h-[65vh]"
      testId="contract-preview-pdf"
    />
  )
}

export function PreviewDialog({
  open,
  onClose,
  body,
  role,
  roleLabel,
}: {
  open: boolean
  onClose: () => void
  body: string
  role: ContractTargetRole
  roleLabel: string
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
            <Trans>Попередній перегляд PDF: {roleLabel}</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>
              Так виглядатиме договір у PDF. Змінні лишаються видимими: значення підставляться
              автоматично під час підписання.
            </Trans>
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-hidden" data-testid="preview-dialog-document">
          <TemplatePdf key={attempt} body={body} role={role} />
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
