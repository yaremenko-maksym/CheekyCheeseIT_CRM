import type * as React from 'react'
import type { InterviewDto } from '@crm/shared'

export interface InterviewDetailViewProps {
  interview: InterviewDto
  showSenior: boolean
  canEdit: boolean
  canMove: boolean
  canDelete: boolean
  onEdit: () => void
  onStageClick: () => void
  onDelete: () => void | Promise<void>
  children?: React.ReactNode
}

export function InterviewDetailView(_props: InterviewDetailViewProps): React.JSX.Element {
  return <div />
}
