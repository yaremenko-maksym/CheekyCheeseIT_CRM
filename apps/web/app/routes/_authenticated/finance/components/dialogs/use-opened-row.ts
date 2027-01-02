import { useState } from 'react'

/**
 * The row as it was when the dialog opened on it. A newer copy of the same row neither resets the
 * form nor becomes what "changed" is measured against; another id or a close (`null`) does.
 */
export function useOpenedRow<Row extends { id: string }>(row: Row | null): Row | null {
  const [opened, setOpened] = useState(row)
  if (row?.id !== opened?.id) setOpened(row)
  return opened
}
