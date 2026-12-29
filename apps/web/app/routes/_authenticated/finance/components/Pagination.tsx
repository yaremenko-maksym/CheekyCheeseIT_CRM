import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react'
import { useLingui, Trans } from '@lingui/react/macro'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

interface PaginationProps {
  page: number
  totalPages: number
  totalItems: number
  pageSize: number
  onPage: (p: number) => void
}

function pageWindow(current: number, total: number): (number | '…')[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1)
  const pages: (number | '…')[] = []
  // always show first
  pages.push(1)
  if (current > 3) pages.push('…')
  for (let p = Math.max(2, current - 1); p <= Math.min(total - 1, current + 1); p++) {
    pages.push(p)
  }
  if (current < total - 2) pages.push('…')
  // always show last
  pages.push(total)
  return pages
}

export function Pagination({ page, totalPages, totalItems, pageSize, onPage }: PaginationProps) {
  const { t } = useLingui()
  if (totalPages <= 1) return null

  const from = (page - 1) * pageSize + 1
  const to = Math.min(page * pageSize, totalItems)
  const window = pageWindow(page, totalPages)

  return (
    <div className="flex max-lg:flex-wrap items-center justify-between max-lg:gap-2 px-4 py-3 border-t border-border text-xs text-muted-foreground">
      <span>
        <Trans>
          {from}–{to} з {totalItems}
        </Trans>
      </span>
      <div className="flex max-lg:flex-wrap items-center gap-1 max-lg:[&_button]:min-h-11 max-lg:[&_button]:min-w-11">
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          disabled={page === 1}
          onClick={() => onPage(1)}
          aria-label={t`Перша сторінка`}
        >
          <ChevronsLeft className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          disabled={page === 1}
          onClick={() => onPage(page - 1)}
          aria-label={t`Попередня сторінка`}
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </Button>

        {window.map((p, i) =>
          p === '…' ? (
            <span key={`ellipsis-${i}`} className="px-1 select-none">
              …
            </span>
          ) : (
            <button
              key={p}
              onClick={() => onPage(p)}
              className={cn(
                'h-7 min-w-7 px-2 rounded-md text-xs font-medium transition-colors',
                p === page
                  ? 'bg-primary text-primary-foreground'
                  : 'hover:bg-muted text-muted-foreground hover:text-foreground',
              )}
              aria-current={p === page ? 'page' : undefined}
            >
              {p}
            </button>
          ),
        )}

        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          disabled={page === totalPages}
          onClick={() => onPage(page + 1)}
          aria-label={t`Наступна сторінка`}
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          disabled={page === totalPages}
          onClick={() => onPage(totalPages)}
          aria-label={t`Остання сторінка`}
        >
          <ChevronsRight className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  )
}
