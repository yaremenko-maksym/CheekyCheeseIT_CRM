import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useLingui, Trans } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'

interface PaginationProps {
  page: number
  totalPages: number
  totalItems: number
  pageSize: number
  onPage: (p: number) => void
}

/** §3.3 pager: right-aligned «З 1 до 50 із 132» with previous / next (32 px fine, 44 px coarse). */
export function Pagination({ page, totalPages, totalItems, pageSize, onPage }: PaginationProps) {
  const { t } = useLingui()
  if (totalPages <= 1) return null

  const from = (page - 1) * pageSize + 1
  const to = Math.min(page * pageSize, totalItems)

  return (
    <div
      data-testid="finance-pager"
      className="flex items-center justify-end gap-2 max-lg:[&_button]:min-h-11 max-lg:[&_button]:min-w-11 px-4 py-3 text-xs text-muted-foreground tabular-nums"
    >
      <span>
        <Trans>
          З {from} до {to} із {totalItems}
        </Trans>
      </span>
      <Button
        variant="outline"
        size="icon"
        className="size-8 pointer-coarse:size-11"
        disabled={page === 1}
        onClick={() => onPage(page - 1)}
        aria-label={t`Попередня сторінка`}
      >
        <ChevronLeft className="size-4" />
      </Button>
      <Button
        variant="outline"
        size="icon"
        className="size-8 pointer-coarse:size-11"
        disabled={page === totalPages}
        onClick={() => onPage(page + 1)}
        aria-label={t`Наступна сторінка`}
      >
        <ChevronRight className="size-4" />
      </Button>
    </div>
  )
}
