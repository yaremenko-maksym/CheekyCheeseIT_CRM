import { expect, it } from 'vitest'
import type { PendingItemOrUnknown } from '@crm/shared'
import { pendingItemKey } from '../pending-item-key'

it.each([
  ['a proposal by its approval', { approvalId: 'a-1' }, 'a-1'],
  ['an approval the API left out by the subject', { approvalId: null }, 'PROJECT_APPROVAL:s-1'],
  ['what has no approval by the subject', {}, 'PROJECT_APPROVAL:s-1'],
])('knows %s', (_what, over, key) => {
  const item = { kind: 'PROJECT_APPROVAL', subjectId: 's-1', ...over }
  expect(pendingItemKey(item as unknown as PendingItemOrUnknown)).toBe(key)
})
