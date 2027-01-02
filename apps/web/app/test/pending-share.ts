/** The answer of `GET /pending` with proposals of a share, for the read before an approval. */
type Scope = 'user' | 'project'

export const pendingShare = (scope: Scope, id: string, percent: number, approvalId: string) => ({
  kind: 'SHARE_APPROVAL',
  subjectType: scope === 'user' ? 'USER' : 'PROJECT',
  subjectId: id,
  approvalId,
  titleKind: scope === 'user' ? 'SHARE_BASE_MINE' : 'SHARE_PROJECT',
  titleParams: scope === 'user' ? {} : { projectName: 'Acme' },
  proposedBy: 'Ihor Demo',
  createdAt: '2026-12-01T10:00:00.000Z',
  actions: ['approve', 'reject'],
  link: '/projects',
  currentPercent: 26,
  pendingPercent: percent,
})

export const pendingAnswer = (...mine: object[]) => ({ data: { mine, proposedByMe: [] } })
