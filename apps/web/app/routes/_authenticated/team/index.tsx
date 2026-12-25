import { createFileRoute } from '@tanstack/react-router'

/** `/team` with no team picked. The list itself is drawn by the layout route beside this file. */
export const Route = createFileRoute('/_authenticated/team/')({})
