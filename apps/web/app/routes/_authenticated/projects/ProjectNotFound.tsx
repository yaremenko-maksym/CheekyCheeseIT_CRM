import { Link } from '@tanstack/react-router'
import { ArrowLeft, FolderX } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'

/**
 * Not-found / no-access state for the project detail page (QA-LOW-2), the same layout as the team
 * page's `TeamNotFound`. Every role that reaches this page also reads `/projects`, so the back link
 * is always shown.
 */
export function ProjectNotFound() {
  return (
    <div
      className="flex flex-col items-center justify-center py-24 text-center"
      data-testid="project-not-found"
    >
      <FolderX className="h-10 w-10 text-muted-foreground/30" />
      <p className="mt-4 text-sm font-medium">
        <Trans>Проєкт не знайдено</Trans>
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        <Trans>Можливо, у вас немає доступу до цього проєкту</Trans>
      </p>
      <Button asChild variant="outline" size="sm" className="mt-4">
        <Link to="/projects">
          <ArrowLeft className="h-4 w-4 mr-1.5" />
          <Trans>Повернутися до списку</Trans>
        </Link>
      </Button>
    </div>
  )
}
