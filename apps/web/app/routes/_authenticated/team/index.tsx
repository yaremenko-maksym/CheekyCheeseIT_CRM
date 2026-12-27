import { createFileRoute } from '@tanstack/react-router'

/** `/team` with no team picked. The list itself is drawn by the layout route beside this file. */
// Stryker disable next-line StringLiteral: the generated route tree sets the path; this literal only types it.
export const Route = createFileRoute('/_authenticated/team/')({})
