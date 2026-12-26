import { act } from '@testing-library/react'
import { QUIET_MS } from '@/hooks/use-quiet-start'

/** A question about money hears no press in its first moments: a person answers it after them. */
export const afterQuietStart = (): Promise<void> =>
  act(() => new Promise<void>((done) => setTimeout(done, QUIET_MS)))
