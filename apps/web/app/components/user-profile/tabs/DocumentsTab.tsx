import { useState } from 'react'
import { FileText } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import type { Document, SessionUser } from '@crm/shared'
import { DocumentList } from '@/components/documents/document-list'
import { DocumentDetailDialog } from '@/components/documents/document-detail-dialog'
import { useDocuments } from '@/hooks/use-documents'
import { getAxiosStatus } from '@/lib/axios-utils'
import { SectionFailed, StaleNotice } from '../ProfileStates'
import { RecordSection } from '../RecordSection'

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
  const query = useDocuments({ ownerId: userId, includeDeleted: false })
  const [detailDoc, setDetailDoc] = useState<Document | null>(null)
  // Stryker disable next-line BooleanLiteral: equivalent — DocumentDetailDialog renders nothing while detailDoc is null, and a click sets both
  const [detailOpen, setDetailOpen] = useState(false)

  // Not «none»: the first answer never came, or the newest one refuses the reader.
  const failed = !query.isLoading && (!query.data || getAxiosStatus(query.error) === 403)

  return (
    <RecordSection title={<Trans>Документи</Trans>} testId="profile-documents-tab">
      {failed ? (
        <SectionFailed query={query} />
      ) : (
        <>
          {query.isError && <StaleNotice query={query} />}
          <DocumentList
            // Stryker disable next-line ArrayDeclaration: equivalent, without data only the skeleton is drawn
            documents={query.data ?? []}
            loading={query.isLoading}
            viewer={viewer}
            onOpen={(doc) => {
              setDetailDoc(doc)
              setDetailOpen(true)
            }}
            emptyState={
              <div className="space-y-3 py-3 text-[15px] leading-5">
                <span className="flex size-11 items-center justify-center rounded-xl border border-border bg-card">
                  <FileText className="size-5 text-muted-foreground" aria-hidden />
                </span>
                <p>
                  <Trans>Тут з’являться документи профілю</Trans>
                </p>
              </div>
            }
          />
        </>
      )}
      <DocumentDetailDialog
        open={detailOpen}
        onOpenChange={setDetailOpen}
        doc={detailDoc}
        viewer={viewer}
      />
    </RecordSection>
  )
}
