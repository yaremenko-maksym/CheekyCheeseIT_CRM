import { useState } from 'react'
import { FileText } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import type { Document, SessionUser } from '@crm/shared'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { DocumentList } from '@/components/documents/document-list'
import { DocumentDetailDialog } from '@/components/documents/document-detail-dialog'
import { useDocuments } from '@/hooks/use-documents'

interface DocumentsTabProps {
  userId: string
  viewer: SessionUser
}

/**
 * Owner 2026-12-05 (MANAGER documents follow-up of #1593): the person's documents, read only.
 * The API scopes the list (`?ownerId`); uploads stay on `/documents`, and the row and dialog keep
 * their own delete gate (owner or ADMIN).
 */
export function DocumentsTab({ userId, viewer }: DocumentsTabProps) {
  const { data, isLoading } = useDocuments({ ownerId: userId, includeDeleted: false })
  const [detailDoc, setDetailDoc] = useState<Document | null>(null)
  // Stryker disable next-line BooleanLiteral: equivalent — DocumentDetailDialog renders nothing while detailDoc is null, and a click sets both
  const [detailOpen, setDetailOpen] = useState(false)

  return (
    <Card data-testid="profile-documents-tab">
      <CardHeader>
        <CardTitle>
          <Trans>Документи</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <DocumentList
          documents={data ?? []}
          loading={isLoading}
          viewer={viewer}
          onOpen={(doc) => {
            setDetailDoc(doc)
            setDetailOpen(true)
          }}
          emptyState={
            <div className="rounded border border-dashed py-8 text-center text-sm text-muted-foreground">
              <FileText className="mx-auto mb-2 h-8 w-8 opacity-40" />
              <Trans>Тут з’являться документи профілю</Trans>
            </div>
          }
        />
        <DocumentDetailDialog
          // Another document starts fresh: a write of the last one still on its way is not its own.
          key={detailDoc?.id}
          open={detailOpen}
          onOpenChange={setDetailOpen}
          doc={detailDoc}
          viewer={viewer}
        />
      </CardContent>
    </Card>
  )
}
